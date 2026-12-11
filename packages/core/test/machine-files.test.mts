// litch_machine 的 read_file、write_file、list_dir 和访问范围：对着假机器（machine-kit.test.mts）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MACHINE_LIMITS } from '../../protocol/src/client-tools-machine.mjs'
import {
  MACHINE_APPROVAL_DEFERRED_READ_BYTES,
  MACHINE_APPROVAL_DEFERRED_WRITE_BYTES,
} from '../../protocol/src/machine-approvals.mjs'
import { createMachineExecutor } from '../src/device/machine/executor.mjs'
import { fakeClock } from './helpers.mjs'
import { FakeMachine, fakeContext, textOf } from './machine-kit.test.mjs'

function world(denied: string[] = []) {
  const time = fakeClock()
  const desktop = new FakeMachine('desktop', 'desktop')
  const session = new FakeMachine('session', 'session', {
    system: 'Linux x86_64',
    home: '/home/dev',
  })
  const executor = createMachineExecutor({ clock: time.clock })
  const ctx = fakeContext([desktop, session], { denied })
  return { desktop, session, executor, ...ctx }
}

test('read_file：小文件原样回，审批按 read 问；offset、length 切一段并说接着从哪读', async () => {
  const { desktop, executor, context, asks, logs } = world()
  desktop.fs.file('/Users/dev/notes.txt', 'line one\nline two\n')
  const whole = await executor.call('read_file', { path: '~/notes.txt' }, context)
  assert.equal(textOf(whole), '/Users/dev/notes.txt (18 bytes)\nline one\nline two\n')
  assert.equal(asks[0]?.class, 'read')
  assert.deepEqual(
    { action: asks[0]?.ask.action, path: asks[0]?.ask.path },
    { action: 'read', path: '/Users/dev/notes.txt' },
  )
  const part = await executor.call(
    'read_file',
    { path: '/Users/dev/notes.txt', offset: 5, length: 3 },
    context,
  )
  assert.equal(textOf(part), '/Users/dev/notes.txt: bytes 5-8 of 18; continue with offset 8\none')
  assert.deepEqual(logs[0], {
    tool: 'read_file',
    summary: '/Users/dev/notes.txt',
    result: 'ok',
    flagged: false,
  })
  // 小文件走 fs/readFile，不起读段的脚本
  assert.equal(desktop.scripts.readRange ?? 0, 0)
})

test('read_file：大文件只读那一段（脚本），切开的 UTF-8 字符不要；默认最多读 readBytes', async () => {
  const { desktop, executor, context } = world()
  const text = '汉'.repeat(500_000) // 150 万字节
  desktop.fs.file('/Users/dev/big.txt', text)
  const first = textOf(await executor.call('read_file', { path: '~/big.txt' }, context))
  assert.equal(desktop.scripts.readRange, 1)
  const head = first.slice(0, first.indexOf('\n'))
  // 262144 不是 3 的倍数：末尾切开的那个字不要
  assert.equal(head, `/Users/dev/big.txt: bytes 0-262143 of 1500000; continue with offset 262143`)
  assert.equal(first.slice(head.length + 1), '汉'.repeat(262143 / 3))
  const middle = textOf(
    await executor.call('read_file', { path: '~/big.txt', offset: 1, length: 10 }, context),
  )
  assert.equal(middle, '/Users/dev/big.txt: bytes 3-9 of 1500000; continue with offset 9\n汉汉')
  const past = await executor.call('read_file', { path: '~/big.txt', offset: 2_000_000 }, context)
  assert.match(textOf(past), /\[litch:invalid\] offset 2000000 is past the end/)
  assert.ok(MACHINE_LIMITS.readBytes === 262144)
})

