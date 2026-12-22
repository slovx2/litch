import {
  type DingTalkMethod,
  type DingTalkRequests,
  dingTalkId,
  dingTalkUserId,
  isDingTalkUpdate,
  DINGTALK_METHOD as M,
} from './dingtalk.mjs'
import {
  bool,
  type Check,
  logicalId,
  nullable,
  obj,
  pattern,
  revision,
  serviceFields,
  str,
} from './im-validation.mjs'

const bot = { botId: logicalId }
const versioned = { ...bot, expectedRevision: revision }
const test = { ...bot, operationId: pattern(/^[A-Za-z0-9_-]{8,40}$/) }
const name: Check = (v) => str(120)(v) && !!(v as string).trim()
const manager = obj(
  { targetKind: (v) => v === 'manager', managerId: dingTalkId, ownerPrincipalId: dingTalkUserId },
  { allowOthersConfirmed: bool },
)
const restricted = obj({
  targetKind: (v) => v === 'restricted_service',
  defaultServiceId: logicalId,
})
const target = nullable((v) => manager(v) || restricted(v))
const service = serviceFields('memberStaffIds', dingTalkUserId)
const checks: Record<DingTalkMethod, Check> = {
  [M.state]: obj(),
  [M.update]: isDingTalkUpdate,
  [M.botList]: obj(),
  [M.botGet]: obj(bot),
  [M.botConfigure]: obj(
    {
      ...bot,
      appKey: dingTalkId,
      appSecret: pattern(/^[!-~]{1,512}$/),
      robotCode: dingTalkId,
      corpId: dingTalkId,
      target,
    },
    { name, enabled: bool, expectedRevision: revision },
  ),
  [M.botEnable]: obj({ ...versioned, enabled: bool }),
  [M.botRemove]: obj(versioned),
  [M.memberSet]: obj({ ...versioned, userId: dingTalkUserId, name }, { remove: bool }),
  [M.groupSet]: obj(
    { ...versioned, id: dingTalkId, name, mode: (v) => v === 'free' || v === 'approval' },
    { remove: bool },
  ),
  [M.routeGet]: obj(bot),
  [M.routeSet]: obj({ ...versioned, target }),
  [M.routeGroupSet]: obj({ ...versioned, groupId: dingTalkId, serviceId: nullable(logicalId) }),
  [M.serviceList]: obj(bot),
  [M.serviceRegister]: obj({ ...bot, service }),
  [M.serviceUpdate]: obj({ ...versioned, service }),
  [M.serviceRemove]: obj({ ...versioned, serviceId: logicalId }),
  [M.testSend]: obj({ ...test, userId: dingTalkUserId }),
  [M.testGet]: obj(test),
}
export function isDingTalkMethod(method: string): method is DingTalkMethod {
  return Object.hasOwn(checks, method)
}
export function isDingTalkMethodParams<K extends DingTalkMethod>(
  method: K,
  value: unknown,
): value is DingTalkRequests[K]['params'] {
  return checks[method](value)
}
