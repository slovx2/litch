// 设备进程的启动参数。写法是定死的，Go 层（cmd/codex-harness-adapter/device_process.go）照这个拉起：
//   main.mjs --listen unix://<home>/device/device.sock --state <home>/device \
//     --upstream claude-code=unix://<home>/claude-code/runtime.sock --upstream pi=unix://...
// Windows 上套接字都是命名管道，地址写成 pipe://\\.\pipe\<名字>（internal/hostplatform/platform_windows.go）。
import { isAbsolute } from 'node:path'
import type { ProcessLimits } from './device-processes.mjs'
import { isRestrictedDirectWsScope } from './direct-ws-auth.mjs'
import { parseSocketUrl } from './sockets.mjs'

export interface DeviceArgs {
  /** 聚合面的套接字路径 */
  listen: string
  stateDir: string
  /** 按命令行里出现的顺序 */
  upstreams: { id: string; path: string }[]
  /** 属于设备的进程（可重连的终端）的上限和期限。命令行里没写的不在里面，用默认值；一项都没写就没有它 */
  processes?: Partial<ProcessLimits>
  /** --wrap-up：没有主进程在管设置时要不要每回合收尾。没写就没有它（缺省要） */
  wrapUp?: boolean
  /** --wrap-up-reminder：没有主进程在管设置时提不提醒收尾。没写就没有它（缺省提醒） */
  wrapUpReminder?: boolean
  /** 可选直连 WSS 监听参数（默认关闭，显式开启才启用） */
  directWs?: {
    bind: string
    port: number
    jwksUrl?: string
    issuerKeys: { kid?: string; publicKey: string }[]
    allowedIssuers: string[]
    adminScopes: string[]
  }
}

export const USAGE = [
  '用法: main.mjs --listen unix://PATH --state DIR [--upstream ID=unix://PATH]...',
  '属于设备的进程（可重连的终端），都可以不写：',
  '  --process-buffer-bytes N   每个进程留多少输出，字节（默认 2097152）',
  '  --process-limit N          设备上同时最多几个这类进程在跑（默认 32）',
  '  --process-idle-ms N        没有连接挂着的进程留多久，毫秒，到点结束它；0 是不过期（默认 0）',
  '  --process-exited-ms N      进程退出之后它的记录留多久，毫秒（默认 600000）',
  '没有适配器主进程管设置时（直接起设备进程）才看的，可以不写：',
  '  --wrap-up on|off           新会话的 litch_sessions 带不带 wrap_up、规则要不要求每回合收尾（默认 on）',
  '  --wrap-up-reminder on|off  模型没调 litch_sessions.wrap_up 时要不要开回合提醒（默认 on；--wrap-up off 时不提醒）',
  '可选直连 WSS/TLS 入口（默认关闭）：',
  '  --direct-ws-bind HOST      直连 WSS 监听地址（例如 127.0.0.1 或 0.0.0.0）',
  '  --direct-ws-port PORT      直连 WSS 监听端口（0-65535）',
  '  --direct-ws-jwks-url URL   可选控制面 JWKS 刷新地址',
  '  --direct-ws-issuer-key K   可选静态 Ed25519 公钥（[kid=]base64url，可重复）',
  '  --direct-ws-issuer ISS     可选允许签发者（可重复）',
  '  --direct-ws-admin-scope S  可选远端拥有者管理员 scope（可重复或逗号分隔，默认关闭）',
].join('\n')

const HARNESS_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** 定时器能等的最长时间（毫秒），再大就不是原来的意思了 */
const MAX_TIMER_MS = 2_147_483_647

/** 属于设备的进程的几个选项：对应哪一项、最大能写多少 */
const PROCESS_FLAGS: Record<string, { key: keyof ProcessLimits; max: number }> = {
  '--process-buffer-bytes': { key: 'bufferBytes', max: 1024 * 1024 * 1024 },
  '--process-limit': { key: 'maxProcesses', max: 4096 },
  '--process-idle-ms': { key: 'idleTimeoutMs', max: MAX_TIMER_MS },
  '--process-exited-ms': { key: 'exitedRetentionMs', max: MAX_TIMER_MS },
}

/** 写 on|off 的几个开关：对应哪一项 */
const SWITCH_FLAGS: Record<string, 'wrapUp' | 'wrapUpReminder'> = {
  '--wrap-up': 'wrapUp',
  '--wrap-up-reminder': 'wrapUpReminder',
}

