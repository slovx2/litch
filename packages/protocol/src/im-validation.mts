// 设备 IM 入口共用严格对象校验与受限服务配置。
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

const logicalId = pattern(/^[A-Za-z0-9_-]{1,128}$/)
const revision = int(1)
const list =
  (item: Check, max = 200): Check =>
  (value) =>
    Array.isArray(value) &&
    value.length <= max &&
    new Set(value).size === value.length &&
    value.every(item)
const label: Check = (value) =>
  str()(value) && !/[\x00-\x1f]/.test(value as string) && (value as string).trim().length > 0
export const serviceFields = (memberKey: string, user: Check, extras: Record<string, Check> = {}) =>
  obj(
    {
      serviceId: logicalId,
      harness: logicalId,
      enabled: bool,
      cwd: (value) => str(4096)(value) && pattern(/^(?:\/|[A-Za-z]:[\\/])[^\x00-\x1f]*$/)(value),
      [memberKey]: list(user),
    },
    {
      permission: (v) => v === ':read-only' || v === ':workspace',
      ...extras,
      model: label,
      effort: label,
      rules: str(65536, 0),
      skillDirs: list(
        (value) => str(4096)(value) && pattern(/^(?:\/|[A-Za-z]:[\\/])[^\x00-\x1f]*$/)(value),
        32,
      ),
      isolateUserSkills: bool,
      requireExternalAuthorizer: bool,
      allowedTools: list((v) => v === 'read_message' || v === 'reply', 2),
      allowedApps: list(label),
      allowedDomains: list(label),
    },
  )

export { bool, type Check, int, label, list, logicalId, nullable, obj, pattern, revision, str }
