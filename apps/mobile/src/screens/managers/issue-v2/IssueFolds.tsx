// issue 详情底部折叠的几块：工作线（线卡）、报告（照旧的报告卡）、经理待办（只读）、外部、相关。默认收起，标题带数量。
import { type ReactNode, useState } from 'react'
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ManagerIssueContents } from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type { ManagerIssue } from '../../../../../../packages/protocol/src/manager-issues.mts'
import { useT } from '../../../ui/i18n'
import { Icon } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { IssueExternal } from '../external/IssueExternal'
import type { IssueLinks } from './IssueBlocks'
import { feishuLink } from './labels'
import { StateMark } from './parts'

function Fold({ title, children, testID }: { title: string; children: ReactNode; testID: string }) {
  const { c, font } = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.fold}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID={testID}
        onPress={() => setOpen(!open)}
        style={styles.foldHead}
      >
        <Text style={{ color: c.ink2, fontSize: font.size.meta, fontWeight: '600' }}>
          {open ? '▾' : '▸'} {title}
        </Text>
      </Pressable>
      {open ? children : null}
    </View>
  )
}

type Line = ManagerIssueContents['lines'][number]

/** 一条工作线：标题和状态，下面分支与领先提交数、最近回报；点开进线的会话 */
function LineCard({ line, onOpen }: { line: Line; onOpen(): void }) {
  const t = useT()
  const { c, font, radius } = useTheme()
  const tint = line.failed ? c.err : line.running ? c.wire.blue : c.ink3
  const branch = [line.branch, line.ahead ? t('mgr.x.line.ahead', { n: line.ahead }) : null]
    .concat(line.merged ? t('mgr.x.line.merged') : null)
    .filter(Boolean)
    .join(' · ')
  return (
    <Pressable
      accessibilityRole="link"
      testID={`iv2-line:${line.threadId}`}
      onPress={onOpen}
      style={({ pressed }) => [
        styles.line,
        {
          borderRadius: radius.m,
          borderColor: line.failed ? c.err : c.line1,
          backgroundColor: pressed ? c.sunken : c.raised,
        },
      ]}
    >
      <View style={styles.lineHead}>
        <Text
          numberOfLines={1}
          style={{ flex: 1, color: c.ink, fontSize: font.size.body - 1, fontWeight: '600' }}
        >
          {line.title}
        </Text>
        <Text style={{ color: tint, fontSize: 12 }}>
          {t(
            line.failed
              ? 'mgr.x.line.failed'
              : line.running
                ? 'mgr.x.line.running'
                : 'mgr.x.line.idle',
          )}
        </Text>
      </View>
      {branch ? (
        <Text style={{ color: c.ink3, fontFamily: font.mono, fontSize: 12 }}>{branch}</Text>
      ) : null}
      {line.reportPreview ? (
        <Text numberOfLines={3} style={{ color: c.ink2, fontSize: font.size.meta }}>
          {line.reportPreview}
        </Text>
      ) : null}
    </Pressable>
  )
}

