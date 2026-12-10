// 全局的几样东西经上下文给页面：通往核心的通道、界面侧的数据副本（replica）、应用设置。
// 页面取数据的规矩：
// - 只从订阅拿数据，不经路由传；按键订阅（useKey），一个键变了只重画用它的那个组件。
// - 会话详情不走 replica，用 src/core/session-store.ts（对话区为流式专门做过的那一套）。
// 页面拿到的通道包了一层「最近」的记录（src/shell/activity.ts）：经它发出的主动操作计入最近，核心内部的不算。
import {
  type CoreChannel,
  createReplica,
  keys,
  type ManagerView,
  type Replica,
  sessionDestination,
  subscribeSessionDestination,
} from '@litch/core'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { AppState, Platform } from 'react-native'
import type { SendMode } from '../../../../packages/ui/src/composer/send-mode-logic.ts'
import {
  agyThoughtAsProseOf,
  DEFAULT_AGY_THOUGHT_AS_PROSE,
} from '../../../../packages/ui/src/transcript/thought-prose-logic.ts'
import { sendModeOf } from '../detail/composer/send-mode'
import { backgroundMinutes } from '../platform/background'
import { consentChannel } from '../privacy/consent'
import { aiConsent } from '../privacy/storage'
import { type Lang, useT } from '../ui/i18n'
import type { Skin } from '../ui/theme'
import { createMobileActivity, watchMobileActivity } from './activity'
import { type Booted, type BootMode, clock } from './boot'
import { devToolsEnabled, productionPrefs } from './build-mode'
import { navigationRef } from './dev-links'
import { jsonFile } from './json-file'

export interface Prefs {
  backgroundDisconnectMinutes: number | null
  lang: Lang | 'system'
  appearance: 'system' | 'light' | 'dark'
  skin: Skin
  /** 核心怎么装（src/shell/boot.ts）。正式用是 stored；开发、测试时用链接 litch://boot?mode=… 切换 */
  boot: BootMode
  /** 自动检查应用更新（src/update/）；关了只在设置页点“检查更新”时查 */
  autoUpdate: boolean
  /**
   * 会话列表里显不显示别的应用派出来的会话（Claude 桌面端起的 Claude Code 子会话，核心的 keys.nativeChildren）。
   * 照桌面侧栏默认不显示，开关在会话列表的“⋯”里
   */
  nativeChildren: boolean
  /** 回合进行中发的消息立即插进去还是排队（src/detail/composer/send-mode.ts），照桌面默认立即发送 */
  sendMode: SendMode
  /** Antigravity 思考是否按过程说明正文显示（默认关闭，回合结束后随过程收起） */
  agyThoughtAsProse: boolean
}

const DEFAULT_PREFS: Prefs = {
  backgroundDisconnectMinutes: 5,
  lang: 'system',
  appearance: 'system',
  skin: 'retro',
  boot: 'stored',
  autoUpdate: true,
  nativeChildren: false,
  sendMode: sendModeOf(null),
  agyThoughtAsProse: DEFAULT_AGY_THOUGHT_AS_PROSE,
}
const prefsFile = jsonFile<Partial<Prefs>>('prefs.json')

export function loadPrefs(): Prefs {
  const saved = productionPrefs(prefsFile.read() ?? {})
  if (!devToolsEnabled()) {
    prefsFile.write(saved)
    jsonFile('remote-dev.json').remove()
    jsonFile('update-feed.json').remove()
  }
  return {
    ...DEFAULT_PREFS,
    ...saved,
    sendMode: sendModeOf(saved.sendMode),
    agyThoughtAsProse: agyThoughtAsProseOf(saved.agyThoughtAsProse),
    backgroundDisconnectMinutes: backgroundMinutes(saved.backgroundDisconnectMinutes),
  }
}

export function savePrefs(prefs: Prefs): void {
  prefsFile.write(productionPrefs(prefs))
}

export interface Services {
  booted: Booted
  channel: CoreChannel
  replica: Replica
  prefs: Prefs
  setPrefs(patch: Partial<Prefs>): void
}

const ServicesContext = createContext<Services | null>(null)

