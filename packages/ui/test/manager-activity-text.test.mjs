// 经理最近动态：设备记的固定英文原因按界面语言显示，经理或用户写的原因照原文。
// 固定原因要真的出现在设备源码里（设备改了措辞，这里的对照表就得跟着改）。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { en } from '../src/i18n/en.ts'
import { translator } from '../src/i18n/index.ts'
import { zhCN } from '../src/i18n/zh-CN.ts'
import { MANAGER_FIXED_REASONS, managerActivityText } from '../src/manager/activity-text.ts'

const device = join(import.meta.dirname, '../../device/src')
const source = readdirSync(device)
  .filter((name) => name.endsWith('.mts'))
  .map((name) => readFileSync(join(device, name), 'utf8'))
  .join('\n')

test('固定原因换成界面语言，其余照原文', () => {
  const zh = translator('zh-CN')
  const english = translator('en')
  assert.equal(managerActivityText('Situation updated', zh), '更新了当前情况')
  assert.equal(managerActivityText('Situation updated', english), 'Situation updated')
  assert.equal(managerActivityText('Todo added', zh), '新增待办')
  assert.equal(managerActivityText('用户说目前没法稳定复现', zh), '用户说目前没法稳定复现')
  assert.equal(managerActivityText('Situation updated by hand', zh), 'Situation updated by hand')
})

test('每条固定原因都在设备源码里，两种语言都有文案', () => {
  for (const [reason, key] of Object.entries(MANAGER_FIXED_REASONS)) {
    assert.ok(source.includes(`'${reason}'`), `设备源码里没有 ${reason}`)
    assert.ok(zhCN[key], `缺中文 ${key}`)
    assert.ok(en[key], `缺英文 ${key}`)
  }
})
