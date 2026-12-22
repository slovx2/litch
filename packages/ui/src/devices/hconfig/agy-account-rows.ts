// Antigravity 账号列表：桌面和手机共用的行模型。一行一个账号槽，名字优先显示登录邮箱，
// 没有邮箱时用用户起的名字；状态和能做的操作都由这里定，两端只管怎么画。
import type { AcpAuthView, Commands } from '@litch/core'

type Roster = Commands['agy.accounts.list']['result']
type AgyRoster = Roster & { forceSelect?: boolean }
type Account = Roster['accounts'][number]

export function canForceSelectAgy(roster: Roster | null | undefined): boolean {
  return (roster as AgyRoster | null | undefined)?.forceSelect === true
}

export function isAgyForceUnsupported(error: unknown): boolean {
  const reason = error as { code?: string; key?: string } | null | undefined
  return reason?.code === 'unsupported' && reason.key === 'agyAccountForceUnsupported'
}

export type AgyRowStatus = 'ready' | 'verify' | 'signedOut' | 'mismatch' | 'unavailable' | 'removed'
export type AgyRowAction = 'login' | 'select' | 'quota' | 'rename' | 'logout' | 'delete'

export interface AgyRow {
  id: string
  account: Account
  isDefault: boolean
  /** 有邮箱显示邮箱，否则是用户起的名字；都没有（默认槽）由界面写“默认账号” */
  email: string | null
  label: string | null
  current: boolean
  status: AgyRowStatus
  /** 已移除的槽保留的会话数 */
  sessions: number
  actions: AgyRowAction[]
}

/**
 * currentAuth：当前账号的实时登录状态；其他行展示设备保存的状态。
 * 已移除且没有历史的账号不列出；旧独立目录的历史仍可查看。
 */
export function agyRows(roster: Roster, currentAuth?: AcpAuthView | null): AgyRow[] {
  return roster.accounts.flatMap((account) => {
    const isDefault = account.id === 'default'
    const sessions = account.sessions ?? 0
    if (account.state === 'deleted' && sessions === 0) return []
    const current = account.state !== 'deleted' && roster.current === account.id
    const status = statusOf(account, current ? currentAuth : undefined)
    return [
      {
        id: account.id,
        account,
        isDefault,
        email: account.email ?? null,
        label: account.label,
        current,
        status,
        sessions,
        actions: actionsOf(status, isDefault, current),
      },
    ]
  })
}

function statusOf(account: Account, auth: AcpAuthView | null | undefined): AgyRowStatus {
  if (account.state === 'deleted') return 'removed'
  if (account.state === 'mismatch' || account.state === 'unavailable') return account.state
  if (account.state === 'signedOut' || auth?.status === 'signedOut') return 'signedOut'
  if (account.verificationRequired || auth?.issue?.kind === 'verificationRequired') return 'verify'
  return 'ready'
}

function actionsOf(status: AgyRowStatus, isDefault: boolean, current: boolean): AgyRowAction[] {
  const remove: AgyRowAction[] = isDefault ? [] : ['delete']
  // 默认登录可能已在官方客户端恢复。核验通过才切换，非当前默认账号不能退出。
  if (isDefault && !current && (status === 'mismatch' || status === 'signedOut'))
    return status === 'signedOut' ? ['login', 'select', 'rename'] : ['login', 'select']
  switch (status) {
    case 'removed':
      return ['login']
    case 'unavailable':
    case 'mismatch':
      return ['login', ...(isDefault && current ? (['logout'] as const) : remove)]
    case 'signedOut':
      return ['login', 'rename', ...remove]
    default:
      return [
        ...(current ? (['quota'] as const) : (['select'] as const)),
        'login',
        'rename',
        ...(current || !isDefault ? (['logout'] as const) : []),
        ...remove,
      ]
  }
}

export function agyActionKey(row: AgyRow, action: AgyRowAction) {
  if (action === 'select' && row.isDefault && ['signedOut', 'mismatch'].includes(row.status))
    return 'agy.act.recheck'
  if (action === 'login' && row.isDefault && !row.current) return 'agy.act.reloginSwitch'
  if (action === 'login' && (row.status !== 'signedOut' || row.email)) return 'agy.act.relogin'
  return `agy.act.${action}` as const
}

/** 账号的显示名：邮箱、名字、默认账号依次回退（选择器里也用这个） */
export function agyAccountName(account: Account, defaultName: string): string {
  return (
    account.email ??
    account.label ??
    (account.id === 'default' ? defaultName : account.id.slice(0, 8))
  )
}

export function agyRowName(row: AgyRow, defaultName: string): string {
  return agyAccountName(row.account, defaultName)
}

/** 名字下面的小字：显示了邮箱时补上用户起的名字（默认槽没起名就写“默认账号”） */
export function agyRowNote(row: AgyRow, defaultName: string): string | null {
  if (!row.email) return null
  return row.label ?? (row.isDefault ? defaultName : null)
}

export type AgyBlockKey =
  | 'agy.legacyReadOnly'
  | 'agy.noAccount'
  | 'agy.state.unavailable'
  | 'agy.state.signedOut'
  | 'agy.state.mismatch'
  | 'agy.state.deleted'

export interface AgyAccountBlock {
  key: AgyBlockKey
  /** 是否可通过设备的 Antigravity 账号设置处理（旧目录只读历史不可通过账号设置恢复）。 */
  manageable: boolean
  tipKey?: 'agy.statusTip.mismatch' | 'agy.statusTip.unavailable'
}

function agySlotBlock(slot: Account | undefined): AgyAccountBlock | null {
  if (!slot || slot.state === 'ready') return null
  return {
    key: `agy.state.${slot.state}`,
    manageable: true,
    ...(slot.state === 'mismatch'
      ? { tipKey: 'agy.statusTip.mismatch' as const }
      : slot.state === 'unavailable'
        ? { tipKey: 'agy.statusTip.unavailable' as const }
        : {}),
  }
}

/** 已有会话的 Antigravity 账号阻塞原因（桌面与移动端共用）。 */
export function agySessionBlock(
  accountId: string | undefined,
  roster: Roster | null,
): AgyAccountBlock | null {
  if (!accountId) return null
  if (accountId !== 'default') return { key: 'agy.legacyReadOnly', manageable: false }
  const slot = roster?.accounts.find((row) => row.id === roster.current)
  return agySlotBlock(slot)
}

/** 新建会话或经理时生效 Antigravity 账号的阻塞原因。 */
export function agySelectedBlock(
  accountId: string | undefined,
  roster: Roster | null,
): AgyAccountBlock | null {
  if (!accountId) return null
  const slot = roster?.accounts.find((row) => row.id === accountId)
  if (!slot) return { key: 'agy.noAccount', manageable: true }
  return agySlotBlock(slot)
}
