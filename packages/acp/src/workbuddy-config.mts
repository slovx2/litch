import { randomUUID } from 'node:crypto'
import {
  type HarnessAuthStep,
  HARNESS_CONFIG_METHOD as M,
  HARNESS_CONFIG_NOTIFICATION as N,
} from '../../protocol/src/harness-config.mjs'
import { ProtocolError } from '../../shared/src/protocol-contract.mjs'
import type { RpcPeer } from '../../shared/src/types.mjs'
import { managedAuth } from './workbuddy-login.mjs'
import {
  api,
  invalid,
  official,
  type Region,
  type Snapshot,
  save,
  snapshot,
  text,
  WorkBuddyError,
} from './workbuddy-profile.mjs'
import { providers, requireVersion, setProvider } from './workbuddy-providers.mjs'

interface Host {
  providerId?: string
  modelIds?: string[]
  home: string
  env: NodeJS.ProcessEnv
  busy(): boolean
  changed(): void
  announce(method: string, params: unknown, owner?: string): void
}
interface Attempt {
  id: string
  owner: string
  controller: AbortController
  step?: HarnessAuthStep
  settled?: Promise<void>
}
const failed: HarnessAuthStep = {
  kind: 'failed',
  message: text(
    'WorkBuddy 登录未完成，请检查网络和安装版本后重试',
    'WorkBuddy sign-in did not finish. Check the connection and installed version, then try again.',
  ),
}
const missing = () =>
  new WorkBuddyError(
    'notFound',
    text('找不到 WorkBuddy 服务商或登录请求', 'WorkBuddy provider or sign-in request not found.'),
  )

export class WorkBuddyConfig {
  private readonly host: Host
  private attempt: Attempt | undefined
  private logoutController: AbortController | undefined
  constructor(host: Host) {
    this.host = host
  }
  close(owner?: string) {
    if (!owner || this.attempt?.owner === owner) this.attempt?.controller.abort()
    if (!owner) this.logoutController?.abort()
  }
  private current() {
    return snapshot(this.host.home, this.host.env)
  }
  get managed() {
    return !!this.host.providerId
  }
  checkCatalog(ids: string[], current: string | null) {
    const allowed = this.host.modelIds
    if (
      !allowed ||
      !current ||
      !ids.includes(current) ||
      ids.length !== allowed.length ||
      !allowed.every((id) => ids.includes(id))
    )
      invalid()
  }
  signedIn() {
    if (this.managed) return true
    const s = this.current()
    return s.auth(s.active).signedIn
  }
  private changed() {
    this.host.changed()
    this.host.announce(N.changed, { harness: official, part: 'providers' })
  }

