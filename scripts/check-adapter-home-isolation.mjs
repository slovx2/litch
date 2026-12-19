// 端到端验证同一台机器同时运行两份不同 adapterHome 的完整设备服务（真实 Go 命令行 + 真实 packages/device + 真实 SQLite）：
//   1. 配置目录、锁文件（serve.lock）、控制通道（ctl.sock）、聚合面（device.sock / device.sock.r）完全隔离；
//   2. SQLite 数据库（device.sqlite、sessions.sqlite、tasks.sqlite、manager.sqlite、attachments.sqlite）各自独立，互不读写；
//   3. 浏览器桥接准备命令与配置目录按各自 adapterHome 隔离；
//   4. 在携带 homeA 的 LITCH_DEVICE_SOCKET 环境下启动 homeB，不发生串台；
//   5. device-stop --home <homeB> 只停 homeB，homeA 持续在线并正常响应。
//
//   node scripts/check-adapter-home-isolation.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocket } from 'ws'

const repo = fileURLToPath(new URL('..', import.meta.url))
const cliBin = join(
  repo,
  'bin',
  process.platform === 'win32' ? 'codex-harness-adapter.exe' : 'codex-harness-adapter',
)

function connectDevice(socketPath) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws+unix://${socketPath}:/`, { perMessageDeflate: false })
    let nextId = 1
    const pending = new Map()
    ws.once('error', (error) => reject(new Error(`连接 ${socketPath} 失败：${error.message}`)))
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString())
      if (message.method && message.id !== undefined) {
        ws.send(JSON.stringify({ id: message.id, error: { code: -32601, message: 'unsupported' } }))
      } else if (!message.method && message.id !== undefined) {
        const entry = pending.get(message.id)
        pending.delete(message.id)
        if (message.error) entry?.fail(new Error(`${entry.method}: ${message.error.message}`))
        else entry?.done(message.result)
      }
    })
    const call = (method, params = {}) =>
      new Promise((done, fail) => {
        const id = nextId++
        pending.set(id, { done, fail, method })
        ws.send(JSON.stringify({ id, method, params }))
      })
    ws.once('open', async () => {
      try {
        await call('initialize', {
          clientInfo: { name: 'litch-isolation-check', title: null, version: '0.0.0' },
          capabilities: {
            experimentalApi: true,
            requestAttestation: false,
            litchExtensions: ['harness', 'deviceSettings', 'deviceTasks', 'deviceService'],
          },
        })
        ws.send(JSON.stringify({ method: 'initialized' }))
        resolve({
          call,
          close() {
            ws.terminate()
          },
        })
      } catch (error) {
        ws.terminate()
        reject(error)
      }
    })
  })
}

