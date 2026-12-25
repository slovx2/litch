import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HarnessDeclaration } from '../../protocol/src/harness-capabilities.mjs'
import { acpModuleUrl, subscriptionEnv } from './backend-loader.mjs'
import { FORCE_FILE_TOKEN } from './credential-vault.mjs'

/** 登录和启动探测各用自己的空目录，不继承设备登录或已保存账号的凭据。 */
export function isolatedEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  return {
    ...subscriptionEnv(env),
    [FORCE_FILE_TOKEN]: 'true',
    AGY_ADC_AUTH: undefined,
    GOOGLE_APPLICATION_CREDENTIALS: undefined,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    ...(process.platform === 'linux'
      ? { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null/litch-agy' }
      : {}),
  }
}

/** 走 ACP 的严格握手探测，不创建带会话库和账号守卫的常驻后端。 */
export async function probeAcp(env: NodeJS.ProcessEnv): Promise<HarnessDeclaration> {
  const module = await import(new URL('./runtime-check.mjs', acpModuleUrl()).href)
  const home = await mkdtemp(join(tmpdir(), 'litch-agy-info-'))
  try {
    return await module.probeRuntime({
      ...isolatedEnv(env, home),
      CHA_ACP_AGENT: 'agy',
      CHA_ACP_HOME: home,
      LITCH_LOG_DIR: undefined,
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
