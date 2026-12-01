// 手机上的重启只给一个入口（src/screens/devices/RestartDevice.tsx 的确认框、ManageSection.tsx 的 harness 运行设置）：
// 每一种状态里能真正发出重启的按钮只有一个，不出现“立即换上”和“强制重启”并排两个的情况。
// 手机没有桌面那样的“设备服务”一节（不在手机上升级设备服务），设备服务的重启只在这个确认框里。
// 这里按源码查：界面测试在手机上没有渲染环境，按分支数按钮最直接。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = (path) =>
  readFileSync(new URL(`../src/screens/devices/${path}`, import.meta.url), 'utf8')

/** 把 body 里每个 `return [...]` 分支切出来（到下一个分支或函数结尾） */
function branches(text) {
  return text.split(/\n\s+return \[/).slice(1)
}

test('设备服务重启确认框：每个状态最多一个发出重启的按钮', () => {
  const text = source('RestartDevice.tsx')
  const all = branches(text)
  assert.ok(all.length >= 5, '确认框应有询问、忙、完成、失败、进行中等几个分支')
  for (const branch of all) {
    const sends = branch.match(/send\('force'\)/g)?.length ?? 0
    assert.ok(sends <= 1, `一个分支里只能有一个强制重启：\n${branch.slice(0, 200)}`)
  }
  // 两个分支各有一个，且入口用固定的 testID
  assert.equal(text.match(/testID="restart:yes"/g)?.length, 1)
  assert.equal(text.match(/testID="restart:force"/g)?.length, 1)
})

test('harness 运行设置：设备页一行和独立页各一个重启按钮', () => {
  const text = source('ManageSection.tsx')
  const head = text.slice(text.indexOf('function HarnessHead'), text.indexOf('const belongsTo'))
  const [row, detail] = head.split('if (!detail) {')[1].split(/\n {2}return \(/)
  for (const [name, part] of [
    ['设备页一行', row],
    ['独立页', detail],
  ]) {
    const ids = part.match(/testID=\{`harness:\$\{harness\.id\}:restart`\}/g)?.length ?? 0
    assert.equal(ids, 1, `${name}应只有一个重启按钮`)
  }
})

test('harness 详情页：运行设置一页不再挂“需要重启”横幅，同屏只有一个重启', () => {
  const text = source('hconfig/HarnessSettingsScreen.tsx')
  assert.match(text, /ready\?\.restartRequired && shown !== 'runtime' \? \(\s*<RestartBanner/)
  // 横幅自己只有一个重启按钮
  const banner = text.slice(text.indexOf('function RestartBanner'))
  assert.equal(banner.match(/testID="hc:restart:now"/g)?.length, 1)
})
