// issue 第二版时间线与讨论区的讨论正文解析与合并逻辑（纯函数，单测直接测）。
// issue_events 里的 comment/question/answer 只存至多 160 字符的 preview，完整正文在 issue.discussion 里。
import type { ManagerIssueEvent } from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import {
  foldManagerIssueTimeline,
  type ManagerIssueTimelineRow,
} from '../../../../../../packages/core/src/projection/manager-issue-v2-rows.mts'
import type { ManagerIssue } from '../../../../../../packages/protocol/src/manager-issues.mts'

export type TalkEvent = Extract<ManagerIssueEvent, { kind: 'comment' | 'question' | 'answer' }>

export interface IssueTalkEntry {
  kind: 'talk'
  id: string
  role: 'comment' | 'question' | 'answer'
  at: number
  actor: ManagerIssueEvent['actor']
  text: string
  via?: ManagerIssueEvent['via']
  /** 来自原始时间线事件时保留 seq，供同时间戳排序稳定和 testID 对齐 */
  seq?: number
}

export type IssueTalkRow = IssueTalkEntry | ManagerIssueTimelineRow

/** 从 issue.discussion 中取出评论或问答的完整正文；查不到（如并入源 issue 的历史评论）时回退 preview。 */
export function resolveTimelineTalkText(
  event: TalkEvent,
  discussion: ManagerIssue['discussion'] | undefined,
): string {
  if (!discussion) return event.body.preview
  if (event.kind === 'comment') {
    const found = discussion.comments.find((comment) => comment.id === event.body.commentId)
    return found ? found.body : event.body.preview
  }
  const found = discussion.questions.find((question) => question.id === event.body.questionId)
  if (!found) return event.body.preview
  if (event.kind === 'question') return found.question
  return found.answer?.trim() ? found.answer : event.body.preview
}

type TalkItem =
  | { kind: 'talk'; at: number; seq: number; extra: number; entry: IssueTalkEntry }
  | { kind: 'event'; at: number; seq: number; extra: number; event: ManagerIssueEvent }

const TALK_EVENT_KINDS = new Set<ManagerIssueEvent['kind']>([
  'comment',
  'question',
  'answer',
  'item_discussed',
  'user_words',
])

/** 详情首读的时间线里挑出讨论类事件，在单独的 talk 分页返回前先用于展示。 */
export function filterTalkEvents(events: readonly ManagerIssueEvent[]): ManagerIssueEvent[] {
  return events.filter((event) => TALK_EVENT_KINDS.has(event.kind))
}

/**
 * issue 详情里可折叠“正文”一节要显示的内容（与桌面 IssueDetail 一致）：
 * 正文非空或快速记录原话与标题不同时才出现；原话和标题或正文去空白后相同时不重复显示。
 */
export function issueBodySection(
  issue: Pick<ManagerIssue, 'title' | 'body' | 'capture'>,
): { body: string | null; raw: string | null } | null {
  const trimmedBody = issue.body.trim()
  const raw = issue.capture?.raw.trim() ?? ''
  const showRaw = Boolean(raw && raw !== issue.title.trim() && raw !== trimmedBody)
  if (!trimmedBody && !showRaw) return null
  return {
    body: trimmedBody ? issue.body : null,
    raw: showRaw ? raw : null,
  }
}

/**
 * 组装 [讨论] 页签的展示行（新在前）：
 * - 以 issue.discussion 的全部完整评论与问答为准，避免 160 字 preview 截断或超出时间线单页条数；
 * - 合并 talk 时间线里的 item_discussed、user_words 及不在本 issue.discussion 中的历史事件（如合并来源）；
 * - 同一评论/问答按编号去重，连续的 item_discussed 沿用核心规则折叠。
 */