export function ServicesProvider({
  booted,
  prefs,
  setPrefs,
  onReady,
  children,
}: {
  booted: Booted
  prefs: Prefs
  setPrefs(patch: Partial<Prefs>): void
  /** 每次 services 换了都告诉外面一声（测试链接的监听器要拿最新的） */
  onReady?(services: Services): void
  children: ReactNode
}) {
  const t = useT()
  // 记录按装法分开存：模拟核心的示例会话和真设备上的不混
  const activity = useMemo(
    () =>
      createMobileActivity(booted.channel, clock, jsonFile(`${booted.mode}-sidebar-activity.json`)),
    [booted],
  )
  const replica = useMemo(
    () => createReplica(activity.channel, activity, { globalPins: false }),
    [activity],
  )
  const consent = useMemo(
    () => consentChannel(activity.channel, aiConsent, () => t('privacy.ai.required'), Platform.OS),
    [activity, t],
  )
  useEffect(() => replica.start(), [replica])
  useEffect(
    () =>
      watchMobileActivity(
        activity,
        {
          current: () => AppState.currentState,
          listen(changed) {
            const subscription = AppState.addEventListener('change', changed)
            return () => subscription.remove()
          },
        },
        {
          current: () => (navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined),
          listen: (changed) => navigationRef.addListener('state', changed),
        },
        {
          get: (deviceId, managerId) =>
            replica.store.get<ManagerView>(keys.manager(deviceId, managerId))?.threadId,
          subscribe: (deviceId, managerId, changed) =>
            replica.store.subscribe(keys.manager(deviceId, managerId), changed),
          destination: (deviceId, sessionId) =>
            sessionDestination(replica.store, deviceId, sessionId),
          subscribeDestination: (deviceId, sessionId, changed) =>
            subscribeSessionDestination(replica.store, deviceId, sessionId, changed),
        },
      ),
    [activity, replica],
  )
  const value = useMemo(
    () => ({ booted, channel: consent, replica, prefs, setPrefs }),
    [booted, consent, replica, prefs, setPrefs],
  )
  // 花括号不能省：onReady 的返回值会被当成清理函数，设置一变就拿它去调
  useEffect(() => {
    onReady?.(value)
  }, [onReady, value])
  return <ServicesContext.Provider value={value}>{children}</ServicesContext.Provider>
}

export function useServices(): Services {
  const services = useContext(ServicesContext)
  if (!services) throw new Error('ServicesProvider 外面用不了 useServices')
  return services
}

export const useChannel = (): CoreChannel => useServices().channel

export const useReplica = (): Replica => useServices().replica

/** 订阅 replica 状态库里的一个键（键见 @litch/core 的 keys）。值是不可变的，引用变了才重画 */
export function useKey<T>(key: string): T | undefined {
  const { store } = useReplica()
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(key, listener),
    [store, key],
  )
  const get = useCallback(() => store.get<T>(key), [store, key])
  return useSyncExternalStore(subscribe, get)
}

/** 一次订阅一组键（键数可变）；各值都没换时返回同一个数组，与桌面界面的 useKeys 同一做法 */
export function useKeys<T>(list: readonly string[]): readonly (T | undefined)[] {
  const { store } = useReplica()
  // 键里没有换行符：拼成一个字符串，订阅和取值都只在键真的变了的时候才换
  const joined = list.join('\n')
  const last = useRef<{ joined: string; values: (T | undefined)[] } | null>(null)
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = (joined ? joined.split('\n') : []).map((key) => store.subscribe(key, listener))
      return () => {
        for (const stop of stops) stop()
      }
    },
    [store, joined],
  )
  return useSyncExternalStore(subscribe, () => {
    const values = (joined ? joined.split('\n') : []).map((key) => store.get<T>(key))
    const was = last.current
    if (was?.joined === joined && values.every((value, at) => Object.is(value, was.values[at]))) {
      return was.values
    }
    last.current = { joined, values }
    return values
  })
}

/** 一个异步命令的进行状态：页面上“正在做、做完、出错”三态用 */
export function useBusy(): [boolean, <T>(work: Promise<T>) => Promise<T>] {
  const [busy, setBusy] = useState(false)
  const run = useCallback(async <T,>(work: Promise<T>) => {
    setBusy(true)
    try {
      return await work
    } finally {
      setBusy(false)
    }
  }, [])
  return [busy, run]
}
