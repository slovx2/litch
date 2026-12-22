// 模拟核心里 Antigravity 订阅的多账号：账号槽、登录（复制链接加授权码）、退出、删除、额度。
// 默认槽已登录并带邮箱；一个工作号需要验证；一个已移除但保留了会话。授权码填 “bad” 演示失败。
import type { AcpAuthView } from '../../../protocol/src/acp-controls.mjs'
import type { AgyAccount } from '../../../protocol/src/agy-accounts.mjs'
import { ChannelError, type Commands } from '../channel/protocol.mjs'

type Slot = AgyAccount & { signedIn: boolean }
type Params = {
  deviceId: string
  litchAgyAccountId?: string
  label?: string
  attemptId?: string
  expectedCurrent?: string
  force?: boolean
}

const WORK = 'a0000000-0000-4000-8000-000000000002'
const OLD = 'a0000000-0000-4000-8000-000000000003'
const LOGIN_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=sample&state=mock'

export interface MockAgyAccounts {
  command(name: string, params: unknown): Promise<unknown> | undefined
}

function sample(): Slot[] {
  return [
    {
      id: 'default',
      label: null,
      state: 'ready',
      identityVerified: false,
      email: 'dev@example.com',
      signedIn: true,
    },
    {
      id: WORK,
      label: '工作号',
      state: 'ready',
      identityVerified: false,
      email: 'work@example.org',
      verificationRequired: true,
      signedIn: true,
    },
    {
      id: OLD,
      label: '旧账号',
      state: 'deleted',
      identityVerified: false,
      email: 'old@example.net',
      sessions: 3,
      signedIn: false,
    },
  ]
}

export function createMockAgyAccounts(): MockAgyAccounts {
  const devices = new Map<string, { slots: Slot[]; current: string; serial: number }>()
  const of = (deviceId: string) => {
    let state = devices.get(deviceId)
    if (!state) {
      state = { slots: sample(), current: 'default', serial: 4 }
      devices.set(deviceId, state)
    }
    return state
  }
  const view = ({ signedIn: _, ...account }: Slot): AgyAccount => account
  const find = (p: Params) => {
    const slot = of(p.deviceId).slots.find((row) => row.id === (p.litchAgyAccountId ?? 'default'))
    if (!slot) throw new ChannelError('notFound', 'Antigravity 账号不存在')
    return slot
  }
  const auth = (slot: Slot): AcpAuthView => ({
    methods: [
      { id: 'oauth-personal', name: 'Log in with Google', description: null, type: 'agent' },
    ],
    logout: true,
    instruction: 'agy acp --login',
    status: slot.signedIn && slot.state === 'ready' ? 'signedIn' : 'signedOut',
    ...(slot.verificationRequired
      ? {
          issue: {
            kind: 'verificationRequired' as const,
            text: '此账号需要在浏览器中完成验证：https://accounts.google.com/signin/continue',
          },
        }
      : {}),
  })
  const handlers: Record<string, (p: Params) => unknown> = {
    'agy.accounts.list': (p) => {
      const state = of(p.deviceId)
      return {
        subscription: true,
        current: state.current,
        accounts: state.slots.map(view),
        forceSelect: true,
      }
    },
    'agy.accounts.add': (p) => {
      const state = of(p.deviceId)
      const id = `a0000000-0000-4000-8000-00000000000${state.serial++}`
      const slot: Slot = {
        id,
        label: p.label?.trim() || null,
        state: 'signedOut',
        identityVerified: false,
        signedIn: false,
      }
      state.slots.push(slot)
      return { account: view(slot) }
    },
    'agy.accounts.rename': (p) => {
      const slot = find(p)
      slot.label = p.label?.trim() || null
      return { account: view(slot) }
    },
    'agy.accounts.select': (p) => {
      if (p.force !== undefined && typeof p.force !== 'boolean')
        throw new ChannelError('rejected', 'force 必须是布尔值')
      if (p.force === true && (typeof p.expectedCurrent !== 'string' || !p.expectedCurrent))
        throw new ChannelError('rejected', '强制切换 Antigravity 账号必须提供 expectedCurrent')
      const state = of(p.deviceId)
      if (p.expectedCurrent !== undefined && p.expectedCurrent !== state.current)
        throw new ChannelError('rejected', 'Antigravity 当前账号已变化，请重新读取账号')
      const slot = find(p)
      if (slot.state !== 'ready')
        throw new ChannelError('rejected', '请先登录这个 Antigravity 账号')
      state.current = slot.id
      return { current: slot.id }
    },
    'agy.accounts.delete': (p) => {
      const slot = find(p)
      if (slot.id === 'default') throw new ChannelError('rejected', '默认账号可以退出，不能删除')
      const state = of(p.deviceId)
      slot.state = 'deleted'
      slot.signedIn = false
      delete slot.verificationRequired
      if (state.current === slot.id) state.current = 'default'
      if (!slot.sessions) state.slots = state.slots.filter((row) => row.id !== slot.id)
      return { account: view(slot) }
    },
    'agy.accounts.quota': (p) => {
      const slot = find(p)
      const used = slot.id === 'default' ? 4 : 37
      return {
        rateLimits: { limitId: null, limitName: null, primary: null, secondary: null },
        rateLimitsByLimitId: {
          gemini: {
            limitId: 'gemini',
            limitName: 'Gemini Models',
            primary: { usedPercent: used, windowDurationMins: 300, resetsAt: null },
            secondary: null,
          },
          claude: {
            limitId: 'claude',
            limitName: 'Claude and GPT models',
            primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: null },
            secondary: null,
          },
        },
      }
    },
    'acp.auth.read': (p) => auth(find(p)),
    'acp.auth.authenticate': (p) => {
      find(p)
      return {
        login: {
          attemptId: `mock-login-${p.litchAgyAccountId ?? 'default'}`,
          url: LOGIN_URL,
          prompt: { id: 'authorizationCode', title: '授权码', secret: false },
        },
      }
    },
    'acp.auth.continue': (p) => {
      const slot = find(p)
      if ((p as { authorizationCode?: string }).authorizationCode?.trim() === 'bad')
        throw new ChannelError('rejected', '授权码无效或已过期，请重新登录')
      slot.signedIn = true
      slot.state = 'ready'
      slot.email ??= `user${of(p.deviceId).serial}@example.com`
      delete slot.verificationRequired
      return {}
    },
    'acp.auth.cancel': () => ({}),
    'acp.auth.logout': (p) => {
      const slot = find(p)
      slot.signedIn = false
      if (slot.state === 'ready') slot.state = 'signedOut'
      delete slot.verificationRequired
      const state = of(p.deviceId)
      if (state.current === slot.id) state.current = 'default'
      return {}
    },
  }
  return {
    command(name, params) {
      const handler = handlers[name]
      if (!handler) return undefined
      const p = params as Params & Partial<Commands['acp.auth.read']['params']>
      if (name.startsWith('acp.auth.') && p.harness !== 'agy') return undefined
      return (async () => handler(p))()
    },
  }
}
