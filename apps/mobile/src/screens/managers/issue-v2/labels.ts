// issue 第二版在手机上的显示文字：列表行右侧的标记、状态原因、时间线每一行。纯函数，单测直接测。
// 数据形状与判断（哪条显示现状、哪种标记）来自核心的 manager-issue-v2-list / -rows，这里只把它们写成字。
import type {
  ManagerIssueEvent,
  ManagerIssueHeadV2,
  ManagerIssueState,
  ManagerIssueStateWhy,
} from '../../../../../../packages/core/src/model-manager-issue-v2.mts'
import type {
  ManagerIssueRowBadge,
  ManagerIssueRowNote,
} from '../../../../../../packages/core/src/projection/manager-issue-v2-list.mts'
import {
  type ManagerIssueTimelineRow,
  managerIssueExternalPhrase,
} from '../../../../../../packages/core/src/projection/manager-issue-v2-rows.mts'
import { ago } from '../../../../../../packages/ui/src/app/format.ts'
import type { Key, Translator } from '../../../ui/i18n'
import type { Palette } from '../../../ui/palettes'
import { isManagerIssueOrigin, type ManagerIssueOrigin } from './origin'

/** 单一来源显示名（五类固定文案） */
export const originText = (origin: ManagerIssueOrigin, t: Translator): string =>
  t(`mgr.x.origin.${origin}`)

/** 四态的颜色一律取皮肤：等你用等待色，进行中蓝、卡住黄取线色里的蓝和黄，已结束灰 */
export function stateTint(state: ManagerIssueState, c: Palette): string {
  if (state === 'waiting') return c.wait
  if (state === 'active') return c.wire.blue
  if (state === 'stuck') return c.wire.yellow
  return c.ink3
}

/** 卡住、进行中的原因文字；等外部且复查时间已过时写“已过复查时间” */
export function whyText(why: ManagerIssueStateWhy, t: Translator, overdue = false): string {
  if (overdue) return t('mgr.x.why.overdue')
  if (why === 'done' || why === 'dropped' || why === 'merged') return t(`mgr.x.outcome.${why}`, {})
  return t(`mgr.x.why.${why}`)
}

export interface BadgeText {
  text: string
  /** wait：等你色；tint：状态色；muted：次要墨色 */
  tone: 'wait' | 'tint' | 'muted'
}

/** 列表行第一层右侧：需要你 N 项（相关）、N 条线在跑、卡住原因、结束结果 */
export function badgeText(badge: ManagerIssueRowBadge, t: Translator): BadgeText {
  switch (badge.kind) {
    case 'needs':
      return {
        text: t(badge.related > 0 ? 'mgr.x.needsRelated' : 'mgr.x.needs', { n: badge.count }),
        tone: 'wait',
      }
    case 'lines':
      return { text: t('mgr.x.lines', { n: badge.running }), tone: 'tint' }
    case 'why':
      return { text: whyText(badge.why, t, badge.overdue), tone: 'tint' }
    case 'ended':
      return {
        text:
          badge.outcome === 'merged'
            ? t('mgr.x.outcome.merged', { id: badge.mergedInto ?? '' })
            : t(`mgr.x.outcome.${badge.outcome}`),
        tone: 'muted',
      }
  }
}

/** 列表行第二层：现状原文，或灰色的“最近：…” */
export function noteText(note: ManagerIssueRowNote, t: Translator): string {
  if (note.kind === 'summary') return note.text
  const line = eventLine(note.event, t)
  return t('mgr.x.latest', { text: line.who ? `${line.who} ${line.text}` : line.text })
}

/** 时间线里“谁”：你、经理、线「…」、GitHub @login */
export function actorText(actor: ManagerIssueEvent['actor'], t: Translator): string {
  switch (actor.kind) {
    case 'user':
    case 'manager':
    case 'device':
    case 'question':
      return t(`mgr.x.who.${actor.kind}`)
    case 'line':
      return t('mgr.x.who.line', { title: actor.title })
    case 'external':
      return `${t(`mgr.x.source.${actor.provider}`)}${actor.login ? ` @${actor.login}` : ''}`
  }
}

const place = (value: string | null, t: Translator) =>
  value === null || value === 'none' ? t('mgr.x.pick.noneLine') : value

/** 时间线的一行：谁、做了什么；附注（属于相关 X-k、来自并入的 X-m）单独给 */
export function eventLine(
  event: ManagerIssueEvent,
  t: Translator,
): { who: string; text: string; note: string | null } {
  const who = actorText(event.actor, t)
  const note =
    event.via && 'related' in event.via
      ? t('mgr.x.ev.fromRelated', { id: event.via.related })
      : event.via && 'mergedFrom' in event.via
        ? t('mgr.x.ev.fromMerged', { id: event.via.mergedFrom })
        : null
  const text = eventText(event, t)
  return { who, text, note }
}

