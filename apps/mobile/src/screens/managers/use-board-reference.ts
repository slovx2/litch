import {
  type DeviceView,
  explicitFileRef,
  fileRefOf,
  keys,
  pathTwin,
  type SessionSummary,
  sessionFileScope,
  type WorkspaceView,
} from '@litch/core'
import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import type { ManagerView } from '../../../../../packages/core/src/model-manager.mts'
import type { RootStackParamList } from '../../nav/routes'
import { useReplica } from '../../shell/services'
import { useT } from '../../ui/i18n'

/** 和对话里的文件引用一样，由文件页在这条会话所属的设备上核实路径。 */
export function useBoardFile(manager: ManagerView | undefined) {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>()
  const t = useT()
  const { store } = useReplica()
  return (href: string, source: 'relation' | 'markdown' = 'relation') => {
    if (!manager) return
    // 按下时取最新范围，避免每段正文都订阅设备、会话和项目列表。
    const device = store.get<DeviceView>(keys.device(manager.deviceId))
    const summary = store.get<SessionSummary>(keys.summary(manager.deviceId, manager.threadId))
    const workspaces = store.get<WorkspaceView[]>(keys.workspaces(manager.deviceId))
    const workspaceId = summary?.workspaceId ?? null
    const scope = sessionFileScope(
      summary ?? { cwd: manager.cwd },
      workspaces?.find((workspace) => workspace.id === workspaceId)?.roots,
      pathTwin(device?.os),
    )
    // 正文的 tel:123 等也长得像「文件名:行号」。有歧义时只认 README:12、a.ts:3
    // 这类已知文件名；结构化文件关联和带目录的路径按明确地址处理。
    const ambiguous = source === 'markdown' && /^[a-z][a-z\d+.-]*:\d/i.test(href)
    const ref = scope && (ambiguous ? fileRefOf(href, scope) : explicitFileRef(href, scope))
    if (!scope || !ref) throw new Error(t('manager.linkUnavailable'))
    navigation.navigate('Files', {
      deviceId: manager.deviceId,
      sessionId: manager.threadId,
      workspaceId,
      root: scope.root,
      path: ref.path,
      ref,
      href,
      ...(ref.line === null ? {} : { line: ref.line }),
      ...(ref.fragment ? { fragment: ref.fragment } : {}),
    })
  }
}