export function buildIssueTalkRows(
  discussion: ManagerIssue['discussion'] | undefined,
  talkEvents: readonly ManagerIssueEvent[],
): IssueTalkRow[] {
  const commentsById = new Map((discussion?.comments ?? []).map((comment) => [comment.id, comment]))
  const questionsById = new Map(
    (discussion?.questions ?? []).map((question) => [question.id, question]),
  )
  const matchedComments = new Set<string>()
  const matchedQuestions = new Set<string>()
  const matchedAnswers = new Set<string>()
  const items: TalkItem[] = []

  for (const event of talkEvents) {
    if (event.kind === 'comment') {
      const full = commentsById.get(event.body.commentId)
      if (full) matchedComments.add(full.id)
      items.push({
        kind: 'talk',
        at: full?.createdAt ?? event.at,
        seq: event.seq,
        extra: -1,
        entry: {
          kind: 'talk',
          id: `comment:${event.body.commentId}`,
          role: 'comment',
          at: full?.createdAt ?? event.at,
          actor: full ? full.author : event.actor,
          text: full ? full.body : event.body.preview,
          ...(event.via ? { via: event.via } : {}),
          seq: event.seq,
        },
      })
      continue
    }
    if (event.kind === 'question') {
      const full = questionsById.get(event.body.questionId)
      if (full) matchedQuestions.add(full.id)
      items.push({
        kind: 'talk',
        at: full?.at ?? event.at,
        seq: event.seq,
        extra: -1,
        entry: {
          kind: 'talk',
          id: `question:${event.body.questionId}`,
          role: 'question',
          at: full?.at ?? event.at,
          actor: event.actor,
          text: full ? full.question : event.body.preview,
          ...(event.via ? { via: event.via } : {}),
          seq: event.seq,
        },
      })
      continue
    }
    if (event.kind === 'answer') {
      const full = questionsById.get(event.body.questionId)
      if (full?.answer?.trim()) matchedAnswers.add(full.id)
      const at = full?.answeredAt ?? full?.at ?? event.at
      items.push({
        kind: 'talk',
        at,
        seq: event.seq,
        extra: -1,
        entry: {
          kind: 'talk',
          id: `answer:${event.body.questionId}`,
          role: 'answer',
          at,
          actor: event.actor,
          text: full?.answer?.trim() ? full.answer : event.body.preview,
          ...(event.via ? { via: event.via } : {}),
          seq: event.seq,
        },
      })
      continue
    }
    if (event.kind === 'item_discussed' || event.kind === 'user_words') {
      items.push({ kind: 'event', at: event.at, seq: event.seq, extra: -1, event })
    }
  }

  let extra = 0
  for (const comment of discussion?.comments ?? []) {
    if (matchedComments.has(comment.id)) continue
    items.push({
      kind: 'talk',
      at: comment.createdAt,
      seq: -1,
      extra: extra++,
      entry: {
        kind: 'talk',
        id: `comment:${comment.id}`,
        role: 'comment',
        at: comment.createdAt,
        actor: comment.author,
        text: comment.body,
      },
    })
  }
  for (const question of discussion?.questions ?? []) {
    if (question.question.trim() && !matchedQuestions.has(question.id)) {
      items.push({
        kind: 'talk',
        at: question.at,
        seq: -1,
        extra: extra++,
        entry: {
          kind: 'talk',
          id: `question:${question.id}`,
          role: 'question',
          at: question.at,
          actor: { kind: 'user' },
          text: question.question,
        },
      })
    }
    if (question.answer?.trim() && !matchedAnswers.has(question.id)) {
      const at = question.answeredAt ?? question.at
      items.push({
        kind: 'talk',
        at,
        seq: -1,
        extra: extra++,
        entry: {
          kind: 'talk',
          id: `answer:${question.id}`,
          role: 'answer',
          at,
          actor: { kind: question.mode === 'temporary' ? 'question' : 'manager' },
          text: question.answer,
        },
      })
    }
  }

  items.sort((a, b) => b.at - a.at || b.seq - a.seq || b.extra - a.extra)

  // 连续的普通事件段（主要是 item_discussed）交给核心折叠，保持与时间线一致的折叠规则。
  const rows: IssueTalkRow[] = []
  let buffer: ManagerIssueEvent[] = []
  const flush = () => {
    if (!buffer.length) return
    rows.push(...foldManagerIssueTimeline(buffer))
    buffer = []
  }
  for (const item of items) {
    if (item.kind === 'event') {
      buffer.push(item.event)
    } else {
      flush()
      rows.push(item.entry)
    }
  }
  flush()
  return rows
}
