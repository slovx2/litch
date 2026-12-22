// litchFeishu 入站参数的形状校验，设备与核心共用。凭据、归属和权限仍由设备核验。
import {
  FEISHU_ACK_REACTIONS,
  FEISHU_APP_ID,
  FEISHU_BOT_NAME_MAX,
  FEISHU_CHAT_ID,
  FEISHU_METHOD,
  FEISHU_OPEN_ID,
  FEISHU_OPERATION_ID,
  FEISHU_PAIRING_CODE,
  FEISHU_RETENTION_DAYS,
  FEISHU_REVIEW_TTL_HOURS,
  FEISHU_SECRET_MAX,
  FEISHU_WAKERS_MAX,
  type FeishuMethod,
  type FeishuRequests,
} from './feishu.mjs'

type Check = (value: unknown) => boolean
const str =
  (max = 256, min = 1): Check =>
  (value) =>
    typeof value === 'string' && [...value].length >= min && [...value].length <= max
const int =
  (min = 0, max = Number.MAX_SAFE_INTEGER): Check =>
  (value) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
const pattern =
  (regex: RegExp): Check =>
  (value) =>
    typeof value === 'string' && regex.test(value)
const bool: Check = (value) => typeof value === 'boolean'
const nullable =
  (check: Check): Check =>
  (value) =>
    value === null || check(value)

function obj(required: Record<string, Check> = {}, optional: Record<string, Check> = {}): Check {
  return (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const fields = value as Record<string, unknown>
    return (
      Object.entries(required).every(
        ([key, check]) => Object.hasOwn(fields, key) && check(fields[key]),
      ) &&
      Object.entries(fields).every(
        ([key, field]) =>
          Object.hasOwn(required, key) || (Object.hasOwn(optional, key) && optional[key]?.(field)),
      )
    )
  }
}

const operationId = str(128)
const appId = pattern(FEISHU_APP_ID)
const logicalId = pattern(/^[A-Za-z0-9_-]{1,128}$/)
const revision = int(1)
// 机器人名去掉首尾空白后不能为空
const botName: Check = (value) =>
  str(FEISHU_BOT_NAME_MAX)(value) && (value as string).trim().length > 0
const secret = str(FEISHU_SECRET_MAX)
const chatId = pattern(FEISHU_CHAT_ID)
const ackReaction: Check = (value) => (FEISHU_ACK_REACTIONS as readonly unknown[]).includes(value)
const speech: Check = (value) => value === 'free' || value === 'approval'
const inboxId = pattern(/^FI-[1-9][0-9]{0,15}$/)
const INBOX_STATUSES = new Set(['queued', 'notified', 'processed'])
const inboxStatuses: Check = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 3 &&
  new Set(value).size === value.length &&
  value.every((item) => INBOX_STATUSES.has(item))
const outboxOperationId = pattern(FEISHU_OPERATION_ID)
const OUTBOX_STATES = new Set([
  'awaiting_approval',
  'queued',
  'sending',
  'sent',
  'failed',
  'rejected',
  'canceled',
  'unknown',
])
const outboxStates: Check = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= OUTBOX_STATES.size &&
  new Set(value).size === value.length &&
  value.every((item) => OUTBOX_STATES.has(item))
const retentionDays = int(FEISHU_RETENTION_DAYS.min, FEISHU_RETENTION_DAYS.max)
const reviewTtlHours = int(FEISHU_REVIEW_TTL_HOURS.min, FEISHU_REVIEW_TTL_HOURS.max)
const wakers: Check = (value) =>
  Array.isArray(value) &&
  value.length <= FEISHU_WAKERS_MAX &&
  new Set(value).size === value.length &&
  value.every(pattern(FEISHU_OPEN_ID))
const chatRef = { appId, chatId }
const openId = pattern(FEISHU_OPEN_ID)
const pairingCode = pattern(FEISHU_PAIRING_CODE)
const accessFields = { wakeBound: bool, wakers, retentionDays, reviewTtlHours }

const routeRef = { appId, expectedRevision: revision }
const testRef = { appId, operationId: outboxOperationId }
const target: Check = (value) =>
  obj(
    { targetKind: (v) => v === 'manager', managerId: logicalId },
    { ownerPrincipalId: openId, allowOthersConfirmed: bool },
  )(value) ||
  obj({ targetKind: (v) => v === 'restricted_service', defaultServiceId: logicalId })(value)
const list =
  (item: Check, max = 200): Check =>
  (value) =>
    Array.isArray(value) &&
    value.length <= max &&
    new Set(value).size === value.length &&
    value.every(item)
const label: Check = (value) =>
  str()(value) && !/[\x00-\x1f]/.test(value as string) && (value as string).trim().length > 0
