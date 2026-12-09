// 正式账号页和账号选择器，对着模拟核心（packages/core/src/mock/mock-agy-accounts.mts），不使用真实登录。
import type { CoreChannel } from '@litch/core'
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

const noop = () => {}
const deviceId = 'local'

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
      if (live) setCore(value)
      else value.stop()
    })
    return () => {
      live = false
      opened?.stop()
    }
  }, [])
  if (!core) return null
  const skin = params.get('skin')
  const theme = makeTheme(
    skin === 'retro' || skin === 'human' ? skin : 'standard',
    params.get('appearance') === 'dark',
  )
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