export function parseArgs(argv: string[]): DeviceArgs {
  let listen: string | null = null
  let stateDir: string | null = null
  const upstreams: { id: string; path: string }[] = []
  const processes: Partial<ProcessLimits> = {}
  const switches: { wrapUp?: boolean; wrapUpReminder?: boolean } = {}
  let directWsBind: string | null = null
  let directWsPort: number | null = null
  let directWsJwksUrl: string | undefined
  const directWsIssuerKeys: { kid?: string; publicKey: string }[] = []
  const directWsIssuers: string[] = []
  const directWsAdminScopes: string[] = []
  const seenAdminScopes = new Set<string>()
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    const value = argv[index + 1]
    const limit = flag === undefined ? undefined : PROCESS_FLAGS[flag]
    if (limit) {
      if (value === undefined || !/^\d+$/.test(value) || Number(value) > limit.max)
        throw new Error(`${flag} 要写 0 到 ${limit.max} 之间的整数，收到的是 ${value}\n${USAGE}`)
      processes[limit.key] = Number(value)
      index++
      continue
    }
    const toggle = flag === undefined ? undefined : SWITCH_FLAGS[flag]
    if (toggle) {
      if (value !== 'on' && value !== 'off')
        throw new Error(`${flag} 要写 on 或 off，收到的是 ${value}\n${USAGE}`)
      switches[toggle] = value === 'on'
      index++
      continue
    }
    if (flag === '--direct-ws-bind') {
      if (!value?.trim()) throw new Error(`--direct-ws-bind 后面缺少地址\n${USAGE}`)
      directWsBind = value.trim()
      index++
      continue
    }
    if (flag === '--direct-ws-port') {
      if (value === undefined || !/^\d+$/.test(value) || Number(value) > 65535)
        throw new Error(`--direct-ws-port 要写 0 到 65535 之间的整数，收到的是 ${value}\n${USAGE}`)
      directWsPort = Number(value)
      index++
      continue
    }
    if (flag === '--direct-ws-jwks-url') {
      if (!value?.trim()) throw new Error(`--direct-ws-jwks-url 后面缺少地址\n${USAGE}`)
      directWsJwksUrl = value.trim()
      index++
      continue
    }
    if (flag === '--direct-ws-issuer-key') {
      if (!value?.trim()) throw new Error(`--direct-ws-issuer-key 后面缺少公钥\n${USAGE}`)
      const eq = value.indexOf('=')
      if (eq > 0) {
        directWsIssuerKeys.push({ kid: value.slice(0, eq), publicKey: value.slice(eq + 1) })
      } else {
        directWsIssuerKeys.push({ publicKey: value.trim() })
      }
      index++
      continue
    }
    if (flag === '--direct-ws-issuer') {
      if (!value?.trim()) throw new Error(`--direct-ws-issuer 后面缺少签发者\n${USAGE}`)
      directWsIssuers.push(value.trim())
      index++
      continue
    }
    if (flag === '--direct-ws-admin-scope') {
      if (!value?.trim() || /[\x00-\x1f\x7f]/.test(value))
        throw new Error(`--direct-ws-admin-scope 后面缺少有效 scope\n${USAGE}`)
      for (const rawPart of value.split(',')) {
        const scope = rawPart.trim()
        if (!scope || /\s/.test(scope))
          throw new Error(`--direct-ws-admin-scope 包含无效 scope: ${value}\n${USAGE}`)
        if (isRestrictedDirectWsScope(scope))
          throw new Error(`--direct-ws-admin-scope 不能使用受限会话 scope: ${scope}\n${USAGE}`)
        if (!seenAdminScopes.has(scope)) {
          seenAdminScopes.add(scope)
          directWsAdminScopes.push(scope)
        }
      }
      index++
      continue
    }
    if (flag !== '--listen' && flag !== '--state' && flag !== '--upstream')
      throw new Error(`不认识的参数 ${flag}\n${USAGE}`)
    if (value === undefined) throw new Error(`${flag} 后面缺少值\n${USAGE}`)
    index++
    if (flag === '--listen') listen = parseSocketUrl(value, '--listen')
    else if (flag === '--state') {
      if (!isAbsolute(value)) throw new Error(`--state 要写绝对路径，收到的是 ${value}`)
      stateDir = value
    } else {
      const split = value.indexOf('=')
      const id = split < 0 ? '' : value.slice(0, split)
      if (!HARNESS_ID.test(id))
        throw new Error(`--upstream 要写成 标识=unix://路径，收到的是 ${value}`)
      if (upstreams.some((upstream) => upstream.id === id))
        throw new Error(`--upstream 里 ${id} 出现了不止一次`)
      upstreams.push({ id, path: parseSocketUrl(value.slice(split + 1), `--upstream ${id}`) })
    }
  }
  if (listen === null || stateDir === null) throw new Error(`--listen 和 --state 都要给\n${USAGE}`)
  const hasDirectWs =
    directWsBind !== null ||
    directWsPort !== null ||
    directWsJwksUrl !== undefined ||
    directWsIssuerKeys.length > 0 ||
    directWsIssuers.length > 0 ||
    directWsAdminScopes.length > 0
  if (hasDirectWs && directWsPort === null) {
    throw new Error(`启用直连 WSS 时必须指定 --direct-ws-port\n${USAGE}`)
  }
  return {
    listen,
    stateDir,
    upstreams,
    ...(Object.keys(processes).length ? { processes } : {}),
    ...switches,
    ...(hasDirectWs
      ? {
          directWs: {
            bind: directWsBind ?? '127.0.0.1',
            port: directWsPort as number,
            ...(directWsJwksUrl ? { jwksUrl: directWsJwksUrl } : {}),
            issuerKeys: directWsIssuerKeys,
            allowedIssuers: directWsIssuers,
            adminScopes: directWsAdminScopes,
          },
        }
      : {}),
  }
}
