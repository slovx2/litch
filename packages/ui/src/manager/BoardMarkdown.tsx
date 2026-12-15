// 显式文件链接按经理会话解析；普通正文与行内代码只识别看板编号。
import { ExternalLink } from '../transcript/ExternalLink.tsx'
import { Link } from '../transcript/FileLinks.tsx'
import { languageOf } from '../transcript/highlight.tsx'
import { Markdown } from '../transcript/Markdown.tsx'
import { MermaidBlock } from '../transcript/Mermaid.tsx'
import { type MarkdownPolicy, MarkdownPolicyContext } from '../transcript/markdown-policy.ts'
import { BoardReferences } from './BoardReferences.tsx'

const plain: MarkdownPolicy = {
  // 链接标题不再嵌套编号按钮，保留作者明确指定的链接目标。
  link: (href, children, title) => (
    <MarkdownPolicyContext.Provider value={plain}>
      <Link href={href} title={title} unrecognized="disable">
        {children}
      </Link>
    </MarkdownPolicyContext.Provider>
  ),
  image: (href, alt) => <ExternalLink href={href}>{alt || href}</ExternalLink>,
  code: (lang, text) =>
    languageOf(lang) === 'mermaid' ? (
      <MermaidBlock text={text} open={false} />
    ) : (
      <pre>
        <code>{text}</code>
      </pre>
    ),
}
const policy: MarkdownPolicy = {
  ...plain,
  text: (text) => <BoardReferences text={text} />,
  codeSpan: (text) => (
    <code>
      <BoardReferences text={text} />
    </code>
  ),
}

export function BoardMarkdown({ text }: { text: string }) {
  return (
    <div className="mg-markdown">
      <MarkdownPolicyContext.Provider value={policy}>
        <Markdown text={text} streaming={false} anchor="manager-board" />
      </MarkdownPolicyContext.Provider>
    </div>
  )
}
