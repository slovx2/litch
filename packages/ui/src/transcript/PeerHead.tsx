// 别的会话发来的消息（Claude 的本机收件箱：别的 Claude 会话用 SendMessage 发进来，peerMessages 扩展）：
// 照 Claude 桌面端，画在用户消息的位置、标明是谁发来的，不当成用户自己的话。这是气泡最上面那一行：
// 谁发的、对方是不是跳过确认的会话；发送方是这台设备上的 Litch 会话、Claude 桌面端的会话时能点过去。
// 点过去的那几个按钮（PeerLinks）发送方那边“发消息给”的详情里也用
import type { PeerView } from '@litch/core'
import { requestOpenSession } from '../app/actions.ts'
import { useT } from '../app/appearance.ts'
import { Icon } from '../app/icons.tsx'
import { useEmbed } from '../embed/context.ts'
import type { MessageKey } from '../i18n/index.ts'

// Claude 桌面端会话的深链（桌面端自己给会话的 link 就是这个形状）
const DESKTOP_SESSION = /^local_[A-Za-z0-9-]+$/

export function desktopSessionLink(session: string | null): string | null {
  return session && DESKTOP_SESSION.test(session) ? `claude://claude.ai/epitaxy/${session}` : null
}

/** 对方是这台设备上的 Litch 会话：在 Litch 里打开；是 Claude 桌面端的会话：在桌面端打开。两样都没有不画 */
export function PeerLinks({
  deviceId,
  peer,
  hints,
}: {
  deviceId: string
  peer: PeerView
  hints: { litch: MessageKey; desktop: MessageKey }
}) {
  const t = useT()
  const link = desktopSessionLink(peer.session)
  const embed = useEmbed()
  const navigate = embed ? embed.host.onOpenSession : requestOpenSession
  const shell = typeof window === 'undefined' ? undefined : window.litchShell
  const thread = peer.thread
  return (
    <>
      {thread && navigate ? (
        <button
          type="button"
          className="peer-open"
          title={t(hints.litch)}
          onClick={() => navigate({ deviceId, sessionId: thread })}
        >
          {t('peer.openLitch')}
        </button>
      ) : null}
      {link && shell ? (
        <button
          type="button"
          className="peer-open"
          title={t(hints.desktop)}
          onClick={() => shell.openExternal(link)}
        >
          {t('peer.open')}
        </button>
      ) : null}
    </>
  )
}

/** 对方是跳过确认的会话 */
export function PeerTag() {
  const t = useT()
  return (
    <span className="peer-tag" title={t('peer.bypassHint')}>
      {t('peer.bypass')}
    </span>
  )
}

export function PeerHead({
  deviceId,
  peer,
  detail = false,
}: {
  deviceId: string
  peer: PeerView
  /** 来源和标记已经写在折叠的那一行上（CompactRow、PeerTag）：只留链接 */
  detail?: boolean
}) {
  const t = useT()
  return (
    <div className="peer-head">
      {detail ? null : (
        <>
          <Icon name="note" small />
          <span className="peer-from">
            {peer.name ? t('peer.from', { name: peer.name }) : t('peer.fromUnnamed')}
          </span>
        </>
      )}
      {peer.bypass && !detail ? <PeerTag /> : null}
      <PeerLinks
        deviceId={deviceId}
        peer={peer}
        hints={{ litch: 'peer.openLitchHint', desktop: 'peer.openHint' }}
      />
    </div>
  )
}