export function IssueFolds({
  issue,
  contents,
  links,
  renderReports,
}: {
  issue: ManagerIssue
  contents: ManagerIssueContents
  links: IssueLinks
  /** 报告用控制台的报告卡（与“需要你”同一套）；不给时退回一行链接 */
  renderReports?(reports: ManagerIssueContents['reports']): ReactNode
}) {
  const t = useT()
  const { c, font } = useTheme()
  const counted = contents.todos.filter((todo) => todo.state !== 'dropped')
  const done = counted.filter((todo) => todo.state === 'done').length
  const external =
    (issue.externalRefs?.length ?? 0) +
    (issue.intakeMandates?.length ?? 0) +
    contents.feishuThreads.length +
    contents.noReply.length
  const meta = { color: c.ink3, fontSize: 12 }
  return (
    <View style={styles.folds}>
      {contents.lines.length ? (
        <Fold title={t('mgr.x.sec.lines', { n: contents.lines.length })} testID="iv2-fold:lines">
          {contents.lines.map((line) => (
            <LineCard
              key={line.threadId}
              line={line}
              onOpen={() => links.onOpenSession(line.threadId, line.title)}
            />
          ))}
        </Fold>
      ) : null}
      {contents.reports.length ? (
        <Fold
          title={t('mgr.x.sec.reports', { n: contents.reports.length })}
          testID="iv2-fold:reports"
        >
          {renderReports
            ? renderReports(contents.reports)
            : contents.reports.map((report) => (
                <Pressable
                  key={report.id}
                  accessibilityRole="link"
                  onPress={() => links.onOpenItem(report.id)}
                  style={styles.row}
                >
                  <Text style={[meta, { fontFamily: font.mono }]}>{report.id}</Text>
                  <Text numberOfLines={1} style={[styles.grow, { color: c.ink, fontSize: 14 }]}>
                    {report.title}
                  </Text>
                </Pressable>
              ))}
        </Fold>
      ) : null}
      {contents.todos.length ? (
        <Fold title={t('mgr.x.sec.todos', { done, total: counted.length })} testID="iv2-fold:todos">
          <Text style={meta}>{t('mgr.x.todo.tip')}</Text>
          {contents.todos.map((todo) => (
            <View key={todo.id} style={styles.todo}>
              <View
                style={[
                  styles.box,
                  {
                    borderColor: todo.state === 'done' ? c.ok : c.line3,
                    borderStyle: todo.state === 'dropped' ? 'dashed' : 'solid',
                    backgroundColor: todo.state === 'done' ? c.ok : 'transparent',
                  },
                ]}
              />
              <Text
                style={[
                  styles.grow,
                  {
                    color: todo.state === 'open' ? c.ink : c.ink3,
                    fontSize: font.size.meta,
                    textDecorationLine: todo.state === 'dropped' ? 'line-through' : 'none',
                  },
                ]}
              >
                {todo.title}
              </Text>
              <Text numberOfLines={1} style={{ color: c.ink3, fontSize: font.size.small }}>
                {lineOf(todo.owner) === null
                  ? t('mgr.x.todo.manager')
                  : (contents.lines.find((line) => line.threadId === lineOf(todo.owner))?.title ??
                    t('mgr.x.kind.line'))}
              </Text>
            </View>
          ))}
        </Fold>
      ) : null}
      {external ? (
        <Fold title={t('mgr.x.sec.external')} testID="iv2-fold:external">
          <IssueExternal issue={issue} />
          {contents.feishuThreads.map((thread) => {
            const url = feishuLink(thread.url)
            return (
              <Pressable
                key={thread.threadKey}
                accessibilityRole={url ? 'link' : undefined}
                disabled={!url}
                onPress={() => {
                  if (url) void Linking.openURL(url).catch(() => {})
                }}
                style={styles.feishu}
              >
                <Text style={meta}>{t('mgr.x.source.feishu')}</Text>
                <Text
                  numberOfLines={1}
                  style={{ flexShrink: 1, color: url ? c.accent : c.ink2, fontSize: 14 }}
                >
                  {thread.chatId}
                </Text>
                {url ? <Icon name="external" size={12} color={c.accent} /> : null}
              </Pressable>
            )
          })}
          {issue.missingResultReply ? (
            <Text style={{ color: c.wait, fontSize: font.size.meta }}>{t('mgr.x.reply.owed')}</Text>
          ) : null}
          {contents.noReply.map((one) => (
            <Text key={one.ref} style={meta}>
              {t('mgr.x.reply.noReply', { reason: one.reason })}
            </Text>
          ))}
        </Fold>
      ) : null}
      {contents.related.length || contents.mergedFrom.length ? (
        <Fold title={t('mgr.x.sec.related')} testID="iv2-fold:related">
          {contents.related.map((other) => (
            <Pressable
              key={other.id}
              accessibilityRole="button"
              accessibilityLabel={`${other.id} ${other.title} · ${t(`mgr.x.state.${other.state}`)}`}
              onPress={() => links.onOpenIssue(other.id)}
              style={styles.row}
            >
              <StateMark state={other.state} />
              <Text style={[meta, { fontFamily: font.mono }]}>{other.id}</Text>
              <Text numberOfLines={1} style={[styles.grow, { color: c.ink, fontSize: 14 }]}>
                {other.title}
              </Text>
            </Pressable>
          ))}
          {contents.mergedFrom.length ? (
            <Text style={meta}>
              {t('mgr.x.mergedFrom', {
                ids: contents.mergedFrom.join(t.lang === 'en' ? ', ' : '、'),
              })}
            </Text>
          ) : null}
        </Fold>
      ) : null}
    </View>
  )
}

const lineOf = (owner: ManagerIssueContents['todos'][number]['owner']) =>
  owner.kind === 'line' ? owner.threadId : null

const styles = StyleSheet.create({
  folds: { gap: 16 },
  fold: { gap: 8 },
  foldHead: { minHeight: 32, justifyContent: 'center' },
  line: { gap: 4, padding: 10, borderWidth: 1 },
  lineHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 },
  todo: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  feishu: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  grow: { flex: 1, minWidth: 0 },
  box: { width: 12, height: 12, borderWidth: 1.5, borderRadius: 2 },
})
