// issue 第二版的显示文字（不依赖 React，桌面与手机可共用）：状态与原因、列表行右侧的标记、
// 时间线事件的一句话。数据形状来自核心的显示辅助（managerIssueRowBadge 等），这里只负责按语言写成字。
import type {
  ManagerIssueRowBadge,
  ManagerIssueRowNote,
} from '../../../../core/src/projection/manager-issue-v2-list.mts'
import { managerIssueExternalPhrase } from '../../../../core/src/projection/manager-issue-v2-rows.mts'
import type {
  ManagerIssueEvent,
  ManagerIssueEventActor,
  ManagerIssueOutcome,
  ManagerIssuePlace,
  ManagerIssueState,
  ManagerIssueStateWhy,
  ManagerIssueWait,
} from '../../../../protocol/src/manager-issue-v2.mts'
import type { Translator } from '../../i18n/index.ts'
import { isManagerIssueOrigin, type ManagerIssueOrigin } from './origin.ts'

/** 来源名称 */
export function issueOriginText(t: Translator, origin: ManagerIssueOrigin): string {
  return t(`iv2.origin.${origin}`)
}

/** 状态的短名：已结束写结果（已完成、已放弃、已并入） */
export function issueStateText(
  t: Translator,
  state: ManagerIssueState,
  outcome?: ManagerIssueOutcome | null | undefined,
): string {
  if (state === 'ended' && outcome) return t(`iv2.outcome.${outcome}`)
  return t(`iv2.state.${state}`)
}

/** 卡住、进行中的原因短语（等你、已结束不用它） */
export function issueWhyText(t: Translator, why: ManagerIssueStateWhy): string {
  return t(`iv2.why.${why}`)
}

/** 等外部的说明：等什么、何时复查 */
export function issueWaitTip(t: Translator, wait: ManagerIssueWait, overdue: boolean): string {
  const when = new Date(wait.checkAt).toLocaleString(t.lang)
  return [wait.what, t(overdue ? 'iv2.wait.overdue.tip' : 'iv2.wait.check', { when })].join('\n')
}

/** 列表行第一层右侧：需要你 N 项（相关）、N 条线在跑、卡住或进行中的原因、结束结果 */
export function issueBadgeText(
  t: Translator,
  badge: ManagerIssueRowBadge,
): { text: string; tip: string | null } {
  switch (badge.kind) {
    case 'needs':
      return {
        text: `${t('iv2.need', { n: badge.count })}${badge.related ? t('iv2.need.related') : ''}`,
        tip: badge.related ? t('iv2.need.related.tip', { n: badge.related }) : null,
      }
    case 'lines':
      return { text: t('iv2.lines.running', { n: badge.running }), tip: null }
    case 'why': {
      const text = issueWhyText(t, badge.why)
      if (badge.wait)
        return {
          text: badge.overdue ? `${text} · ${t('iv2.wait.overdue')}` : text,
          tip: issueWaitTip(t, badge.wait, badge.overdue),
        }
      return { text, tip: badge.why === 'idle' ? t('iv2.why.idle.tip') : null }
    }
    case 'ended':
      return {
        text:
          badge.outcome === 'merged' && badge.mergedInto
            ? t('iv2.merged.into', { id: badge.mergedInto })
            : t(`iv2.outcome.${badge.outcome}`),
        tip: null,
      }
  }
}

/** 时间线行首的“谁” */
export function actorText(t: Translator, actor: ManagerIssueEventActor): string {
  switch (actor.kind) {
    case 'line':
      return t('iv2.who.line', { title: actor.title })
    case 'external':
      return actor.login
        ? `${t(`iv2.source.${actor.provider}`)} @${actor.login}`
        : t(`iv2.source.${actor.provider}`)
    case 'question':
      return t('iv2.who.manager')
    default:
      return t(`iv2.who.${actor.kind}`)
  }
}

const place = (t: Translator, value: ManagerIssuePlace) =>
  value && value !== 'none' ? value : t('iv2.none.group')

