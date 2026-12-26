import { type CoreChannel, createReplica, type SignInAskView } from '@litch/core'
import { type CSSProperties, type ReactElement, useEffect, useMemo, useState } from 'react'
import { ServicesProvider } from '../app/services.tsx'
import { Toasts } from '../app/toasts.tsx'
import type { FileTarget } from '../files/state.ts'
import { translator } from '../i18n/index.ts'
import { Transcript } from '../transcript/Transcript.tsx'
import { EmbedContext } from './context.ts'
import { Preview } from './Preview.tsx'

export interface ChatSession {
  deviceId: string
  sessionId: string
}

export interface ChatFile {
  deviceId: string
  root: string
  path: string
  kind?: 'file' | 'directory'
  line?: number | null
  fragment?: string
}

export interface ChatHost {
  onOpenAccountSettings?(harnessId: string): void
  onOpenExternalUrl?(url: string): void
  /** 接管已解析路径；不提供时文件使用内置预览。 */
  onOpenLocalFile?(file: ChatFile): void
  /** 返回会话设备上可读的绝对路径；取消返回 null。 */
  onSelectDirectory?(session: ChatSession): Promise<string | null>
  onOpenSession?(session: ChatSession): void
  onNewSession?(): void
  onOpenTerminal?(): void
  /** 由宿主完成浏览器登录交接并撤下请求，失败时返回 false。 */
  onBrowserSignIn?(ask: SignInAskView, choice: 'self' | 'cancel'): Promise<boolean>
}

export interface ChatSurfaceProps extends ChatSession {
  channel: CoreChannel
  host?: ChatHost
  profile?: 'consumer' | 'developer'
  /** 正在运行时立即插话或先排队。不能插话时仍由核心排队。 */
  sendMode?: 'now' | 'queue'
  /** 仅控制速度选择器，不改变模型默认档。 */
  showSpeedControl?: boolean
  locale?: string
  theme?: 'light' | 'dark'
  className?: string
  style?: CSSProperties & Record<`--${string}`, string | number>
  /** 返回 undefined 沿用内置译文。不会改写用户消息、模型回答及上游错误原文。 */
  translate?(
    key: string,
    args: Record<string, string | number>,
    fallback: string,
    locale: string,
  ): string | undefined
}

const emptyHost: ChatHost = {}

export function ChatSurface({
  channel,
  deviceId,
  sessionId,
  host = emptyHost,
  profile = 'consumer',
  sendMode,
  showSpeedControl = true,
  locale = 'en',
  theme,
  translate,
  className,
  style,
}: ChatSurfaceProps): ReactElement {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const services = useMemo(
    () => ({
      channel,
      shell: 'browser' as const,
      replica: createReplica(channel, undefined, { conversationDeviceId: deviceId }),
    }),
    [channel, deviceId],
  )
  useEffect(() => services.replica.start(), [services])
  return (
    <ServicesProvider value={services}>
      <div
        ref={setRoot}
        className={`litch-chat ${className ?? ''}`}
        style={style}
        lang={locale}
        data-theme={theme}
        data-skin="standard"
        data-profile={profile}
        data-esc-scope=""
      >
        {root && (
          <Conversation
            key={JSON.stringify([deviceId, sessionId])}
            {...{
              root,
              deviceId,
              sessionId,
              host,
              profile,
              theme,
              sendMode,
              showSpeedControl,
              translate,
              locale,
            }}
          />
        )}
      </div>
    </ServicesProvider>
  )
}

function Conversation({
  root,
  deviceId,
  sessionId,
  host,
  profile,
  theme,
  sendMode,
  showSpeedControl,
  translate,
  locale,
}: ChatSession & {
  root: HTMLElement
  host: ChatHost
  profile: NonNullable<ChatSurfaceProps['profile']>
  theme: ChatSurfaceProps['theme']
  sendMode: ChatSurfaceProps['sendMode']
  showSpeedControl: boolean
  translate: ChatSurfaceProps['translate']
  locale: string
}) {
  const [file, setFile] = useState<FileTarget | null>(null)
  const embed = useMemo(
    () => ({
      root,
      host,
      profile,
      theme,
      sendMode,
      showSpeedControl,
      t: translator(
        /^zh(?:-|$)/i.test(locale) ? 'zh-CN' : 'en',
        translate && ((key, args, fallback) => translate(key, args, fallback, locale)),
      ),
      openFile: host.onOpenLocalFile ?? setFile,
    }),
    [root, host, profile, theme, sendMode, showSpeedControl, translate, locale],
  )
  return (
    <EmbedContext.Provider value={embed}>
      <div className="main">
        <Transcript
          deviceId={deviceId}
          sessionId={sessionId}
          {...(host.onOpenSession ? { onOpen: host.onOpenSession } : {})}
        />
        <Toasts />
        {file && <Preview file={file} onClose={() => setFile(null)} />}
      </div>
    </EmbedContext.Provider>
  )
}
