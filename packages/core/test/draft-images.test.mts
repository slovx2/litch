import assert from 'node:assert/strict'
import test from 'node:test'
import { DRAFT_IMAGE_LIMIT, type DraftImageEntries, DraftImages } from '../src/draft-images.mjs'

const image = { url: 'data:image/png;base64,AAAA', name: '截图.png' }
test('图片草稿跨实例还原，发送清空后删除持久文件，不影响其他草稿', () => {
  let disk: DraftImageEntries | null = null
  const storage = {
    read: () => disk && structuredClone(disk),
    write: (entries: DraftImageEntries) => {
      disk = structuredClone(entries)
    },
    remove: () => {
      disk = null
    },
  }
  const first = new DraftImages(storage)
  assert.equal(first.save('a', [image]), null)
  first.save('b', [image])
  const reopened = new DraftImages(storage)
  assert.deepEqual(reopened.load('a'), [image])
  reopened.save('a', [])
  assert.deepEqual(new DraftImages(storage).load('a'), [])
  assert.deepEqual(new DraftImages(storage).load('b'), [image])
  reopened.save('b', [])
  assert.equal(disk, null)
})

test('超过总上限不丢当前内存图片、不淘汰其他草稿，旧版本不再重现', () => {
  let disk: DraftImageEntries | null = null
  const drafts = new DraftImages({
    read: () => disk,
    write: (entries) => {
      disk = entries
    },
    remove: () => {
      disk = null
    },
  })
  drafts.save('a', [image])
  drafts.save('b', [image])
  const huge = { ...image, url: `data:image/png;base64,${'A'.repeat(DRAFT_IMAGE_LIMIT)}` }
  assert.equal(drafts.save('a', [huge]), 'limit')
  assert.deepEqual(disk, [['b', [image]]])
  assert.equal(drafts.load('a')[0], huge)
  assert.equal(drafts.save('a', [image]), null)
})

test('总上限按完整 JSON 的 UTF-8 字节计算，保留历史字段与转义，刚好等于可存、多一字节拒绝', () => {
  const old = { url: `${image.url}"\\\n\u0000雪📷`, name: null, extra: '旧字段' }
  const history: DraftImageEntries = [['旧会话', [old]]]
  let disk = history
  const drafts = new DraftImages({
    read: () => history,
    write: (entries) => {
      disk = entries
    },
    remove: () => assert.fail('其他会话应保留'),
  })
  const key = '设备\n"会话"'
  const part = { ...image, name: '照片📷\t\\\ud800.png' }
  // 只序列化小样本作为基准；复用相同的 ASCII 段填满预算，避免测试分配整份大 JSON。
  const count = 16
  const base = Buffer.byteLength(JSON.stringify([...history, [key, Array(count).fill(part)]]))
  const room = DRAFT_IMAGE_LIMIT - base
  const url = part.url + 'A'.repeat(Math.floor(room / count))
  const photos = Array(count).fill({ ...part, url })
  photos[0] = { ...part, url: url + 'A'.repeat(room % count) }
  assert.equal(drafts.save(key, photos), null)
  assert.equal(disk[1]?.[1], photos)
  assert.equal(
    drafts.save(key, [{ ...photos[0], name: `${part.name}!` }, ...photos.slice(1)]),
    'limit',
  )
  assert.deepEqual(disk, history)
})

test('磁盘写入失败可明确提示且当前草稿仍然可发送', () => {
  const drafts = new DraftImages({
    read: () => null,
    write: () => {
      throw new Error('disk full')
    },
    remove() {},
  })
  assert.equal(drafts.save('a', [image]), 'write')
  assert.deepEqual(drafts.load('a'), [image])
})
