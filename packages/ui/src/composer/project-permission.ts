// 订阅设备上的项目权限；两端共用核心协议，React 钩子留在各自平台，避免重复加载 React。
import {
  type ChannelErrorShape,
  type ComposeOptions,
  type CoreChannel,
  keys,
  type PermissionLevel,
  type ProjectPermissionView,
  permissionLevel,
  type Replica,
} from '@litch/core'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useT } from '../app/appearance.ts'

export function useProjectPermission(
  { channel, replica }: { channel: CoreChannel; replica: Replica },
  deviceId: string,
  cwd: string | null | undefined,
  harness: string,
  options?: ComposeOptions | null,
) {
  const t = useT()
  const path = cwd ?? ''
  const key = keys.projectPermission(deviceId, path, harness)
  const errorKey = keys.projectPermissionError(deviceId, path, harness)
  const watch = useCallback(
    (notify: () => void) => replica.store.subscribe(key, notify),
    [replica, key],
  )
  const watchError = useCallback(
    (notify: () => void) => replica.store.subscribe(errorKey, notify),
    [replica, errorKey],
  )
  const view = useSyncExternalStore(watch, () => replica.store.get<ProjectPermissionView>(key))
  const readError = useSyncExternalStore(watchError, () =>
    replica.store.get<ChannelErrorShape>(errorKey),
  )
  const reason = (error: unknown) => {
    const safe = error as ChannelErrorShape | null
    return safe?.text
      ? t.text(safe.text)
      : safe?.said
        ? t.said(safe.said)
        : t('permission.project.failedReason')
  }
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<{ key: string; text: string } | null>(null)
  // 表单内主动选过的档位按设备和 harness 保留；否则按当前项目的记忆预填。
  const scope = JSON.stringify([deviceId, harness])
  const [selection, setSelection] = useState<{
    scope: string
    permission: PermissionLevel
  } | null>(null)
  const confirmed = (id: string) =>
    !readError && view?.record?.confirmedPermissions.some((entry) => entry === id) === true
  useEffect(() => {
    if (deviceId && harness) return replica.openProjectPermission(deviceId, path, harness)
  }, [replica, deviceId, path, harness])
  const persist = async (
    id: string | null | undefined,
    confirmedInMenu = false,
    selected = false,
  ): Promise<string | null> => {
    const permission = permissionLevel(id)
    if (!permission) return null
    const requiresConfirmation =
      options?.permissions.find((preset) => preset.id === permission)?.confirm ?? true
    const confirmedNow = confirmedInMenu && requiresConfirmation
    let notice: string | null = null
    try {
      if (!deviceId || !harness || view?.available === false) {
        setFailure(null)
        return null
      }
      if (readError && !selected) notice = t('permission.project.readFallback')
      // 发消息按正在显示的档位。没在此项目确认过的完全访问不写进设备记忆，
      // 也不把按当前档位发送当成用户在菜单里确认。
      else if (
        permission !== ':danger-full-access' ||
        !requiresConfirmation ||
        confirmedNow ||
        confirmed(permission)
      )
        await channel.command('projectPermission.set', {
          deviceId,
          cwd: path,
          harness,
          permission,
          confirmed: confirmedNow,
        })
    } catch (error) {
      if ((error as ChannelErrorShape | null)?.code !== 'unsupported')
        notice = t('permission.project.saveFailed', { reason: reason(error) })
    }
    setFailure(notice ? { key, text: notice } : null)
    return notice
  }
  const save = async (id: string, confirmedInMenu: boolean): Promise<boolean> => {
    const permission = permissionLevel(id)
    if (!permission) return true
    if (saving) return false
    setSaving(true)
    setFailure(null)
    try {
      await persist(id, confirmedInMenu, true)
      setSelection({ scope, permission })
      return true
    } finally {
      setSaving(false)
    }
  }
  return {
    view,
    readFailed: Boolean(readError),
    permission:
      selection?.scope === scope
        ? selection.permission
        : readError
          ? null
          : (view?.record?.permission ?? null),
    confirmed,
    loading: Boolean(deviceId && harness && !view && !readError),
    saving,
    notice: failure?.key === key ? failure.text : null,
    errorField: readError?.key,
    save,
    persist,
  }
}

export type ProjectPermissionController = ReturnType<typeof useProjectPermission>
