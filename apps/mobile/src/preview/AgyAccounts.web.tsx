// 正式账号页，对着模拟核心（packages/core/src/mock/mock-agy-accounts.mts），不使用真实登录。
import { useEffect, useState } from 'react'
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