/** 时间线事件的一句话（不含行首的“谁”和时间） */
export function eventText(t: Translator, event: ManagerIssueEvent): string {
  switch (event.kind) {
    case 'created':
      if (event.actor.kind === 'manager' && event.body.origin === 'user')
        return t('iv2.ev.created.proxy')
      return t(`iv2.ev.created.${event.body.via}`)
    case 'edited': {
      const origin = event.body.origin
      if (origin && isManagerIssueOrigin(origin.from) && isManagerIssueOrigin(origin.to)) {
        const originChange = t('iv2.ev.origin', {
          from: issueOriginText(t, origin.from),
          to: issueOriginText(t, origin.to),
        })
        const others = event.body.fields.filter((field) => field !== 'origin')
        if (!others.length) return originChange
        return `${t('iv2.ev.edited', {
          fields: others.map((field) => t(`iv2.field.${field}`)).join(t('iv2.list.join')),
        })} · ${originChange}`
      }
      return t('iv2.ev.edited', {
        fields: event.body.fields.map((field) => t(`iv2.field.${field}`)).join(t('iv2.list.join')),
      })
    }
    case 'summary':
      return t('iv2.ev.summary', { text: event.body.text })
    case 'comment':
      return t('iv2.ev.comment', { text: event.body.preview })
    case 'question':
      return t('iv2.ev.question', { text: event.body.preview })
    case 'answer':
      return t('iv2.ev.answer', { text: event.body.preview })
    case 'item_created':
      return t('iv2.ev.item_created', {
        kind: t(`iv2.kind.${event.body.kind}`),
        id: event.body.id,
        title: event.body.title,
      })
    case 'item_discussed':
      return t(`iv2.ev.discussed.${event.body.role}`, { id: event.body.id })
    case 'user_words':
      return t('iv2.ev.user_words', { text: event.body.text })
    case 'item_resolved':
      return t('iv2.ev.item_resolved', {
        id: event.body.id,
        title: event.body.title,
        result: t(`iv2.result.${event.body.result}`),
      })
    case 'todo_added':
      return t('iv2.ev.todo_added', { id: event.body.id, title: event.body.title })
    case 'todo_closed':
      return t(`iv2.ev.todo_${event.body.state}`, {
        id: event.body.id,
        title: event.body.title,
      })
    case 'report_posted':
      return t('iv2.ev.report_posted', { id: event.body.id, title: event.body.title })
    case 'report_edited':
      return t('iv2.ev.report_edited', { id: event.body.id, title: event.body.title })
    case 'item_moved':
      return t('iv2.ev.item_moved', {
        title: event.body.title,
        from: place(t, event.body.from),
        to: place(t, event.body.to),
      })
    case 'related_changed':
      return t('iv2.ev.related_changed', {
        added: event.body.added.join(t('iv2.list.join')) || '–',
        removed: event.body.removed.join(t('iv2.list.join')) || '–',
      })
    case 'line_started':
      return (
        t('iv2.ev.line_started', { title: event.body.title }) +
        (event.body.branch ? ` · ${event.body.branch}` : '')
      )
    case 'line_reported':
      return (
        t('iv2.ev.line_reported', { title: event.body.title, text: event.body.firstLine }) +
        (event.body.unverified ? ` · ${t('iv2.unverified', { n: event.body.unverified })}` : '')
      )
    case 'line_failed':
      return (
        t('iv2.ev.line_failed', { title: event.body.title }) +
        (event.body.error ? `${t('iv2.colon')}${event.body.error}` : '')
      )
    case 'line_merged':
      return t('iv2.ev.line_merged', { title: event.body.title })
    case 'line_archived':
      return t('iv2.ev.line_archived', { title: event.body.title })
    case 'line_ack':
      return t('iv2.ev.line_ack', { title: event.body.title })
    case 'external': {
      // 原始引用（飞书的 chatId:线程键）不写进句子，悬停（eventTip）里给
      const phrase = managerIssueExternalPhrase(event)
      return t(`iv2.ext.${phrase.key}`, {
        subject: phrase.subject ?? '',
        conclusion: phrase.conclusion ?? '',
      })
    }
    case 'external_reply':
      return t(`iv2.ev.reply.${event.body.state}`, { ref: event.body.ref })
    case 'wait':
      return event.body.wait
        ? t('iv2.ev.wait', {
            on: t(`iv2.wait.on.${event.body.wait.on}`),
            what: event.body.wait.what,
          })
        : t('iv2.ev.wait.cleared')
    case 'merged':
      return event.issueId === event.body.into
        ? t('iv2.ev.merged.in', { id: event.body.from })
        : t('iv2.ev.merged.out', { id: event.body.into })
    case 'ended':
      return (
        t('iv2.ev.ended', { outcome: t(`iv2.outcome.${event.body.outcome}`) }) +
        (event.body.reason ? `${t('iv2.colon')}${event.body.reason}` : '')
      )
    case 'reopened':
      return (
        t('iv2.ev.reopened') + (event.body.reason ? `${t('iv2.colon')}${event.body.reason}` : '')
      )
  }
}

/** 线自己的事件（开始、回报、失败……）一句话里已写了线名，行首不再写“谁” */
export function eventWho(t: Translator, event: ManagerIssueEvent): string | null {
  if (event.actor.kind === 'line' && event.kind.startsWith('line_') && event.kind !== 'line_ack')
    return null
  return actorText(t, event.actor)
}

/** 列表行第二层：现状，或灰色的“最近：谁 做了什么” */
export function noteText(
  t: Translator,
  note: ManagerIssueRowNote,
): { text: string; latest: boolean } {
  if (note.kind === 'summary') return { text: note.text, latest: false }
  return {
    text: t('iv2.latest', {
      text: [eventWho(t, note.event), eventText(t, note.event)].filter(Boolean).join(' '),
    }),
    latest: true,
  }
}

/** 时间线一行的悬停：外部事件给原始引用和链接 */
export function eventTip(event: ManagerIssueEvent): string | undefined {
  if (event.kind !== 'external' && event.kind !== 'external_reply') return undefined
  return [event.body.ref, event.body.url].filter(Boolean).join('\n')
}
