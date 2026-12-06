import { createContext, type ReactNode } from 'react'

/** 文档复用 token 渲染；链接、图片、代码及正文识别由所属表面决定。 */
export interface MarkdownPolicy {
  /** 文件预览保持原文；对话和看板默认使用 HTML 白名单。 */
  renderHtml?: false
  text?(text: string): ReactNode
  codeSpan?(text: string): ReactNode
  link(href: string, children: ReactNode, title?: string): ReactNode
  image(href: string, alt: string): ReactNode
  code(lang: string, text: string): ReactNode
}
export const MarkdownPolicyContext = createContext<MarkdownPolicy | null>(null)
