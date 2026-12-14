import assert from 'node:assert/strict'
import test from 'node:test'
import { commandExecutionSummary } from '../src/acp-controls.mjs'

test('commandExecutionSummary 仅提取非空去空白后的 litchSummary', () => {
  assert.equal(
    commandExecutionSummary({ type: 'commandExecution', litchSummary: '检查分支状态' }),
    '检查分支状态',
  )
  assert.equal(commandExecutionSummary({ litchSummary: '  搜索配置文案  ' }), '搜索配置文案')
  assert.equal(commandExecutionSummary({ litchSummary: '   ' }), null)
  assert.equal(commandExecutionSummary({ litchSummary: '' }), null)
  assert.equal(commandExecutionSummary({ litchSummary: 123 }), null)
  assert.equal(commandExecutionSummary({}), null)
  assert.equal(commandExecutionSummary(null), null)
})