test('read_file：图片作为图片给，别的二进制只报大小类型；目录、不存在的照实说', async () => {
  const { desktop, executor, context } = world()
  desktop.fs.file('/Users/dev/shot.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
  desktop.fs.file('/Users/dev/blob.dat', new Uint8Array([1, 2, 0, 3, 4]))
  desktop.fs.file('/Users/dev/a.zip', 'PK')
  desktop.fs.mkdirp('/Users/dev/src')
  const image = await executor.call('read_file', { path: '~/shot.png' }, context)
  assert.equal(image.contentItems[1]?.type, 'inputImage')
  assert.equal(
    (image.contentItems[1] as { imageUrl: string }).imageUrl,
    'data:image/png;base64,iVBORwABAg==',
  )
  assert.match(
    textOf(await executor.call('read_file', { path: '~/blob.dat' }, context)),
    /binary file \(application\/octet-stream\), 5 bytes.*use copy/,
  )
  assert.match(
    textOf(await executor.call('read_file', { path: '~/a.zip' }, context)),
    /binary file \(application\/zip\)/,
  )
  assert.match(
    textOf(await executor.call('read_file', { path: '~/src' }, context)),
    /\[litch:invalid\].*is a folder; use list_dir/,
  )
  assert.match(
    textOf(await executor.call('read_file', { path: '~/nope' }, context)),
    /\[litch:failed\].*does not exist/,
  )
  assert.match(
    textOf(await executor.call('read_file', { path: 'rel/x' }, context)),
    /\[litch:invalid\] path must be an absolute path/,
  )
})

test('write_file：create 建父目录、已有就失败；overwrite 覆盖；append 接在后面；审批按 mutate', async () => {
  const { desktop, executor, context, asks } = world()
  const created = await executor.call(
    'write_file',
    { path: '~/new/deep/a.txt', content: '你好' },
    context,
  )
  assert.equal(textOf(created), 'Wrote 6 bytes to /Users/dev/new/deep/a.txt (created).')
  assert.equal(desktop.fs.text('/Users/dev/new/deep/a.txt'), '你好')
  assert.equal(asks[0]?.class, 'mutate')
  assert.equal(asks[0]?.ask.action, 'write')
  const again = await executor.call(
    'write_file',
    { path: '~/new/deep/a.txt', content: 'x' },
    context,
  )
  assert.match(textOf(again), /\[litch:invalid\].*already exists; use mode overwrite or append/)
  await executor.call(
    'write_file',
    { path: '~/new/deep/a.txt', content: 'one\n', mode: 'overwrite' },
    context,
  )
  const appended = await executor.call(
    'write_file',
    { path: '~/new/deep/a.txt', content: 'two\n', mode: 'append' },
    context,
  )
  assert.match(textOf(appended), /appended to/)
  assert.equal(desktop.fs.text('/Users/dev/new/deep/a.txt'), 'one\ntwo\n')
  assert.equal(desktop.scripts.append, 1)
  desktop.fs.mkdirp('/Users/dev/dir')
  assert.match(
    textOf(
      await executor.call(
        'write_file',
        { path: '~/dir', content: 'x', mode: 'overwrite' },
        context,
      ),
    ),
    /is a folder/,
  )
  assert.match(
    textOf(
      await executor.call('write_file', { path: '~/x', content: 'x', mode: 'replace' }, context),
    ),
    /mode must be/,
  )
})

test('list_dir：名字、类型、大小、时间，按深度往下；链接写指向；禁止位置列出但不往下', async () => {
  const { desktop, executor, context, asks } = world(['~/.ssh'])
  desktop.fs.file('/Users/dev/proj/a.txt', 'hello')
  desktop.fs.file('/Users/dev/proj/src/main.ts', 'x')
  desktop.fs.file('/Users/dev/proj/src/deep/more.ts', 'y')
  desktop.fs.link('/Users/dev/proj/link', '/tmp/elsewhere')
  desktop.fs.file('/Users/dev/.ssh/id_ed25519', 'secret')
  const one = textOf(await executor.call('list_dir', { path: '~/proj' }, context))
  assert.equal(asks[0]?.class, 'read')
  assert.equal(asks[0]?.ask.action, 'list')
  assert.match(one, /^\/Users\/dev\/proj: 3 entries, depth 1/)
  assert.match(one, /file +5 +2023-11-14T22:13:20Z +a\.txt/)
  assert.match(one, /link +- +\S+ +link -> \/tmp\/elsewhere/)
  assert.match(one, /dir +- +\S+ +src\//)
  assert.doesNotMatch(one, /main\.ts/)
  const two = textOf(await executor.call('list_dir', { path: '~/proj', depth: 2 }, context))
  assert.match(two, /src\/main\.ts/)
  assert.match(two, /src\/deep\//)
  assert.doesNotMatch(two, /more\.ts/)
  const home = textOf(await executor.call('list_dir', { path: '~', depth: 3 }, context))
  assert.match(home, /\.ssh\/ +\[blocked: not listed\]/)
  assert.doesNotMatch(home, /id_ed25519/)
  assert.match(home, /proj\/src\/main\.ts/)
  assert.match(
    textOf(await executor.call('list_dir', { path: '~/proj/a.txt' }, context)),
    /is not a folder/,
  )
  assert.match(
    textOf(await executor.call('list_dir', { path: '~', depth: 4 }, context)),
    /depth must be an integer from 1 to 3/,
  )
})

test('禁止位置：直接回 blocked、不弹卡片，写明是哪条；经符号链接、换大小写也挡；不存在的路径按最近的祖先算', async () => {
  const { desktop, executor, context, asks, logs } = world(['~/.ssh', '~/.codex/auth.json'])
  desktop.fs.file('/Users/dev/.ssh/id_ed25519', 'secret')
  desktop.fs.file('/Users/dev/.codex/auth.json', '{}')
  desktop.fs.file('/Users/dev/.codex/config.toml', 'model = "x"')
  desktop.fs.link('/Users/dev/proj/keys', '/Users/dev/.ssh')
  desktop.fs.link('/Users/dev/innocent.txt', '/Users/dev/.codex/auth.json')
  const cases: [string, Record<string, unknown>, string][] = [
    ['read_file', { path: '~/.ssh/id_ed25519' }, '~/.ssh'],
    ['read_file', { path: '~/proj/keys/id_ed25519' }, '~/.ssh'],
    ['read_file', { path: '~/innocent.txt' }, '~/.codex/auth.json'],
    ['read_file', { path: '~/.SSH/id_ed25519' }, '~/.ssh'],
    ['read_file', { path: '~/proj/../.ssh/id_ed25519' }, '~/.ssh'],
    ['write_file', { path: '~/.ssh/authorized_keys', content: 'ssh-ed25519 AAA' }, '~/.ssh'],
    ['write_file', { path: '~/proj/keys/new/deeper/x', content: 'x' }, '~/.ssh'],
    ['list_dir', { path: '~/proj/keys' }, '~/.ssh'],
  ]
  for (const [tool, args, rule] of cases) {
    const response = await executor.call(tool, args, context)
    assert.equal(response.success, false, `${tool} ${JSON.stringify(args)}`)
    const text = textOf(response)
    assert.match(text, /^\[litch:blocked\]/, text)
    assert.ok(text.includes(`"${rule}"`), text)
  }
  assert.equal(asks.length, 0)
  assert.ok(logs.every((one) => one.result === 'blocked'))
  assert.equal(desktop.fs.resolve('/Users/dev/.ssh/authorized_keys').node, undefined)
  // 同一目录里没被禁止的照常
  const fine = await executor.call('read_file', { path: '~/.codex/config.toml' }, context)
  assert.equal(fine.success, true, textOf(fine))
})

test('访问范围只管桌面端：别的机器上的同名路径照常；全放开时什么都不挡', async () => {
  const { session, executor, context } = world(['~/.ssh'])
  session.fs.file('/home/dev/.ssh/config', 'Host *')
  const remote = await executor.call(
    'read_file',
    { path: '~/.ssh/config', machine: 'session' },
    context,
  )
  assert.equal(remote.success, true, textOf(remote))
  const open = world([])
  open.desktop.fs.file('/Users/dev/.ssh/config', 'Host *')
  const allowed = await open.executor.call('read_file', { path: '~/.ssh/config' }, open.context)
  assert.equal(allowed.success, true, textOf(allowed))
})

test('无人值守异步预检：read_file 支持 64 KB 文本，超限或图片给出明确提示，write_file 超 4 KiB 给出明确提示', async () => {
  const { desktop, executor, context, asks } = world()
  context.deferred = true
  desktop.fs.file('/Users/dev/mid.txt', '汉'.repeat(5800)) // 17.4 KB UTF-8
  desktop.fs.file('/Users/dev/exact64k.txt', 'a'.repeat(MACHINE_APPROVAL_DEFERRED_READ_BYTES))
  desktop.fs.file('/Users/dev/over64k.txt', 'b'.repeat(70_000))
  desktop.fs.file('/Users/dev/shot.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))

  await executor.call('read_file', { path: '~/mid.txt', length: 20_000 }, context)
  assert.ok(asks.at(-1)?.fingerprint, '17 KB 文件应生成异步审批指纹')
  assert.equal(asks.at(-1)?.deferredUnsupported, undefined)

  await executor.call('read_file', { path: '~/exact64k.txt' }, context)
  assert.ok(asks.at(-1)?.fingerprint, '正好 64 KB 文件不传 length 也应生成指纹')
  assert.equal(asks.at(-1)?.deferredUnsupported, undefined)

  await executor.call(
    'read_file',
    { path: '~/over64k.txt', offset: 0, length: MACHINE_APPROVAL_DEFERRED_READ_BYTES },
    context,
  )
  assert.ok(asks.at(-1)?.fingerprint, '大文件按 64 KB 分片读取应生成指纹')
  assert.equal(asks.at(-1)?.deferredUnsupported, undefined)

  await executor.call('read_file', { path: '~/over64k.txt', length: 70_000 }, context)
  assert.equal(asks.at(-1)?.fingerprint, undefined)
  assert.match(asks.at(-1)?.deferredUnsupported ?? '', /64 KB.*65536.*offset.*length.*copy/)

  await executor.call('read_file', { path: '~/shot.png' }, context)
  assert.equal(asks.at(-1)?.fingerprint, undefined)
  assert.match(asks.at(-1)?.deferredUnsupported ?? '', /image.*read_file.*litch_machine\.copy/)

  await executor.call(
    'write_file',
    { path: '~/big-write.txt', content: 'x'.repeat(MACHINE_APPROVAL_DEFERRED_WRITE_BYTES + 1) },
    context,
  )
  assert.equal(asks.at(-1)?.fingerprint, undefined)
  assert.match(asks.at(-1)?.deferredUnsupported ?? '', /4 KiB.*litch_machine\.copy/)
})
