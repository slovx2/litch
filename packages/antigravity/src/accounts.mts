import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  AGY_ACCOUNT_ID,
  AGY_DEFAULT_ACCOUNT,
  type AgyAccount,
  type AgyAccountState,
  type AgyAcpBackend,
} from '../../protocol/src/agy-accounts.mjs'
import { ProtocolError } from '../../shared/src/protocol-contract.mjs'
import { backupLegacyHistory, type LegacyHistory } from './legacy-history.mjs'

export class AccountIdentityError extends ProtocolError {
  readonly reason: 'mismatch' | 'unverified'

  constructor(reason: 'mismatch' | 'unverified', message: string) {
    super(-32004, message)
    this.reason = reason
  }
}

const fields = ['subject', 'id', 'email'] as const
type Identity = Partial<Record<(typeof fields)[number], string>>
type Contact = Pick<AgyAccount, 'id' | 'label' | 'state' | 'email'> & {
  identity?: Identity
  current?: true
}

const defaultContact: Contact = { id: AGY_DEFAULT_ACCOUNT, label: null, state: 'ready' }
export function sharedDataDir(base: NodeJS.ProcessEnv): string | undefined {
  // 自定义目录不是本功能的共享目录；不要从错的日志确认账号。
  if (base.CHA_AGY_ARGS !== undefined && base.CHA_AGY_ARGS.trim() !== 'acp') return undefined
  const home = process.platform === 'win32' ? base.USERPROFILE || base.HOME : base.HOME
  return join(home || homedir(), '.gemini', 'antigravity-cli')
}

function labelOf(given: unknown): string {
  if (
    typeof given !== 'string' ||
    !given.trim() ||
    given.trim().length > 80 ||
    /[\r\n\0]/.test(given)
  )
    throw new ProtocolError(-32602, 'Antigravity 账号名称须为 1 至 80 个字符')
  return given.trim()
}

/** 账号列表只存显示资料及身份摘要；共享登录由官方 agy 管理。 */
export class AgyAccounts {
  private readonly path: string
  private readonly archives: Map<string, LegacyHistory>
  private rows: Contact[]
  transaction: string | undefined

  private readonly home: string

  constructor(home: string) {
    this.home = home
    this.path = join(home, 'accounts.json')
    let legacy = false
    try {
      const value = JSON.parse(readFileSync(this.path, 'utf8'))
      legacy = Array.isArray(value)
      this.rows = legacy ? value : value.accounts
      this.transaction = legacy ? undefined : value.transaction
      if (
        !Array.isArray(this.rows) ||
        this.rows[0]?.id !== AGY_DEFAULT_ACCOUNT ||
        this.rows.some((row, index) => index !== 0 && !AGY_ACCOUNT_ID.test(row.id)) ||
        new Set(this.rows.map((row) => row.id)).size !== this.rows.length
      )
        throw new Error('Antigravity 账号清单损坏')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.rows = [defaultContact]
    }
    this.archives = backupLegacyHistory(
      home,
      this.rows.slice(1).map(({ id }) => id),
    )
    // 旧清单只有新建的默认偏好。迁移时共享目录上原有效的仍是设备账号。
    if (legacy) {
      this.save(
        this.rows.map(({ current: _, ...row }, index) =>
          index === 0 || row.state === 'deleted' ? row : { ...row, state: 'signedOut' },
        ),
      )
    }
  }

  private save(rows: Contact[], transaction = this.transaction): void {
    mkdirSync(this.home, { mode: 0o700, recursive: true })
    const temp = `${this.path}.${randomUUID()}`
    writeFileSync(temp, JSON.stringify({ accounts: rows, transaction }), {
      mode: 0o600,
      flag: 'wx',
    })
    renameSync(temp, this.path)
    this.rows = rows
    this.transaction = transaction
  }

  private display({ id, label, state, identity, email }: Contact): AgyAccount {
    const sessions = this.archives.get(id)?.sessions
    return {
      id,
      label,
      state,
      identityVerified: state === 'ready' && !!identity,
      ...(email ? { email } : {}),
      ...(sessions ? { sessions } : {}),
    }
  }

  list(): AgyAccount[] {
    return this.rows.map((row) => this.display(row))
  }

  current(): string {
    return this.rows.find((row) => row.current)?.id ?? AGY_DEFAULT_ACCOUNT
  }

  archive(id: string): LegacyHistory | undefined {
    return this.archives.get(id)
  }

  archivedBackends(): AgyAcpBackend[] {
    return Array.from(this.archives, ([id, archive]) =>
      archive.state ? `acp:@${id}` : undefined,
    ).filter((backend): backend is AgyAcpBackend => backend !== undefined)
  }

