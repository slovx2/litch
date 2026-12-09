import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import {
  AGY_ACCOUNT_ID,
  AGY_DEFAULT_ACCOUNT,
  type AgyAccount,
  type AgyAccountState,
  type AgyAcpBackend,
} from '../../protocol/src/agy-accounts.mjs'
import { resolveHostCli } from '../../shared/src/host-cli.mjs'
import { ProtocolError } from '../../shared/src/protocol-contract.mjs'

type Identity = Partial<Record<'subject' | 'id' | 'email', string>>
type Slot = Omit<AgyAccount, 'identityVerified' | 'sessions'> & {
  identity?: Identity
  /** Litch 新建会话默认选用的槽；最多一个 */
  current?: true
}

const defaultSlot: Slot = { id: AGY_DEFAULT_ACCOUNT, label: null, state: 'ready' }
const protectedDirectory = (path: string) => {
  mkdirSync(path, { mode: 0o700, recursive: true })
  const info = lstatSync(path)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new ProtocolError(-32004, 'Antigravity 账号目录不能重定向')
}
const identityFields = ['subject', 'id', 'email'] as const
const isDirectory = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true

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

export class AgyAccounts {
  private readonly root: string
  private readonly path: string
  private slots: Slot[]
  constructor(home: string) {
    this.root = join(home, 'accounts')
    this.path = join(home, 'accounts.json')
    try {
      this.slots = JSON.parse(readFileSync(this.path, 'utf8'))
      if (
        !Array.isArray(this.slots) ||
        this.slots[0]?.id !== AGY_DEFAULT_ACCOUNT ||
        this.slots.some((slot, index) => index !== 0 && !AGY_ACCOUNT_ID.test(slot.id)) ||
        new Set(this.slots.map((slot) => slot.id)).size !== this.slots.length
      )
        throw new Error('Antigravity 账号清单损坏')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.slots = [defaultSlot]
    }
  }

