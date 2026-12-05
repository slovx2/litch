// issue 列表的筛选栏（71 号 8.2）：只占一行，搜索框在左伸缩，右边紧凑的筛选按钮（状态、需要你、来源、相关）；
// 放不下时收成一个“筛选”按钮（带已生效数量），点开是同样几项的竖排面板。已生效的筛选在下面排成可逐个去掉的标签。
// 整块吸在看板滚动区顶上。状态单选（协议是数组，界面只传一个），各项带该状态的 issue 数。
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  ManagerIssueFilter,
  ManagerIssueListCounts,
} from '../../../../core/src/model-manager-issue-v2.mts'
import { activeIssueFilterCount } from '../../../../core/src/projection/manager-issue-v2-list.mts'
import type { ManagerIssueOpenState } from '../../../../protocol/src/manager-issue-v2.mts'
import { useT } from '../../app/appearance.ts'
import { Caret } from '../../app/icons.tsx'
import { useIssueV2 } from './data.ts'
import { IssuePicker, pickText } from './IssuePicker.tsx'

/** 搜索框停多久再查 */
const SEARCH_DELAY = 300

/** 点到外面收起的浮层 */
export function usePop() {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      setOpen(false)
      root.current?.querySelector<HTMLElement>('button')?.focus()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return { open, setOpen, root }
}

/** 工具栏放不下就收：内容比工具栏宽时为 true，宽回到当时需要的宽度再展开（免得来回跳） */
export function useCompactBar() {
  const bar = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  const needed = useRef(0)
  useLayoutEffect(() => {
    const el = bar.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () =>
      setCompact((was) => {
        if (!was && el.scrollWidth > el.clientWidth + 1) {
          needed.current = el.scrollWidth
          return true
        }
        if (was && el.clientWidth >= needed.current) return false
        return was
      })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  })
  return { bar, compact }
}

/**
 * 一组单选：工具栏里是“名字 ▾”按钮加浮层，收起的筛选面板里是一行“名字 + 分段按钮”。
 * 选了第一项以外的算生效（按钮写选中的那项、换强调色）；always 时按钮一直写选中项（排序）。
 */
