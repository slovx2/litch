// 正式账号页，对着模拟核心（packages/core/src/mock/mock-agy-accounts.mts），不使用真实登录。
import { ChannelError, type CoreChannel } from '@litch/core'
import { useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { ConsentPresentation } from '../privacy/ConsentPresentation'
import { AgyAccounts } from '../screens/devices/hconfig/AgyAccounts'
import { type Booted, boot } from '../shell/boot'
import { loadPrefs, ServicesProvider } from '../shell/services'
import { I18nContext, translator } from '../ui/i18n'
import { makeTheme, ThemeContext } from '../ui/theme'

const noop = () => {}
const deviceId = 'local'
const WORK = 'a0000000-0000-4000-8000-000000000002'

type PreviewScenario =
  | 'busy'
  | 'legacy-busy'
  | 'recheck-busy'
  | 'relogin-busy'
  | 'logout-busy'
  | 'force-fail'
  | 'force-unsupported'

interface PreviewCall {
  name: string
  params: unknown
}

declare global {
  interface Window {
    __agyPreviewCalls?: PreviewCall[]
  }
}

function parseScenario(raw: string | null): PreviewScenario | null {
  if (
    raw === 'busy' ||
    raw === 'legacy-busy' ||
    raw === 'recheck-busy' ||
    raw === 'relogin-busy' ||
    raw === 'logout-busy' ||
    raw === 'force-fail' ||
    raw === 'force-unsupported'
  )
    return raw
  return null
}

/** 仅在带 agyScenario 查询参数时包装预览通道，用于隔离验忙等与停止并切换。 */
function wrapPreviewChannel(channel: CoreChannel, scenario: PreviewScenario): CoreChannel {
  const calls: PreviewCall[] = []
  window.__agyPreviewCalls = calls
  let recheckState: 'mismatch' | 'ready' = 'mismatch'
  let recheckCurrent: string = WORK
  return {
    ...channel,
    async command(name, params) {
      if (name.startsWith('agy.accounts.') || name.startsWith('acp.auth.')) {
        calls.push({ name, params })
      }
      if (name === 'agy.accounts.list') {
        const roster = await channel.command('agy.accounts.list', params as never)
        const withCapability =
          scenario === 'legacy-busy'
            ? { ...roster, forceSelect: false }
            : { ...roster, forceSelect: true }
        if (scenario !== 'recheck-busy') return withCapability as never
        return {
          ...withCapability,
          current: recheckCurrent,
          accounts: withCapability.accounts.map((item) =>
            item.id === 'default' ? { ...item, state: recheckState } : item,
          ),
        } as never
      }
      if (name === 'agy.accounts.select') {
        const p = params as { litchAgyAccountId?: string; force?: boolean }
        if (
          scenario === 'busy' ||
          scenario === 'legacy-busy' ||
          scenario === 'force-fail' ||
          scenario === 'force-unsupported' ||
          scenario === 'recheck-busy'
        ) {
          if (p.force !== true) {
            throw new ChannelError('busy', 'Antigravity 正忙', undefined, {
              key: 'agyAccountIdle',
            })
          }
          if (scenario === 'force-unsupported') {
            throw new ChannelError('unsupported', '旧设备不支持强切', undefined, {
              key: 'agyAccountForceUnsupported',
            })
          }
          if (scenario === 'force-fail') {
            throw new ChannelError('rejected', '未能停止运行中的 Antigravity，请稍后重试')
          }
          if (scenario === 'recheck-busy') {
            recheckState = 'ready'
            recheckCurrent = p.litchAgyAccountId ?? 'default'
            return { current: recheckCurrent } as never
          }
        }
      }
      if (scenario === 'logout-busy' && name === 'acp.auth.logout') {
        throw new ChannelError('busy', 'Antigravity 正忙', undefined, { key: 'agyAccountIdle' })
      }
      if (scenario === 'relogin-busy' && name === 'acp.auth.authenticate') {
        throw new ChannelError('busy', 'Antigravity 正忙', undefined, { key: 'agyAccountIdle' })
      }
      return channel.command(name, params as never)
    },
  }
}

export function AgyAccountsPreview({ params }: { params: URLSearchParams }) {
  const [core, setCore] = useState<Booted>()
  const scenario = parseScenario(params.get('agyScenario'))
  useEffect(() => {
    let live = true
    let opened: Booted | undefined
    void boot('mock', 'zh-CN').then((value) => {
      opened = value
      if (live) setCore(value)
      else value.stop()
    })
    return () => {
      live = false
      opened?.stop()
    }
  }, [])
  const booted = useMemo(
    () =>
      core && scenario ? { ...core, channel: wrapPreviewChannel(core.channel, scenario) } : core,
    [core, scenario],
  )
  if (!booted) return null
  const skin = params.get('skin')
  const theme = makeTheme(
    skin === 'retro' || skin === 'human' ? skin : 'standard',
    params.get('appearance') === 'dark',
  )
  return (
    <SafeAreaProvider>
      <I18nContext.Provider value={translator(params.get('lang') === 'en' ? 'en' : 'zh-CN')}>
        <ServicesProvider booted={booted} prefs={loadPrefs()} setPrefs={noop}>
          <ThemeContext.Provider value={theme}>
            <KeyboardProvider>
              <ConsentPresentation>
                <View style={{ flex: 1, backgroundColor: theme.c.win }}>
                  <AgyAccounts deviceId={deviceId} />
                </View>
              </ConsentPresentation>
            </KeyboardProvider>
          </ThemeContext.Provider>
        </ServicesProvider>
      </I18nContext.Provider>
    </SafeAreaProvider>
  )
}
