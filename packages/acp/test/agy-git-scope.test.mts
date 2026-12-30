import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { delimiter, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { adapterCliPath } from '../../shared/src/adapter-cli.mjs'
import {
  AGY_MANAGED_SHELL_FIELD,
  deviceGithubEnvironmentSocket,
} from '../../shared/src/device-github-environment.mjs'
import { AcpServer } from '../src/server.mjs'
import { client, isolate, text, turn, violations } from './client.mjs'

const command = [
  'set -e',
  'git -C . add note.txt',
  'git -C . -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit --allow-empty -qm fixture',
  'git -C . rev-parse HEAD',
  'git -C . show HEAD:note.txt',
  'if git -C . push origin HEAD:refs/heads/fixture; then echo push=host; else echo push=blocked; fi',
  'if gh --version; then echo gh=host; else echo gh=blocked; fi',
].join('\n')

// 优先使用当前仓库刚编译出的 Go 适配器，避免在 Litch 受管会话里运行测试时
// 继承外层 CHA_ADAPTER_CLI 从而测到宿主已安装的旧版二进制。
function builtAdapterCliPath(): string {
  const name = `codex-harness-adapter${process.platform === 'win32' ? '.exe' : ''}`
  let directory = dirname(fileURLToPath(import.meta.url))
  while (true) {
    const candidate = resolve(directory, 'bin', name)
    if (existsSync(candidate)) return candidate
    const parent = dirname(directory)
    if (parent === directory) return adapterCliPath()
    directory = parent
  }
}

test('普通 agy 原生命令和 ACP 终端可用宿主 Git、gh；经理及两级工作线可本地提交，重启后仍管住 push', async (t) => {
  if (process.platform === 'win32') return t.skip('Unix shim 夹具')
  const isolated = await isolate({ FAKE_ACP_GIT_PROBE: command })
  const shims = join(isolated.root, 'shims')
  const binaries = join(isolated.root, 'host')
  const deviceSocket = join(isolated.root, 'd.sock')
  // 用非默认账号槽的前缀，确保查的是设备看到的完整 ID。
  const prefix = 'agy:acp:@12345678-1234-1234-1234-123456789abc:'
  const roles = new Map<string, 'host' | 'managed'>()
  const scopeServer = createServer((socket) => {
    socket.once('data', (data) => {
      const request = JSON.parse(data.toString())
      const scope =
        request.action === 'agy-shell-scope' ? (roles.get(request.threadId) ?? 'pending') : null
      socket.end(JSON.stringify({ scope }))
    })
  })
  await new Promise<void>((resolve) =>
    scopeServer.listen(deviceGithubEnvironmentSocket(deviceSocket), resolve),
  )
  const env: NodeJS.ProcessEnv = {
    ...isolated.env,
    CHA_ACP_AGENT: 'agy',
    CHA_AGY_CLI: isolated.env.CHA_ACP_CLI,
    CHA_AGY_ARGS: isolated.env.CHA_ACP_ARGS,
    LITCH_DEVICE_GITHUB_HARNESS: 'agy',
    LITCH_DEVICE_SOCKET: deviceSocket,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(isolated.root, 'gitconfig'),
  }
  const newServer = () =>
    new AcpServer(
      isolated.home,
      {
        ...env,
        PATH: [shims, binaries, env.PATH].join(delimiter),
      },
      null,
      prefix,
    )
  let server: AcpServer | undefined
  try {
    await mkdir(shims)
    await mkdir(binaries)
    const adapterCli = builtAdapterCliPath()
    for (const mode of ['git', 'gh']) {
      assert.ok(adapterCli, '先构建 Go 适配器')
      // 若普通会话误走 Node 受管入口，Node 读不到脚本，探针不会假通过。
      const args = [
        adapterCli,
        'agent-command',
        shims,
        process.execPath,
        join(shims, 'unused.mjs'),
        mode,
      ]
      const quoted = args.map((value) => `'${value.replaceAll("'", "'\\''")}'`).join(' ')
      await writeFile(join(shims, mode), `#!/bin/sh\nexec ${quoted} "$@"\n`, { mode: 0o700 })
    }
    await writeFile(join(binaries, 'gh'), '#!/bin/sh\necho host-gh-fixture\n', { mode: 0o700 })
    const start = async (server: AcpServer) => {
      const desktop = client(server)
      await desktop.call('initialize', { clientInfo: { name: 'test', version: '0' } })
      return { ...isolated, server, desktop }
    }
    server = newServer()
    let scene = await start(server)
    const sessions: { id: string; role: string; managed: boolean }[] = []
    for (const role of ['ordinary', 'manager', 'line', 'grandchild']) {
      const cwd = join(isolated.root, role)
      const remote = join(isolated.root, `${role}.git`)
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', isolated.root, ...args], { env })
      git('init', '-q', cwd)
      git('init', '-q', '--bare', remote)
      git('-C', cwd, 'remote', 'add', 'origin', remote)
      await writeFile(join(cwd, 'note.txt'), `${role}\n`)
      const managed = role !== 'ordinary'
      const { thread } = await scene.desktop.call('thread/start', {
        cwd,
        ...(managed ? { [AGY_MANAGED_SHELL_FIELD]: true } : {}),
      })
      roles.set(prefix + thread.id, managed ? 'managed' : 'host')
      sessions.push({ id: thread.id as string, role, managed })
    }
    const check = async (route: string) => {
      for (const { id, role, managed } of sessions) {
        const result = await turn(scene, id, text(`fixture-agy-git ${route}`))
        const reply = JSON.parse(
          result.items.find((item: any) => item.type === 'agentMessage').text,
        )
        assert.equal(reply.status, 0, reply.output)
        assert.match(reply.output, /^[a-f0-9]{40}$/m)
        assert.ok(reply.output.split('\n').includes(role))
        assert.match(reply.output, new RegExp(`push=${managed ? 'blocked' : 'host'}`))
        assert.match(reply.output, new RegExp(`gh=${managed ? 'blocked' : 'host'}`))
        if (managed) assert.match(reply.output, /Use litch_agy_external|请使用 litch_agy_external/)
      }
    }
    await check('native')
    await server.close()
    server = newServer()
    scene = await start(server)
    await check('terminal')
    // 脱离经理树的会话接下一个回合时使用宿主命令。
    const line = sessions.find((row) => row.role === 'line')
    assert.ok(line)
    roles.set(prefix + line.id, 'host')
    line.managed = false
    await check('native')
    assert.deepEqual([...violations], [])
  } finally {
    await server?.close()
    await new Promise<void>((resolve) => scopeServer.close(() => resolve()))
    await isolated.restore()
  }
})
