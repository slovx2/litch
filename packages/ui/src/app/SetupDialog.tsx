// 设置页里“要动手配一下”的功能（连 Chrome、授权 Computer Use、绑定手机、登录 harness……）：
// 页面上只留一行（名字、状态、一个“连接…/设置…”按钮），步骤、命令、商店链接和实时状态都放进这个对话框。
// 对话框里的内容照常订阅状态，连好之后由调用方关掉（或换成完成的样子）。Esc、关闭按钮、点遮罩都收起。
import { type ReactNode, useEffect, useRef } from 'react'
import { useT } from './appearance.ts'
import { Close } from './icons.tsx'

export function SetupDialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string
  onClose(): void
  children: ReactNode
  /** 内容里有长命令时放宽一些 */
  wide?: boolean
}) {
  const t = useT()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])
  return (
    <dialog
      ref={dialog}
      className={wide ? 'modal setup-dialog wide' : 'modal setup-dialog'}
      aria-label={title}
      data-setup-dialog
      onClose={onClose}
      onKeyDown={(event) => {
        // Esc 只关对话框，不让设置页当成“返回”
        if (event.key === 'Escape') event.stopPropagation()
      }}
      onClick={(event) => {
        // 点在遮罩上（对话框本身，而不是里面的内容）
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal-head">
        <span className="grow ell">{title}</span>
        <button
          type="button"
          className="ibtn"
          data-act="setup-close"
          title={t('help.close')}
          aria-label={t('help.close')}
          onClick={onClose}
        >
          <Close />
        </button>
      </div>
      <div className="modal-body setup-body">{children}</div>
    </dialog>
  )
}
