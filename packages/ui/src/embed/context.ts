import { createContext, useContext } from 'react'
import type { FileTarget } from '../files/state.ts'
import type { Translator } from '../i18n/index.ts'
import type { ChatHost, ChatSurfaceProps } from './index.tsx'

interface Embed {
  root: HTMLElement
  host: ChatHost
  profile: NonNullable<ChatSurfaceProps['profile']>
  theme: ChatSurfaceProps['theme']
  showSpeedControl: boolean
  sendMode: ChatSurfaceProps['sendMode']
  t: Translator
  openFile(file: FileTarget): void
}

export const EmbedContext = createContext<Embed | null>(null)
export const useEmbed = () => useContext(EmbedContext)
export const usePortalRoot = () => useEmbed()?.root ?? document.body
