import assert from 'node:assert/strict'
import test from 'node:test'
import { Ajv2019 } from 'ajv/dist/2019.js'
import definition from '../../../protocol/extensions/dingtalk.json' with { type: 'json' }
import {
  type DingTalkMethod,
  type DingTalkRequests,
  DINGTALK_METHOD as M,
} from '../src/dingtalk.mjs'
import { isDingTalkMethod, isDingTalkMethodParams } from '../src/dingtalk-validation.mjs'

const ajv = new Ajv2019({ strict: false })
ajv.addSchema(definition, definition.extension)
function wire(method: string, field: 'params' | 'result', value: unknown) {
  const index = definition.parts.findIndex((part) => part.name === method)
  assert.notEqual(index, -1)
  return ajv.compile({ $ref: `${definition.extension}#/parts/${index}/${field}` })(value)
}

const botId = 'robot_1',
  userId = 'staff-1',
  revision = 1,
  serviceId = 'service1'
const ref = { botId, expectedRevision: revision }
const credentials = { appKey: 'app', appSecret: 'test', robotCode: 'robot', corpId: 'corp' }
const state = {
  admin: true,
  configured: true,
  enabled: true,
  corpId: 'corp',
  managerId: '',
  members: [],
  groups: [],
  managers: [],
  connection: 'online',
  connectedAt: 456,
  gaps: [{ from: 123, to: 456 }],
  limited: false,
  pendingChecks: 0,
} as const
const target = { targetKind: 'restricted_service', defaultServiceId: serviceId } as const
const route = { botId, revision, target: { ...target, groupRouteOverrides: { cid: 'service2' } } }
const bot = { ...state, members: [], groups: [], managers: [], gaps: [...state.gaps], ...route }
const service = {
  serviceId,
  harness: 'pi',
  cwd: '/work',
  enabled: true,
  memberStaffIds: [userId],
  rules: '团队规则',
  skillDirs: ['/skills'],
  isolateUserSkills: true,
  requireExternalAuthorizer: false,
}
const testRef = { botId, operationId: 'op_test01' }
const receipt = {
  ...testRef,
  userId,
  status: 'sent',
  sentAt: 200,
  processQueryKey: 'key',
  reply: { messageId: 'msg', receivedAt: 300 },
} as const
const legacy = { action: 'configure', ...credentials, managerId: 'manager' } as const
const manager = { targetKind: 'manager', managerId: 'manager', ownerPrincipalId: userId } as const
const cases = {
  [M.state]: [{}, botState()],
  [M.update]: [legacy, botState()],
  [M.botList]: [{}, { bots: [bot], admin: true }],
  [M.botGet]: [{ botId }, { bot }],
  [M.botConfigure]: [{ botId, ...credentials, target: null }, { bot }],
  [M.botEnable]: [{ ...ref, enabled: true }, { bot }],
  [M.botRemove]: [ref, {}],
  [M.memberSet]: [{ ...ref, userId, name: '成员' }, { bot }],
  [M.groupSet]: [{ ...ref, id: 'cid', name: '群', mode: 'approval' }, { bot }],
  [M.routeGet]: [{ botId }, { route }],
  [M.routeSet]: [{ ...ref, target: manager }, { route }],
  [M.routeGroupSet]: [{ ...ref, groupId: 'cid', serviceId: null }, { route }],
  [M.serviceList]: [{ botId }, { services: [{ ...service, botId, revision }] }],
  [M.serviceRegister]: [{ botId, service }, { service: { ...service, botId, revision } }],
  [M.serviceUpdate]: [{ ...ref, service }, { service: { ...service, botId, revision } }],
  [M.serviceRemove]: [{ ...ref, serviceId }, {}],
  [M.testSend]: [{ ...testRef, userId }, { receipt }],
  [M.testGet]: [testRef, { receipt }],
} satisfies {
  [K in DingTalkMethod]: [DingTalkRequests[K]['params'], DingTalkRequests[K]['result']]
}
function botState() {
  return { ...state, gaps: [...state.gaps], members: [], groups: [], managers: [] }
}

test('钉钉方法表、设备校验与扩展定义一致，所有应答拒绝凭据', () => {
  assert.deepEqual(
    definition.parts
      .filter((p) => p.kind === 'Method')
      .map((p) => p.name)
      .sort(),
    Object.keys(cases).sort(),
  )
  for (const [method, [params, result]] of Object.entries(cases)) {
    assert.ok(isDingTalkMethod(method))
    assert.ok(isDingTalkMethodParams(method, params), method)
    assert.ok(wire(method, 'params', params), method)
    assert.ok(wire(method, 'result', result), method)
    const bad = { ...params, extra: true }
    assert.equal(isDingTalkMethodParams(method, bad), false)
    assert.equal(wire(method, 'params', bad), false)
    assert.equal(wire(method, 'result', { ...result, appSecret: 'secret' }), false)
  }
  assert.equal(wire(M.botGet, 'result', { bot: { ...bot, appKey: 'key' } }), false)
  assert.equal(isDingTalkMethod('constructor'), false)
})
test('私人确认、覆盖、版本和受限权限严格校验', () => {
  for (const [method, params] of [
    [M.update, { ...legacy, allowOthersConfirmed: true }],
    [
      M.routeSet,
      { ...ref, target: { targetKind: 'manager', managerId: 'm', allowOthersConfirmed: true } },
    ],
    [M.routeSet, { ...ref, target: { ...manager, ownerPrincipalId: '$:opaque' } }],
    [M.routeSet, { ...ref, target: route.target }],
    [M.routeGroupSet, { ...ref, groupId: 'cid', serviceId: 'manager:m' }],
    [M.botRemove, { botId }],
    [M.botEnable, { ...ref, enabled: true, expectedRevision: 1.5 }],
    [M.testSend, { ...testRef, userId, text: 'custom' }],
    ...[
      { permission: ':danger-full-access' },
      { memberStaffIds: [userId, userId] },
      { skillDirs: ['../skills'] },
      { allowedTools: ['exec'] },
      { isolateUserSkills: 1 },
      { requireExternalAuthorizer: 1 },
      { authorizeTurn: 'url' },
    ].map((extra) => [M.serviceRegister, { botId, service: { ...service, ...extra } }] as const),
  ] as const) {
    assert.equal(isDingTalkMethodParams(method, params), false, method)
    assert.equal(wire(method, 'params', params), false, method)
  }
})
