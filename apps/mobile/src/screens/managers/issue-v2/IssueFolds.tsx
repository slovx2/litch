// issue 详情底部折叠的几块：工作线、报告、经理待办（只读）、外部、相关。默认收起，标题带数量。
import { type ReactNode, useState } from 'react'
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ManagerIssueContents } from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type { ManagerIssue } from '../../../../../../packages/protocol/src/manager-issues.mts'
import { useT } from '../../../ui/i18n'
import { Icon } from '../../../ui/kit/Icon'
import { useTheme } from '../../../ui/theme'
import { IssueExternal } from '../external/IssueExternal'
import type { IssueLinks } from './IssueBlocks'
import { feishuLink, stateTint } from './labels'
import { StateMark } from './parts'

function Fold({ title, children, testID }: { title: string; children: ReactNode; testID: string }) {
  const { c, font, hit } = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.fold}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID={testID}
        onPress={() => setOpen(!open)}
        style={[styles.foldHead, { minHeight: hit - 8, borderTopColor: c.line1 }]}
      >
        <Text style={{ color: c.ink2, fontSize: font.size.meta + 1, fontWeight: '600' }}>
          {open ? '▾' : '▸'} {title}
        </Text>
      </Pressable>
      {open ? <View style={styles.foldBody}>{children}</View> : null}
    </View>
  )
}

export function IssueFolds({
  issue,
  contents,
  links,
}: {
  issue: ManagerIssue
  contents: ManagerIssueContents
  links: IssueLinks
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
  const meta = { color: c.ink3, fontSize: font.size.meta }
  const row = (key: string, onPress: (() => void) | null, children: ReactNode) => (
    <Pressable
      key={key}
      accessibilityRole={onPress ? 'link' : undefined}
      disabled={!onPress}
      onPress={onPress ?? undefined}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: c.press } : null]}
    >
      {children}
    </Pressable>
  )
  return (
    <View>
      {contents.lines.length ? (
        <Fold title={t('mgr.x.sec.lines', { n: contents.lines.length })} testID="iv2-fold:lines">
          {contents.lines.map((line) =>
            row(line.threadId, () => links.onOpenSession(line.threadId, line.title), [
              <View
                key="dot"
                style={[
                  styles.dot,
                  {
                    backgroundColor: line.failed ? c.err : line.running ? c.wire.blue : c.line2,
                  },
                ]}
              />,
              <View key="text" style={styles.grow}>
                <Text numberOfLines={1} style={{ color: c.ink, fontSize: font.size.body - 1 }}>
                  {line.title}
                </Text>
                <Text numberOfLines={1} style={meta}>
                  {[
                    t(
                      line.failed
                        ? 'mgr.x.line.failed'
                        : line.running
                          ? 'mgr.x.line.running'
                          : 'mgr.x.line.idle',
                    ),
                    line.branch,
                    line.ahead ? t('mgr.x.line.ahead', { n: line.ahead }) : null,
                    line.merged ? t('mgr.x.line.merged') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>,
              <Text key="go" style={{ color: c.accent }}>
                ↗
              </Text>,
            ]),
          )}
        </Fold>
      ) : null}
      {contents.reports.length ? (
        <Fold
          title={t('mgr.x.sec.reports', { n: contents.reports.length })}
          testID="iv2-fold:reports"
        >
          {contents.reports.map((report) =>
            row(report.id, () => links.onOpenItem(report.id), [
              <Text key="id" style={[meta, { fontFamily: font.mono }]}>
                {report.id}
              </Text>,
              <Text
                key="title"
                numberOfLines={1}
                style={[styles.grow, { color: c.ink, fontSize: font.size.body - 1 }]}
              >
                {report.title}
              </Text>,
              <Text key="go" style={{ color: c.accent }}>
                ↗
              </Text>,
            ]),
          )}
        </Fold>
      ) : null}
      {contents.todos.length ? (
        <Fold title={t('mgr.x.sec.todos', { done, total: counted.length })} testID="iv2-fold:todos">
          {contents.todos.map((todo) =>
            row(todo.id, null, [
              <View
                key="box"
                style={[
                  styles.box,
                  {
                    borderColor: todo.state === 'done' ? c.ok : c.line3,
                    borderStyle: todo.state === 'dropped' ? 'dashed' : 'solid',
                    backgroundColor: todo.state === 'done' ? c.ok : 'transparent',
                  },
                ]}
              />,
              <Text
                key="title"
                style={[
                  styles.grow,
                  {
                    color: todo.state === 'open' ? c.ink : c.ink3,
                    fontSize: font.size.body - 1,
                    textDecorationLine: todo.state === 'dropped' ? 'line-through' : 'none',
                  },
                ]}
              >
                {todo.title}
              </Text>,
              <Text key="owner" numberOfLines={1} style={meta}>
                {lineOf(todo.owner) === null
                  ? t('mgr.x.todo.manager')
                  : (contents.lines.find((line) => line.threadId === lineOf(todo.owner))?.title ??
                    t('mgr.x.kind.line'))}
              </Text>,
            ]),
          )}
        </Fold>
      ) : null}
      {external ? (
        <Fold title={t('mgr.x.sec.external')} testID="iv2-fold:external">
          <IssueExternal issue={issue} />
          {contents.feishuThreads.map((thread) => {
            const url = feishuLink(thread.url)
            return row(
              thread.threadKey,
              url ? () => void Linking.openURL(url).catch(() => {}) : null,
              [
                <Text key="source" style={{ color: c.ink3, fontSize: font.size.meta }}>
                  {t('mgr.x.source.feishu')}
                </Text>,
                <Text
                  key="chat"
                  numberOfLines={1}
                  style={{
                    flexShrink: 1,
                    color: url ? c.accent : c.ink2,
                    fontSize: font.size.meta + 1,
                  }}
                >
                  {thread.chatId}
                </Text>,
                url ? <Icon key="open" name="external" size={12} color={c.accent} /> : null,
              ],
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
          {contents.related.map((other) =>
            row(other.id, () => links.onOpenIssue(other.id), [
              <StateMark key="mark" state={other.state} />,
              <Text key="id" style={[meta, { fontFamily: font.mono }]}>
                {other.id}
              </Text>,
              <Text
                key="title"
                numberOfLines={1}
                style={[styles.grow, { color: c.ink, fontSize: font.size.body - 1 }]}
              >
                {other.title}
              </Text>,
              <Text
                key="state"
                style={{ color: stateTint(other.state, c), fontSize: font.size.meta }}
              >
                {t(`mgr.x.state.${other.state}`)}
              </Text>,
            ]),
          )}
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
  fold: { gap: 4 },
  foldHead: { justifyContent: 'center', borderTopWidth: StyleSheet.hairlineWidth },
  foldBody: { gap: 2, paddingBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  grow: { flex: 1, minWidth: 0 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  box: { width: 12, height: 12, borderWidth: 1.5, borderRadius: 2 },
})
