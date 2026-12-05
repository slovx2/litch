// 看板读取出错条的那句话（manager/board-error.ts）：离线、超时、其他分开说，不露异常名和方法名，原话另给。
// 跑法：npm run test --prefix packages/ui（Node 直接读 .ts，不用先构建）。
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { boardErrorText } = await import('../src/manager/board-error.ts')
const { translator } = await import('../src/i18n/index.ts')

const zh = translator('zh-CN')
const en = translator('en')
const timeout = { code: 'timeout', message: 'litch/manager/board/summary 在 30000 毫秒内未响应' }

test('读取超时：说“看板读取超时”，方法名和毫秒数只在原话里', () => {
  const said = boardErrorText(timeout, zh)
  assert.equal(said.text, '看板读取超时')
  assert.equal(said.detail, timeout.message)
  assert.equal(said.code, 'timeout')
  assert.doesNotMatch(said.text, /RpcAbortError|litch\/manager/)
  assert.equal(boardErrorText(timeout, en).text, 'Loading the board timed out')
})

test('设备没连上与其他错误分开说；设备给了两种语言的原因就按当前语言说', () => {
  assert.equal(
    boardErrorText({ code: 'offline', message: '连接已关闭' }, zh).text,
    '设备没连上，看板没读到',
  )
  const other = boardErrorText({ code: 'internal', message: 'boom' }, zh)
  assert.equal(other.text, '看板读取失败')
  assert.equal(other.detail, 'boom')
  const reason = {
    code: 'notFound',
    message: 'Unknown manager',
    said: { 'zh-CN': '经理不存在', en: 'Manager not found' },
  }
  assert.equal(boardErrorText(reason, zh).text, '看板读取失败：经理不存在')
  assert.equal(boardErrorText(reason, en).text, 'Couldn’t load the board: Manager not found')
  assert.equal(boardErrorText(reason, en).detail, 'Unknown manager')
})

test('界面自己写好的一句话原样给，不另加原话', () => {
  assert.deepEqual(boardErrorText('标题不能为空', zh), {
    text: '标题不能为空',
    detail: null,
    code: null,
  })
})
