// 设备进程启动失败必须退出：拉起它的 start 在等它就绪或退出，进程挂着不退，start 就一直等下去。
// 曾经出过：图片库 worker 挂监听前先 unref，监听又把它 ref 上；Windows 上启动时报错后进程不退。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { tempDir } from './helpers.mjs'

const SRC = join(import.meta.dirname, '../src')

/** 跑一段脚本，等它自己退出；超时就杀掉并报“没退” */
function exits(args: string[], env: NodeJS.ProcessEnv, limitMs: number) {
  return new Promise<{ code: number | null; stderr: string; ms: number } | null>((resolve) => {
    const started = Date.now()
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
    })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve(null)
    }, limitMs)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve({ code, stderr, ms: Date.now() - started })
    })
  })
}

test('图片库开着时没有别的事要做，进程照常退出', async () => {
  const root = tempDir()
  // 写成文件跑（--eval 的脚本复现不出来）
  const file = join(root, 'idle.mjs')
  writeFileSync(
    file,
    `import { ToolImages } from ${JSON.stringify(pathToFileURL(join(SRC, 'tool-images.mjs')).href)}
new ToolImages(${JSON.stringify(join(root, 'media'))}, () => true)\n`,
  )
  const result = await exits([file], process.env, 10_000)
  assert.ok(result, '图片库的 worker 不能拦着进程退出')
  assert.equal(result.code, 0)
})

test('设备进程启动失败（聚合面地址被占）：报出原因后退出', async () => {
  const root = tempDir()
  const windows = process.platform === 'win32'
  const path = windows ? `\\\\.\\pipe\\litch-startup-exit-${randomUUID()}` : join(root, 'd.sock')
  const holder = net.createServer()
  await new Promise<void>((resolve) => holder.listen(path, resolve))
  try {
    const result = await exits(
      [
        join(SRC, 'main.mjs'),
        '--listen',
        windows ? `pipe://${path}` : `unix://${path}`,
        '--state',
        join(root, 'device'),
      ],
      { ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: join(root, 'codex') },
      20_000,
    )
    assert.ok(result, '启动失败后进程没有退出')
    assert.notEqual(result.code, 0)
    assert.match(result.stderr, /已经有进程在监听/)
  } finally {
    holder.close()
  }
})
