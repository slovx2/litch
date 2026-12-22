// issue 列表（71 号 8.2、12.3）：筛选栏 → 外部待分拣 → 等你 → 卡住 → 进行中 → 不属于任何 issue（默认收起）
// → 外部（外部来的、用户没参与过、也不在等你的，默认收起）→ 已结束（默认收起）；收起的组展开时才读。分组计数、各组分页都来自设备（核心的 issuesV2.list），每组先一页，组尾“再显示 30 条（共 N）”。
import { useEffect, useState } from 'react'
import type {
  ManagerIssueFilter,
  ManagerIssueGroupView,
  ManagerIssueHeadV2,
  ManagerIssueNumber,
  ManagerIssueUnassignedEntry,
} from '../../../../core/src/model-manager-issue-v2.mts'
import {
  managerIssueRowBadge,
  managerIssueRowNote,
  managerIssueRowTime,
  visibleOpenGroups,
} from '../../../../core/src/projection/manager-issue-v2-list.mts'
import { managerThreadMemberId } from '../../../../protocol/src/manager-issue-v2.mts'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import { ago } from '../../app/format.ts'
import { BoardError } from '../BoardError.tsx'
import { useIssueV2 } from './data.ts'
import { IssuePicker } from './IssuePicker.tsx'
import { ListToolbar } from './ListToolbar.tsx'
import { activeV2FilterCount, hasLegacyIssueFilters, sanitizeIssueListFilter } from './origin.ts'
import { HeadTags, StateDot } from './parts.tsx'
import { issueBadgeText, noteText } from './text.ts'

/** 一行 issue：两层，第一层颜色点、编号、标题、小标签、右侧标记和时间；第二层现状或灰色的“最近：…” */
export function IssueRow({
  head,
  now,
  fresh,
  onOpen,
}: {
  head: ManagerIssueHeadV2
  now: number
  fresh?: boolean | undefined
  onOpen(id: ManagerIssueNumber): void
}) {
  const t = useT()
  const badge = issueBadgeText(t, managerIssueRowBadge(head, now))
  const note = managerIssueRowNote(head)
  const second = note ? noteText(t, note) : null
  return (
    <button
      type="button"
      className="iv2-row"
      data-iv2-issue={head.id}
      data-state={head.state}
      data-fresh={fresh || undefined}
      data-unread={head.unread || undefined}
      onClick={() => onOpen(head.id)}
    >
      <span className="iv2-row-top">
        <StateDot state={head.state} outcome={head.outcome} />
        <span className="mono dim iv2-row-id">{head.id}</span>
        <b className="iv2-row-title ell">{head.title}</b>
        <HeadTags head={head} />
        <span className="grow" />
        {head.state === 'ended' ? null : (
          <span className="iv2-row-badge" data-state={head.state} title={badge.tip ?? badge.text}>
            {badge.text}
          </span>
        )}
        <time className="dim iv2-row-time">{ago(managerIssueRowTime(head), now, t)}</time>
      </span>
      {second ? (
        <span className="iv2-row-note ell" data-latest={second.latest || undefined}>
          {second.text}
        </span>
      ) : null}
    </button>
  )
}

/** 组尾（同原型）：“已显示 n / 共几条”，还有就“加载更多”；always 时读完了也留着计数（已结束） */
function More({
  group,
  busy,
  always,
  onMore,
}: {
  group: ManagerIssueGroupView | { entries: unknown[]; total: number; nextCursor: string | null }
  busy: boolean
  always?: boolean | undefined
  onMore(): void
}) {
  const t = useT()
  if (!group.nextCursor && !(always && group.entries.length)) return null
  return (
    <footer className="mg-issue-foot">
      <span>{t('issue.loaded', { n: group.entries.length, total: group.total })}</span>
      {group.nextCursor ? (
        <button type="button" className="btn ghost" data-iv2-more disabled={busy} onClick={onMore}>
          {busy ? t('manager.loading') : t('issue.loadMore')}
        </button>
      ) : null}
    </footer>
  )
}

