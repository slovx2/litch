// 交给模型前的清理（prompt-text.mts）：经理设置注释只在末尾、里面的 JSON 可能含“-->”；原生 codex 的规则段同样去掉
import assert from 'node:assert/strict'
import test from 'node:test'
import { instructionSection } from '../src/codex-developer-instructions.mjs'
import { CODEX_WAIT_RULE } from '../src/native-background-wake.mjs'
import { MANAGER_SETTINGS_MARK, promptText, withoutSettingsComment } from '../src/prompt-text.mjs'

const RULES = 'Rules. Arrows --> stay.'
const tagged = `${RULES}${MANAGER_SETTINGS_MARK}${JSON.stringify({ rules: 'x --> y' })} -->`

test('设置注释从最后一个记号截掉，JSON 里的“-->”不影响；不在末尾的不动', () => {
  assert.equal(withoutSettingsComment(tagged), RULES)
  assert.equal(withoutSettingsComment(RULES), RULES)
  const middle = `${MANAGER_SETTINGS_MARK}{} --> then more`
  assert.equal(withoutSettingsComment(middle), middle)
})

test('原生 codex 的规则段和 Claude 的说明都不带设置注释；Codex 的等待规则只有 Claude 去掉', () => {
  assert.equal(
    instructionSection('litch_manager', tagged),
    `# Tool instructions: litch_manager\n${RULES}`,
  )
  const withWait = `${RULES} ${CODEX_WAIT_RULE}${MANAGER_SETTINGS_MARK}{} -->`
  assert.equal(promptText(withWait, false), RULES)
  assert.equal(promptText(withWait, true), `${RULES} ${CODEX_WAIT_RULE}`)
})
