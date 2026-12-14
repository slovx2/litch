// 过程：一组的摘要（收起时一行，高度固定）和展开后的每一步。每一步一行，点开看细节：
// 命令的输出末尾、改了哪些文件和一小段差异、工具调用的参数和结果。细节都有上限，长的到“差异”“文件”页去看。
import {
  diffLines,
  type ItemView,
  knownFileRef,
  stepKindOf,
  type ToolPart,
  taskOfItem,
} from '@litch/core'
import { useFlashListContext } from '@shopify/flash-list'
import { Children, memo, type ReactNode, useState } from 'react'
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { duration, elapsed } from '../../../../packages/ui/src/app/format.ts'
import { processSummary, suggestTitles } from '../../../../packages/ui/src/transcript/steps-text.ts'
import type { Row, StepState } from '../core/rows'
import { type Translator, useT } from '../ui/i18n'
import { Caret, Icon, type IconName } from '../ui/kit/Icon'
import { StatusMark } from '../ui/kit/marks'
import { type Palette, useTheme } from '../ui/theme'
import { styles as cellStyles, type Props, useLasting, useTicking } from './cells'
import { useBackgroundView, useToggleInPlace, useTranscript } from './context'
import { keepPlace, rowBelow } from './keep-place'
import { fileHref, isWebUrl } from './links'
import { ToolImages } from './media/ToolImages'

/** 命令的输出最多露出末尾多少行 */
const OUTPUT_LINES = 40
/** 一次改动的差异最多露出多少行（几个文件合起来） */
const DIFF_LINES = 60
/** 工具调用的参数、结果，每一样最多露出多少个字 */
const TOOL_CHARS = 1500
/** 工具结果最多露出几段（文字、图片各算一段），其中最多几张缩略图：几千张小图的结果也只占一小截 */
const TOOL_PARTS = 16
const TOOL_SHOTS = 3

/** 一步的结果：在做是三个点，做完一道勾，失败一个叉，被拒是圈里一道斜线 */
const MARK = {
  running: 'more',
  done: 'check',
  failed: 'close',
  declined: 'ban',
} as const satisfies Record<StepState, IconName>

/** 回合里还在后台跑的步骤有几个（ids 是空格隔开的条目标识）：回合结束了才数 */
function useInBackground(ended: boolean, ids: string): number {
  const background = useBackgroundView()
  if (!ended || !background || background.running === 0) return 0
  return ids.split(' ').filter((id) => taskOfItem(background, id)?.status === 'running').length
}

/**
 * 告一段落后整段过程的开合入口：用时和统计一行，底线标清整个过程的边界。
 * 异常和后台任务另起一行，不被窄屏上的统计截断。点击范围沿用皮肤的触控高度。
 */
export const ProcessCell = memo(function ProcessCell({ row }: Props<'process'>) {
  const { c, font, hit } = useTheme()
  const t = useT()
  const toggle = useToggleInPlace()
  const ended = row.status !== 'running'
  const inBackground = useInBackground(ended, row.ids)
  const { plain, bad } = processSummary(
    { ...row, failed: 0 },
    ended && row.durationMs ? duration(row.durationMs, t) : null,
    t,
    row.status === 'failed' || row.status === 'interrupted' ? row.status : null,
    row.messages,
  )
  const backgroundText = inBackground > 0 ? t('background.inTurn', { count: inBackground }) : null
  return (
    <View style={styles.group}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable
          onPress={() => toggle(row.key, row.turnId)}
          accessibilityRole="button"
          accessibilityState={{ expanded: row.expanded }}
          accessibilityLabel={[...plain, ...bad, backgroundText].filter(Boolean).join(' · ')}
          style={({ pressed }) => [
            styles.processHeader,
            { flex: 1, minHeight: hit, borderBottomColor: c.line2 },
            pressed ? { backgroundColor: c.press } : null,
          ]}
          testID="process-head"
        >
          <Caret open={row.expanded} size={16} color={c.ink2} />
          <View style={styles.processBody}>
            {/* 用时和统计写成一行（“已处理 41 秒 · 1 步”），太长就截断统计 */}
            <Text numberOfLines={1} style={{ color: c.ink2 }}>
              <Text style={{ fontSize: font.size.body, fontFamily: font.ui }}>{plain[0]}</Text>
              {plain.length > 1 ? (
                <Text
                  style={{ fontSize: font.size.meta }}
                >{` · ${plain.slice(1).join(' · ')}`}</Text>
              ) : null}
            </Text>
            {bad.length > 0 ? (
              <Text style={{ fontSize: font.size.meta, color: c.err }}>{bad.join(' · ')}</Text>
            ) : null}
            {backgroundText ? (
              <Text style={{ fontSize: font.size.meta, color: c.accent }}>{backgroundText}</Text>
            ) : null}
          </View>
        </Pressable>
        {!row.expanded && row.images ? <ToolImages images={row.images} /> : null}
      </View>
    </View>
  )
})

