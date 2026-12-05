import type { MachineActivityView } from '@litch/core'
import { useEffect, useState } from 'react'
import {
  type MachineApprovalCard,
  showsMachineApproval,
} from '../../../protocol/src/machine-approvals.mts'
import { useT } from '../app/appearance.ts'
import { useServices } from '../app/services.tsx'
import { MachineDeferredCard } from './MachineCard.tsx'

export function useConversationMachineApprovals(deviceId: string, sessionId: string) {
  const { channel } = useServices()
  const [state, setState] = useState<{ deviceId: string; cards: MachineApprovalCard[] }>()
  useEffect(
    () =>
      channel.subscribe(
        { kind: 'machineApprovals', deviceId },
        {
          snapshot: (cards) => setState({ deviceId, cards }),
          delta: () => {},
          error: () => setState(undefined),
        },
      ),
    [channel, deviceId],
  )
  return state?.deviceId === deviceId
    ? state.cards.filter((card) => showsMachineApproval(card, sessionId))
    : []
}

type Conversation = { deviceId: string; sessionId: string }

export function DeferredMachineCards(props: Conversation) {
  const cards = useConversationMachineApprovals(props.deviceId, props.sessionId)
  return <MachineApprovalCards {...props} cards={cards} />
}

export function MachineApprovalCards({
  deviceId,
  sessionId,
  cards,
}: Conversation & { cards: MachineApprovalCard[] }) {
  const { channel } = useServices()
  const t = useT()
  const [activity, setActivity] = useState<MachineActivityView>()
  useEffect(
    () =>
      channel.subscribe(
        { kind: 'machine' },
        {
          snapshot: setActivity,
          delta: (ops) => {
            const last = ops.at(-1)
            if (last) setActivity(last.view)
          },
          error: () => setActivity(undefined),
        },
      ),
    [channel],
  )
  const byId = new Map(cards.map((card) => [card.id, card]))
  const local = (activity?.deferred ?? []).filter(
    (entry) => entry.deviceId === deviceId && (entry.threadId === sessionId || byId.has(entry.id)),
  )
  const localIds = new Set(local.map((entry) => entry.id))
  const remote = cards.filter((entry) => !localIds.has(entry.id))
  if (!local.length && !remote.length) return null
  return (
    <div className="req-slot" data-machine-deferred-slot>
      {local.map((entry) => (
        <MachineDeferredCard
          key={entry.id}
          entry={entry}
          lineTitle={entry.threadId === sessionId ? undefined : byId.get(entry.id)?.line?.title}
        />
      ))}
      {remote.map((entry) => (
        <section className="req mach-card" key={entry.id} data-machine-deferred-readonly>
          <div className="req-head">
            {t(entry.retry ? 'machine.deferred.retry' : 'machine.deferred.waiting')}
          </div>
          <div className="req-body">
            {entry.threadId !== sessionId && entry.line ? (
              <p>{t('machine.deferred.line', { title: entry.line.title })}</p>
            ) : null}
            <code>{entry.target}</code>
            {entry.review && (entry.action === 'copy' || entry.retry) ? (
              <pre>{entry.review.details}</pre>
            ) : null}
            <p>{t('machine.deferred.onMac', { name: entry.desktop })}</p>
          </div>
        </section>
      ))}
    </div>
  )
}
