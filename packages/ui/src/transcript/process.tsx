// 过程区：用户消息和最终回答之间的那一段。说明段按正文画（和最终回答同一个样子），
// 步骤组收成一行汇总（activity.tsx 的 Steps），启动子代理那一行、回合中途插进来的系统消息排在它所在的位置。
// 回合结束后按用户本人补充的位置分段，各段收成一行“已处理 X · N 段说明 · N 步 · N 个子代理”，点开恢复；
// 这一轮起的后台任务还在跑的，末尾再加“· N 个在后台运行”。
// 系统回合（回报、会话间消息、后台任务结束、定时任务……）各收成一个块，标题行是 RunHead。
import {
  type ItemView,
  keys,
  type ProcessPart,
  processDuration,
  processTally,
  type SystemRun,
  systemMessageCounts,
  type TurnView,
  taskOfItem,
} from '@litch/core'
import { memo, useMemo, useRef } from 'react'
import { useT } from '../app/appearance.ts'
import { duration } from '../app/format.ts'
import { Caret } from '../app/icons.tsx'
import { useKeys } from '../app/services.tsx'
import { useSessionBackground } from '../background/state.ts'
import { useAgents } from '../tree/agent-view.tsx'
import { TreeCard } from '../tree/TreeCards.tsx'
import { Steps } from './activity.tsx'
import { ToolImageGroup, ToolImageStrip, ToolImageSummary } from './media/ToolImages.tsx'
import { AgentAnswer, UserMessage } from './messages.tsx'
import { usePin } from './scroll.ts'
import { processSummary } from './steps-text.ts'
import { useAgyThoughtAsProse } from './thought-prose.ts'

interface SessionRef {
  deviceId: string
  sessionId: string
}

/** 一段过程里的东西，按时间排 */
export const ProcessParts = memo(function ProcessParts({
  parts,
  live,
  ...ref
}: SessionRef & { parts: ProcessPart[]; live: boolean }) {
  return parts.map((part) => {
    if (part.type === 'note') return <AgentAnswer key={part.itemId} {...ref} itemId={part.itemId} />
    if (part.type === 'card') return <TreeCard key={part.itemId} {...ref} itemId={part.itemId} />
    if (part.type === 'message')
      return <UserMessage key={part.itemId} {...ref} itemId={part.itemId} steered />
    return <Steps key={part.key} {...ref} groupKey={part.key} itemIds={part.itemIds} live={live} />
  })
})

interface ProcessHeadProps extends SessionRef {
  turn: TurnView
  /** 整段过程里所有条目的标识 */
  itemIds: string[]
  anchor: string
  divided: boolean
  open: boolean
  onToggle(next: boolean): void
}

/** 回合结束后整段过程收成的那一行。失败、被拒、出错的个数红字标在行尾 */
export const ProcessHead = memo(function ProcessHead({
  deviceId,
  sessionId,
  turn,
  itemIds,
  anchor,
  divided,
  open,
  onToggle,
}: ProcessHeadProps) {
  const t = useT()
  const pin = usePin()
  const head = useRef<HTMLButtonElement | null>(null)
  const itemKeys = useMemo(
    () => itemIds.map((itemId) => keys.item(deviceId, sessionId, itemId)),
    [deviceId, sessionId, itemIds],
  )
  const values = useKeys<ItemView>(itemKeys)
  // 失败的子代理以子线程为准，不看派出时那份快照
  const agents = useAgents(deviceId, sessionId)
  const progressThoughts = useAgyThoughtAsProse()
  const tally = useMemo(
    () =>
      processTally(
        values.filter((value): value is ItemView => value !== undefined),
        agents,
        { progressThoughts },
      ),
    [values, agents, progressThoughts],
  )
  const ended = turn.status === 'failed' || turn.status === 'interrupted' ? turn.status : null
  const ms = processDuration(
    turn,
    values.filter((value): value is ItemView => value !== undefined),
    divided,
  )
  const time = turn.status !== 'running' && ms ? duration(ms, t) : null
  // 回合中途插进来的系统消息收在过程里：末尾写“· 1 条回报”这些
  const messages = useMemo(() => systemMessageCounts(values), [values])
  const { plain, bad } = processSummary(tally, time, t, ended, messages)
  const background = useSessionBackground(deviceId, sessionId)
  const inBackground =
    turn.status === 'running' || !background
      ? 0
      : itemIds.filter((id) => taskOfItem(background, id)?.status === 'running').length
  return (
    <ToolImageGroup items={values.filter((value): value is ItemView => value !== undefined)}>
      <ToolImageSummary
        active={values.some((item) => item?.kind === 'toolCall' && !!item.images?.length)}
      >
        <button
          type="button"
          className="proc-head"
          data-anchor={anchor}
          ref={head}
          aria-expanded={open}
          aria-label={[
            ...plain,
            ...bad,
            ...(inBackground > 0 ? [t('background.inTurn', { count: inBackground })] : []),
          ].join(' · ')}
          onClick={() => {
            pin(head.current)
            onToggle(!open)
          }}
        >
          <Caret />
          <span className="proc-title">{plain[0]}</span>
          {plain.length > 1 ? (
            <span className="proc-counts">{plain.slice(1).join(' · ')}</span>
          ) : null}
          {bad.length > 0 ? <span className="bad">{bad.join(' · ')}</span> : null}
          {/* 这一轮起的后台任务还在跑：末尾一个呼吸点加个数 */}
          {inBackground > 0 ? (
            <span className="bgmark" data-background={inBackground}>
              <i className="pulse" aria-hidden="true" />
              {t('background.inTurn', { count: inBackground })}
            </span>
          ) : null}
        </button>
        <ToolImageStrip deviceId={deviceId} hidden={open} />
      </ToolImageSummary>
    </ToolImageGroup>
  )
})