/** 活动摘要用图标表示状态，命令只占剩余宽度，用时保持可见。 */
/** 一组过程的摘要。点了展开收起；展开的步骤在它下面，最后一行“收起”，它自己原地不动 */
export const GroupCell = memo(function GroupCell({ row }: Props<'group'>) {
  const { c, font } = useTheme()
  const t = useT()
  const toggle = useToggleInPlace()
  // 回合结束了还在跑的步骤是后台任务：摘要末尾写还有几个在后台运行（照桌面端收起行的记号）
  const inBackground = useInBackground(row.ended, row.ids)
  const steps = t('activity.steps', { n: row.count })
  // 有一步在跑：这一组到现在的累计用时，一秒一秒地走
  const spent = useTicking(row.running ? row.since : null)
  // 回合最下面的活动、模型在想下一步：“正在工作”和回合到现在的用时（代替回合末尾那一行）。用时只写这一个，
  // 不再写这一组的用时。和状态行一样过 300 毫秒才写，步骤一个接一个时不闪
  const working = useLasting(row.working)
  const busy = useTicking(working ? row.turnStartedAt : null)
  // 失败的条数不写（每一步自己的退出码、失败照写）；跑完了写这一组从第一条开始到最后一条结束的用时
  const tail = working
    ? ` · ${t('detail.group.working')}${busy !== null && busy >= 1000 ? ` · ${elapsed(busy, t)}` : ''}`
    : row.durationMs
      ? ` · ${duration(row.durationMs, t)}`
      : ''
  return (
    <View style={styles.group}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable
          onPress={() => toggle(row.key, row.turnId)}
          accessibilityRole="button"
          accessibilityState={{ expanded: row.expanded }}
          style={({ pressed }) => [
            styles.groupHeader,
            { flex: 1 },
            pressed ? { backgroundColor: c.press } : null,
          ]}
          testID="process-toggle"
        >
          {!row.ended && (row.running || working) ? (
            <View
              accessibilityRole="image"
              accessibilityLabel={t('command.running')}
              style={styles.statusMark}
            >
              <StatusMark status="running" />
            </View>
          ) : null}
          <Caret open={row.expanded} size={12} />
          {row.running ? (
            <>
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={[styles.current, { color: c.ink3, fontSize: font.size.meta }]}
              >
                {row.current === null ? '' : t.text(row.current)}
              </Text>
              {spent !== null && spent >= 1000 ? (
                <Text style={[styles.stepState, { color: c.ink3 }]}>{elapsed(spent, t)}</Text>
              ) : null}
            </>
          ) : (
            <Text
              style={{
                flex: 1,
                fontSize: font.size.meta,
                color: c.ink3,
              }}
              numberOfLines={1}
            >
              {t('detail.activity')} · {steps}
              {tail}
              {inBackground > 0 ? (
                <Text style={{ color: c.accent }}>
                  {` · ${t('background.inTurn', { count: inBackground })}`}
                </Text>
              ) : null}
            </Text>
          )}
        </Pressable>
        {!row.expanded && row.images ? <ToolImages images={row.images} /> : null}
      </View>
    </View>
  )
})

/**
 * 展开的一组末尾那一行“收起”：收起后下面的内容原地不动，摘要落到这一行原来的地方
 * （步骤多、摘要已经翻出屏幕时，看着的位置不丢）。下面没有别的行时列表的底本来就不动
 */
