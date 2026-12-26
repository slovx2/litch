import {
  type ContextUsage,
  type DeviceView,
  type ImageAttachment,
  keys,
  MAX_ATTACHMENT_BYTES,
  type MessageExtra,
  pathTwin,
  type QueuedMessage,
  type RequestView,
  type SessionMeta,
  type SessionSettings,
  stageAttachment,
  type TurnView,
  uploadDraftAttachments,
} from '@litch/core'
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { agyAccountOf } from '../../../protocol/src/agy-accounts.mjs'
import { requestDevice, requestNewSession } from '../app/actions.ts'
import { useT } from '../app/appearance.ts'
import { nameOf } from '../app/device.ts'
import { reasonOf } from '../app/errors.ts'
import { ImageViewer } from '../app/ImageViewer.tsx'
import { Clip, Close, Icon, Send, Stop } from '../app/icons.tsx'
import { currentPlatform } from '../app/platform.ts'
import { useKey, useServices } from '../app/services.tsx'
import { agySessionBlock } from '../devices/hconfig/agy-account-rows.ts'
import { useAgyAccounts } from '../devices/hconfig/useAgyAccounts.ts'
import {
  clearNotes,
  notesKey,
  notesOf,
  restoreNotes,
  takeNotes,
  withNotes,
} from '../diff/annotations.ts'
import { noteWords, PendingNotes } from '../diff/Notes.tsx'
import { AccountAction } from '../embed/AccountAction.tsx'
import { useEmbed } from '../embed/context.ts'
import { useGoalSend } from '../goal/send.ts'
import { AsIssueButton } from '../manager/issue-v2/AsIssueButton.tsx'
import { type IssueCapture, useIssueCapture } from '../manager/issue-v2/capture.ts'
import { revealOrigin } from '../transcript/comments/locate.ts'
import {
  commentExtra,
  removeComment,
  sendComment,
  updateComment,
  useDraftComments,
} from '../transcript/comments/model.ts'
import { CommentChip, ExtraChip, useExtraLabel } from './Chips.tsx'
import { type Compaction, ContextMeter } from './ContextMeter.tsx'
import { type DraftSnapshot, draftShortcut, hasDraft } from './clear-draft.ts'
import { focusCommentInput, onCommentFocus, requestCommentFocus } from './comment-focus.ts'
import { DraftText } from './DraftText.tsx'
import {
  dropDraft,
  insertIntoDraft,
  joinDraft,
  leadDraft,
  loadDraftComments as loadComments,
  loadDraft,
  loadDraftExtras,
  loadDraftImages,
  mentionText,
  onMention,
  onPrefill,
  onRefill,
  saveDraft,
  saveDraftComments,
  saveDraftExtras,
  saveDraftImages,
} from './drafts.ts'
import { ESC_WINDOW, type EscArm, escStep, listenEscape } from './escape.ts'
import {
  EXTRAS_LIMIT,
  fileExtra,
  inlineText,
  mergeExtras,
  pasteVerdict,
  TEXT_LIMIT,
  tidyText,
} from './extras.ts'
import { fileBase64 } from './file-base64.ts'
import { type FilesResult, filesOf, type MachineReach, readFiles } from './files.ts'
import { useGrabFocus } from './focus.ts'
import {
  hasFiles,
  IMAGE_TYPES,
  type ImageRefusal,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  readImages,
} from './images.ts'
import { editNative, MentionMirror, useMentionGuard } from './MentionField.tsx'
import { type DraftMention, mentionRanges } from './mention-field.ts'
import { ProviderSwitchDialog } from './ProviderSwitchDialog.tsx'
import type { ProjectPermissionController } from './project-permission.ts'
import { switchedProvider } from './provider-switch.ts'
import { SettingsBar, useComposeOptions } from './SettingsBar.tsx'
import { useRunningSend } from './send-mode.ts'
import { canSend, sendsHeld as heldOnEnter, runningPlaceholder } from './send-mode-logic.ts'
import { syncMentioned } from './session-hits.ts'
import { rememberSubmitted, submittedHistory } from './submitted-history.ts'
import { useInterrupt } from './useInterrupt.ts'
import { useProviderSwitch } from './useProviderSwitch.ts'
import { useSuggest } from './useSuggest.tsx'

type SessionExtra = Extract<MessageExtra, { kind: 'session' }>

interface ComposerProps {
  showSpeedControl?: boolean
  agyAccount?: string | undefined
  projectPermission?: ProjectPermissionController | undefined
  deviceId: string
  /** 已有的会话才给：评论的片能直接发出去、能定位原文 */
  sessionId?: string
  /** 消息发给这台设备上的哪个 harness：底栏能选什么按它取。还不知道就不给 */
  harness?: string | undefined
  /** 草稿按这个键存 */
  draftKey: string
  /** 工作目录：技能按它取。还没有（不属于工作区的新对话）就不给 */
  cwd?: string | null
  placeholder: string
  /** 发不了的原因（设备离线、所属的 harness 现在不可用）。有它的时候输入框还能写，只是不能发 */
  blocked: string | null
  /** 阻塞提示旁附带的直达动作（如打开 Antigravity 账号设置）及补充 Tooltip */
  blockedAction?: { label: string; run(): void; tip?: string | undefined } | null | undefined
  /** 底栏最前面另外放的东西（新建会话时选 harness 的那个选择器） */
  lead?: ReactNode
  /** 紧挨在输入框下面另外放的一排（新建对话页上选设备和工作区的那两个选择器） */
  below?: ReactNode
  /** 这是在新建会话：会话建好之后换不了的那几档权限，这时可以选 */
  fresh?: boolean
  /** 有回合在进行：这时发的消息会排队（steerNow 时直接插进去），没字的时候主按钮是停止 */
  running: boolean
  /** 在跑的是哪个回合：两下 Esc 得在同一个回合里按（escape.ts） */
  turnId?: string
  /** 有请求卡片等着回答：这时的 Esc 留给卡片（拒绝），不拿来打断 */
  asking?: boolean
  /** 回合进行中发的消息直接插进这个回合（设置里选了立即发送、这个会话也插得了话）：主按钮照常是“发送” */
  steerNow?: boolean
  queued: QueuedMessage[]
  pendingSend?: { value: 'include' | 'only'; change(value: 'include' | 'only'): void }
  onResumeQueue?(messageId?: string): Promise<unknown>
  settings: SessionSettings
  onSettings(patch: Partial<SessionSettings>): void
  /** 上下文占用。新建会话还没有，不给 */
  usage?: ContextUsage | null
  /** 手动压缩上下文。已有的会话才给 */
  compact?: Compaction
  /** 开一个新对话（输入框里的 /new）。已有的会话才给 */
  onNew?(): void
  /** 发出去。受理了就算成；不成时输入框把文字、图片和附带项还给用户，并显示原因 */
  onSend(
    text: string,
    images: ImageAttachment[],
    extras: MessageExtra[],
    submittedText: string,
  ): Promise<unknown>
  onStop?(): Promise<unknown>
  onUnqueue?(messageId: string): void
  /** 把一条排着队的消息现在就插进正在进行的回合里。不给就没有这个按钮 */
  onSteer?(messageId: string): Promise<unknown>
  /** 带图片的消息插不插得进去。不给当作可以 */
  steerImages?: boolean
  /** 没发成时怎么说。不给就说“没发出去” */
  failure?(reason: string): string
  /** 底栏的选择器先不出（新建页上对面的默认还在问，显示的值还定不下来） */
  holdSettings?: boolean
  /** 经理会话（issue 第二版）：发送键旁的“发成 issue”与 ⌘↵，把这段文字建成 issue 而不发给经理 */
  asIssue?: IssueCapture | null | undefined
}

