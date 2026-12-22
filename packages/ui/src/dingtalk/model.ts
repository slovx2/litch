import { useEffect, useRef, useState } from 'react'
import type { CoreChannel } from '../../../core/src/index.mts'
import type { DingTalkView } from '../../../core/src/projection/dingtalk.mts'
import { type DingTalkUpdate, isDingTalkUpdate } from '../../../protocol/src/dingtalk.mts'

export function useDingTalk(channel: CoreChannel, deviceId: string, enabled: boolean) {
  const [view, setView] = useState<DingTalkView>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const sending = useRef(false)
  useEffect(() => {
    setView(undefined)
    setFailed(false)
    if (!enabled) return
    return channel.subscribe(
      { kind: 'dingtalk', deviceId },
      {
        snapshot: setView,
        delta: () => {},
        error: () => setFailed(true),
      },
    )
  }, [channel, deviceId, enabled])
  async function run(update: DingTalkUpdate): Promise<boolean> {
    if (sending.current || !view?.online || !view.value?.admin || !isDingTalkUpdate(update))
      return false
    sending.current = true
    setBusy(true)
    setFailed(false)
    try {
      await channel.command('dingtalk.update', { deviceId, update })
      return true
    } catch {
      setFailed(true)
      return false
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return { view, run, busy, failed, editable: !!view?.online && view.value?.admin === true }
}

export const dingTalkFields = [
  'appKey',
  'appSecret',
  'robotCode',
  'corpId',
  'ownerPrincipalId',
] as const
export const emptyDingTalkCredentials = {
  appKey: '',
  appSecret: '',
  robotCode: '',
  corpId: '',
  ownerPrincipalId: '',
  allowOthersConfirmed: false,
}