interface RunHeadProps extends SessionRef {
  run: SystemRun
  open: boolean
  onToggle(next: boolean): void
}

/**
 * 系统回合收起块的标题行（核心的 systemRuns）：“已处理 1 分 52 秒 · 16 步 · 4 条回报”。
 * 用时是回合用时，步数、说明、子代理按块里管着的条目算，末尾是几种系统消息各几条
 */
export const RunHead = memo(function RunHead({
  deviceId,
  sessionId,
  run,
  open,
  onToggle,
}: RunHeadProps) {
  const t = useT()
  const pin = usePin()
  const head = useRef<HTMLButtonElement | null>(null)
  const itemKeys = useMemo(
    () => run.itemIds.map((itemId) => keys.item(deviceId, sessionId, itemId)),
    [deviceId, sessionId, run.itemIds],
  )
  const values = useKeys<ItemView>(itemKeys)
  const items = useMemo(
    () => values.filter((value): value is ItemView => value !== undefined),
    [values],
  )
  const agents = useAgents(deviceId, sessionId)
  const progressThoughts = useAgyThoughtAsProse()
  const tally = useMemo(
    () => processTally(items, agents, { progressThoughts }),
    [items, agents, progressThoughts],
  )
  const time = run.durationMs ? duration(run.durationMs, t) : null
  const { plain, bad } = processSummary(tally, time, t, null, run.messages)
  const background = useSessionBackground(deviceId, sessionId)
  const inBackground = background
    ? run.itemIds.filter((id) => taskOfItem(background, id)?.status === 'running').length
    : 0
  return (
    <ToolImageGroup items={items}>
      <ToolImageSummary
        active={items.some((item) => item.kind === 'toolCall' && !!item.images?.length)}
      >
        <button
          type="button"
          className="proc-head"
          data-anchor={`run:${run.key}`}
          data-run=""
          ref={head}
          aria-expanded={open}
          aria-label={[
            ...plain,
            ...bad,
            ...(inBackground > 0 ? [t('background.inTurn', { count: inBackground })] : []),
          ].join(' · ')}
          onClick={() => {
            pin(head.current)
            onToggle(!open)
          }}
        >
          <Caret />
          <span className="proc-title">{plain[0]}</span>
          {plain.length > 1 ? (
            <span className="proc-counts">{plain.slice(1).join(' · ')}</span>
          ) : null}
          {bad.length > 0 ? <span className="bad">{bad.join(' · ')}</span> : null}
          {inBackground > 0 ? (
            <span className="bgmark" data-background={inBackground}>
              <i className="pulse" aria-hidden="true" />
              {t('background.inTurn', { count: inBackground })}
            </span>
          ) : null}
        </button>
        <ToolImageStrip deviceId={deviceId} hidden={open} />
      </ToolImageSummary>
    </ToolImageGroup>
  )
})