export const GroupEndCell = memo(function GroupEndCell({ row }: Props<'groupEnd'>) {
  const { c, font } = useTheme()
  const t = useT()
  const { toggle } = useTranscript()
  const list = useFlashListContext<Row>()
  const collapse = () => {
    const ref = list?.getRef()
    const below = ref ? rowBelow(ref, row.key) : null
    if (!below) return toggle(row.group, row.turnId)
    keepPlace(ref, below, () => toggle(row.group, row.turnId))
  }
  return (
    <View style={[styles.step, styles.end, { borderLeftColor: c.line2 }]}>
      <Pressable
        onPress={collapse}
        accessibilityRole="button"
        style={({ pressed }) => [styles.endButton, pressed ? { backgroundColor: c.press } : null]}
        testID="process-collapse"
      >
        <Icon name="up" size={12} color={c.ink3} />
        <Text style={{ fontSize: font.size.meta, color: c.ink3 }}>
          {t('detail.group.collapse')}
        </Text>
      </Pressable>
    </View>
  )
})

/** 这一步从什么时候开始的（本机的钟）：命令自己记的时刻，其次是核心记的 span。都没有是 null */
const startOf = (item: ItemView): number | null =>
  (item.kind === 'command' ? item.startedAt : null) ?? item.span?.from ?? null

/** spent：在跑的这一步已经跑了多久（不知道何时开始的是 null，只写“运行中”） */
function stateText(
  row: Extract<Row, { type: 'step' }>,
  t: Translator,
  spent: number | null,
): string {
  if (row.state === 'running')
    return spent !== null && spent >= 1000
      ? `${elapsed(spent, t)} · ${t('command.running')}`
      : t('command.running')
  if (row.state === 'declined') return t('detail.step.declined')
  if (row.item.kind === 'command' && row.exitCode !== null && row.exitCode !== 0)
    return `${t('detail.step.failed')} · ${t('command.exitCode', { code: row.exitCode })}`
  if (row.state === 'failed') return t('detail.step.failed')
  return t('command.passed')
}

const stateColor = (state: StepState, c: Palette): string =>
  state === 'failed' ? c.err : state === 'running' ? c.wait : c.ink3

