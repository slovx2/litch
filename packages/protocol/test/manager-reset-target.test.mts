import assert from 'node:assert/strict'
import test from 'node:test'
import { Ajv2019 } from 'ajv/dist/2019.js'
import managerSchema from '../../../protocol/extensions/manager.json' with { type: 'json' }
import targetSchema from '../../../protocol/extensions/manager-reset-target.json' with {
  type: 'json',
}
import { SESSION_TOOL, SESSION_TOOLS } from '../src/client-tools-sessions.mjs'
import { EXTENSION } from '../src/device.mjs'
import {
  MANAGER_DEFAULT_CONTACT,
  MANAGER_DEFAULT_DISPATCH,
  MANAGER_METHOD,
  MANAGER_RESET_TARGET_EXTENSION,
  type Manager,
} from '../src/manager.mjs'
import { managerInputIssue } from '../src/manager-validation.mjs'

const ajv = new Ajv2019({ strict: false, allErrors: true })
ajv.addSchema(managerSchema, 'manager.json')
ajv.addSchema(targetSchema, 'manager-reset-target.json')

test('创建模式可缺省，协议和设备拒绝未知模式及创建后切换', () => {
  const validate = ajv.compile({ $ref: 'manager.json#/definitions/CreateParams' })
  const base = {
    cwd: '/shop',
    harness: 'workbuddy',
    model: null,
    effort: null,
    template: 'blank',
    name: '',
    rules: '',
    scope: '',
    firstTask: '',
    dispatch: MANAGER_DEFAULT_DISPATCH,
    contact: MANAGER_DEFAULT_CONTACT,
  }
  for (const spec of [base, { ...base, profile: 'manager' }, { ...base, profile: 'assistant' }]) {
    assert.equal(validate(spec), true, JSON.stringify(validate.errors))
    assert.equal(managerInputIssue(spec, 'create'), null)
  }
  for (const profile of ['other', '', null, 1]) {
    assert.equal(validate({ ...base, profile }), false)
    assert.equal(managerInputIssue({ ...base, profile }, 'create')?.reason, 'choice')
  }
  const native = { ...base, profile: 'assistant', permission: 'acp:mode:default' }
  assert.equal(validate(native), true)
  assert.equal(managerInputIssue(native, 'create'), null)
  for (const patch of [{ profile: 'manager' }, { harness: 'agy' }, { permission: 'acp:mode:' }]) {
    assert.equal(validate({ ...native, ...patch }), false)
    assert.equal(
      managerInputIssue({ ...native, ...patch }, 'create')?.reason,
      'unsupportedPermission',
    )
  }
  assert.equal(managerInputIssue({ profile: 'assistant' }, 'patch')?.reason, 'unknownField')
})
const validate = (definition: string, value: unknown) => {
  const check = ajv.compile({ $ref: `manager-reset-target.json#/definitions/${definition}` })
  assert.equal(check(value), true, JSON.stringify(check.errors))
}

test('目标扩展登记与设备类型一致；保护字段缺一个都不能提交', () => {
  assert.equal(targetSchema.extension, EXTENSION.managerResetTarget)
  assert.equal(MANAGER_RESET_TARGET_EXTENSION, EXTENSION.managerResetTarget)
  assert.ok(
    targetSchema.parts.some(
      (part) => part.kind === 'ClientRequest' && part.method === MANAGER_METHOD.resetPreview,
    ),
  )
  const params = {
    managerId: 'manager',
    target: { harness: 'codex', model: 'model', effort: 'high', permission: ':workspace' },
    expectedThreadId: 'source',
    expectedSettingsHash: 'hash',
    requestId: 'request',
  }
  validate('ResetParams', params)
  const check = ajv.compile({ $ref: 'manager-reset-target.json#/definitions/ResetParams' })
  const target = { ...params.target, harness: 'agy', litchAgyAccountId: 'default' }
  validate('ResetParams', { ...params, target })
  validate('Settings', target)
  validate('Operation', {
    requestId: params.requestId,
    source: { ...target, threadId: 'agy:acp:source' },
    target: { ...target, litchAgyAccountId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
    expectedSettingsHash: params.expectedSettingsHash,
    candidateThreadId: null,
    committed: false,
    handover: 'pending',
  })
  assert.equal(check({ ...params, target: { ...target, harness: 'codex' } }), false)
  assert.equal(check({ ...params, target: { ...target, litchAgyAccountId: 'other' } }), false)
  for (const field of ['target', 'expectedThreadId', 'expectedSettingsHash', 'requestId']) {
    const missing: Record<string, unknown> = { ...params }
    delete missing[field]
    assert.equal(check(missing), false)
  }
})

test('新合同接受耐久接班状态，旧合同只接受过滤后的普通经理状态', () => {
  const manager: Manager = {
    id: 'manager',
    threadId: 'candidate',
    name: '经理',
    scope: '',
    cwd: '/work',
    harness: 'codex',
    model: 'target',
    effort: 'high',
    permission: ':workspace',
    template: 'blank',
    dispatch: { ...MANAGER_DEFAULT_DISPATCH },
    contact: { ...MANAGER_DEFAULT_CONTACT },
    rules: '',
    status: 'active',
    pendingDecisions: 0,
    runningLines: 0,
    latestActivity: null,
    createdAt: 1,
    updatedAt: 2,
    endedAt: null,
    reset: {
      mode: 'replace',
      current: 'fingerprint',
      applied: 'fingerprint',
      outdated: false,
      phase: 'ready',
      operation: {
        requestId: 'request',
        source: {
          threadId: 'source',
          harness: 'claude-code',
          model: 'source',
          effort: 'medium',
          permission: ':workspace',
        },
        target: { harness: 'codex', model: 'target', effort: 'high', permission: ':workspace' },
        expectedSettingsHash: 'hash',
        candidateThreadId: 'candidate',
        committed: true,
        handover: 'failed',
      },
    },
  }
  validate('ManagerResponse', { manager })
  const old = ajv.compile({ $ref: 'manager.json#/definitions/ManagerResponse' })
  assert.equal(old({ manager }), false)
  const { operation: _operation, ...reset } = manager.reset!
  assert.equal(old({ manager: { ...manager, reset } }), true)
})

test('接班补救方法登记在目标扩展中；litch_sessions.read 声明 before_turn 向前翻页参数', () => {
  for (const method of [MANAGER_METHOD.resetRetryHandover, MANAGER_METHOD.resetDismissHandover]) {
    assert.ok(
      targetSchema.parts.some((part) => part.kind === 'ClientRequest' && part.method === method),
      `manager-reset-target.json 应登记 ${method}`,
    )
    assert.ok(
      managerSchema.parts.some((part) => part.kind === 'ClientRequest' && part.method === method),
      `manager.json 应登记 ${method}`,
    )
  }
  const readTool = SESSION_TOOLS.tools.find((tool) => tool.name === SESSION_TOOL.read)
  assert.ok(readTool)
  const props = readTool.inputSchema.properties as Record<string, { type?: string }>
  assert.equal(props.thread_id?.type, 'string')
  assert.equal(props.turns?.type, 'integer')
  assert.equal(props.before_turn?.type, 'string')
  assert.deepEqual(readTool.inputSchema.required, ['thread_id'])
})