/** 不属于任何 issue 里的一项：编号或名字、类型、是否等你，右侧改归属 */
function Unassigned({
  entry,
  onItem,
}: {
  entry: ManagerIssueUnassignedEntry
  onItem(id: string): void
}) {
  const t = useT()
  const { commands, disabled, reason } = useIssueV2()
  const [error, setError] = useState('')
  const move = (object: Parameters<typeof commands.move>[0], to: ManagerIssueNumber | 'none') =>
    void commands.move(object, to).then(
      () => setError(''),
      (cause) => setError(reasonOf(cause, t)),
    )
  const picker = (object: Parameters<typeof commands.move>[0], line: boolean) => (
    <IssuePicker
      value={null}
      onChange={(to) => to && move(object, to)}
      label={t('iv2.move')}
      allText={t('iv2.move')}
      none={line && entry.origin === 'migrated'}
      disabled={disabled}
      title={reason}
      act="iv2-move"
    />
  )
  let main: React.ReactNode
  let action: React.ReactNode = null
  if (entry.kind === 'object') {
    main = (
      <button
        type="button"
        className="iv2-none-main"
        data-iv2-none={entry.head.id}
        onClick={() => onItem(entry.head.id)}
      >
        <span className="mono dim iv2-row-id">{entry.head.id}</span>
        <b className="ell">{entry.head.title}</b>
        <span className="iv2-tag">{t(`iv2.none.origin.${entry.origin}`)}</span>
        {entry.head.pending && entry.head.kind !== 'report' ? (
          <span className="iv2-row-badge" data-state="waiting">
            {t('iv2.state.waiting')}
          </span>
        ) : null}
      </button>
    )
    action = picker(entry.head.id as Parameters<typeof commands.move>[0], false)
  } else if (entry.kind === 'todo') {
    main = (
      <span className="iv2-none-main">
        <span className="mono dim iv2-row-id">{entry.todo.id}</span>
        <b className="ell">{entry.todo.title}</b>
        <span className="iv2-tag">{t('iv2.none.todo')}</span>
      </span>
    )
    action = picker(entry.todo.id, false)
  } else if (entry.kind === 'line') {
    main = (
      <span className="iv2-none-main" data-iv2-none-line={entry.line.threadId}>
        <b className="ell">{entry.line.title}</b>
        <span className="iv2-tag">{t(`iv2.none.line.${entry.origin}`)}</span>
        <span className="dim">{t(`manager.${entry.line.status}`)}</span>
      </span>
    )
    action = picker(managerThreadMemberId(entry.line.threadId), true)
  } else {
    main = (
      <span className="iv2-none-main">
        <b className="ell">{t('iv2.line.request', { title: entry.title })}</b>
        <span className="iv2-row-badge" data-state="waiting">
          {t(`iv2.line.request.${entry.request}`)}
        </span>
      </span>
    )
  }
  return (
    <div className="iv2-none-row">
      {main}
      {action}
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function IssueList({
  fresh,
  triage,
  onOpen,
  onItem,
}: {
  /** 刚记下的那条：行上闪一下 */
  fresh: ManagerIssueNumber | null
  /** 外部待分拣（GitHub 收件箱里还没分到 issue 的），点开去 GitHub 页签 */
  triage: { count: number; open(): void } | null
  onOpen(id: ManagerIssueNumber): void
  /** 打开一个条目（不属于任何 issue 里的 D/R/P/S） */
  onItem(id: string): void
}) {
  const t = useT()
  const { view, commands } = useIssueV2()
  const [noneOpen, setNoneOpen] = useState(false)
  const [endedOpen, setEndedOpen] = useState(false)
  const [externalOpen, setExternalOpen] = useState(false)
  /** 最近一次读列表没成的原因（通道错误），出错条按它说 */
  const [error, setError] = useState<unknown>(null)
  const run = (request: Promise<unknown>) =>
    void request.then(
      () => setError(null),
      (cause) => setError(cause),
    )
  // 打开列表：用按设备 + 经理记住的筛选读（缓存先显示，后台重读）
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在进入列表时读一次
  useEffect(() => run(commands.query()), [commands])
  const list = view?.list
  const filter = list?.filter ?? {}
  const loading = view?.loading ?? []
  const setFilter = (next: ManagerIssueFilter) => run(commands.query(sanitizeIssueListFilter(next)))
  const more = (group: Parameters<typeof commands.more>[0]) => run(commands.more(group))
  const legacy = hasLegacyIssueFilters(list?.filter)
  // 若旧记忆残留已下线的需要你/相关/待整理/旧来源筛选，进入列表时主动清除，防止暗中过滤
  useEffect(() => {
    if (!legacy || !list?.filter) return
    void commands.query(sanitizeIssueListFilter(list.filter)).catch(() => {})
  }, [legacy, list?.filter, commands])
  const now = list?.now ?? Date.now()
  const groups = visibleOpenGroups(filter)
  const shown = groups.filter((group) => (list?.groups[group].entries.length ?? 0) > 0)
  const filtered = activeV2FilterCount(filter, { includeSearch: true }) > 0
  const listLoading = loading.includes('list') && !shown.length
  const noneTotal = list?.counts?.none ?? list?.none.total ?? 0
  const endedTotal = list?.counts?.ended ?? list?.groups.ended.total ?? 0
  // 外部组：设备有对话扩展、且没在搜索或按来源、相关筛选时才有（核心给 null 就不出现）
  const externalTotal = list?.counts?.external ?? list?.external?.total ?? 0
  return (
    <div className="iv2-list" data-iv2-list>
      <ListToolbar filter={filter} onFilter={setFilter} counts={list?.counts ?? null} />
      {error || view?.error ? (
        <BoardError
          error={error || view?.error}
          onRetry={() => run(commands.query(undefined, true))}
        />
      ) : null}
      {triage?.count ? (
        <button type="button" className="iv2-fold-head" data-act="iv2-triage" onClick={triage.open}>
          <span aria-hidden="true">▸</span> {t('iv2.triage')}
          <span className="iv2-group-count">{triage.count}</span>
        </button>
      ) : null}
      {shown.map((group) => {
        const page = list?.groups[group]
        if (!page) return null
        return (
          <section className="iv2-group-sec" key={group} data-iv2-state-group={group}>
            <h3 className="iv2-group-title" data-state={group}>
              {t(`iv2.state.${group}`)} <span className="iv2-group-count">{page.total}</span>
            </h3>
            {page.entries.map((head) => (
              <IssueRow
                key={head.id}
                head={head}
                now={now}
                fresh={fresh === head.id}
                onOpen={onOpen}
              />
            ))}
            <More
              group={page}
              busy={loading.includes(`group:${group}`)}
              onMore={() => more(group)}
            />
          </section>
        )
      })}
      {listLoading ? <p className="dim">{t('manager.loading')}</p> : null}
      {!shown.length && !listLoading && list?.counts ? (
        <div className="iv2-empty" data-iv2-empty>
          <p className="dim">{t(filtered ? 'iv2.empty.filtered' : 'iv2.empty')}</p>
          {filtered ? (
            <button
              type="button"
              className="btn ghost"
              onClick={() => setFilter(filter.text ? { text: filter.text } : {})}
            >
              {t('iv2.filter.clear')}
            </button>
          ) : null}
        </div>
      ) : null}
      {noneTotal ? (
        <section className="iv2-group-sec" data-iv2-state-group="none">
          <div className="iv2-fold-head" data-state="none">
            <button
              type="button"
              className="iv2-fold-btn"
              data-act="iv2-none"
              aria-expanded={noneOpen}
              onClick={() => {
                if (!noneOpen && !list?.none.loaded) more('none')
                setNoneOpen(!noneOpen)
              }}
            >
              <span aria-hidden="true">{noneOpen ? '▾' : '▸'}</span> {t('iv2.none.group')}
              <span className="iv2-group-count">{noneTotal}</span>
            </button>
            <span
              className="iv2-help"
              role="img"
              title={t('iv2.none.tip')}
              aria-label={t('iv2.none.tip')}
            >
              ?
            </span>
            <span className="grow" />
            {list?.none.needs ? (
              <span className="iv2-row-badge" data-state="waiting">
                {t('iv2.need.short', { n: list.none.needs })}
              </span>
            ) : null}
          </div>
          {noneOpen ? (
            <>
              {list?.none.entries.map((entry) => (
                <Unassigned
                  key={
                    entry.kind === 'object'
                      ? entry.head.id
                      : entry.kind === 'todo'
                        ? entry.todo.id
                        : entry.kind === 'line'
                          ? `line:${entry.line.threadId}`
                          : `request:${entry.threadId}`
                  }
                  entry={entry}
                  onItem={onItem}
                />
              ))}
              {loading.includes('group:none') && !list?.none.entries.length ? (
                <p className="dim">{t('manager.loading')}</p>
              ) : null}
              {list ? (
                <More
                  group={list.none}
                  busy={loading.includes('group:none')}
                  onMore={() => more('none')}
                />
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
      {list?.external && externalTotal ? (
        <section className="iv2-group-sec" data-iv2-state-group="external">
          <div className="iv2-fold-head" data-state="external">
            <button
              type="button"
              className="iv2-fold-btn"
              data-act="iv2-external"
              aria-expanded={externalOpen}
              onClick={() => {
                if (!externalOpen && !list.external?.loaded) more('external')
                setExternalOpen(!externalOpen)
              }}
            >
              <span aria-hidden="true">{externalOpen ? '▾' : '▸'}</span> {t('iv2.external.group')}
              <span className="iv2-group-count">{externalTotal}</span>
            </button>
            <span
              className="iv2-help"
              role="img"
              title={t('iv2.external.tip')}
              aria-label={t('iv2.external.tip')}
            >
              ?
            </span>
          </div>
          {externalOpen ? (
            <>
              {list.external.entries.map((head) => (
                <IssueRow key={head.id} head={head} now={now} onOpen={onOpen} />
              ))}
              {loading.includes('group:external') && !list.external.entries.length ? (
                <p className="dim">{t('manager.loading')}</p>
              ) : null}
              <More
                group={list.external}
                busy={loading.includes('group:external')}
                onMore={() => more('external')}
              />
            </>
          ) : null}
        </section>
      ) : null}
      {endedTotal ? (
        <section className="iv2-group-sec" data-iv2-state-group="ended">
          <div className="iv2-fold-head" data-state="ended">
            <button
              type="button"
              className="iv2-fold-btn"
              data-act="iv2-ended"
              aria-expanded={endedOpen}
              onClick={() => {
                if (!endedOpen && !list?.groups.ended.loaded) more('ended')
                setEndedOpen(!endedOpen)
              }}
            >
              <span aria-hidden="true">{endedOpen ? '▾' : '▸'}</span> {t('iv2.state.ended')}
              <span className="iv2-group-count">{endedTotal}</span>
            </button>
          </div>
          {endedOpen && list ? (
            <>
              {list.groups.ended.entries.map((head) => (
                <IssueRow key={head.id} head={head} now={now} onOpen={onOpen} />
              ))}
              {loading.includes('group:ended') && !list.groups.ended.entries.length ? (
                <p className="dim">{t('manager.loading')}</p>
              ) : null}
              <More
                group={list.groups.ended}
                busy={loading.includes('group:ended')}
                always
                onMore={() => more('ended')}
              />
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