/** 输入区：多行输入、图片、附带项、草稿、发送／排队／停止、排队托盘、底栏。往哪发由用它的一方决定 */
export function Composer(props: ComposerProps) {
  const {
    deviceId,
    sessionId,
    draftKey,
    blocked: hostBlocked,
    running,
    queued,
    onSend,
    onStop,
    onUnqueue,
  } = props
  const { failure, onSteer } = props
  const embed = useEmbed()
  const t = useT()
  const { channel, replica } = useServices()
  const accountId = agyAccountOf(sessionId ?? '')
  const { roster } = useAgyAccounts(channel, deviceId, !!accountId && !hostBlocked)
  const agyBlock = hostBlocked ? null : agySessionBlock(accountId, roster)
  const blocked = hostBlocked ?? (agyBlock ? t(agyBlock.key) : null)
  const blockedAction =
    props.blockedAction ??
    (agyBlock?.manageable && (!embed || embed.host.onOpenAccountSettings)
      ? {
          label: t('agy.manageAccounts'),
          run: () =>
            embed
              ? embed.host.onOpenAccountSettings?.('agy')
              : requestDevice(deviceId, 'harness:agy:accounts'),
          tip: agyBlock.tipKey ? t(agyBlock.tipKey) : undefined,
        }
      : null)
  const blockedTip = blockedAction?.tip ?? (agyBlock?.tipKey ? t(agyBlock.tipKey) : undefined)

  /** 选中回答加的评论：按会话存在 drafts.ts 里，对话区也在看（原文上的标记） */
  const comments = useDraftComments(draftKey)
  const labelOf = useExtraLabel()
  const [text, setText] = useState(() => loadDraft(draftKey))
  const [images, setImages] = useState(() => loadDraftImages(draftKey))
  const [viewingImage, setViewingImage] = useState<ImageAttachment | null>(null)
  /** 图片之外随消息带的：选中的技能、贴进来的长文字、提到的文件 */
  const [extras, setExtras] = useState(() => loadDraftExtras(draftKey))
  const [error, setError] = useState<string | null>(null)
  const [imageStorageError, setImageStorageError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const attachingRef = useRef(false)
  const attachmentDraft = useRef(draftKey)
  attachmentDraft.current = draftKey
  // 草稿的这一版：内容一变就换一个。发出去时记下（send 里），连按时第二下拿到的还是这一版就不再发
  // biome-ignore lint/correctness/useExhaustiveDependencies: 依赖就是草稿的内容，内容一变换一个新的对象
  const version = useMemo(() => ({}), [text, images, extras, comments])
  const taken = useRef<object | null>(null)
  /** 有文件正拖在输入区上面 */
  const [dropping, setDropping] = useState(false)
  const asked = useComposeOptions(deviceId, props.harness, sessionId)
  const options = props.holdSettings ? null : asked
  /** 这个会话能不能设持续目标（输入框里的 /goal）。新建对话页上没有会话，按 harness 的声明 */
  const sessionMeta = useKey<SessionMeta>(sessionId ? keys.session(deviceId, sessionId) : '')
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  /** 正在翻输入历史：翻到倒数第几条，以及翻之前写了一半的字。没在翻就是 null */
  const recalling = useRef<{ back: number; draft: string } | null>(null)
  const cleared = useRef<{ key: string; draft: DraftSnapshot; start: number; end: number } | null>(
    null,
  )
  /** 字换好之后光标该落在哪（从单子里选了一项，触发词拿掉了） */
  const landing = useRef<number | null>(null)
  useGrabFocus(input)

  // 草稿跟着会话走：写一个字存一次，切走再回来还在
  useEffect(() => {
    saveDraft(draftKey, text)
  }, [draftKey, text])
  useEffect(() => {
    setImageStorageError(saveDraftImages(draftKey, images) !== null)
  }, [draftKey, images])
  useEffect(() => {
    saveDraftExtras(draftKey, extras)
  }, [draftKey, extras])
  // 提到的会话跟着正文走：@[标题] 那几个字删掉了，就不再带这个会话；撤销、粘贴又回来了的从记得的里找回来。
  // 记得的是这个草稿里提到过的会话（换了草稿就重记），自己这个会话不算
  const known = useRef<{ key: string; list: SessionExtra[] }>({ key: draftKey, list: [] })
  if (known.current.key !== draftKey) known.current = { key: draftKey, list: [] }
  const remember = (more: readonly DraftMention[]) => {
    const list = known.current.list
    for (const one of more) {
      if (one.threadId === sessionId) continue
      if (!list.some((have) => have.threadId === one.threadId && have.title === one.title))
        list.push({ kind: 'session', threadId: one.threadId, title: one.title })
    }
  }
  remember(extras.flatMap((extra) => (extra.kind === 'session' ? [extra] : [])))
  useEffect(() => {
    setExtras((current) => syncMentioned(current, text, known.current.list))
  }, [text])
  const ranges = useMemo(
    () =>
      mentionRanges(
        text,
        extras.flatMap((extra) => (extra.kind === 'session' ? [extra] : [])),
      ),
    [text, extras],
  )
  const guard = useMentionGuard({
    area: input,
    ranges,
    deviceId,
    replace: (next, caret) => {
      recalling.current = null
      landing.current = caret
      setText(next)
    },
    remember,
  })
  // 别处把一段话放回来（回退之后把原来那条消息还给用户改）：放进输入框，光标落到末尾
  useEffect(
    () =>
      onRefill(draftKey, (back, attached, restored) => {
        recalling.current = null
        setText((current) => joinDraft(back, current))
        setExtras((current) => mergeExtras(current, restored))
        setImages((current) => [...attached, ...current].slice(0, MAX_IMAGES))
        requestAnimationFrame(() => {
          const area = input.current
          if (!area) return
          area.focus()
          area.setSelectionRange(area.value.length, area.value.length)
        })
      }),
    [draftKey],
  )
  // 带预填地开过来（配置助手按钮）：那句放在最前面、原来的字接在后面，技能片加上，光标落到末尾
  useEffect(
    () =>
      onPrefill(draftKey, (lead, more) => {
        recalling.current = null
        setText((current) => leadDraft(lead, current))
        if (more.length > 0) setExtras((current) => mergeExtras(current, more))
        requestAnimationFrame(() => {
          const area = input.current
          if (!area) return
          area.focus()
          area.setSelectionRange(area.value.length, area.value.length)
        })
      }),
    [draftKey],
  )
  useEffect(() => {
    let frame = 0
    const off = onCommentFocus(draftKey, () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        focusCommentInput(input.current)
      })
    })
    return () => {
      off()
      cancelAnimationFrame(frame)
    }
  }, [draftKey])
  const device = useKey<DeviceView>(keys.device(deviceId))
  // 别处往输入框里加一样东西（文件面板的“加入对话”）：变成带着的一片，焦点回到输入框。
  // 带了行号的片上放不下，写成字插在光标那里。文件和工作目录可能是同一个目录的两种写法（pathTwin）
  const cwd = props.cwd ?? null
  const os = device?.os
  useEffect(
    () =>
      onMention((mention) => {
        const area = input.current
        if (!area) return false
        recalling.current = null
        // 引用一个会话：只收同一台设备上的别的会话，写成 @[标题] 插在光标那里，另外记下是哪个
        if (mention.kind === 'session') {
          if (mention.deviceId !== deviceId || mention.threadId === sessionId) return false
          const next = insertIntoDraft(
            area.value,
            `@[${mention.title}]`,
            area.selectionStart,
            area.selectionEnd,
          )
          setExtras((current) =>
            mergeExtras(current, [
              { kind: 'session', threadId: mention.threadId, title: mention.title },
            ]),
          )
          // 走输入框自己的编辑，撤销得回来；浏览器不让时改值
          if (editNative(area, next.text, next.caret)) return true
          setText(next.text)
          requestAnimationFrame(() => {
            area.focus()
            area.setSelectionRange(next.caret, next.caret)
          })
          return true
        }
        if (!mention.line) {
          setExtras((current) => mergeExtras(current, [fileExtra(mention, cwd, pathTwin(os))]))
          requestAnimationFrame(() => area.focus())
          return true
        }
        const next = insertIntoDraft(
          area.value,
          mentionText(mention),
          area.selectionStart,
          area.selectionEnd,
        )
        setText(next.text)
        requestAnimationFrame(() => {
          area.focus()
          area.setSelectionRange(next.caret, next.caret)
        })
        return true
      }),
    [cwd, os, deviceId, sessionId],
  )

  // 输入框跟着内容长高由样式做（dock.css 的 .cmp-text）。这里只在文字换了之后把光标放到该放的位置
  // biome-ignore lint/correctness/useExhaustiveDependencies: 文字变了才放
  useLayoutEffect(() => {
    const area = input.current
    if (!area) return
    if (landing.current !== null) {
      area.setSelectionRange(landing.current, landing.current)
      landing.current = null
    }
  }, [text])

  // 选的模型不收图片：带着图就不让发，免得发出去才报错
  const model = options?.models.find((entry) => entry.id === props.settings.model)
  // 能力只约束发送；选图、预览和删除都是本地草稿操作。
  // 本机或启用了操作本机工具时发送路径；其余普通文件上传，文件夹不展开。
  const local = device?.kind === 'local'
  const machine: MachineReach = device?.machine ? (device.machine.enabled ? 'on' : 'off') : null
  const declared = device?.harnesses.find((entry) => entry.id === props.harness)?.abilities
  const noImages =
    (sessionId ? (sessionMeta?.can.images ?? declared?.images) : declared?.images) === false
  const imagesRefused =
    images.length > 0 && (noImages || (model !== undefined && !model.acceptsImages))
  const filled =
    text.trim().length > 0 || images.length > 0 || extras.length > 0 || comments.length > 0
  /** 输入框上面出片的那几样：提到的会话写在正文里，不算 */
  const chipped = extras.filter((extra) => extra.kind !== 'session').length
  const ready = canSend({
    filled,
    blocked: Boolean(blocked) || attaching,
    imagesRefused,
    sending: busy,
    fresh: props.fresh === true,
  })
  const heldCount = queued.filter((entry) => entry.delivery === 'held').length
  /** 输入框空着、没有回合在跑、留着待发：回车和发送键把待发全部发出（同托盘上的“全部发送”） */
  const sendsHeld =
    props.onResumeQueue !== undefined &&
    heldOnEnter({ filled, held: heldCount, running, blocked: !!blocked })

  const suggest = useSuggest({
    deviceId,
    sessionId,
    mentioned: extras.flatMap((extra) => (extra.kind === 'session' ? [extra.threadId] : [])),
    harness: props.harness,
    cwd: props.cwd ?? null,
    fresh: props.fresh,
    text,
    input,
    pickers: [
      ...(options && options.models.length > 0 ? ['model'] : []),
      ...(model && model.efforts.length > 0 ? ['effort'] : []),
      ...(options && options.permissions.length > 0 ? ['permission'] : []),
    ],
    compact: props.compact,
    goal: sessionId ? sessionMeta?.can.goals === true && sessionMeta.live : undefined,
    onNew: embed ? embed.host.onNewSession : props.onNew,
    plan: options?.plan
      ? {
          on: props.settings.mode === 'plan',
          toggle: () =>
            props.onSettings({ mode: props.settings.mode === 'plan' ? 'default' : 'plan' }),
        }
      : undefined,
    edit: (next, caret) => {
      recalling.current = null
      landing.current = caret
      setText(next)
    },
    mention: (next, caret) => {
      recalling.current = null
      const area = input.current
      if (area && editNative(area, next, caret)) return
      landing.current = caret
      setText(next)
    },
    addExtra: (extra) => setExtras((current) => mergeExtras(current, [extra])),
  })

  const refusalText = (why: ImageRefusal): string => {
    if (why === 'size') return t('composer.image.size', { max: MAX_IMAGE_BYTES / 1024 / 1024 })
    if (why === 'count') return t('composer.image.count', { max: MAX_IMAGES })
    return t(`composer.image.${why}`)
  }

  const fileRefusalText = ({ why, name }: NonNullable<FilesResult['refused']>): string => {
    if (why === 'count') return t('composer.extra.count', { max: EXTRAS_LIMIT })
    if (why === 'size') {
      return t('composer.file.uploadSize', { name, max: MAX_ATTACHMENT_BYTES / 1024 / 1024 })
    }
    if (why === 'folder') {
      return t(machine === 'off' ? 'composer.file.folderMachine' : 'composer.file.folder', { name })
    }
    return t(`composer.file.${why}`, { name })
  }

  /**
   * 选择、拖放、粘贴共用路径可达性判断；图片内联，普通文件发送可访问路径（见 files.ts）。
   * folders 是拖进来、贴进来时认出的文件夹（选文件的对话框选不了文件夹）
   */
  const addFiles = (files: File[], named: boolean, folders: ReadonlySet<File> = new Set()) => {
    if (files.length === 0 || attachingRef.current) return
    attachingRef.current = true
    setAttaching(true)
    const pickedDraft = draftKey
    const pictures = files.filter((file) => !folders.has(file) && IMAGE_TYPES.includes(file.type))
    const others = files.filter((file) => folders.has(file) || !IMAGE_TYPES.includes(file.type))
    void Promise.all([
      readImages(pictures, MAX_IMAGES - images.length, named),
      readFiles(others, {
        local,
        machine,
        pathOf: (file) => window.litchShell?.pathOf(file) ?? '',
        isFolder: (file) => folders.has(file),
        room: EXTRAS_LIMIT - extras.length - comments.length,
        stage: async (file) => stageAttachment(file.name, await fileBase64(file), file.type),
      }),
    ])
      .then(([shots, rest]) => {
        // 即使输入区已经卸载，完成的附件也留在原草稿里。
        saveDraftExtras(pickedDraft, mergeExtras(loadDraftExtras(pickedDraft), rest.extras))
        if (shots)
          saveDraftImages(
            pickedDraft,
            [...loadDraftImages(pickedDraft), ...shots.images].slice(0, MAX_IMAGES),
          )
        if (attachmentDraft.current !== pickedDraft) return
        if (shots && shots.images.length > 0) {
          setImages((current) => [...current, ...shots.images].slice(0, MAX_IMAGES))
        }
        if (rest.extras.length > 0) setExtras((current) => mergeExtras(current, rest.extras))
        setError(
          shots?.refused
            ? refusalText(shots.refused)
            : rest.refused
              ? fileRefusalText(rest.refused)
              : null,
        )
      })
      .finally(() => {
        attachingRef.current = false
        setAttaching(false)
      })
  }

  /** 按了第一下 Esc：在哪个回合里、什么时候，到点作废的计时（下面的两下 Esc 停） */
  const [armed, setArmed] = useState(false)
  const arm = useRef<{ at: EscArm | null; timer?: ReturnType<typeof setTimeout> }>({ at: null })
  const disarm = useCallback(() => {
    clearTimeout(arm.current.timer)
    arm.current = { at: null }
    setArmed(false)
  }, [])

  const send = useCallback(() => {
    if (attachingRef.current) return
    const content = text.trim()
    const attached = images
    const carried = extras
    const commented = comments
    if (!content && attached.length === 0 && carried.length === 0 && commented.length === 0) return
    // 上一条还在发时也接着发，但同一版草稿只发一次：连按时第二下拿到的还是刚发出去的那一版
    if (taken.current === version) return
    taken.current = version
    if (sessionId) rememberSubmitted(draftKey, text)
    // 先清空：消息已经显示在对话里了。没发成功再把文字、图片和附带项还回来
    cleared.current = null
    recalling.current = null
    disarm()
    setText('')
    setImages([])
    setExtras([])
    dropDraft(draftKey)
    saveDraftComments(draftKey, [])
    setError(null)
    setBusy(true)
    // 评论排在最前面（核心并进正文时也是写在最前面）
    uploadDraftAttachments(channel, deviceId, [...commented.map(commentExtra), ...carried])
      .then((ready) => onSend(content, attached, ready, text))
      .catch((reason: unknown) => {
        setText((current) => (current && content ? `${content}\n${current}` : content || current))
        setImages((current) => [...attached, ...current].slice(0, MAX_IMAGES))
        setExtras((current) => mergeExtras(carried, current))
        saveDraftComments(draftKey, [...commented, ...loadComments(draftKey)])
        const why = reasonOf(reason, t)
        setError(failure ? failure(why) : t('composer.failed', { reason: why }))
      })
      .finally(() => setBusy(false))
  }, [
    channel,
    deviceId,
    onSend,
    failure,
    draftKey,
    sessionId,
    text,
    images,
    extras,
    comments,
    t,
    disarm,
    version,
  ])

  const interrupt = useInterrupt(
    `${draftKey}:${props.turnId ?? ''}`,
    running,
    () => onStop?.() ?? Promise.resolve(),
  )
  const stop = () => {
    setError(null)
    interrupt.stop()
  }
  const stopError = interrupt.error
    ? t('composer.interruptFailed', { reason: reasonOf(interrupt.error, t) })
    : interrupt.slow
      ? t('composer.stopTimeout')
      : null

  // 回合在跑时按两下 Esc 停（escape.ts）：第一下上膛、底栏写一句“再按一次”，2 秒内再按才停。
  // 输入框里的字不动，停了焦点回到输入框。回合换了、停了、发了消息，上的膛都作废
  const stopNow = useRef(stop)
  stopNow.current = stop
  const stoppable = running && Boolean(onStop) && !props.asking && !interrupt.busy
  const turnId = props.turnId ?? ''
  useEffect(() => {
    const area = input.current
    if (!stoppable || !area) return
    const off = listenEscape({
      input: area,
      handle(event) {
        event.preventDefault()
        const now = Date.now()
        if (escStep(arm.current.at, turnId, now) === 'stop') {
          disarm()
          stopNow.current()
          input.current?.focus({ preventScroll: true })
          return
        }
        clearTimeout(arm.current.timer)
        arm.current = { at: { turnId, at: now }, timer: setTimeout(disarm, ESC_WINDOW) }
        setArmed(true)
      },
    })
    return () => {
      off()
      disarm()
    }
  }, [stoppable, turnId, disarm])

  /**
   * macOS 上 Cmd+←/→ 跳到这一行（折行之后看到的那一行）的开头、结尾，带 Shift 是选到那里。
   * 不靠系统的按键绑定，自己按同样的规矩挪；Windows、Linux 照惯例是 Home/End，文本框自己就认
   */
  const lineJump = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (currentPlatform() !== 'mac' || !event.metaKey || event.ctrlKey || event.altKey) return false
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false
    event.preventDefault()
    window
      .getSelection()
      ?.modify(
        event.shiftKey ? 'extend' : 'move',
        event.key === 'ArrowLeft' ? 'backward' : 'forward',
        'lineboundary',
      )
    return true
  }

  /**
   * 输入历史：光标在最前面时按上箭头，换成上一次发过的话，再按接着往前；下箭头往回，翻过头回到原来写了一半的字。
   * 光标不在最前面时上下箭头照常在多行文字里移动。动手改了字就不算在翻了。
   */
  const recall = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false
    const up = event.key === 'ArrowUp'
    const state = recalling.current
    const area = event.currentTarget
    if (!state && !(up && area.selectionStart === 0 && area.selectionEnd === 0)) return false
    const sent = submittedHistory(draftKey)
    const back = (state?.back ?? 0) + (up ? 1 : -1)
    if (back > sent.length) return Boolean(state)
    event.preventDefault()
    if (back <= 0) {
      recalling.current = null
      setText(state?.draft ?? '')
      return true
    }
    recalling.current = { back, draft: state ? state.draft : text }
    setText(sent[sent.length - back] ?? '')
    return true
  }

  /** 带附件时不能发成 issue（快速记录只收文字） */
  const asIssueBlocked = images.length > 0 || extras.length > 0 || comments.length > 0
  /** 发成 issue：建成功才清空输入框和草稿；失败文字留着 */
  const toIssue = async () => {
    const capture = props.asIssue
    if (!capture || !text.trim() || asIssueBlocked || busy) return
    const sentText = text
    if (await capture(sentText.trim())) {
      setText((now) => (now === sentText ? '' : now))
      dropDraft(draftKey)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 经理输入框：Cmd+Enter（Windows/Linux 为 Ctrl+Enter）发成 issue；输入法组字中不算
    if (
      props.asIssue &&
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.altKey &&
      (currentPlatform() === 'mac' ? event.metaKey : event.ctrlKey) &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault()
      void toIssue()
      return
    }
    const shortcut = draftShortcut(currentPlatform(), event.nativeEvent)
    if (shortcut) {
      const noteKey = sessionId ? notesKey(deviceId, sessionId) : null
      const draft: DraftSnapshot = {
        text,
        images,
        extras,
        comments,
        notes: noteKey ? notesOf(noteKey) : [],
      }
      const area = event.currentTarget
      if (shortcut === 'clear' && hasDraft(draft)) {
        event.preventDefault()
        cleared.current = {
          key: draftKey,
          draft,
          start: area.selectionStart,
          end: area.selectionEnd,
        }
        recalling.current = null
        disarm()
        setText('')
        setImages([])
        setExtras([])
        saveDraftComments(draftKey, [])
        if (noteKey) clearNotes(noteKey)
        suggest.typed('', 0)
        setError(null)
        return
      }
      const back = cleared.current
      // 后来输入的文字先由原生撤销处理，回到空草稿后才撤销这次清空。
      if (shortcut === 'undo' && !hasDraft(draft) && back?.key === draftKey) {
        event.preventDefault()
        cleared.current = null
        setText(back.draft.text)
        setImages(back.draft.images)
        setExtras(back.draft.extras)
        saveDraftComments(draftKey, back.draft.comments)
        if (noteKey) restoreNotes(noteKey, back.draft.notes)
        requestAnimationFrame(() => area.setSelectionRange(back.start, back.end))
        return
      }
    }
    // 光标紧挨着提到的会话按退格、删除：整片删掉
    if (guard.onKeyDown(event)) return
    // 单子开着：上下键、回车、Tab、Esc 先归它
    if (suggest.onKeyDown(event)) return
    if (lineJump(event)) return
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && recall(event)) return
    if (event.key !== 'Enter' || event.shiftKey) return
    // 输入法还在选词：这个回车是确认候选，不是发送。229 是有些浏览器在组字期间报的键码
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    if (ready) send()
    else if (sendsHeld) resume()
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const data = event.clipboardData
    // 同一台设备上复制的会话片：记下是哪几个，字贴进来以后还是片
    guard.onPaste(event)
    const { files, folders } = filesOf(data)
    const plain = tidyText(data.getData('text/plain'))
    // 从表格、文档里复制文字时，剪贴板里会顺带一张渲染出来的图：有字又有富文本，就按文字贴
    const rich = data.types.includes('text/html') || data.types.includes('text/rtf')
    if (files.length > 0 && !(rich && plain.trim())) {
      // 贴进来的是文件：图片加成附件，别的按文件带；不让文件名当成文字贴进来
      event.preventDefault()
      addFiles(files, false, folders)
      return
    }
    // 贴进来的是文字：不长的照常进输入框；长的不塞进去，转成一片带着，发的时候并回正文
    const verdict = pasteVerdict(plain)
    if (verdict === 'inline') return
    event.preventDefault()
    if (verdict === 'long') {
      setError(t('composer.paste.long', { max: TEXT_LIMIT.toLocaleString(t.lang) }))
    } else if (extras.length >= EXTRAS_LIMIT) {
      setError(t('composer.extra.count', { max: EXTRAS_LIMIT }))
    } else {
      setExtras((current) => mergeExtras(current, [{ kind: 'text', name: null, text: plain }]))
      setError(null)
    }
  }

  /** 把带着的一段文字放回正文（接在打的字后面），那一片拿掉 */
  const inline = (index: number) => {
    const extra = extras[index]
    if (extra?.kind !== 'text') return
    const next = inlineText(text, extra)
    recalling.current = null
    landing.current = next.length
    setText(next)
    setExtras((current) => current.filter((_, at) => at !== index))
    input.current?.focus()
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropping(true)
  }
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
  }
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    setDropping(false)
    const { files, folders } = filesOf(event.dataTransfer)
    addFiles(files, true, folders)
  }

  const [queueBusy, setQueueBusy] = useState<string | null>(null)
  const queuePending = useRef(false)
  const queueAction = (id: string, work: () => Promise<unknown> | undefined) => {
    if (queuePending.current) return
    queuePending.current = true
    setQueueBusy(id)
    setError(null)
    void Promise.resolve()
      .then(work)
      .catch((reason: unknown) => setError(reasonOf(reason, t)))
      .finally(() => {
        queuePending.current = false
        setQueueBusy(null)
      })
  }
  const steer = (message: QueuedMessage) => queueAction(message.id, () => onSteer?.(message.id))

  /** 这一条现在插不进去：它带着图，而这个 harness 引导的时候带不了图 */
  const stuck = (message: QueuedMessage) => props.steerImages === false && message.images.length > 0

  const unqueue = (message: QueuedMessage, edit: boolean) => {
    if (
      edit &&
      (extras.length + comments.length + message.extras.length > EXTRAS_LIMIT ||
        (extras.some((extra) => extra.kind === 'skill') &&
          message.extras.some((extra) => extra.kind === 'skill')))
    ) {
      setError(t('composer.pendingDraftFull'))
      return
    }
    if (edit && images.length + message.images.length > MAX_IMAGES) {
      setError(t('composer.image.count', { max: MAX_IMAGES }))
      return
    }
    onUnqueue?.(message.id)
    if (!edit) return
    setText((current) =>
      current && message.text ? `${current}\n${message.text}` : current || message.text,
    )
    setImages((current) => [...current, ...message.images])
    setExtras((current) => mergeExtras(current, message.extras))
    input.current?.focus()
  }

  // 回合在跑、发出去插不进去（设置选了排队，或者插不了话）：发的东西排队。主按钮和评论的直接发送都按它写字
  const queuing = running === true && !props.steerNow
  // 有字、有图或带着东西的时候主按钮是发送（回合进行中就是排队）；什么都没写而回合在跑，主按钮是停止
  const mode = filled ? (queuing ? 'queue' : 'send') : running && onStop ? 'stop' : 'send'
  const resume = (id?: string) => queueAction(id ?? 'all', () => props.onResumeQueue?.(id))
  return (
    <>
      {attaching ? <div role="status">{t('composer.file.uploading')}</div> : null}
      {/* 停止后的待发：一行头“⏸ N 条待发 · 全部发送”，下面每条一行，行尾是图标按钮（悬停或聚焦时出现）。
          状态不在每行重复；“连同待发一起发”是发送按钮旁的小开关，只在输入框有内容时出现 */}
      {queued.length > 0 ? (
        <div className="tray">
          {heldCount > 0 ? (
            <div className="tray-head" data-pending-inputs="">
              <Icon name="pause" small />
              <span>{t('composer.pendingCount', { n: heldCount })}</span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="link"
                disabled={!!blocked || queueBusy !== null}
                onClick={() => resume()}
              >
                {t(queueBusy === 'all' ? 'composer.queueSending' : 'composer.pendingSendAll')}
              </button>
            </div>
          ) : null}
          <ul className="tray-list" aria-label={t('composer.queued')}>
            {queued.map((message) => (
              <li key={message.id} className="tray-row">
                {message.extras.map((extra, index) =>
                  // 提到的会话写在正文里，不另出一片
                  extra.kind === 'session' ? null : (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 贴进来的文字没有自己的标识，同一段可以带两遍
                    <span key={index} className="mention">
                      {labelOf(extra)}
                    </span>
                  ),
                )}
                {message.images.length > 0 ? (
                  <span className="mention">
                    {t('composer.imageCount', { n: message.images.length })}
                  </span>
                ) : null}
                <span className="ell grow">
                  <DraftText deviceId={deviceId} text={message.text} extras={message.extras} />
                </span>
                {message.delivery === 'unknown' ? (
                  <span
                    className="tray-unknown"
                    role="img"
                    title={t('inputDelivery.unknown.note')}
                    aria-label={t('inputDelivery.unknown.note')}
                  >
                    <Icon name="info" small />
                  </span>
                ) : null}
                <span className="tray-acts">
                  {message.delivery === 'held' ? (
                    <button
                      type="button"
                      className="ibtn"
                      title={t(
                        queueBusy === message.id
                          ? 'composer.queueSending'
                          : running && onSteer
                            ? 'composer.steer'
                            : 'composer.send',
                      )}
                      aria-label={t(
                        queueBusy === message.id
                          ? 'composer.queueSending'
                          : running && onSteer
                            ? 'composer.steer'
                            : 'composer.send',
                      )}
                      disabled={!!blocked || queueBusy !== null}
                      onClick={() => resume(message.id)}
                    >
                      <Icon name={running && onSteer ? 'steer' : 'send'} small />
                    </button>
                  ) : null}
                  {running && onSteer && !message.delivery ? (
                    // 带着图而图插不进去的那一条：留着能点，点了说为什么（等回合结束它会照常发出去）
                    <button
                      type="button"
                      className="ibtn steer"
                      disabled={!!blocked || queueBusy !== null}
                      title={t(stuck(message) ? 'composer.steer.noImages' : 'composer.steer.note')}
                      aria-label={t('composer.steer')}
                      aria-disabled={stuck(message) || undefined}
                      onClick={() =>
                        stuck(message) ? setError(t('composer.steer.noImages')) : steer(message)
                      }
                    >
                      <Icon name="steer" small />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ibtn edit"
                    title={t('composer.editQueued')}
                    aria-label={t('composer.editQueued')}
                    onClick={() => unqueue(message, true)}
                  >
                    <Icon name="edit" small />
                  </button>
                  <button
                    type="button"
                    className="ibtn"
                    title={t('composer.unqueue')}
                    aria-label={t('composer.unqueue')}
                    onClick={() => unqueue(message, false)}
                  >
                    <Close />
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {queued.some((entry) => entry.delivery === 'unknown') ? (
            <div className="muted">{t('composer.pendingUnknown')}</div>
          ) : null}
        </div>
      ) : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 拖放没有键盘的对应操作，加附件另有按钮 */}
      <div
        className={dropping ? 'cmp dropping' : 'cmp'}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {suggest.popup}
        {images.length > 0 || chipped > 0 || comments.length > 0 ? (
          <ul className="cmp-atts" aria-label={t('composer.attached')}>
            {comments.map((comment, index) => (
              <CommentChip
                key={comment.id}
                comment={comment}
                n={index + 1}
                queue={queuing}
                onSave={(note) => {
                  updateComment(draftKey, comment.id, note)
                  requestCommentFocus(draftKey)
                }}
                onRemove={() => {
                  removeComment(draftKey, comment.id)
                  input.current?.focus()
                }}
                onSend={(note) => {
                  if (!sessionId) return
                  removeComment(draftKey, comment.id)
                  const one = { ...comment, note }
                  sendComment(channel, deviceId, sessionId, one, props.steerNow === true).catch(
                    (reason: unknown) => {
                      saveDraftComments(draftKey, [one, ...loadComments(draftKey)])
                      setError(t('composer.failed', { reason: reasonOf(reason, t) }))
                    },
                  )
                }}
                onLocate={
                  sessionId
                    ? () => void revealOrigin(replica.store, { deviceId, sessionId, ...comment })
                    : undefined
                }
              />
            ))}
            {extras.map((extra, index) =>
              // 提到的会话写在正文里（@[标题]），不另出一片：删掉那几个字就不带了
              extra.kind === 'session' ? null : (
                <ExtraChip
                  deviceId={deviceId}
                  sessionId={sessionId}
                  cwd={cwd}
                  // biome-ignore lint/suspicious/noArrayIndexKey: 贴进来的文字没有自己的标识，同一段可以带两遍
                  key={index}
                  extra={extra}
                  onInline={() => inline(index)}
                  onRemove={() => {
                    setExtras((current) => current.filter((_, at) => at !== index))
                    input.current?.focus()
                  }}
                />
              ),
            )}
            {images.map((image, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 图片没有自己的标识，同一张图可以加两次
              <li key={index} className="cmp-att">
                <button
                  type="button"
                  className="cmp-att-view"
                  title={t('tool.image.view')}
                  aria-label={`${t('tool.image.view')} · ${image.name ?? t('attachment.image')}`}
                  onClick={() => setViewingImage(image)}
                >
                  <img src={image.url} alt={image.name ?? t('attachment.image')} />
                </button>
                <button
                  type="button"
                  className="cmp-att-x"
                  title={t('composer.image.remove')}
                  aria-label={t('composer.image.remove')}
                  onClick={() => setImages((current) => current.filter((_, at) => at !== index))}
                >
                  <Close />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {viewingImage ? (
          <ImageViewer
            url={viewingImage.url}
            label={viewingImage.name ?? t('attachment.image')}
            onClose={() => {
              setViewingImage(null)
              // 等模态层卸载后再恢复编辑焦点，保留原有文字与选择区。
              requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
            }}
          />
        ) : null}
        <div className="cmp-row">
          <div className="men-field">
            <textarea
              data-composer-session={sessionId ? JSON.stringify([deviceId, sessionId]) : undefined}
              ref={input}
              className={ranges.length > 0 ? 'cmp-text men-on' : 'cmp-text'}
              rows={1}
              value={text}
              placeholder={props.placeholder}
              {...guard.props}
              onChange={(event) => {
                recalling.current = null
                setText(event.target.value)
                suggest.typed(event.target.value, event.target.selectionStart)
              }}
              onSelect={(event) => {
                // 光标先挪出片，再按挪好的位置看要不要弹单子
                guard.onSelect()
                const area = event.currentTarget
                suggest.moved(
                  area.selectionStart === area.selectionEnd ? area.selectionStart : null,
                )
              }}
              onFocus={() => suggest.focus(true)}
              onBlur={() => suggest.focus(false)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            {ranges.length > 0 ? (
              <MentionMirror
                area={input}
                text={text}
                ranges={ranges}
                describedBy={guard.describedBy}
              />
            ) : null}
          </div>
        </div>
        <div className="cmp-bar">
          <button
            type="button"
            className="ibtn"
            data-act="attach"
            // 本机文件能直接访问时发送路径；否则上传到会话设备。
            title={t(
              !window.litchShell
                ? 'composer.attach.inline'
                : local
                  ? 'composer.attach'
                  : machine === 'on'
                    ? 'composer.attach.client'
                    : 'composer.attach.remote',
            )}
            aria-label={t('composer.attach')}
            onClick={() => picker.current?.click()}
          >
            <Clip />
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []), true)
              // 清掉，不然同一个文件选第二次不会触发
              event.target.value = ''
            }}
          />
          {embed?.host.onSelectDirectory && sessionId ? (
            <button
              type="button"
              className="ibtn"
              data-act="attach-folder"
              title={t('composer.attachFolder')}
              aria-label={t('composer.attachFolder')}
              onClick={async () => {
                if (extras.length >= EXTRAS_LIMIT)
                  return setError(t('composer.extra.count', { max: EXTRAS_LIMIT }))
                try {
                  const full = await embed.host.onSelectDirectory?.({ deviceId, sessionId })
                  if (full)
                    setExtras((current) =>
                      mergeExtras(current, [fileExtra({ full, dir: true }, cwd, pathTwin(os))]),
                    )
                } catch (reason) {
                  setError(reasonOf(reason, t))
                }
              }}
            >
              <Icon name="folder" />
            </button>
          ) : null}
          {props.lead}
          <SettingsBar
            showSpeedControl={props.showSpeedControl ?? embed?.showSpeedControl ?? true}
            projectPermission={props.projectPermission}
            deviceId={deviceId}
            harness={props.harness}
            cwd={cwd}
            options={options}
            settings={props.settings}
            fresh={props.fresh}
            onChange={props.onSettings}
          />
          <div className="cmp-send-actions">
            {armed ? (
              <span className="cmp-esc ell" role="status">
                {t('composer.escAgain')}
              </span>
            ) : null}
            <ContextMeter
              usage={props.usage ?? null}
              compact={props.compact}
              limits={
                props.harness && !props.sessionId?.startsWith('agy:sdk:')
                  ? {
                      deviceId,
                      harness: props.harness,
                    }
                  : undefined
              }
            />
            {heldCount > 0 && props.pendingSend && filled ? (
              // 紧挨发送键（上下文圆环不挪）。开着：这条连同待发的一起发（默认）；关着：只发这条，待发的留着
              <button
                type="button"
                className="cmp-pending"
                aria-pressed={props.pendingSend.value === 'include'}
                title={t('composer.pendingWith.note', { n: heldCount })}
                onClick={() =>
                  props.pendingSend?.change(
                    props.pendingSend.value === 'include' ? 'only' : 'include',
                  )
                }
              >
                {t('composer.pendingWith', { n: heldCount })}
              </button>
            ) : null}
            {props.asIssue ? (
              <AsIssueButton
                label={t('iv2.capture.composer')}
                tip={
                  asIssueBlocked
                    ? t('iv2.capture.composer.attachments')
                    : t('iv2.capture.composer.tip', {
                        keys: currentPlatform() === 'mac' ? '⌘↩' : 'Ctrl+Enter',
                      })
                }
                disabled={!text.trim() || asIssueBlocked || busy}
                onClick={() => void toIssue()}
              />
            ) : null}
            {mode === 'stop' ? (
              <button
                type="button"
                className={armed ? 'send stop armed' : 'send stop'}
                title={t(interrupt.busy ? 'composer.stopping' : 'composer.stopKeys')}
                aria-label={t(interrupt.busy ? 'composer.stopping' : 'composer.stop')}
                disabled={interrupt.busy}
                aria-busy={interrupt.busy}
                onClick={stop}
              >
                {interrupt.busy ? (
                  <span className="stop-spinner">
                    <Icon name="reload" />
                  </span>
                ) : (
                  <Stop />
                )}
              </button>
            ) : (
              <button
                type="button"
                className="send"
                title={t(
                  sendsHeld
                    ? 'composer.pendingSendAll'
                    : mode === 'queue'
                      ? 'composer.queue'
                      : 'composer.send',
                )}
                aria-label={t(
                  sendsHeld
                    ? 'composer.pendingSendAll'
                    : mode === 'queue'
                      ? 'composer.queue'
                      : 'composer.send',
                )}
                disabled={!ready && !sendsHeld}
                onClick={sendsHeld ? () => resume() : send}
              >
                <Send />
              </button>
            )}
          </div>
        </div>
      </div>
      {props.below}
      {interrupt.busy ? (
        <div className="composer-stopping" role="status">
          {t('composer.stopping')}
        </div>
      ) : null}
      {stopError || error || imageStorageError || imagesRefused || blocked ? (
        <div
          className="cmp-hint err"
          title={
            !stopError && !error && !imageStorageError && !imagesRefused ? blockedTip : undefined
          }
        >
          <span>
            {stopError ??
              error ??
              (imageStorageError ? t('composer.image.draftSave') : null) ??
              (imagesRefused
                ? t(noImages ? 'composer.image.harness' : 'composer.image.unsupported')
                : blocked)}
          </span>
          <AccountAction
            harness={props.harness}
            message={error ?? (!blockedAction ? blocked : null)}
          />
          {!stopError && !error && !imageStorageError && !imagesRefused && blockedAction ? (
            <button
              type="button"
              className="cmp-hint-act"
              data-act="blocked-action"
              onClick={blockedAction.run}
            >
              {blockedAction.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

const NO_SETTINGS: SessionSettings = {
  model: null,
  effort: null,
  speed: null,
  permission: null,
  mode: null,
}
const NO_QUEUE: QueuedMessage[] = []

interface SessionComposerProps {
  deviceId: string
  sessionId: string
  blocked: string | null
}

/** 一个已有会话的输入区：消息发进这个会话，设置改的是这个会话的 */
export function SessionComposer({ deviceId, sessionId, blocked }: SessionComposerProps) {
  const asIssue = useIssueCapture()
  const { channel } = useServices()
  const t = useT()
  const turnIds = useKey<string[]>(keys.turnIds(deviceId, sessionId))
  const last = turnIds?.[turnIds.length - 1] ?? ''
  const running = useKey<TurnView>(keys.turn(deviceId, sessionId, last))?.status === 'running'
  const queued = useKey<QueuedMessage[]>(keys.queued(deviceId, sessionId)) ?? NO_QUEUE
  const [pendingSend, setPendingSend] = useState<'include' | 'only'>('include')
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换会话时恢复默认选择，不沿用另一个会话的选择
  useEffect(() => {
    setPendingSend('include')
  }, [sessionId])
  const asking = (useKey<RequestView[]>(keys.requests(deviceId, sessionId))?.length ?? 0) > 0
  const settings = useKey<SessionSettings>(keys.settings(deviceId, sessionId)) ?? NO_SETTINGS
  const usage = useKey<ContextUsage | null>(keys.usage(deviceId, sessionId))
  const meta = useKey<SessionMeta>(keys.session(deviceId, sessionId))
  const switching = useProviderSwitch(channel, deviceId, sessionId, meta?.harness, settings, usage)
  const can = meta?.can
  const able = can?.compact !== false
  // 它声明了不会压缩：不出这个入口。没有声明的照旧留着，对面说不认识了再停掉并写明原因
  const hidden = can?.declared === true && !able
  const compact = useMemo(
    () =>
      hidden
        ? undefined
        : {
            able,
            busy: running,
            run: () => channel.command('session.compact', { deviceId, sessionId }),
          },
    [channel, deviceId, sessionId, able, running, hidden],
  )

  // 回合进行中发的消息：设置里选的是立即发送、这个会话也插得了话就带 now 直接插进去，否则排队。
  // 带着图而这个 harness 引导时带不了图的，核心照常排着（插不进去不算没发成）
  const device = useKey<DeviceView>(keys.device(deviceId))
  const whenRunning = useRunningSend(can?.steer)
  const onSend = useCallback(
    (text: string, images: ImageAttachment[], extras: MessageExtra[]) => {
      // 差异面板里攒着的批注接在这条消息后面一起发；没发成就还回去（diff/annotations.ts）
      const notes = takeNotes(notesKey(deviceId, sessionId), noteWords(t))
      return channel
        .command('session.send', {
          deviceId,
          sessionId,
          text: withNotes(text, notes.text),
          images,
          extras,
          pending: pendingSend,
          ...(whenRunning === 'steer' ? { now: true } : {}),
        })
        .then((result) => {
          setPendingSend('include')
          return result
        })
        .catch((error: unknown) => {
          notes.restore()
          throw error
        })
    },
    [channel, deviceId, sessionId, t, whenRunning, pendingSend],
  )
  // 打的是 /goal 加上目标：设成持续目标，不当消息发（goal/send.ts）
  const sendOrGoal = useGoalSend(deviceId, sessionId, onSend)
  // 上一轮用的型号：会话打开时是它当时的设置，之后每开始一轮记一次。下一轮要换到别的供应商时提示一行
  const options = useComposeOptions(deviceId, meta?.harness, sessionId)
  const [ranWith, setRanWith] = useState<{ sessionId: string; model: string | null } | null>(null)
  useEffect(() => {
    if (settings.model && ranWith?.sessionId !== sessionId)
      setRanWith({ sessionId, model: settings.model })
  }, [sessionId, settings.model, ranWith?.sessionId])
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在开始一轮的那一下记，跑着的时候换了型号算下一轮的
  useEffect(() => {
    if (running) setRanWith({ sessionId, model: settings.model })
  }, [running, sessionId])
  const switched =
    ranWith?.sessionId === sessionId
      ? switchedProvider(ranWith.model, settings.model, options?.models ?? [])
      : null
  return (
    <>
      {switching.pending ? (
        <ProviderSwitchDialog state={switching} running={running} able={able} />
      ) : null}
      <Composer
        deviceId={deviceId}
        sessionId={sessionId}
        harness={meta?.harness}
        draftKey={`${deviceId}:${sessionId}`}
        cwd={meta?.cwd ?? null}
        onNew={requestNewSession}
        placeholder={
          running
            ? t(runningPlaceholder(whenRunning), {
                harness: nameOf(device, meta?.harness ?? '', t),
              })
            : t('composer.placeholder')
        }
        blocked={blocked}
        lead={
          <>
            <PendingNotes deviceId={deviceId} sessionId={sessionId} />
            {queued.length > 0 && meta?.note ? (
              <div className="cmp-hint" role="status">
                {t.text(meta.note)}
              </div>
            ) : null}
          </>
        }
        below={
          switched ? (
            <div className="cmp-hint" data-provider-switch>
              {t(
                meta?.harness === 'claude-code'
                  ? 'composer.providerSwitch.claude'
                  : 'composer.providerSwitch',
                { name: switched },
              )}
            </div>
          ) : undefined
        }
        running={running}
        turnId={last}
        asking={asking}
        steerNow={whenRunning === 'steer'}
        queued={queued}
        pendingSend={{ value: pendingSend, change: setPendingSend }}
        onResumeQueue={(messageId) =>
          channel.command('session.resumeQueue', {
            deviceId,
            sessionId,
            ...(messageId ? { messageId } : {}),
          })
        }
        settings={settings}
        usage={usage ?? null}
        {...(compact ? { compact } : {})}
        onSettings={(patch) => {
          switching.change(patch).catch(() => {})
        }}
        onSend={sendOrGoal}
        onStop={() => channel.command('session.interrupt', { deviceId, sessionId })}
        // 它不会引导（声明了不会，或者试过对面不认识）就没有“现在就说”，排着的等回合结束照常发
        {...(can?.steer === false
          ? {}
          : {
              onSteer: (messageId: string) =>
                channel.command('session.steer', { deviceId, sessionId, messageId }),
            })}
        steerImages={can?.steerImages !== false}
        asIssue={asIssue}
        onUnqueue={(messageId) => {
          channel.command('session.unqueue', { deviceId, sessionId, messageId }).catch(() => {})
        }}
      />
    </>
  )
}