function eventText(event: ManagerIssueEvent, t: Translator): string {
  switch (event.kind) {
    case 'created':
      if (event.actor.kind === 'manager' && event.body.origin === 'user')
        return t('mgr.x.ev.createdProxy')
      return t(event.body.via === 'capture' ? 'mgr.x.ev.captured' : 'mgr.x.ev.created')
    case 'edited':
      if (
        event.body.fields.length === 1 &&
        event.body.fields[0] === 'origin' &&
        isManagerIssueOrigin(event.body.origin?.from) &&
        isManagerIssueOrigin(event.body.origin?.to)
      ) {
        return t('mgr.x.ev.originChanged', {
          from: originText(event.body.origin.from, t),
          to: originText(event.body.origin.to, t),
        })
      }
      return t('mgr.x.ev.edited', {
        fields: event.body.fields
          .map((field) => t(`mgr.x.ev.field.${field}` as Key))
          .join(t.lang === 'en' ? ', ' : '、'),
      })
    case 'summary':
      return t('mgr.x.ev.summary', { text: event.body.text })
    case 'comment':
      return t('mgr.x.ev.comment', { text: event.body.preview })
    case 'question':
      return t('mgr.x.ev.question', { text: event.body.preview })
    case 'answer':
      return t('mgr.x.ev.answer', { text: event.body.preview })
    case 'item_created':
      return t('mgr.x.ev.itemCreated', {
        kind: t(`issue.kind.${event.body.kind}`),
        id: event.body.id,
        title: event.body.title,
      })
    case 'item_resolved':
      return t('mgr.x.ev.itemResolved', {
        id: event.body.id,
        result: t(`mgr.x.result.${event.body.result}`),
      })
    case 'item_discussed':
      return t(`mgr.x.ev.discussed.${event.body.role}`, { id: event.body.id })
    case 'user_words':
      return t('mgr.x.ev.words', { text: event.body.text })
    case 'todo_added':
      return t('mgr.x.ev.todoAdded', { title: event.body.title })
    case 'todo_closed':
      return t(event.body.state === 'done' ? 'mgr.x.ev.todoDone' : 'mgr.x.ev.todoDropped', {
        title: event.body.title,
      })
    case 'report_posted':
      return t('mgr.x.ev.reportPosted', { id: event.body.id, title: event.body.title })
    case 'report_edited':
      return t('mgr.x.ev.reportEdited', { id: event.body.id, title: event.body.title })
    case 'item_moved':
      return t('mgr.x.ev.moved', {
        object: event.body.title || event.body.object,
        from: place(event.body.from, t),
        to: place(event.body.to, t),
      })
    case 'related_changed':
      return t('mgr.x.ev.related', { object: event.body.object })
    case 'line_started':
      return event.body.branch
        ? `${t('mgr.x.ev.lineStarted')} · ${event.body.branch}`
        : t('mgr.x.ev.lineStarted')
    case 'line_reported': {
      const text = t('mgr.x.ev.lineReported', { text: event.body.firstLine })
      return event.body.unverified
        ? `${text} · ${t('mgr.x.ev.unverified', { n: event.body.unverified })}`
        : text
    }
    case 'line_failed':
      return event.body.error
        ? `${t('mgr.x.ev.lineFailed')} · ${event.body.error}`
        : t('mgr.x.ev.lineFailed')
    case 'line_merged':
      return t('mgr.x.ev.lineMerged')
    case 'line_archived':
      return t('mgr.x.ev.lineArchived')
    case 'line_ack':
      return t('mgr.x.ev.lineAck', { title: event.body.title })
    case 'external': {
      // 原始引用（飞书的 chatId:线程键）不写进句子
      const phrase = managerIssueExternalPhrase(event)
      return t(`mgr.x.ext.${phrase.key}`, {
        subject: phrase.subject ?? '',
        conclusion: phrase.conclusion ?? '',
      })
    }
    case 'external_reply':
      return t('mgr.x.ev.reply', {
        ref: event.body.ref,
        state: t(`mgr.x.reply.${event.body.state}`),
      })
    case 'wait':
      return event.body.wait
        ? t('mgr.x.ev.waitSet', { what: event.body.wait.what })
        : t('mgr.x.ev.waitCleared')
    case 'merged':
      return event.body.into === event.issueId
        ? t('mgr.x.ev.mergedIn', { id: event.body.from })
        : t('mgr.x.ev.mergedTo', { id: event.body.into })
    case 'ended':
      return t('mgr.x.ev.ended', {
        outcome: t(`mgr.x.outcome.${event.body.outcome}`, { id: '' }).trim(),
      })
    case 'reopened':
      return t('mgr.x.ev.reopened')
  }
}

/** 折起来的时间线行的标题 */
export function foldText(
  row: Exclude<ManagerIssueTimelineRow, { kind: 'event' }>,
  t: Translator,
): string {
  if (row.kind === 'lineReports')
    return t('mgr.x.fold.lineReports', { title: row.title, n: row.events.length })
  if (row.kind === 'minor') return t('mgr.x.fold.minor', { n: row.events.length })
  if (row.kind === 'discussion')
    return t('mgr.x.fold.discussion', { id: row.objectId, n: row.count })
  return t('mgr.x.fold.todos', { n: row.events.length })
}

/** 列表与时间线用的短时间（刚刚、5 分钟、3 小时、2 天、更早写日期） */
export const shortAgo = (at: number, now: number, t: Translator): string =>
  ago(at, Math.max(now, at), t)

/** 结束被拒的原因（菜单项旁写明，不让点）；能结束为 null */
export function closeBlock(
  head: Pick<ManagerIssueHeadV2, 'needs' | 'lines' | 'replyOwed'>,
): 'needs' | 'lines' | 'reply' | null {
  if (head.needs.count - head.needs.related > 0) return 'needs'
  if (head.lines.running > 0) return 'lines'
  if (head.replyOwed) return 'reply'
  return null
}

const FEISHU_HOSTS = ['feishu.cn', 'larksuite.com', 'larkoffice.com']

/** 飞书线程绑定的跳转地址：只放行飞书、Lark 自家域名的 https 链接，别的当作没有 */
export function feishuLink(url: string | null): string | null {
  if (!url) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  const host = parsed.hostname.toLowerCase()
  return FEISHU_HOSTS.some((one) => host === one || host.endsWith(`.${one}`)) ? parsed.href : null
}