const displayName: Check = (value) =>
  label(value) && !/[\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(value as string)
const branding = { hostBrand: displayName }
const service = obj(
  {
    serviceId: logicalId,
    harness: logicalId,
    enabled: bool,
    cwd: (value) => str(4096)(value) && pattern(/^(?:\/|[A-Za-z]:[\\/])[^\x00-\x1f]*$/)(value),
    memberOpenIds: list(openId),
  },
  {
    permission: (v) => v === ':read-only' || v === ':workspace',
    assistantLabel: displayName,
    model: label,
    effort: label,
    rules: str(65536, 0),
    skillDirs: list(
      (value) => str(4096)(value) && pattern(/^(?:\/|[A-Za-z]:[\\/])[^\x00-\x1f]*$/)(value),
      32,
    ),
    isolateUserSkills: bool,
    allowedTools: list((v) => v === 'read_message' || v === 'reply', 2),
    allowedApps: list(label),
    allowedDomains: list(label),
  },
)

const checks = {
  [FEISHU_METHOD.routeGet]: obj({ appId }),
  [FEISHU_METHOD.routeSet]: obj({ ...routeRef, target: nullable(target) }, branding),
  [FEISHU_METHOD.routeGroupSet]: obj({ ...routeRef, chatId, serviceId: nullable(logicalId) }),
  [FEISHU_METHOD.serviceList]: obj({ appId }),
  [FEISHU_METHOD.serviceRegister]: obj({ appId, service }),
  [FEISHU_METHOD.serviceUpdate]: obj({ ...routeRef, service }),
  [FEISHU_METHOD.serviceRemove]: obj({ ...routeRef, serviceId: logicalId }),
  [FEISHU_METHOD.testSend]: obj({ ...testRef, openId }),
  [FEISHU_METHOD.testGet]: obj(testRef),
  [FEISHU_METHOD.appList]: obj(),
  [FEISHU_METHOD.appGet]: obj({ appId }),
  [FEISHU_METHOD.appRegisterBegin]: obj({ operationId, name: botName }, branding),
  [FEISHU_METHOD.appRegisterGet]: obj({ registrationId: logicalId }),
  [FEISHU_METHOD.appRegisterCancel]: obj({ registrationId: logicalId }),
  [FEISHU_METHOD.appConfigure]: obj({ operationId, appId, appSecret: secret }, branding),
  [FEISHU_METHOD.appRotate]: obj({
    operationId,
    appId,
    appSecret: secret,
    expectedGeneration: revision,
  }),
  [FEISHU_METHOD.appUpdate]: obj(
    { appId, expectedRevision: revision },
    { managerId: nullable(logicalId), enabled: bool, ackReaction },
  ),
  [FEISHU_METHOD.appRemove]: obj({ appId, expectedRevision: revision }),
  [FEISHU_METHOD.appCheck]: obj({ appId }),
  [FEISHU_METHOD.appUpgrade]: obj({ appId, operationId }),
  [FEISHU_METHOD.chatList]: obj({ appId }, { refresh: bool }),
  [FEISHU_METHOD.chatGet]: obj(chatRef),
  [FEISHU_METHOD.chatMembers]: obj(chatRef, { refresh: bool }),
  [FEISHU_METHOD.chatAccess]: obj(
    { ...chatRef, expectedRevision: revision, speech, ...accessFields },
    { confirmExternal: bool },
  ),
  [FEISHU_METHOD.chatUpdate]: obj(
    { ...chatRef, expectedRevision: revision },
    { speech, ...accessFields },
  ),
  [FEISHU_METHOD.chatUnaccess]: obj({
    ...chatRef,
    expectedRevision: revision,
    deleteRecords: bool,
  }),
  [FEISHU_METHOD.chatBackfill]: (value) =>
    obj({ ...chatRef, start: int(), end: int() })(value) &&
    (value as { start: number }).start < (value as { end: number }).end,
  [FEISHU_METHOD.inboxList]: (value) =>
    obj(
      { managerId: logicalId },
      { statuses: inboxStatuses, before: inboxId, limit: int(1, 200) },
    )(value),
  [FEISHU_METHOD.inboxGet]: obj({ inboxId }),
  [FEISHU_METHOD.outboxList]: obj(
    { appId },
    { states: outboxStates, before: outboxOperationId, limit: int(1, 200) },
  ),
  [FEISHU_METHOD.outboxCancel]: obj({ appId, operationId: outboxOperationId }),
  [FEISHU_METHOD.grantList]: obj({ appId }),
  [FEISHU_METHOD.grantInvite]: obj({ appId, openId, operationId }),
  [FEISHU_METHOD.grantRevoke]: obj({ appId, openId }),
  [FEISHU_METHOD.bindingList]: obj({ appId }),
  [FEISHU_METHOD.bindingLookup]: obj({ appId, code: pairingCode }),
  [FEISHU_METHOD.bindingApprove]: obj({ appId, code: pairingCode }, branding),
  [FEISHU_METHOD.bindingRevoke]: obj({ appId, openId, expectedRevision: revision }),
  [FEISHU_METHOD.bindingUpdate]: (value) =>
    obj({ appId, openId, expectedRevision: revision }, { approver: bool, retentionDays })(value) &&
    ((value as { approver?: unknown }).approver !== undefined ||
      (value as { retentionDays?: unknown }).retentionDays !== undefined),
} satisfies { [M in FeishuMethod]: Check }

export function isFeishuMethod(method: string): method is FeishuMethod {
  return Object.hasOwn(checks, method)
}

export function isFeishuMethodParams<M extends FeishuMethod>(
  method: M,
  params: unknown,
): params is FeishuRequests[M]['params'] {
  return checks[method](params ?? {})
}