  async request(peer: RpcPeer, method: string, p: any): Promise<unknown> {
    try {
      if (p.harness !== official) invalid()
      if (this.host.providerId) {
        const id = this.host.providerId
        if (method === M.providersRead)
          return {
            version: id,
            switchable: false,
            templates: [],
            providers: [
              {
                id,
                kind: 'builtin',
                title: text(id, id),
                active: true,
                canLogout: false,
                methods: [],
                auth: { signedIn: true, kind: 'env', label: null },
              },
            ],
          }
        throw new WorkBuddyError(
          'readOnly',
          text('请在宿主中切换托管服务商', 'Switch managed providers in the host.'),
        )
      }
      if (method === M.authCancel || method === M.authContinue) {
        const attempt = this.attempt
        if (!attempt || attempt.id !== p.attemptId || attempt.owner !== peer.id) throw missing()
        if (method === M.authCancel) {
          attempt.controller.abort()
          await attempt.settled
          return {}
        }
        // 浏览器直接回调官方进程；不接收客户端粘贴的 token 或回调地址。
        if (!attempt.step || Object.keys(p.inputs ?? {}).length) invalid()
        return attempt.step
      }
      const s = this.current()
      if (method === M.providersRead) return providers(s)
      if (this.attempt || this.logoutController || this.host.busy())
        throw new WorkBuddyError(
          'readOnly',
          text('请等待 WorkBuddy 当前任务完成', 'Wait for the current WorkBuddy task to finish.'),
        )
      const id = p.providerId
      const model = s.custom.find((m) => m.litchProviderId === id)
      if (id !== api && id !== official && !model && method !== M.providersUpsert) throw missing()
      switch (method) {
        case M.authStart: {
          if (id === api && p.methodId === 'apiKey') {
            const { key, region = s.region } = p.inputs ?? {}
            if (
              typeof key !== 'string' ||
              !key.trim() ||
              /[\r\n\0]/.test(key) ||
              (region !== 'internal' && region !== 'external')
            )
              invalid()
            save(s.path, { ...s.profile, active: api, key: key.trim(), keyRegion: region })
            this.changed()
            return {
              attemptId: randomUUID(),
              step: { kind: 'done', auth: this.current().auth(api) },
            }
          }
          if (id !== official || (p.methodId !== 'internal' && p.methodId !== 'external')) invalid()
          return this.login(peer.id, p.methodId)
        }
        case M.authLogout:
          await this.logout(s, id)
          this.changed()
          return {}
        case M.providersActivate:
          requireVersion(s, p.expectedVersion)
          if (id === api && !s.key) invalid()
          save(s.path, { ...s.profile, active: id })
          break
        case M.providersUpsert:
          requireVersion(s, p.expectedVersion)
          setProvider(s, p)
          break
        case M.providersRemove:
          if (p.expectedVersion !== undefined) requireVersion(s, p.expectedVersion)
          if (!model) invalid()
          if (s.active === id)
            throw new WorkBuddyError(
              'readOnly',
              text(
                '请先切换 WorkBuddy 服务商',
                'Switch WorkBuddy providers before removing this one.',
              ),
            )
          save(s.modelsPath, { ...s.catalog, models: s.models.filter((m) => m !== model) })
          break
        default:
          throw new ProtocolError(-32601, 'WorkBuddy 不支持此设置')
      }
      this.changed()
      return { version: this.current().version, restartRequired: false }
    } catch (error) {
      if (error instanceof ProtocolError) throw error
      throw new WorkBuddyError(
        'unavailable',
        text(
          '无法读写 WorkBuddy 配置，请检查文件格式和权限',
          'Check the WorkBuddy configuration format and file permissions.',
        ),
      )
    }
  }

  private async logout(s: Snapshot, id: string) {
    if (id === official) {
      this.logoutController = new AbortController()
      try {
        await managedAuth(
          this.host.home,
          this.host.env,
          s.profile.region ?? s.region,
          AbortSignal.any([this.logoutController.signal, AbortSignal.timeout(45000)]),
        )
        if (this.current().auth(official).signedIn) throw missing()
      } catch {
        throw new WorkBuddyError(
          'authFailed',
          text('WorkBuddy 退出失败，请重试', 'Could not sign out of WorkBuddy. Try again.'),
        )
      } finally {
        this.logoutController = undefined
      }
    } else if (id === api) {
      if (!s.profile.key) invalid()
      delete s.profile.key
      delete s.profile.keyRegion
      save(s.path, s.profile)
    } else {
      const model = s.custom.find((m) => m.litchProviderId === id)
      if (!model) throw missing()
      delete model.apiKey
      save(s.modelsPath, s.catalog)
    }
  }

  private async login(owner: string, region: Region) {
    const attempt: Attempt = { id: randomUUID(), owner, controller: new AbortController() }
    this.attempt = attempt
    let resolve!: (step: HarnessAuthStep) => void
    const promise = new Promise<HarnessAuthStep>((done) => {
      resolve = done
    })
    const next = (step: HarnessAuthStep) => {
      if (!attempt.step) resolve(step)
      else
        this.host.announce(
          N.authUpdated,
          { harness: official, attemptId: attempt.id, providerId: official, step },
          owner,
        )
      attempt.step = step
    }
    const signal = attempt.controller.signal
    attempt.settled = managedAuth(this.host.home, this.host.env, region, signal, next)
      .then(() => {
        signal.throwIfAborted()
        const s = this.current()
        const auth = s.auth(official)
        if (!auth.signedIn) throw missing()
        save(s.path, { ...s.profile, active: official, region })
        this.changed()
        next({ kind: 'done', auth: this.current().auth(official) })
      })
      .catch(() =>
        next(
          signal.aborted
            ? {
                kind: 'failed',
                message: text('已取消 WorkBuddy 登录', 'WorkBuddy sign-in cancelled.'),
              }
            : failed,
        ),
      )
      .finally(() => {
        this.attempt = undefined
      })
    return { attemptId: attempt.id, step: await promise }
  }
}
