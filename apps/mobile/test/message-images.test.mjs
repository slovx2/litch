import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { MessageImages } from '../src/detail/media/message-images.ts'

const MiB = 1024 * 1024
function ready(path, bytes = 3, format = 'image') {
  return { kind: 'ready', path, format, bytes, dataBase64: Buffer.alloc(bytes).toString('base64') }
}

function fixture(read = ready) {
  const calls = []
  const images = new MessageImages(async (path) => {
    calls.push(path)
    return read(path)
  })
  const decode = async (path, width = 100, height = 100, manual = false) => {
    images.load(path, manual)
    await tick()
    const job = images.current()
    assert.equal(job?.path, path)
    const allowed = images.authorize(job, width, height)
    if (allowed) images.complete(job, { uri: `thumb:${path}`, ratio: width / height })
    await tick()
    return allowed
  }
  return { images, calls, decode }
}

test('六图总成本超出通用缓存：往返滚动、重复引用只读一次，始终能查看对应原图', async () => {
  const { images, calls, decode } = fixture((path) => ready(path, 2_300_000))
  const paths = ['0', '1', '2', '3', '4', '5']
  for (const [i, path] of paths.entries()) {
    assert.ok(await decode(path, i % 2 ? 1672 : 1536, i % 2 ? 941 : 1024))
  }
  for (const path of [...paths.toReversed(), ...paths, ...paths.toReversed()]) {
    images.load(path)
    assert.equal(images.state(path).data.path, path)
    assert.equal(images.state(path).uri, `thumb:${path}`)
  }
  assert.deepEqual(calls, paths)
})

test('恰好 1000 万可自动预览；之后只读取点选图，手动允许 10–20M 位图但不放宽 SVG', async () => {
  const { images, calls, decode } = fixture((path) =>
    ready(path, 3, path === 'svg' ? 'svg' : 'image'),
  )
  assert.ok(await decode('a', 4000, 2500))
  for (const path of ['b', 'c', 'svg', 'bomb']) images.load(path)
  await tick()
  assert.deepEqual(calls, ['a'])
  assert.equal(images.state('c'), 'manual')
  assert.ok(await decode('c', 5000, 4000, true))
  assert.equal(images.state('b'), 'manual')
  assert.deepEqual(calls, ['a', 'c'])
  assert.equal(await decode('svg', 2001, 2000, true), false)
  assert.equal(await decode('bomb', 5001, 4000, true), false)
  assert.equal(images.state('svg'), 'svgInvalid')
  assert.equal(images.state('bomb'), 'invalid')
  assert.equal(images.state('c').uri, 'thumb:c')
})

test('累计像素超一像素时保留已读数据；手动授权不影响其他图或新消息', async () => {
  const { images, calls, decode } = fixture()
  assert.ok(await decode('a', 3333, 3000))
  assert.equal(await decode('b', 1001, 1), false)
  assert.equal(images.state('b'), 'manual')
  assert.ok(await decode('b', 1001, 1, true))
  assert.ok(await decode('c', 1000, 1))
  assert.deepEqual(calls, ['a', 'b', 'c'])
  const next = fixture()
  assert.ok(await next.decode('b', 1001, 1))
  assert.deepEqual(next.calls, ['b'])
})

test('字节跨线只借一次原图，后续图不自动读；手动失败不淘汰刚看过的图片', async () => {
  const { images, calls, decode } = fixture((path) => ready(path, path === 'b' ? 7 * MiB : 8 * MiB))
  await decode('a')
  await decode('b')
  for (const path of ['c', 'd', 'e', 'f']) images.load(path)
  await tick()
  assert.deepEqual(calls, ['a', 'b', 'c'])
  assert.equal(images.state('c'), 'manual')
  await decode('c', 100, 100, true)
  await decode('d', 100, 100, true)
  assert.equal(await decode('e', 5000, 5000, true), false)
  assert.equal(images.state('d').uri, 'thumb:d')
  assert.equal(images.state('f'), 'manual')
  assert.deepEqual(calls, ['a', 'b', 'c', 'd', 'e'])
  await decode('f', 100, 100, true)
  assert.equal(images.state('d'), 'manual')
  images.load('d')
  assert.deepEqual(calls, ['a', 'b', 'c', 'd', 'e', 'f'])
})

test('第十七张需显式点按；双击只发一次，单图硬限制失败没有重试循环', async () => {
  const { images, calls, decode } = fixture((path) =>
    path === '17' ? { kind: 'tooLarge', path, bytes: 9 * MiB, limit: 8 * MiB } : ready(path),
  )
  for (let i = 1; i <= 16; i++) await decode(String(i))
  images.load('17')
  images.load('18')
  await tick()
  assert.equal(calls.length, 16)
  images.load('17', true)
  images.load('17', true)
  await tick()
  assert.equal(images.state('17'), 'tooLarge')
  assert.equal(images.state('18'), 'manual')
  images.load('17', true)
  assert.equal(calls.length, 17)
})

test('后台不启动下一张，恢复不重复读；离页取消在途、排队和迟到的解码回调', async () => {
  let release, signal
  const calls = []
  const images = new MessageImages(async (path, abort) => {
    calls.push(path)
    if (path === 'b') {
      signal = abort
      await new Promise((resolve) => {
        release = resolve
      })
    }
    return ready(path)
  })
  images.setPaused(true)
  for (const path of ['a', 'a', 'b', 'c']) images.load(path)
  assert.deepEqual(calls, [])
  images.setPaused(false)
  await tick()
  const first = images.current()
  images.setPaused(true)
  images.complete(first, null)
  await tick()
  assert.deepEqual(calls, ['a'])
  images.setPaused(false)
  images.setPaused(false)
  assert.deepEqual(calls, ['a', 'b'])
  images.dispose()
  assert.ok(signal.aborted)
  release()
  await tick()
  assert.equal(images.authorize(first, 1, 1), false)
  assert.equal(images.current(), null)
  assert.equal(images.state('b'), undefined)
  assert.deepEqual(calls, ['a', 'b'])
})
