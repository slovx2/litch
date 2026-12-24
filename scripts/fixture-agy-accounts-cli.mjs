// 隔离验收的 CLI 外层：只模拟登录、身份和订阅额度。握手、建会话、历史和模型回合由官方 agy 执行。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { createInterface } from 'node:readline'

const { HOME: home, AGY_ACCOUNTS_FIXTURE: root, AGY_ACCOUNTS_REAL: binary } = process.env
assert.ok(/^\/(?:private\/)?tmp\/laga-/.test(root))
assert.ok(home && !relative(root, home).startsWith('..') && isAbsolute(binary ?? ''))
assert.match(process.env.GOOGLE_GEMINI_BASE_URL ?? '', /^http:\/\/127\.0\.0\.1:\d+/)
const args = process.argv.slice(2)
// 与官方 ACP 一致：目录探测、受限会话会在末尾覆盖路径；/usage 只认 HOME。
const pathArg = (names, fallback) => {
  const index = args.findLastIndex((arg) =>
    names.some((name) => arg === name || arg.startsWith(`${name}=`)),
  )
  return index < 0
    ? fallback
    : args[index].includes('=')
      ? args[index].split('=')[1]
      : args[index + 1]
}
const dataRoot = pathArg(['--app-data-dir', '--app_data_dir'], 'antigravity-cli')
const gemini = pathArg(['--gemini-dir', '--gemini_dir'], '.gemini')
const data = join(isAbsolute(gemini) ? gemini : join(home, gemini), dataRoot)
assert.ok(!relative(root, data).startsWith('..'))
const forced = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true'
const path = join(data, 'antigravity-oauth-token')
const native = join(root, 'fixture-native')
const fakeLog = (identity) => {
  const logs = join(data, pathArg(['--cli_dir_name'], '.'), 'log')
  mkdirSync(logs, { recursive: true })
  const mode = forced
    ? 'Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\n'
    : ''
  const email = identity
    ? `applyAuthResult: email=${identity.toLowerCase()}@example.invalid, authMethod=consumer\n`
    : ''
  appendFileSync(join(logs, `acp-server-${process.pid}.log`), mode + email)
}
if (args.includes('--login')) {
  process.stdout.write('https://accounts.google.com/o/oauth2/auth?state=fixture\n')
  const input = createInterface({ input: process.stdin })
  const [code] = await once(input, 'line')
  input.close()
  assert.match(code, /^[ABCD]$/)
  mkdirSync(data, { recursive: true })
  writeFileSync(forced ? path : native, code, { mode: 0o600 })
  process.exit(0)
}
const identity = (() => {
  if (!forced) return existsSync(native) ? readFileSync(native, 'utf8') : 'D'
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
})()
const hashKeys = {
  A: 'fixture-account-a',
  B: 'fixture-account-b',
  C: 'fixture-account-c',
  D: 'fixture-device',
}
if (forced && identity) {
  const kind = args.includes('/usage')
    ? 'quota'
    : args.includes('--sandbox')
      ? 'restricted'
      : args.includes('--log-file')
        ? 'catalog'
        : process.env.LITCH_AGY_ACP_SHELL === '1'
          ? 'managed'
          : 'session'
  appendFileSync(
    join(root, 'launches'),
    `${JSON.stringify({ kind, identity, path: realpathSync(path) })}\n`,
  )
}
if (args.includes('/usage')) {
  process.stdout.write(
    JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: identity
            ? [
                {
                  name: 'Gemini Models',
                  buckets: [
                    {
                      id: 'model-5h',
                      window: '5h',
                      remaining_fraction: { A: 0.8, B: 0.3, C: 0.6, D: 1 }[identity],
                    },
                  ],
                },
              ]
            : [],
        },
      },
    }),
  )
  process.exit(0)
}

const profile = `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket (subpath "${realpathSync(root)}")))
(deny mach-lookup (global-name "com.apple.securityd" "com.apple.secd"))
(deny file-read* file-write* (subpath "/Users"))
(deny process-exec (literal "/usr/bin/open" "/usr/bin/security"))
`
const authenticate = !!identity && !existsSync(join(data, 'cache', 'acp-auth-state.json'))
const cliArgs = args[0] === 'acp' ? [...args, '--disable-telemetry'] : args
const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, binary, ...cliArgs], {
  env: { ...process.env, ...(identity ? { GEMINI_API_KEY: hashKeys[identity] } : {}) },
  stdio: ['pipe', 'pipe', 'inherit'],
})
child.stdin.on('error', () => {})
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal))
if (args[0] !== 'acp') {
  process.stdin.pipe(child.stdin)
  child.stdout.pipe(process.stdout)
} else {
  const pending = new Map()
  const events = createInterface({ input: child.stdout })
  const inputs = createInterface({ input: process.stdin })
  const write = (value) => child.stdin.write(`${JSON.stringify(value)}\n`)
  const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
  const internal = 'fixture-authenticate'
  let initialized
  inputs.on('line', (line) => {
    const frame = JSON.parse(line)
    if (frame.method === 'initialize' || frame.method === 'session/list')
      pending.set(frame.id, frame.method)
    write(frame)
  })
  inputs.once('close', () => child.stdin.end())
  events.on('line', (line) => {
    const frame = JSON.parse(line)
    const method = !frame.method && pending.get(frame.id)
    if (method) pending.delete(frame.id)
    if (authenticate && method === 'initialize' && frame.result) {
      initialized = frame
      write({
        jsonrpc: '2.0',
        id: internal,
        method: 'authenticate',
        params: { methodId: 'gemini-api-key' },
      })
      return
    }
    if (frame.id === internal) {
      if (frame.error) {
        console.error('官方 agy 没接受隔离假 key')
        child.kill()
      } else send(initialized)
      return
    }
    if (method === 'session/list') fakeLog(identity)
    if (method === 'session/list' && frame.result && identity)
      frame.result._meta = {
        antigravity: {
          account: { sub: identity, email: `${identity.toLowerCase()}@example.invalid` },
        },
      }
    send(frame)
  })
}
const [code] = await once(child, 'close')
process.exitCode = code ?? 1
process.stdin.destroy()
