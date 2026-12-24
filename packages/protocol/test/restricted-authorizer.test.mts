import assert from 'node:assert/strict'
import test from 'node:test'
import { Ajv2019 } from 'ajv/dist/2019.js'
import definition from '../../../protocol/extensions/restricted-authorizer.json' with {
  type: 'json',
}
import {
  isRestrictedAuthorizerParams,
  isTurnAuthorization,
  isTurnAuthorizationRequest,
  RESTRICTED_AUTHORIZER_METHOD as M,
  RESTRICTED_AUTHORIZER_EXTENSION,
  type TurnAuthorizationRequest,
} from '../src/index.mjs'

const ajv = new Ajv2019({ strict: false })
ajv.addSchema(definition, definition.extension)

function check(
  method: string,
  field: 'params' | 'result',
  validate: (v: unknown) => boolean,
  good: unknown[],
  bad: unknown[],
) {
  const index = definition.parts.findIndex((part) => part.name === method)
  const wire = ajv.compile({ $ref: definition.extension + '#/parts/' + index + '/' + field })
  for (const value of [...good, ...bad]) {
    assert.equal(validate(value), good.includes(value), JSON.stringify(value))
    assert.equal(wire(value), good.includes(value), JSON.stringify(value))
  }
}

test('管理请求只接受空对象；鉴权请求仅含路由和发起人身份', () => {
  assert.equal(definition.extension, RESTRICTED_AUTHORIZER_EXTENSION)
  for (const method of [M.register, M.unregister]) {
    for (const field of ['params', 'result'] as const)
      check(method, field, isRestrictedAuthorizerParams, [{}], [null, [], { admin: true }])
  }
  const request: TurnAuthorizationRequest = {
    platform: 'feishu',
    botId: 'bot',
    chatKind: 'group',
    chatId: 'group',
    serviceId: 'svc',
    senderOpenId: 'alice',
    senderUserId: 'user',
    senderUnionId: 'union',
    tenantKey: 'tenant',
  }
  check(
    M.authorizeTurn,
    'params',
    isTurnAuthorizationRequest,
    [
      request,
      {
        ...request,
        platform: 'dingtalk',
        chatKind: 'p2p',
        corpId: 'corp',
        unionId: 'union',
        staffId: 'alice',
      },
    ],
    [
      null,
      {},
      ...[
        { platform: 'unknown' },
        { chatKind: 1 },
        { senderOpenId: ' ' },
        { text: 'private' },
        { tenantKey: null },
      ].map((extra) => ({ ...request, ...extra })),
    ],
  )
})

test('鉴权回执严格校验放行位、动态规则和目录形状', () => {
  check(
    M.authorizeTurn,
    'result',
    isTurnAuthorization,
    [
      { allowed: false, denialMessage: '拒绝' },
      { allowed: true },
      { allowed: true, rules: '', revision: 0, skillDirs: [] },
      { allowed: true, revision: 'v2', skillDirs: ['/srv/skills', 'C:\\skills'] },
    ],
    [
      null,
      {},
      [],
      { allowed: 'true' },
      { allowed: 1 },
      ...[
        { denialMessage: false },
        { rules: 1 },
        { rules: 'x'.repeat(65537) },
        { revision: null },
        { isolateUserSkills: false },
        { skillDirs: ['relative'] },
        { skillDirs: ['/a', '/a'] },
        { skillDirs: ['/../skills'] },
        { skillDirs: ['C:\\a\\..\\b'] },
        { skillDirs: ['/a/..'] },
      ].map((extra) => ({ allowed: true, ...extra })),
    ],
  )
})
