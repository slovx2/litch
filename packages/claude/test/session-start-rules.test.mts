// 核对统一定义经过本引擎展开后，授权范围与额度仍完整交给模型。
import assert from 'node:assert/strict'
import test from 'node:test'
import { sessionTools } from '../../protocol/src/client-tools-sessions.mjs'
import { dynamicToolInstructions, dynamicToolSpecs } from '../src/dynamic-tools.mjs'

test('已授权子会话的授权规则和独立额度进入 claude 工具说明及 instructions', () => {
  for (const cards of [true, false]) {
    const namespace = sessionTools(true, cards)
    const start = dynamicToolSpecs([namespace]).find(
      (tool) => tool.namespace === 'litch_sessions' && tool.name === 'start',
    )
    assert.ok(start)
    assert.match(start.description, /any turn/)
    assert.match(start.description, /16 direct starts/)
    assert.match(start.description, /8 direct children/)
    assert.match(start.description, /24 running or starting sessions/)
    assert.doesNotMatch(start.description, /[\u4e00-\u9fff]/)
    const rules = dynamicToolInstructions([namespace]) ?? ''
    assert.match(rules, /including wake, reminder and scheduled turns/)
    assert.match(rules, cards ? /if unsure, use initiation/ : /if unsure, ask the user/)
    // 统一权限契约：继承父会话，只能降低；用户确认也不能越过父权限上限。
    // 只在 start 的说明里写全（规则里只指回 start），两处都写会让同一条规则在每次请求里带两遍
    assert.match(start.description, /Sub-sessions inherit the parent permission/)
    assert.match(start.description, /may use a lower supported level, never a higher one/)
    assert.match(rules, /The start tool lists the limits and the permission ceiling/)
    assert.doesNotMatch(rules, /Sub-sessions inherit the parent permission/)
    for (const text of [start.description, rules])
      assert.doesNotMatch(text, /Wider sandbox access still requires confirmation/)
  }
})
