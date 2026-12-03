import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  EXTERNAL_METHOD,
  EXTERNAL_SOURCES_EXTENSION,
} from '../../protocol/src/external-sources.mjs'
import { FEISHU_EXTENSION, FEISHU_METHOD } from '../../protocol/src/feishu.mjs'
import { ExternalPrivateFiles } from '../src/external/secrets-files.mjs'
import { rig, tempDir } from './helpers.mjs'

const windows = { skip: process.platform !== 'win32' }

test('Windows 私有文件在 ACL 准备前拒绝访问，准备后可以原子替换', windows, async (t) => {
  const root = tempDir()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = new ExternalPrivateFiles(join(root, 'private'))
  assert.throws(() => files.write('secret', 'first'), /external_private_acl_unavailable/)
  await files.prepare()
  files.write('secret', 'first')
  files.write('secret', 'second')
  assert.equal(files.read('secret'), 'second')
  assert.deepEqual(files.keys(), ['secret'])
})

for (const [feature, directory, failed, healthy] of [
  ['GitHub', 'external-credentials', EXTERNAL_METHOD.ownerGet, FEISHU_METHOD.appList],
  ['飞书', 'feishu-credentials', FEISHU_METHOD.appList, EXTERNAL_METHOD.ownerGet],
] as const) {
  test(`Windows ${feature} 私有目录无法准备时，聚合面和另一个功能仍可用`, windows, async () => {
    const stateDir = tempDir()
    const collision = join(stateDir, directory)
    writeFileSync(collision, 'fixture')
    const logs: string[] = []
    const device = rig(
      {},
      {},
      { stateDir, external: {}, feishu: {}, log: (line) => logs.push(line) },
    )
    const client = device.connect()
    try {
      await client.initialize(['harness', EXTERNAL_SOURCES_EXTENSION, FEISHU_EXTENSION])
      assert.deepEqual((await client.call('runtime/info')).harnesses, [])
      assert.equal((await client.fails(failed)).message, 'external_private_acl_unavailable')
      assert.ok(await client.call(healthy))
      assert.ok(
        logs.some((line) =>
          new RegExp(`${feature}.*external_private_acl_unavailable.*${directory}`).test(line),
        ),
      )
      assert.equal(readFileSync(collision, 'utf8'), 'fixture')
    } finally {
      client.close()
      await device.close()
    }
  })
}
