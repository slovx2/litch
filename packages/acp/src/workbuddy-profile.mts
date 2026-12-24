// 官方凭据仅检查 CLI 固定路径的元数据；不枚举目录、不读令牌、不触发续期。
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  HARNESS_CONFIG_ERROR_CODE,
  type HarnessConfigErrorReason,
  type HarnessProviderAuthState,
  type HarnessText,
} from '../../protocol/src/harness-config.mjs'
import { ProtocolError } from '../../shared/src/protocol-contract.mjs'

export const text = (zh: string, en: string): HarnessText => ({ 'zh-CN': zh, en })
export class WorkBuddyError extends ProtocolError {
  readonly data
  constructor(litch: HarnessConfigErrorReason, message: HarnessText) {
    super(HARNESS_CONFIG_ERROR_CODE, message['zh-CN'])
    this.data = { harness: 'workbuddy', litch, message }
  }
}
export function invalid(): never {
  throw new WorkBuddyError(
    'invalidValue',
    text(
      '请检查 WorkBuddy 服务商、模型和密钥设置',
      'Check the WorkBuddy provider, model and API key settings.',
    ),
  )
}
export type Region = 'internal' | 'external'
export const official = 'workbuddy'
export const api = 'workbuddy-api'
export function credentialPath(env: NodeJS.ProcessEnv, platform = process.platform): string {
  const home = (platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir()
  const base =
    platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? env.LOCALAPPDATA || join(home, 'AppData', 'Local')
        : join(home, '.local', 'share')
  return join(
    base,
    'CodeBuddyExtension',
    'Data',
    'Public',
    'auth',
    'Tencent-Cloud.coding-copilot.info',
  )
}
function localCredential(env: NodeJS.ProcessEnv): string {
  const stat = lstatSync(credentialPath(env), { throwIfNoEntry: false })
  return stat?.isFile() && stat.size > 0 ? String(stat.mtimeMs) : ''
}
function read(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file) return {}
  if (!file.isFile()) invalid()
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    invalid()
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value
}
export function save(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${randomUUID()}`
  try {
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(tmp, path)
  } finally {
    rmSync(tmp, { force: true })
  }
}
export interface Profile {
  active?: string
  region?: Region
  keyRegion?: Region
  key?: string
}
export interface Model {
  id: string
  name?: string
  url?: string
  apiKey?: string | undefined
  litchProviderId?: string
}
export function snapshot(home: string, env: NodeJS.ProcessEnv) {
  const path = join(home, 'workbuddy-account.json')
  const modelsPath = join(
    (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir(),
    '.codebuddy',
    'models.json',
  )
  const profile: Profile = read(path)
  const catalog: { models?: Model[] } = read(modelsPath)
  if (catalog.models !== undefined && !Array.isArray(catalog.models)) invalid()
  const models = catalog.models ?? []
  const custom = models.filter((m) => typeof m?.litchProviderId === 'string' && m.litchProviderId)
  // 模型文件也允许由 CLI 编辑。拒绝将带用户信息、查询参数或非字符串的值投影到账号页。
  for (const model of custom) {
    const url = typeof model.url === 'string' ? URL.parse(model.url) : null
    if (
      !url ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      typeof model.id !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(model.litchProviderId!)
    )
      invalid()
  }
  const credential = localCredential(env)
  const key = profile.key || env.CODEBUDDY_API_KEY?.trim()
  const active = profile.active ?? (key ? api : official)
  const region: Region = env.CODEBUDDY_INTERNET_ENVIRONMENT === 'internal' ? 'internal' : 'external'
  const version = createHash('sha256')
    .update(JSON.stringify([profile, catalog, credential]))
    .digest('hex')
  const auth = (id: string): HarnessProviderAuthState => {
    let kind: HarnessProviderAuthState['kind'] = 'none'
    if (id === official && credential) kind = 'oauth'
    if (id === api && key) kind = profile.key ? 'apiKey' : 'env'
    if (custom.some((m) => m.litchProviderId === id && m.apiKey)) kind = 'apiKey'
    const selectedRegion =
      id === official ? profile.region : id === api ? (profile.keyRegion ?? region) : undefined
    const detail =
      selectedRegion === 'internal'
        ? text('国内版', 'China')
        : selectedRegion === 'external'
          ? text('国际版', 'Global')
          : undefined
    return {
      signedIn: kind !== 'none',
      kind,
      label: null,
      ...(kind !== 'none' && detail ? { detail } : {}),
    }
  }
  return { path, profile, modelsPath, catalog, models, custom, active, auth, version, key, region }
}
export type Snapshot = ReturnType<typeof snapshot>

// 只把所选账号交给本次子进程。登录专用进程不能继承模型覆盖、API Key 或桌面宿主身份。
export function workbuddyEnvironment(home: string, source: NodeJS.ProcessEnv, login?: Region) {
  const { profile, active, custom, key, region } = snapshot(home, source)
  const env = { ...source }
  delete env.CODEBUDDY_HOST
  delete env.CLIENT_INFO_IDE_TYPE
  delete env.CODEBUDDY_API_KEY
  if (login || profile.active) delete env.CODEBUDDY_MODEL
  env.CODEBUDDY_INTERNET_ENVIRONMENT =
    login ?? (active === api ? profile.keyRegion : profile.region) ?? region
  if (!login && active === api && key) env.CODEBUDDY_API_KEY = key
  if (!login && active !== api && active !== official) {
    const model = custom.find((m) => m.litchProviderId === active)
    if (!model)
      throw new WorkBuddyError(
        'notFound',
        text('请重新选择 WorkBuddy 服务商', 'Select a WorkBuddy provider again.'),
      )
    env.CODEBUDDY_MODEL = model.id
  }
  return env
}