/** 展开的一组里的一步 */
export const StepCell = memo(function StepCell({ row }: Props<'step'>) {
  const { c, font } = useTheme()
  const t = useT()
  const { openLink } = useTranscript()
  // 细节在这一步的下面长出来：这一步的标题不动
  const toggle = useToggleInPlace()
  const item = row.item
  const expandable =
    item.kind === 'command' || item.kind === 'fileChange' || item.kind === 'toolCall'
  let label: string
  switch (item.kind) {
    case 'command':
      label = item.summary || `$ ${item.command}`
      break
    case 'fileChange':
      label = item.changes.map((change) => change.path).join(', ')
      break
    case 'toolCall': {
      // 建议任务、收尾的问题：卡片和问题在回合最下方，这一步写建议的标题
      const kind = stepKindOf(item)
      if (kind === 'suggest' || kind === 'ask') {
        const n = item.wrapUp ? item.wrapUp.suggestions.length || 1 : 1
        label = t('detail.labelled', {
          head: t(kind === 'ask' ? 'activity.ask' : 'activity.suggest', { n }),
          text: suggestTitles(item),
        })
        break
      }
      const tool = t.text(item.tool)
      const readTarget = kind === 'read' ? tool.replace(/^\S+\s*/, '') : ''
      if (kind === 'read' && readTarget) {
        label = t('detail.labelled', { head: t('tool.read.verb'), text: readTarget })
        break
      }
      label = item.source ? `${t.text(item.source)} · ${tool}` : tool
      break
    }
    case 'webSearch':
      label = t('detail.labelled', { head: t('search.verb'), text: item.query })
      break
    case 'notice':
      label = `${t.text(item.label)}${item.detail ? ` · ${item.detail}` : ''}`
      break
  }
  const press = expandable
    ? () => toggle(row.key, row.turnId)
    : item.kind === 'webSearch' && isWebUrl(item.query)
      ? () => openLink(item.query)
      : undefined
  const spent = useTicking(row.state === 'running' ? startOf(item) : null)
  const state = stateText(row, t, spent)
  const time =
    row.state === 'running'
      ? spent !== null && spent >= 1000
        ? elapsed(spent, t)
        : null
      : row.durationMs == null
        ? null
        : duration(row.durationMs, t)
  return (
    <View style={[styles.step, { borderLeftColor: c.line2 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable
          onPress={press}
          disabled={!press}
          accessibilityState={expandable ? { expanded: row.expanded } : undefined}
          style={({ pressed }) => [
            styles.stepHead,
            { flex: 1 },
            pressed ? { backgroundColor: c.press } : null,
          ]}
          testID={`step:${item.kind}`}
        >
          <View style={styles.mark} accessibilityRole="image" accessibilityLabel={state}>
            {row.state === 'running' ? (
              <StatusMark status="running" size={12} />
            ) : (
              <Icon name={MARK[row.state]} size={13} color={stateColor(row.state, c)} />
            )}
          </View>
          <Text
            style={[
              cellStyles.grow,
              styles.stepLabel,
              {
                color: c.ink,
                fontFamily: item.kind === 'command' && item.summary ? font.ui : font.mono,
              },
            ]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {label}
          </Text>
          {time ? <Text style={[styles.stepState, { color: c.ink3 }]}>{time}</Text> : null}
        </Pressable>
        {!row.expanded && item.kind === 'toolCall' && item.images ? (
          <ToolImages images={item.images} gallery={row.gallery ?? item.images} />
        ) : null}
      </View>
      {row.expanded ? <StepDetail row={row} /> : null}
      {row.expanded && item.kind === 'toolCall' && item.images ? (
        <ToolImages images={item.images} gallery={row.gallery ?? item.images} />
      ) : null}
    </View>
  )
})

/** 字节数给人看：1.2 KB 这样 */
export function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

/** 等宽的一块字，默认横着滑不折行，右上角图标可切换自动换行 */
function Well({ children }: { children: ReactNode }) {
  const { c, radius } = useTheme()
  const t = useT()
  const [wrap, setWrap] = useState(false)
  const label = t(wrap ? 'activity.wrap.off' : 'activity.wrap.on')
  return (
    <View
      style={[
        styles.well,
        styles.wellBox,
        { backgroundColor: c.sunken, borderColor: c.line1, borderRadius: radius.l },
      ]}
    >
      {wrap ? (
        <View style={[styles.wellBody, styles.wellInner]}>{children}</View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.wellBody}
          contentContainerStyle={styles.wellInner}
        >
          <View>{children}</View>
        </ScrollView>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: wrap }}
        hitSlop={6}
        testID="step:wrap"
        onPress={() => setWrap((on) => !on)}
        style={({ pressed }) => [
          styles.wrapBtn,
          {
            borderRadius: radius.s,
            backgroundColor: wrap ? c.selBg : pressed ? c.press : 'transparent',
          },
        ]}
      >
        <Icon name="wrap" size={14} color={wrap ? c.ink : c.ink3} />
      </Pressable>
    </View>
  )
}

function StepDetail({ row }: Props<'step'>) {
  switch (row.item.kind) {
    case 'command':
      return <CommandDetail row={row} />
    case 'fileChange':
      return <ChangeDetail row={row} />
    case 'toolCall':
      return <ToolDetail row={row} />
    default:
      return null
  }
}

/** 命令的输出：只露末尾几十行。输出被核心截过时说明中间省了多少 */
function CommandDetail({ row }: Props<'step'>) {
  const { c, font } = useTheme()
  const t = useT()
  if (row.item.kind !== 'command') return null
  const elided = row.item.elided
  const source = (elided ? row.tail : row.output).replace(/\s+$/, '')
  const lines = source.split('\n')
  const shown = lines.slice(-OUTPUT_LINES)
  const earlier = lines.length - shown.length
  const mono = { color: c.ink2, fontFamily: font.mono }
  return (
    <View>
      <Text selectable testID="command-source" style={[styles.code, mono]}>
        {row.item.command}
      </Text>
      {elided ? (
        <Text style={[styles.note, { color: c.ink3 }]}>
          {t('command.elided', { size: sizeOf(elided.bytes) })}
        </Text>
      ) : null}
      {earlier > 0 ? (
        <Text style={[styles.note, { color: c.ink3 }]}>
          {t('detail.step.earlier', { n: earlier })}
        </Text>
      ) : null}
      {source || elided ? (
        <Well>
          <Text selectable style={[styles.code, mono]}>
            {shown.join('\n')}
          </Text>
        </Well>
      ) : null}
    </View>
  )
}

/** 差异行前面的符号：@@ 那一行原样，不加 */
const SIGN = { add: '+', del: '-', ctx: ' ', hunk: '' } as const

/** 改了哪些文件（点了到文件页），加上开头一小段差异 */
function ChangeDetail({ row }: Props<'step'>) {
  const { c, font } = useTheme()
  const t = useT()
  const { scope, openLink, openDiff } = useTranscript()
  if (row.item.kind !== 'fileChange') return null
  let budget = DIFF_LINES
  let hidden = 0
  const blocks = row.item.changes.map((change, index) => {
    const ref = scope ? knownFileRef(change.path, scope) : null
    const lines = budget > 0 ? diffLines(change) : []
    const shown = lines.slice(0, budget)
    budget -= shown.length
    hidden += lines.length - shown.length
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: 一次改动里的文件不会重排
      <View key={index} style={styles.change}>
        <Pressable disabled={!ref} onPress={() => ref && openLink(fileHref(ref))}>
          <Text style={{ fontSize: 12, fontFamily: font.mono, color: ref ? c.accent : c.ink }}>
            {t(`change.${change.change}`)} {change.path}{' '}
            <Text style={{ color: c.ok }}>+{change.added}</Text>{' '}
            <Text style={{ color: c.err }}>−{change.removed}</Text>
          </Text>
        </Pressable>
        {change.movedTo ? (
          <Text style={[styles.note, { color: c.ink3 }]}>
            {t('detail.step.moved', { path: change.movedTo })}
          </Text>
        ) : null}
        {shown.length > 0 ? (
          <Well>
            {shown.map((line, at) => (
              <Text
                // biome-ignore lint/suspicious/noArrayIndexKey: 差异的行按位置
                key={at}
                style={[
                  styles.code,
                  {
                    fontFamily: font.mono,
                    color:
                      line.type === 'add'
                        ? c.ok
                        : line.type === 'del'
                          ? c.err
                          : line.type === 'ctx'
                            ? c.ink2
                            : c.ink3,
                  },
                ]}
              >
                {line.type === 'gap'
                  ? t('diff.elided', { n: line.lines, size: sizeOf(line.bytes) })
                  : `${SIGN[line.type]}${line.text}`}
              </Text>
            ))}
          </Well>
        ) : null}
      </View>
    )
  })
  return (
    <View>
      {blocks}
      {hidden > 0 ? (
        <Pressable onPress={openDiff} accessibilityRole="link">
          <Text style={[styles.note, { color: c.accent }]}>
            {t('detail.step.moreLines', { n: hidden })}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** 工具调用的参数和结果（或错误），各露一截 */
function ToolDetail({ row }: Props<'step'>) {
  const { c } = useTheme()
  const t = useT()
  if (row.item.kind !== 'toolCall') return null
  const { input, output, error } = row.item
  // 已翻译的错误不重复展示给模型看的原话。
  const showOutput = !error || Array.isArray(error) || error.key === 'tool.failed'
  return (
    <View>
      {input.length > 0 ? <Parts title={t('tool.args')} parts={input} /> : null}
      {Array.isArray(error) ? (
        <Parts title={t('tool.error')} parts={error} tone="err" />
      ) : error ? (
        <Text style={[styles.note, { color: c.err }]}>{t.text(error)}</Text>
      ) : null}
      {showOutput && output.length > 0 ? <Parts title={t('tool.result')} parts={output} /> : null}
    </View>
  )
}

function Parts({ title, parts, tone }: { title: string; parts: ToolPart[]; tone?: 'err' }) {
  const { c, font, radius } = useTheme()
  const t = useT()
  const { viewImage } = useTranscript()
  let budget = TOOL_CHARS
  let shots = 0
  let cut = false
  /** 没露出来的段数（被截了一半的那段不算） */
  let rest = 0
  const shown: ReactNode[] = []
  for (const [at, part] of parts.entries()) {
    if (budget <= 0 || shown.length >= TOOL_PARTS) {
      rest = parts.length - at
      break
    }
    if (part.kind === 'text') {
      const text = part.text.length > budget ? `${part.text.slice(0, budget)}…` : part.text
      budget -= text.length
      if (text.length < part.text.length) cut = true
      shown.push(
        <Text
          style={[styles.code, { fontFamily: font.mono, color: tone === 'err' ? c.err : c.ink2 }]}
        >
          {text}
        </Text>,
      )
    } else if (part.kind === 'blob') {
      budget -= 40
      const desc = [
        t(`tool.blob.${part.type}`),
        part.mime,
        part.bytes === null ? null : sizeOf(part.bytes),
        part.name,
      ]
        .filter(Boolean)
        .join(' · ')
      shown.push(
        part.src && shots++ < TOOL_SHOTS ? (
          <Pressable onPress={() => part.src && viewImage(part.src)}>
            <Image
              source={{ uri: part.src }}
              style={[styles.shot, { borderColor: c.line2, borderRadius: radius.s }]}
            />
          </Pressable>
        ) : (
          <Text style={[styles.code, { fontFamily: font.mono, color: c.ink3 }]}>[{desc}]</Text>
        ),
      )
    } else {
      const size = sizeOf(part.bytes)
      const text =
        part.chars > 0 && part.parts > 0
          ? t('tool.elidedBoth', { size, n: part.parts })
          : part.parts > 0
            ? t('tool.elidedBlobs', { n: part.parts })
            : t('tool.elided', { size })
      shown.push(
        <Text style={[styles.code, { fontFamily: font.mono, color: c.ink3 }]}>{text}</Text>,
      )
    }
  }
  return (
    <View>
      <Text style={[styles.note, { color: c.ink3 }]}>{title}</Text>
      <Well>
        {/* 各段按位置排，不会重排：交给 toArray 按位置编键 */}
        {Children.toArray(shown)}
        {cut || rest > 0 ? (
          <Text style={[styles.code, { color: c.ink3 }]}>
            {rest > 0 ? t('detail.step.moreParts', { n: rest }) : '…'}
          </Text>
        ) : null}
      </Well>
    </View>
  )
}

const styles = StyleSheet.create({
  group: { paddingHorizontal: 16, paddingVertical: 2 },
  processHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  processBody: { flex: 1, gap: 4 },
  groupHeader: { height: 32, flexDirection: 'row', alignItems: 'center', gap: 4 },
  step: {
    marginLeft: 16,
    marginRight: 16,
    borderLeftWidth: 2,
    paddingLeft: 10,
    paddingVertical: 2,
  },
  stepHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, paddingVertical: 4 },
  end: { marginBottom: 4 },
  endButton: {
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingRight: 12,
  },
  // 记号和第一行字对齐（字行高 18）
  mark: { height: 18, width: 16, flexShrink: 0, justifyContent: 'center' },
  statusMark: { flexShrink: 0 },
  current: { flex: 1, minWidth: 0 },
  stepLabel: { fontSize: 13, lineHeight: 18 },
  stepState: { fontSize: 11, lineHeight: 18, flexShrink: 0 },
  note: { fontSize: 11, lineHeight: 16, marginTop: 2 },
  well: { borderWidth: 1, marginTop: 4, marginBottom: 4 },
  wellBox: { flexDirection: 'row', alignItems: 'flex-start' },
  wellBody: { flex: 1, minWidth: 0 },
  wellInner: { padding: 8 },
  wrapBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    marginRight: 4,
    flexShrink: 0,
  },
  code: { fontSize: 12, lineHeight: 16 },
  change: { marginTop: 4 },
  shot: { width: 160, height: 100, borderWidth: 1, marginVertical: 2, resizeMode: 'contain' },
})