  find(id: unknown): Contact {
    const row = this.rows.find((candidate) => candidate.id === id)
    if (!row) throw new ProtocolError(-32602, 'Antigravity 账号不存在')
    return row
  }

  add(label: unknown): AgyAccount {
    if (this.rows.filter((row) => row.state !== 'deleted').length >= 12)
      throw new ProtocolError(-32004, '此设备最多启用 12 个 Antigravity 账号')
    const row: Contact = { id: randomUUID(), label: labelOf(label), state: 'signedOut' }
    this.save([...this.rows, row])
    return this.display(row)
  }

  rename(id: string, label: unknown): AgyAccount {
    if (this.find(id).state === 'deleted')
      throw new ProtocolError(-32004, '此 Antigravity 账号已移除')
    return this.update(id, { label: labelOf(label) })
  }

  assertCanSignIn(id: string): void {
    if (
      this.find(id).state === 'deleted' &&
      this.rows.filter((row) => row.state !== 'deleted').length >= 12
    )
      throw new ProtocolError(-32004, '此设备最多启用 12 个 Antigravity 账号')
  }

  change(id: string, state: AgyAccountState): AgyAccount {
    return this.update(id, { state })
  }

  verify(id: string, raw: unknown, email: string | undefined, explicitLogin: boolean): Identity {
    const row = this.find(id)
    const reported = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const identity: Identity = {}
    for (const field of fields) {
      const value = reported[field]
      if (typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)) identity[field] = value
    }
    const emailDigest = email
      ? createHash('sha256').update(`agy:email:${email}`).digest('hex')
      : undefined
    const comparable = { ...identity, ...(emailDigest ? { email: emailDigest } : {}) }
    const expected = row.email
      ? {
          ...row.identity,
          email: createHash('sha256').update(`agy:email:${row.email.toLowerCase()}`).digest('hex'),
        }
      : row.identity
    const match = fields.some((field) => expected?.[field] && expected[field] === comparable[field])
    const mismatch = fields.some(
      (field) => expected?.[field] && comparable[field] && expected[field] !== comparable[field],
    )
    const duplicate = this.rows.some(
      (other) =>
        other.id !== id &&
        other.state !== 'deleted' &&
        ((email && other.email?.toLowerCase() === email) ||
          fields.some(
            (field) => comparable[field] && other.identity?.[field] === comparable[field],
          )),
    )
    if (
      reported.conflict === true ||
      (identity.email && emailDigest && identity.email !== emailDigest)
    )
      throw new AccountIdentityError(
        'mismatch',
        'agy 返回的 Google 账号身份不一致，请重新登录原账号',
      )
    if (duplicate)
      throw new AccountIdentityError(
        'mismatch',
        id === AGY_DEFAULT_ACCOUNT
          ? '设备上的 agy 登录与已保存账号重复。请在默认账号一行用原邮箱重新登录；如已在设备上恢复原登录，请重新核验并切换'
          : '此 Google 账号已在列表中，请登录其他账号',
      )
    if (mismatch)
      throw new AccountIdentityError(
        'mismatch',
        '登录的 Google 账号与所选账号不符，请使用原邮箱重新登录',
      )
    if (explicitLogin && ((expected && !match) || (!email && !Object.keys(identity).length)))
      throw new AccountIdentityError(
        'unverified',
        '无法核对本次登录的 Google 邮箱，请重新授权或检查 agy 版本',
      )
    return { ...row.identity, ...comparable }
  }

  noteIdentity(id: string, identity: Identity, email: string | undefined): void {
    this.update(id, {
      ...(Object.keys(identity).length ? { identity } : {}),
      ...(email ? { email } : {}),
    })
  }

  remember(id: string, identity: Identity, email: string | undefined): void {
    this.update(id, {
      state: 'ready',
      ...(Object.keys(identity).length ? { identity } : {}),
      ...(email ? { email } : {}),
    })
  }

  activate(id: string, identity: Identity, email: string | undefined, transaction: string): void {
    this.save(
      this.rows.map(({ current: _, ...row }) =>
        row.id === id
          ? {
              ...row,
              state: 'ready',
              current: true,
              ...(Object.keys(identity).length ? { identity } : {}),
              ...(email ? { email } : {}),
            }
          : row,
      ),
      transaction,
    )
  }

  private update(id: string, patch: Partial<Contact>): AgyAccount {
    const row = { ...this.find(id), ...patch }
    if (JSON.stringify(row) !== JSON.stringify(this.find(id)))
      this.save(this.rows.map((entry) => (entry.id === id ? row : entry)))
    return this.display(row)
  }
}
