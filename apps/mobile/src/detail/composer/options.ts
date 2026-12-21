// 发消息时能选什么（模型、权限预设、会不会计划模式），新建会话时对面的默认设置。都是现问设备的命令，
// 不是订阅：照桌面端（packages/ui/src/composer/SettingsBar.tsx）的做法，能问的时候才问，问不到就不出选择器。
import {
  type ComposeOptions,
  type DeviceView,
  keys,
  type SessionDefaults,
  type SessionMeta,
  type SessionSettings,
} from '@litch/core'
import { useEffect, useState } from 'react'
import { useChannel, useKey } from '../../shell/services'
import { downHarness } from './availability'

/** 问过的记着，进同一台设备的另一个会话时设置条不用等一下才出来。每个 harness 各记各的 */
const known = new Map<string, ComposeOptions>()
const lastKnown = new Map<string, ComposeOptions>()

export function useComposeOptions(
  deviceId: string,
  harness?: string,
  sessionId?: string,
  account?: string,
): ComposeOptions | null {
  const channel = useChannel()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const reachable = device?.connection === 'online' && !downHarness(device, harness)
  const freshAgy = harness === 'agy' && !sessionId
  const meta = useKey<SessionMeta>(sessionId ? keys.session(deviceId, sessionId) : '')
  const settings = useKey<SessionSettings>(sessionId ? keys.settings(deviceId, sessionId) : '')
  const agySettings = harness === 'agy' ? settings : undefined
  const revision = JSON.stringify([settings, meta?.can])
  const key = `${deviceId}\n${harness ?? ''}\n${sessionId ?? ''}\n${account ?? ''}\n${revision}`
  const source = `${deviceId}\n${harness ?? ''}\n${sessionId ?? ''}\n${account ?? ''}`
  const [asked, setAsked] = useState<{ key: string; value: ComposeOptions } | null>(null)
  useEffect(() => {
    // 仅 agy：thread/settings/updated 推回同值新引用时，会话能力里的模型清单可能已变化或恢复，需重读。
    void agySettings
    if (!reachable) return
    let live = true
    channel
      .command('device.composeOptions', {
        deviceId,
        ...(harness ? { harness } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(account ? { litchAgyAccountId: account } : {}),
      })
      .then((value) => {
        // 旧请求晚回时不写缓存，避免覆盖新请求已恢复的模型清单。
        if (!live) return
        if (!freshAgy) {
          known.set(key, value)
          lastKnown.set(source, value)
        }
        setAsked({ key, value })
      })
      // 问不到就不显示选择器，发消息不受影响
      .catch(() => {
        if (freshAgy && live) setAsked(null)
      })
    return () => {
      live = false
    }
  }, [
    channel,
    deviceId,
    harness,
    sessionId,
    account,
    key,
    source,
    reachable,
    freshAgy,
    agySettings,
  ])
  // 刚换了 harness、新的那份还没问回来：不拿上一个 harness 的清单顶着
  return asked?.key === key
    ? asked.value
    : freshAgy
      ? null
      : (known.get(key) ?? (!reachable ? lastKnown.get(source) : null) ?? null)
}

/** 不带设置新建会话时对面会用的模型、强度、权限档。不记着，每次现问；还没问到、问不到是 null */
export function useNewSessionDefaults(
  deviceId: string,
  harness: string | undefined,
  cwd: string | null,
  account?: string,
): SessionDefaults | null {
  const channel = useChannel()
  const device = useKey<DeviceView>(keys.device(deviceId))
  const reachable = device?.connection === 'online' && !downHarness(device, harness)
  const key = `${deviceId}\n${harness ?? ''}\n${cwd ?? ''}\n${account ?? ''}`
  const [asked, setAsked] = useState<{ key: string; value: SessionDefaults } | null>(null)
  useEffect(() => {
    if (!reachable) return
    let live = true
    channel
      .command('device.newSessionDefaults', {
        deviceId,
        ...(harness ? { harness } : {}),
        cwd,
        ...(account ? { litchAgyAccountId: account } : {}),
      })
      .then((value) => {
        if (live) setAsked({ key, value })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [channel, deviceId, harness, cwd, account, key, reachable])
  return asked?.key === key ? asked.value : null
}