export function Options<V extends string>({
  name,
  value,
  choices,
  onChange,
  inline,
  always,
  act,
}: {
  name: string
  value: V
  choices: [V, string][]
  onChange(value: V): void
  inline?: boolean | undefined
  always?: boolean | undefined
  act?: string | undefined
}) {
  const { open, setOpen, root } = usePop()
  const current = choices.find(([key]) => key === value)
  const active = !always && value !== choices[0]?.[0]
  if (inline)
    return (
      <div className="iv2-filter-row">
        <span className="dim">{name}</span>
        <fieldset className="seg iv2-filter-seg" aria-label={name}>
          {choices.map(([key, text]) => (
            <button
              type="button"
              key={key}
              data-choice={key}
              aria-pressed={key === value}
              onClick={() => onChange(key)}
            >
              {text}
            </button>
          ))}
        </fieldset>
      </div>
    )
  return (
    <span className="iv2-pick" ref={root}>
      <button
        type="button"
        className="iv2-filter-btn"
        data-act={act}
        data-active={active || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={name}
        onClick={() => setOpen(!open)}
      >
        <span className="ell">{active || always ? current?.[1] : name}</span>
        <Caret />
      </button>
      {open ? (
        <div className="pick-pop down iv2-filter-pop">
          <div className="pick-list" role="listbox" aria-label={name}>
            {choices.map(([key, text]) => (
              <button
                type="button"
                role="option"
                key={key}
                data-choice={key}
                className="pick-opt"
                aria-selected={key === value}
                onClick={() => {
                  onChange(key)
                  setOpen(false)
                }}
              >
                <b>{text}</b>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </span>
  )
}

type StateChoice = ManagerIssueOpenState | 'any'
type NeedsChoice = NonNullable<ManagerIssueFilter['needs']> | 'all'
type SourceChoice = 'any' | 'external' | 'github' | 'feishu' | 'none'

const stateOf = (filter: ManagerIssueFilter): StateChoice =>
  filter.states?.length === 1 ? (filter.states[0] ?? 'any') : 'any'
/** “外部”是 GitHub 与飞书合起来的选项（核心发给设备时展开） */
const sourceOf = (filter: ManagerIssueFilter): SourceChoice =>
  filter.externalSources ? 'external' : (filter.sources?.[0] ?? 'any')

/** 改筛选的补丁：值为 undefined 的键是去掉这一项 */
type FilterPatch = { [K in keyof ManagerIssueFilter]?: ManagerIssueFilter[K] | undefined }

/** 去掉值为 undefined 的键（筛选按规范化后的形状记忆和比较） */
function patched(filter: ManagerIssueFilter, patch: FilterPatch) {
  const next: Record<string, unknown> = { ...filter, ...patch }
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]
  return next as ManagerIssueFilter
}

function Filters({
  filter,
  set,
  inline,
  counts,
}: {
  filter: ManagerIssueFilter
  set(patch: FilterPatch): void
  inline?: boolean | undefined
  counts: ManagerIssueListCounts | null
}) {
  const t = useT()
  // 设备有对话归纳扩展才有“外部”这一项
  const { chat } = useIssueV2()
  const n = (state: ManagerIssueOpenState) => (counts ? ` ${counts[state]}` : '')
  const related = (
    <IssuePicker
      value={filter.relatedTo ?? null}
      onChange={(id) => set({ relatedTo: id && id !== 'none' ? id : undefined })}
      label={t('iv2.filter.related')}
      allText={t('iv2.filter.related')}
      prefix={t('iv2.filter.related')}
      act="iv2-filter-related"
    />
  )
  // 待整理：单独一个开关按钮（与来源可以同时选）
  const untriaged = (
    <button
      type="button"
      className="iv2-filter-btn iv2-untriaged"
      data-act="iv2-untriaged"
      data-active={filter.untriaged || undefined}
      aria-pressed={!!filter.untriaged}
      title={t('iv2.filter.untriaged.tip')}
      onClick={() => set({ untriaged: filter.untriaged ? undefined : true })}
    >
      {t('iv2.untriaged')}
    </button>
  )
  return (
    <>
      <Options<StateChoice>
        name={t('iv2.filter.state')}
        value={stateOf(filter)}
        inline={inline}
        act="iv2-filter-state"
        choices={[
          ['any', t('iv2.filter.state.any')],
          ['waiting', `${t('iv2.state.waiting')}${n('waiting')}`],
          ['stuck', `${t('iv2.state.stuck')}${n('stuck')}`],
          ['active', `${t('iv2.state.active')}${n('active')}`],
        ]}
        onChange={(state) => set({ states: state === 'any' ? undefined : [state] })}
      />
      <Options<NeedsChoice>
        name={t('iv2.filter.needs')}
        value={filter.needs ?? 'all'}
        inline={inline}
        act="iv2-filter-needs"
        choices={[
          ['all', t('iv2.filter.needs.all')],
          ['any', t('iv2.filter.needs.any')],
          ['owned', t('iv2.filter.needs.owned')],
          ['relatedOnly', t('iv2.filter.needs.relatedOnly')],
        ]}
        onChange={(needs) => set({ needs: needs === 'all' ? undefined : needs })}
      />
      <Options<SourceChoice>
        name={t('iv2.filter.source')}
        value={sourceOf(filter)}
        inline={inline}
        act="iv2-filter-source"
        choices={[
          ['any', t('iv2.filter.source.any')],
          ...(chat ? [['external', t('iv2.source.external')] as [SourceChoice, string]] : []),
          ['github', t('iv2.source.github')],
          ['feishu', t('iv2.source.feishu')],
          ['none', t('iv2.source.none')],
        ]}
        onChange={(source) =>
          set(
            source === 'external'
              ? { externalSources: true, sources: undefined }
              : { externalSources: undefined, sources: source === 'any' ? undefined : [source] },
          )
        }
      />
      {inline ? (
        <>
          <div className="iv2-filter-row">
            <span className="dim">{t('iv2.filter.related')}</span>
            {related}
          </div>
          <div className="iv2-filter-row">
            <span className="dim">{t('iv2.untriaged')}</span>
            {untriaged}
          </div>
        </>
      ) : (
        <>
          {related}
          {untriaged}
        </>
      )}
    </>
  )
}

/** 已生效的筛选：一枚一枚的小标签，末尾“清除全部” */
function Chips({
  filter,
  set,
  clear,
}: {
  filter: ManagerIssueFilter
  set(patch: FilterPatch): void
  clear(): void
}) {
  const t = useT()
  const chips: { key: string; text: string; clear: FilterPatch }[] = []
  const state = stateOf(filter)
  if (state !== 'any')
    chips.push({
      key: 'state',
      text: `${t('iv2.filter.state')}${t('iv2.colon')}${t(`iv2.state.${state}`)}`,
      clear: { states: undefined },
    })
  if (filter.needs)
    chips.push({
      key: 'needs',
      text: t(`iv2.filter.needs.${filter.needs}`),
      clear: { needs: undefined },
    })
  const source = sourceOf(filter)
  if (source !== 'any')
    chips.push({
      key: 'source',
      text: `${t('iv2.filter.source')}${t('iv2.colon')}${t(source === 'none' ? 'iv2.source.none' : `iv2.source.${source}`)}`,
      clear: { sources: undefined, externalSources: undefined },
    })
  if (filter.untriaged)
    chips.push({ key: 'untriaged', text: t('iv2.untriaged'), clear: { untriaged: undefined } })
  if (filter.relatedTo)
    chips.push({
      key: 'related',
      text: pickText(t, filter.relatedTo, '', t('iv2.filter.related'), null).text,
      clear: { relatedTo: undefined },
    })
  if (!chips.length) return null
  return (
    <div className="iv2-chips" data-iv2-chips>
      {chips.map((chip) => (
        <span key={chip.key} className="iv2-chip-filter" data-filter={chip.key}>
          <span className="ell">{chip.text}</span>
          <button
            type="button"
            aria-label={t('iv2.chip.remove', { label: chip.text })}
            title={t('iv2.chip.remove', { label: chip.text })}
            onClick={() => set(chip.clear)}
          >
            ×
          </button>
        </span>
      ))}
      <span className="grow" />
      <button type="button" className="iv2-chips-clear" data-act="iv2-filter-clear" onClick={clear}>
        {t('iv2.filter.clear')}
      </button>
    </div>
  )
}

export function ListToolbar({
  filter,
  onFilter,
  counts,
  trailing,
}: {
  filter: ManagerIssueFilter
  onFilter(filter: ManagerIssueFilter): void
  counts: ManagerIssueListCounts | null
  trailing?: ReactNode
}) {
  const t = useT()
  const { bar, compact } = useCompactBar()
  const { open, setOpen, root } = usePop()
  // 搜索框先改本地字，停 SEARCH_DELAY 再换筛选；外面换了筛选（清除全部、换经理）时跟上
  const [text, setText] = useState(filter.text ?? '')
  const latest = useRef(filter)
  latest.current = filter
  useEffect(() => setText(filter.text ?? ''), [filter.text])
  useEffect(() => {
    if (text === (latest.current.text ?? '')) return
    const timer = setTimeout(
      () => onFilter(patched(latest.current, { text: text || undefined })),
      SEARCH_DELAY,
    )
    return () => clearTimeout(timer)
  }, [text, onFilter])
  const set = (patch: FilterPatch) => onFilter(patched(filter, patch))
  const { text: _text, ...rest } = filter
  const count = activeIssueFilterCount(rest)
  return (
    <div className="iv2-sticky" data-iv2-toolbar="issues">
      <div className="iv2-toolbar" ref={bar} data-compact={compact || undefined}>
        <input
          className="req-input iv2-search"
          type="search"
          data-act="iv2-search"
          placeholder={t('iv2.search')}
          aria-label={t('iv2.search')}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {compact ? (
          <span className="iv2-pick" ref={root}>
            <button
              type="button"
              className="iv2-filter-btn"
              data-act="iv2-filters"
              data-active={count || undefined}
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {t('iv2.filters')}
              {count ? <span className="iv2-filter-count">{count}</span> : null}
              <Caret />
            </button>
            {open ? (
              <div
                className="pick-pop down iv2-filters-pop"
                role="dialog"
                aria-label={t('iv2.filters')}
              >
                <Filters filter={filter} set={set} inline counts={counts} />
              </div>
            ) : null}
          </span>
        ) : (
          <Filters filter={filter} set={set} counts={counts} />
        )}
        {trailing}
      </div>
      <Chips
        filter={filter}
        set={set}
        clear={() => onFilter(filter.text ? { text: filter.text } : {})}
      />
    </div>
  )
}
