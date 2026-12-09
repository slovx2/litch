// Antigravity 账号列表：桌面和手机共用的行模型。一行一个账号槽，名字优先显示登录邮箱，
// 没有邮箱时用用户起的名字；状态和能做的操作都由这里定，两端只管怎么画。
import type { AcpAuthView, Commands } from '@litch/core'

type Roster = Commands['agy.accounts.list']['result']
type Account = Roster['accounts'][number]

export type AgyRowStatus = 'ready' | 'verify' | 'signedOut' | 'mismatch' | 'removed'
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
 * defaultAuth：默认槽的实时登录状态（设备上 agy 的真实登录，和终端共用）。
 * 已移除且没有会话的槽不列出；还有会话的列出来，可以重新登录恢复。
 */
export function agyRows(roster: Roster, defaultAuth?: AcpAuthView | null): AgyRow[] {
  return roster.accounts.flatMap((account) => {
    const isDefault = account.id === 'default'
    const sessions = account.sessions ?? 0
    if (account.state === 'deleted' && sessions === 0) return []
    const status = statusOf(account, isDefault ? defaultAuth : undefined)
    const current = status !== 'removed' && roster.current === account.id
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
  if (account.state === 'mismatch') return 'mismatch'
  if (account.state === 'signedOut' || auth?.status === 'signedOut') return 'signedOut'
  if (account.verificationRequired || auth?.issue?.kind === 'verificationRequired') return 'verify'
  return 'ready'
}

function actionsOf(status: AgyRowStatus, isDefault: boolean, current: boolean): AgyRowAction[] {
  const remove: AgyRowAction[] = isDefault ? [] : ['delete']
  switch (status) {
    case 'removed':
      return ['login']
    case 'mismatch':
      return ['login', ...(isDefault ? (['logout'] as const) : remove)]
    case 'signedOut':
      return ['login', 'rename', ...remove]
    default:
      return [...(current ? [] : (['select'] as const)), 'quota', 'rename', 'logout', ...remove]
  }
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