  private save(rows: Slot[]): void {
    mkdirSync(join(this.path, '..'), { mode: 0o700, recursive: true })
    const temp = `${this.path}.${randomUUID()}`
    writeFileSync(temp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' })
    renameSync(temp, this.path)
    this.slots = rows
  }

  private display(slot: Slot): AgyAccount {
    const { id, label, state, identity, email } = slot
    const sessions = this.sessions(id)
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
    return this.slots.map((slot) => this.display(slot))
  }

  /** Litch 新建会话默认选用的槽；选中的槽不可用时回到默认槽 */
  current(): string {
    return (
      this.slots.find((slot) => slot.current && slot.state === 'ready')?.id ?? AGY_DEFAULT_ACCOUNT
    )
  }

  select(id: string): string {
    const slot = this.assertPresent(id)
    if (slot.state !== 'ready')
      throw new ProtocolError(-32004, '请先登录这个 Antigravity 账号，再设为当前')
    const rows = this.slots.map(({ current: _, ...row }) =>
      row.id === id && id !== AGY_DEFAULT_ACCOUNT ? { ...row, current: true as const } : row,
    )
    if (JSON.stringify(rows) !== JSON.stringify(this.slots)) this.save(rows)
    return this.current()
  }

  /** 槽的 agy 应用数据目录。默认槽用了自定义 ACP 参数时不猜路径 */
  dataDir(id: string, base: NodeJS.ProcessEnv): string | undefined {
    if (id !== AGY_DEFAULT_ACCOUNT) return join(this.root, id, 'home', '.gemini', 'antigravity-cli')
    if (base.CHA_AGY_ARGS !== undefined && base.CHA_AGY_ARGS.trim() !== 'acp') return undefined
    return join(base.HOME || homedir(), '.gemini', 'antigravity-cli')
  }

  /** 只作显示的登录邮箱；换了人就跟着换，退出后保留最后一次的 */
  noteEmail(id: string, email: string | undefined): void {
    if (email && this.find(id).email !== email) this.update(id, { email })
  }

  /** 独立槽数据目录里保留的 agy 会话数（conversations/<ID>.db）；默认槽不统计 */
  sessions(id: string): number {
    if (id === AGY_DEFAULT_ACCOUNT) return 0
    const dir = join(this.root, id, 'home', '.gemini', 'antigravity-cli', 'conversations')
    if (!isDirectory(dir)) return 0
    try {
      return readdirSync(dir).filter((name) => name.endsWith('.db')).length
    } catch {
      return 0
    }
  }

  /** 删掉独立槽自己的登录凭据文件，不动会话库、设置和日志；不跟随符号链接 */
  clearCredentials(id: string): void {
    for (const path of this.credentialPaths(id)) unlinkSync(path)
  }

  assertCredentialPaths(id: string): void {
    this.credentialPaths(id)
  }

  private credentialPaths(id: string): string[] {
    if (id === AGY_DEFAULT_ACCOUNT) throw new Error('默认账号走官方退出')
    this.find(id)
    const redirected = () => new ProtocolError(-32004, 'Antigravity 账号目录不能重定向')
    const checked = (path: string, kind: 'directory' | 'file'): string | undefined => {
      const info = lstatSync(path, { throwIfNoEntry: false })
      if (!info) return undefined
      if (!(kind === 'directory' ? info.isDirectory() : info.isFile())) throw redirected()
      const actual = realpathSync(path)
      if (relative(path, actual) !== '') throw redirected()
      return actual
    }
    // 从真实的设备状态目录开始，逐层拒绝重定向；两个目标都合规后才动文件。
    let data = realpathSync(join(this.root, '..'))
    for (const component of ['accounts', id, 'home', '.gemini', 'antigravity-cli']) {
      const directory = checked(join(data, component), 'directory')
      if (!directory) return []
      data = directory
    }
    // 只清 agy 在本槽 HOME 内保存的这两项登录凭据。
    const token = checked(join(data, 'antigravity-oauth-token'), 'file')
    const cache = checked(join(data, 'cache'), 'directory')
    const auth = cache ? checked(join(cache, 'acp-auth-state.json'), 'file') : undefined
    return [token, auth].filter((path): path is string => path !== undefined)
  }

  liveBackends(): AgyAcpBackend[] {
    return this.slots.map<AgyAcpBackend>(({ id }) =>
      id === AGY_DEFAULT_ACCOUNT ? 'acp' : `acp:@${id}`,
    )
  }

  find(id: unknown): Slot {
    const slot = this.slots.find((row) => row.id === id)
    if (!slot) throw new ProtocolError(-32602, 'Antigravity 账号不存在')
    return slot
  }

  add(label: unknown): AgyAccount {
    if (this.slots.filter((row) => row.state !== 'deleted').length >= 12)
      throw new ProtocolError(-32004, '此设备最多启用 12 个 Antigravity 账号')
    const slot: Slot = { id: randomUUID(), label: labelOf(label), state: 'signedOut' }
    this.save([...this.slots, slot])
    return this.display(slot)
  }

  rename(id: string, label: unknown): AgyAccount {
    this.assertPresent(id)
    return this.update(id, { label: labelOf(label) })
  }

  assertPresent(id: string): Slot {
    const slot = this.find(id)
    if (slot.state === 'deleted')
      throw new ProtocolError(-32004, '此会话的 Antigravity 账号已移除，请重新登录后继续')
    return slot
  }

  /** 已移除的槽可以重新登录恢复；恢复也占启用名额 */
  assertCanSignIn(id: string): Slot {
    const slot = this.find(id)
    if (
      slot.state === 'deleted' &&
      this.slots.filter((row) => row.state !== 'deleted').length >= 12
    )
      throw new ProtocolError(-32004, '此设备最多启用 12 个 Antigravity 账号')
    return slot
  }

  assertReady(id: string): void {
    const slot = this.assertPresent(id)
    if (slot.state === 'mismatch')
      throw new ProtocolError(-32004, 'Antigravity 账号身份冲突，请确认登录的是该账号')
    if (slot.state === 'signedOut')
      throw new ProtocolError(-32004, '此 Antigravity 账号未登录，请重新登录原账号')
  }

  change(id: string, state: AgyAccountState): AgyAccount {
    // 退出、移除的槽不再是“当前”
    if (state === 'ready') return this.update(id, { state })
    const before = this.find(id)
    const { current: _, ...rest } = before
    const slot: Slot = { ...rest, state }
    if (JSON.stringify(before) !== JSON.stringify(slot))
      this.save(this.slots.map((row) => (row.id === id ? slot : row)))
    return this.display(slot)
  }

  private update(id: string, patch: Partial<Slot>): AgyAccount {
    const current = this.find(id)
    const slot = { ...current, ...patch }
    if (JSON.stringify(current) !== JSON.stringify(slot))
      this.save(this.slots.map((row) => (row.id === id ? slot : row)))
    return this.display(slot)
  }

  verify(id: string, raw: unknown): void {
    const slot = this.find(id)
    const identity: Identity = {}
    let conflictingReports = false
    if (raw && typeof raw === 'object') {
      const fields = raw as Record<string, unknown>
      conflictingReports = fields.conflict === true
      for (const key of identityFields)
        if (typeof fields[key] === 'string' && /^[0-9a-f]{64}$/.test(fields[key]))
          identity[key] = fields[key]
    }
    const observed = Object.keys(identity).length > 0
    const changed = identityFields.some(
      (key) => identity[key] && slot.identity?.[key] && slot.identity[key] !== identity[key],
    )
    const confirmed = identityFields.some(
      (key) => identity[key] && slot.identity?.[key] === identity[key],
    )
    const duplicate = this.slots.some(
      (row) =>
        row.id !== id &&
        row.state !== 'deleted' &&
        identityFields.some((key) => identity[key] && row.identity?.[key] === identity[key]),
    )
    if (conflictingReports || changed || duplicate || (slot.identity && !confirmed)) {
      this.change(id, 'mismatch')
      throw new ProtocolError(
        -32004,
        'Antigravity 账号身份与此槽不符、无法重新验证，或已在另一账号槽使用',
      )
    }
    if (observed) this.update(id, { identity: { ...slot.identity, ...identity } })
  }

  hasLocalOAuth(id: string): boolean {
    if (id === AGY_DEFAULT_ACCOUNT) return false
    const slot = join(this.root, id)
    const home = join(slot, 'home')
    const gemini = join(home, '.gemini')
    const data = join(gemini, 'antigravity-cli')
    if (
      ![this.root, slot, home, gemini, data].every(
        (path) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true,
      )
    )
      return false
    // 只认该槽自己的普通文件，不读令牌内容，也不跟随符号链接。
    const token = lstatSync(join(data, 'antigravity-oauth-token'), { throwIfNoEntry: false })
    return token?.isFile() === true
  }

  context(id: string, base: NodeJS.ProcessEnv): { state: string; env: NodeJS.ProcessEnv } {
    if (id === AGY_DEFAULT_ACCOUNT) throw new Error('默认账号复用原设备上下文')
    this.find(id)
    const slot = join(this.root, id)
    const home = join(slot, 'home')
    for (const path of [this.root, slot, home, join(slot, 'state')]) protectedDirectory(path)
    if (base.CHA_AGY_ARGS !== undefined && base.CHA_AGY_ARGS.trim() !== 'acp')
      throw new ProtocolError(-32004, '自定义 Antigravity ACP 参数不能用于独立账号槽')
    const command = base.CHA_AGY_CLI?.trim() || 'agy'
    const cli = resolveHostCli(command, command, '', base, Boolean(base.CHA_AGY_CLI?.trim()))
    return {
      state: join(slot, 'state'),
      env: {
        ...base,
        CHA_AGY_CLI: cli,
        HOME: home,
        USERPROFILE: home,
        AGY_ADC_AUTH: undefined,
        GOOGLE_APPLICATION_CREDENTIALS: undefined,
        CLOUDSDK_CONFIG: join(home, '.config', 'gcloud'),
        HOMEDRIVE: undefined,
        HOMEPATH: undefined,
        APPDATA: join(home, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(home, 'AppData', 'Local'),
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_CACHE_HOME: join(home, '.cache'),
        XDG_DATA_HOME: join(home, '.local', 'share'),
        XDG_STATE_HOME: join(home, '.local', 'state'),
      },
    }
  }
}
