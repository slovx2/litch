// 正式账号页和账号选择器；模拟设备命令，整个预览不使用真实登录。
import type { Commands, CoreChannel } from '@litch/core'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { useAgyAccounts } from '../../../../packages/ui/src/devices/hconfig/useAgyAccounts.ts'
import { ConsentPresentation } from '../privacy/ConsentPresentation'
import { AgyAccountSelect } from '../screens/devices/hconfig/AgyAccountSelect'
import { AgyAccounts } from '../screens/devices/hconfig/AgyAccounts'
import { type Booted, boot } from '../shell/boot'
import { loadPrefs, ServicesProvider } from '../shell/services'
import { I18nContext, translator } from '../ui/i18n'
import { makeTheme, ThemeContext } from '../ui/theme'

type Account = Commands['agy.accounts.list']['result']['accounts'][number]
const noop = () => {}
const deviceId = 'local'
const second = 'a0000000-0000-4000-8000-000000000002'
const slot = (id: string, label: string | null, state: Account['state'] = 'ready'): Account => ({
  id,
  label,
  state,
  identityVerified: state === 'ready',
})

function withFixture(core: Booted): Booted {
  const slots = new Map([
    ['default', slot('default', null)],
    [second, { ...slot(second, '实验账号'), verificationRequired: true }],
  ])
  let counter = 3
  const channel = new Proxy(core.channel, {
    get(target, key) {
      if (key !== 'command') return Reflect.get(target, key)
      return (async (name: string, params: { litchAgyAccountId?: string; label?: string }) => {
        const id = params.litchAgyAccountId ?? 'default'
        const before = slots.get(id) ?? slot(id, null, 'signedOut')
        switch (name) {
          case 'agy.accounts.list':
            return { subscription: true, accounts: [...slots.values()] }
          case 'agy.accounts.add': {
            const id = `a0000000-0000-4000-8000-00000000000${counter++}`
            const account = slot(id, params.label ?? null, 'signedOut')
            slots.set(id, account)
            return { account }
          }
          case 'agy.accounts.rename': {
            const account = { ...before, label: params.label ?? null }
            slots.set(id, account)
            return { account }
          }
          case 'agy.accounts.delete': {
            const account = { ...before, state: 'deleted' as const }
            slots.set(id, account)
            return { account }
          }
          case 'acp.auth.read':
            return {
              methods: [{ id: 'oauth-personal', name: 'Google', type: 'agent', description: null }],
              logout: true,
              instruction: null,
              status: before.state === 'ready' ? 'signedIn' : 'signedOut',
              ...(before.verificationRequired
                ? {
                    issue: {
                      kind: 'verificationRequired',
                      text: '实验账号需要验证。https://antigravity.google/docs/cli/acp/',
                    },
                  }
                : {}),
            }
          case 'acp.auth.authenticate':
            return {
              login: {
                attemptId: 'fake-login',
                url: 'https://accounts.google.com/o/oauth2/auth?state=fixture',
                prompt: { id: 'authorizationCode', title: '授权码', secret: false },
              },
            }
          case 'acp.auth.cancel':
            return {}
          case 'acp.auth.continue':
            slots.set(id, slot(id, before.label))
            return {}
          case 'acp.auth.logout':
            slots.set(id, slot(id, before.label, 'signedOut'))
            return {}
          case 'agy.accounts.quota':
            return {
              rateLimitsByLimitId: {
                test: {
                  limitId: 'test',
                  limitName: 'Gemini',
                  primary: {
                    usedPercent: id === 'default' ? 20 : 70,
                    windowDurationMins: 300,
                  },
                },
              },
            }
          default:
            return target.command(name as never, params as never)
        }
      }) as CoreChannel['command']
    },
  })
  return { ...core, channel }
}

function Content({ channel }: { channel: CoreChannel }) {
  const { roster } = useAgyAccounts(channel, deviceId, true)
  const [account, setAccount] = useState<string>()
  return (
    <>
      <AgyAccountSelect roster={roster} value={account} onChange={setAccount} />
      <AgyAccounts deviceId={deviceId} />
    </>
  )
}

export function AgyAccountsPreview({ params }: { params: URLSearchParams }) {
  const [core, setCore] = useState<Booted>()
  useEffect(() => {
    let live = true
    let opened: Booted | undefined
    void boot('mock', 'zh-CN').then((value) => {
      opened = value
      if (live) setCore(withFixture(value))
      else value.stop()
    })
    return () => {
      live = false
      opened?.stop()
    }
  }, [])
  if (!core) return null
  const theme = makeTheme('standard', params.get('appearance') === 'dark')
  return (
    <SafeAreaProvider>
      <I18nContext.Provider value={translator(params.get('lang') === 'en' ? 'en' : 'zh-CN')}>
        <ServicesProvider booted={core} prefs={loadPrefs()} setPrefs={noop}>
          <ThemeContext.Provider value={theme}>
            <KeyboardProvider>
              <ConsentPresentation>
                <View style={{ flex: 1, backgroundColor: theme.c.win }}>
                  <Content channel={core.channel} />
                </View>
              </ConsentPresentation>
            </KeyboardProvider>
          </ThemeContext.Provider>
        </ServicesProvider>
      </I18nContext.Provider>
    </SafeAreaProvider>
  )
}
