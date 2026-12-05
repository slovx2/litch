import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { deviceGithubEnvironmentSocket } from '../../shared/src/device-github-environment.mjs'
import { agentBashEnvironment } from '../src/external/device-agent-shim.mjs'

test('共享运行时中未绑定的经理、工作线及普通会话继续以宿主凭据联网', async (t) => {
  if (process.platform === 'win32') return t.skip('Bash 和 Git 传输夹具')
  const dir = mkdtempSync(join(tmpdir(), 'gh-bash-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const shims = join(dir, 'shims')
  const host = join(dir, 'host')
  for (const path of [host, shims]) mkdirSync(path)
  const run = promisify(execFile)
  const authorized: string[] = []
  const github = createHttpServer((req, res) => {
    const auth = req.headers.authorization
    if (!auth) return res.writeHead(401, { 'www-authenticate': 'Basic realm="fixture"' }).end()
    authorized.push(auth)
    // 记录 Git 使用的身份，拒绝继续协商；夹具无需存储实际推送。
    res.writeHead(req.url === '/user' ? 200 : 403).end('fixture')
  })
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => github.close(() => resolve())))
  const address = github.address()
  assert.ok(address && typeof address !== 'string')
  const url = `http://127.0.0.1:${address.port}`
  const device = join(dir, 'device.sock')
  const policyServer = createServer((socket) =>
    socket.once('data', (data) => {
      const request = JSON.parse(String(data)) as { action: string; threadId: string }
      assert.equal(request.action, 'probe')
      socket.end(JSON.stringify({ injected: request.threadId === 'bound-line' }))
    }),
  )
  await new Promise<void>((resolve) =>
    policyServer.listen(deviceGithubEnvironmentSocket(device), resolve),
  )
  t.after(() => new Promise<void>((resolve) => policyServer.close(() => resolve())))
  const startup = join(shims, 'github-bash-env')
  writeFileSync(startup, agentBashEnvironment(shims))
  writeFileSync(join(shims, 'github-identity-required'), 'GitHub identity required')
  writeFileSync(
    join(host, 'gh'),
    `#!${process.execPath}
if (!process.env.GH_TOKEN) process.exit(1)
fetch('${url}/user', { headers: { authorization: 'Bearer ' + process.env.GH_TOKEN } })
  .then((res) => { if (!res.ok) process.exitCode = 1 })
`,
    { mode: 0o700 },
  )
  const hostConfig = join(dir, 'gitconfig')
  const helper = "!f() { printf 'username=personal\\npassword=fixture\\n'; }; f"
  writeFileSync(hostConfig, `[credential]\n\thelper = ${JSON.stringify(helper)}\n`)
  const environment = {
    HOME: dir,
    // 模拟登录 profile 已把包装器目录从 PATH 中清掉后的环境。
    PATH: `${host}:/usr/bin:/bin`,
    GH_TOKEN: 'host-gh-fixture',
    GH_CONFIG_DIR: join(dir, 'host-gh-config'),
    GIT_CONFIG_GLOBAL: hostConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'http:https',
    BASH_ENV: startup,
    LITCH_DEVICE_SOCKET: device,
    LITCH_DEVICE_GITHUB_HARNESS: 'codex',
  }
  const repoOptions = { cwd: dir, env: { ...environment, BASH_ENV: '' } }
  await run('/usr/bin/git', ['init'], repoOptions)
  await run(
    '/usr/bin/git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=f@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'fixture',
    ],
    repoOptions,
  )
  const bash = (threadId: string, command: string) =>
    run('/bin/bash', ['--noprofile', '-lc', command], {
      cwd: dir,
      env: { ...environment, CODEX_THREAD_ID: threadId },
    })
  const push = `git push ${url}/demo.git HEAD:refs/heads/main`
  const gitAuth = `Basic ${Buffer.from('personal:fixture').toString('base64')}`
  for (const thread of ['unbound-manager', 'unbound-line', 'ordinary']) {
    authorized.length = 0
    assert.equal(
      (
        await bash(
          thread,
          'printf "%s:%s" "$LITCH_DEVICE_GITHUB_GUARD" "$GIT_ALLOW_PROTOCOL"; gh api user',
        )
      ).stdout,
      ':http:https',
    )
    await assert.rejects(bash(thread, push), /403/)
    assert.deepEqual(authorized, ['Bearer host-gh-fixture', gitAuth])
  }
  authorized.length = 0
  await assert.rejects(bash('bound-line', 'gh api user'))
  await assert.rejects(bash('bound-line', push), /transport 'http' not allowed/)
  assert.deepEqual(authorized, [], '已注入的线不能连到宿主账号')
})
