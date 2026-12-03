// 快速记录（71 号 8.5）：看板顶栏的“新建 issue”与 ⌘I（Windows/Linux 为 Ctrl+I）打开屏幕正中的弹窗，只建新 issue。
// 输入区多行、自增高，只收文字；底部右侧一个主按钮。Enter 或 ⌘↵ 提交、Shift+Enter 换行，输入法组字中不提交；
// Esc 或点遮罩关闭。草稿按设备 + 经理存在本机（与会话输入框草稿同一存储），提交成功才清空；失败留着并在弹窗里报错，
// 重试沿用同一个幂等键，设备不会建出两条。
import { useEffect, useRef, useState } from 'react'
import type { ManagerIssueNumber } from '../../../../core/src/model-manager-issue-v2.mts'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import { Icon } from '../../app/icons.tsx'
import { currentPlatform } from '../../app/platform.ts'
import { loadDraft, saveDraft } from '../../composer/drafts.ts'
import type { IssueV2Commands } from './data.ts'

/** 快捷键的写法：macOS 用符号，别处写 Ctrl */
export const modKeys = (key: string) => (currentPlatform() === 'mac' ? `⌘${key}` : `Ctrl+${key}`)

/** 快速记录草稿在会话草稿存储里的键 */
export const captureDraftKey = (deviceId: string, managerId: string) =>
  `issue-capture:${deviceId}:${managerId}`

/** 弹窗里输入区最多长到这么多行，再多在里面滚 */
const MAX_ROWS = 12

function CaptureDialog({
  draftKey,
  commands,
  onDone,
  onClose,
}: {
  draftKey: string
  commands: IssueV2Commands
  onDone(id: ManagerIssueNumber): void
  onClose(): void
}) {
  const t = useT()
  const [text, setText] = useState(() => loadDraft(draftKey))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  /** 这次提交的幂等键：失败重试沿用，内容改了换新的 */
  const attempt = useRef<{ text: string; key: string } | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  // 随内容自增高，超过 MAX_ROWS 行在里面滚
  // biome-ignore lint/correctness/useExhaustiveDependencies: 内容变了才量
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    const line = Number.parseFloat(getComputedStyle(el).lineHeight) || 20
    el.style.height = `${Math.min(el.scrollHeight, line * MAX_ROWS + 16)}px`
  }, [text])
  const submit = async () => {
    const value = text.trim()
    if (!value || busy) return
    if (attempt.current?.text !== value) attempt.current = { text: value, key: crypto.randomUUID() }
    setBusy(true)
    setError('')
    try {
      const result = await commands.capture(value, 'quick', attempt.current.key)
      saveDraft(draftKey, '')
      onDone(result.id)
    } catch (cause) {
      setError(t('iv2.capture.failed', { reason: reasonOf(cause, t) }))
      setBusy(false)
    }
  }
  const submitKeys = modKeys('↩')
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 点遮罩关闭；键盘上用 Esc
    <div
      className="iv2-modal-mask"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="iv2-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('iv2.capture')}
        data-iv2-capture
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }}
      >
        <header className="iv2-modal-head">
          <b className="grow">{t('iv2.capture')}</b>
          <button
            type="button"
            className="ibtn"
            data-act="iv2-capture-close"
            aria-label={t('iv2.capture.close')}
            title={t('iv2.capture.close')}
            onClick={onClose}
          >
            ✕
          </button>
        </header>
        <div className="cmp iv2-capture-cmp">
          <textarea
            ref={input}
            className="cmp-text iv2-capture-text"
            data-iv2-capture-input
            rows={3}
            placeholder={t('iv2.capture.placeholder')}
            aria-label={t('iv2.capture')}
            value={text}
            onChange={(event) => {
              setError('')
              setText(event.target.value)
              saveDraft(draftKey, event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              // 输入法还在选词：这个回车是确认候选
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.shiftKey && !(event.metaKey || event.ctrlKey)) return
              event.preventDefault()
              void submit()
            }}
          />
          <div className="iv2-capture-bar">
            <button
              type="button"
              className="btn primary iv2-capture-submit"
              data-act="iv2-capture-submit"
              disabled={!text.trim() || busy}
              title={`${t('iv2.capture')}（${submitKeys}）`}
              onClick={() => void submit()}
            >
              {t('iv2.capture')}
              <kbd className="kbd">{submitKeys}</kbd>
            </button>
          </div>
        </div>
        {error ? (
          <p className="err iv2-capture-err" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export function QuickCapture({
  deviceId,
  managerId,
  commands,
  disabled,
  reason,
  onCaptured,
}: {
  deviceId: string
  managerId: string
  commands: IssueV2Commands
  disabled: boolean
  /** 不能点时的原因（离线、只读） */
  reason: string
  onCaptured(id: ManagerIssueNumber): void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // ⌘I / Ctrl+I：经理页打开着就能叫出；输入法组字中、已有别的模态窗口时不管
  useEffect(() => {
    if (disabled) return
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return
      const mod = currentPlatform() === 'mac' ? event.metaKey : event.ctrlKey
      if (!mod || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'i') return
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [disabled])
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="btn primary iv2-capture-btn"
        data-act="iv2-capture"
        disabled={disabled}
        title={disabled ? reason : t('iv2.capture.tip', { keys: modKeys('I') })}
        aria-label={t('iv2.capture')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts={currentPlatform() === 'mac' ? 'Meta+I' : 'Control+I'}
        onClick={() => setOpen(true)}
      >
        <Icon name="plus" small />
        <span className="iv2-capture-label">{t('iv2.capture')}</span>
        <kbd className="kbd">{modKeys('I')}</kbd>
      </button>
      {open ? (
        <CaptureDialog
          draftKey={captureDraftKey(deviceId, managerId)}
          commands={commands}
          onClose={close}
          onDone={(id) => {
            setOpen(false)
            onCaptured(id)
          }}
        />
      ) : null}
    </>
  )
}