function runCli(args, env) {
  const out = execFileSync(cliBin, args, {
    cwd: repo,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return JSON.parse(out.trim().split('\n').at(-1))
}

function stopHome(home, env) {
  try {
    return runCli(['device-stop', '--home', home, '--root', repo, '--node', process.execPath], env)
  } catch {
    return null
  }
}

export async function checkAdapterHomeIsolation() {
  assert.ok(existsSync(cliBin), `找不到已编译的命令行 ${cliBin}，请先运行 npm run build`)
  // 使用短路径，避免 Unix socket 路径超过 100 字节限制
  const root = mkdtempSync(join(tmpdir(), 'litch-dual-'))
  const fakeUserHome = join(root, 'u')
  const homeA = join(root, 'a')
  const homeB = join(root, 'b')
  const workDir = join(root, 'w')
  mkdirSync(fakeUserHome, { recursive: true })
  mkdirSync(workDir, { recursive: true })

  const baseEnv = {
    ...process.env,
    HOME: fakeUserHome,
    CODEX_HOME: join(fakeUserHome, 'codex'),
    CLAUDE_CONFIG_DIR: join(fakeUserHome, 'claude'),
    CHA_LANG: 'en',
  }
  delete baseEnv.LITCH_DEVICE_SOCKET

  let clientA = null
  let clientB = null
  try {
    // 1. 启动第一份设备服务（homeA）
    const startedA = runCli(
      ['device-start', '--ssh=off', '--home', homeA, '--root', repo, '--node', process.execPath],
      baseEnv,
    )
    assert.equal(startedA.ready, true)
    assert.equal(startedA.started, true)
    assert.equal(startedA.socket, join(homeA, 'device', 'device.sock'))

    // 2. 故意在环境里带上 homeA 的 LITCH_DEVICE_SOCKET 启动第二份设备服务（homeB），验证不串台
    const startedB = runCli(
      ['device-start', '--ssh=off', '--home', homeB, '--root', repo, '--node', process.execPath],
      { ...baseEnv, LITCH_DEVICE_SOCKET: startedA.socket },
    )
    assert.equal(startedB.ready, true)
    assert.equal(startedB.started, true)
    assert.equal(startedB.socket, join(homeB, 'device', 'device.sock'))
    assert.notEqual(startedA.pid, startedB.pid, '两份 adapterHome 应运行在独立常驻进程中')
    assert.notEqual(startedA.socket, startedB.socket)

    // 3. 验证各自目录下存在独立的锁、控制通道、聚合面套接字与 SQLite 数据库
    for (const home of [homeA, homeB]) {
      const deviceDir = join(home, 'device')
      for (const file of [
        'serve.lock',
        'ctl.sock',
        'device.sock',
        'device.sock.r',
        'service.json',
        'device.sqlite',
        'sessions.sqlite',
        'tasks.sqlite',
        'manager.sqlite',
        'attachments.sqlite',
      ]) {
        assert.ok(existsSync(join(deviceDir, file)), `${home} 缺少隔离文件 device/${file}`)
      }
    }

    // 4. 同时连接两份聚合面，校验 runtime/info、设备设置、定时任务数据库与远程 Chrome 命令均完全隔离
    clientA = await connectDevice(startedA.socket)
    clientB = await connectDevice(startedB.socket)

    const [infoA, infoB] = await Promise.all([
      clientA.call('runtime/info', {}),
      clientB.call('runtime/info', {}),
    ])
    assert.equal(infoA.device.service.pid, startedA.pid)
    assert.equal(infoB.device.service.pid, startedB.pid)

    if (process.platform === 'linux' && infoA.device.remoteChrome && infoB.device.remoteChrome) {
      assert.ok(
        infoA.device.remoteChrome.prepareCommand.includes(homeA) &&
          !infoA.device.remoteChrome.prepareCommand.includes(homeB),
        `homeA remoteChrome 命令应绑定 homeA：${infoA.device.remoteChrome.prepareCommand}`,
      )
      assert.ok(
        infoB.device.remoteChrome.prepareCommand.includes(homeB) &&
          !infoB.device.remoteChrome.prepareCommand.includes(homeA),
        `homeB remoteChrome 命令应绑定 homeB：${infoB.device.remoteChrome.prepareCommand}`,
      )
    }

    // 5. 修改 homeA 的设备设置（经控制通道写 <homeA>/device/settings.json），确认 homeB 不受影响
    const settingsA0 = await clientA.call('litch/device/settings/read', {})
    const settingsB0 = await clientB.call('litch/device/settings/read', {})
    assert.equal(settingsA0.snapshot.values['processes.limit'], 32)
    assert.equal(settingsB0.snapshot.values['processes.limit'], 32)

    await clientA.call('litch/device/settings/write', {
      expectedVersion: settingsA0.snapshot.version,
      edits: [{ key: 'processes.limit', value: 40 }],
    })
    const settingsA1 = await clientA.call('litch/device/settings/read', {})
    const settingsB1 = await clientB.call('litch/device/settings/read', {})
    assert.equal(settingsA1.snapshot.values['processes.limit'], 40)
    assert.equal(settingsB1.snapshot.values['processes.limit'], 32)
    assert.ok(existsSync(join(homeA, 'device', 'settings.json')))
    assert.ok(!existsSync(join(homeB, 'device', 'settings.json')))
    const savedA = JSON.parse(readFileSync(join(homeA, 'device', 'settings.json'), 'utf8'))
    assert.equal(savedA.values['processes.limit'], 40)

    // 6. 在 homeA 写入定时任务（tasks.sqlite），确认 homeB 的 tasks.sqlite 看不到它
    const createdTask = await clientA.call('litch/task/create', {
      name: 'isolation-task-a',
      prompt: 'check isolation',
      schedule: { type: 'interval', minutes: 60 },
      timezone: 'UTC',
      status: 'paused',
      target: {
        kind: 'newThread',
        harness: 'pi',
        cwd: workDir,
        workspaceId: null,
        settings: { model: null, effort: null, permission: null },
      },
    })
    assert.equal(createdTask.task.name, 'isolation-task-a')
    const [tasksA, tasksB] = await Promise.all([
      clientA.call('litch/task/list', {}),
      clientB.call('litch/task/list', {}),
    ])
    assert.equal(tasksA.data.length, 1)
    assert.equal(tasksA.data[0].name, 'isolation-task-a')
    assert.equal(tasksB.data.length, 0, 'homeB 不应看到 homeA 的 tasks.sqlite 记录')

    // 7. 断开并停止 homeB，确认 homeA 不受任何影响且可持续读写
    clientB.close()
    clientB = null
    const stoppedB = runCli(
      ['device-stop', '--home', homeB, '--root', repo, '--node', process.execPath],
      baseEnv,
    )
    assert.equal(stoppedB.result, 'stopped')
    assert.equal(stoppedB.pid, startedB.pid)

    const infoAAfter = await clientA.call('runtime/info', {})
    assert.equal(infoAAfter.device.service.pid, startedA.pid)
    const tasksAAfter = await clientA.call('litch/task/list', {})
    assert.equal(tasksAAfter.data.length, 1)

    // 8. 断开并停止 homeA
    clientA.close()
    clientA = null
    const stoppedA = runCli(
      ['device-stop', '--home', homeA, '--root', repo, '--node', process.execPath],
      baseEnv,
    )
    assert.equal(stoppedA.result, 'stopped')
    assert.equal(stoppedA.pid, startedA.pid)

    return {
      ok: true,
      homeA: { pid: startedA.pid, socket: startedA.socket },
      homeB: { pid: startedB.pid, socket: startedB.socket },
      verified: [
        'locks-and-sockets-isolated',
        'sqlite-databases-isolated',
        'control-settings-isolated',
        'tasks-db-isolated',
        'env-socket-not-leaked',
        'independent-device-stop',
      ],
    }
  } finally {
    clientA?.close()
    clientB?.close()
    stopHome(homeB, baseEnv)
    stopHome(homeA, baseEnv)
    rmSync(root, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await checkAdapterHomeIsolation()
  console.log(JSON.stringify(report, null, 2))
}
