// issue 详情标题行的 ⋯ 菜单（71 号 8.3）：完成、放弃（各弹一行原因框，放弃必填）、重开、合并到…（issue 选择器，
// 不含自己和已结束的）、编辑标题和正文。结束被拦时（还有归属的等你条目、线在跑、结果没回原帖）菜单项不让点，悬停写明原因。
import { useState } from 'react'
import type { ManagerIssueNumber } from '../../../../core/src/model-manager-issue-v2.mts'
import type { ManagerIssueCloseOutcome } from '../../../../protocol/src/manager-issue-v2.mts'
import type { ManagerIssue } from '../../../../protocol/src/manager-issues.mts'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import type { IssueCommands } from '../issues/data.ts'
import { ownedNeeds, useIssueV2 } from './data.ts'
import { IssuePickerPanel } from './IssuePicker.tsx'
import { usePop } from './ListToolbar.tsx'

type Step =
  | { kind: 'close'; outcome: ManagerIssueCloseOutcome }
  | { kind: 'merge' }
  | { kind: 'edit' }

export function IssueMenu({
  id,
  issue,
  issueCommands,
}: {
  id: ManagerIssueNumber
  issue: ManagerIssue
  issueCommands: IssueCommands
}) {
  const t = useT()
  const { view, commands, disabled, reason: offline } = useIssueV2()
  const { open, setOpen, root } = usePop()
  const [step, setStep] = useState<Step | null>(null)
  const [text, setText] = useState('')
  const [title, setTitle] = useState(issue.title)
  const [body, setBody] = useState(issue.body)
  const [error, setError] = useState('')
  const writing = view?.writing.includes(id) ?? false
  const ended = issue.state === 'ended'
  // 结束被拦的原因（客户端按列表头字段先判，设备仍会校验）
  const block = ownedNeeds({ needs: issue.needs ?? { count: 0, related: 0 } })
    ? t('iv2.block.needs')
    : issue.lines?.running
      ? t('iv2.block.lines')
      : issue.missingResultReply
        ? t('iv2.block.reply')
        : null
  const run = (request: Promise<unknown>) =>
    void request.then(
      () => {
        setStep(null)
        setText('')
        setError('')
      },
      (cause) => setError(reasonOf(cause, t)),
    )
  const start = (next: Step) => {
    setOpen(false)
    setError('')
    setText('')
    if (next.kind === 'edit') {
      setTitle(issue.title)
      setBody(issue.body)
    }
    setStep(next)
  }
  const item = (key: string, label: string, onClick: () => void, why?: string | null) => (
    <button
      type="button"
      role="menuitem"
      className="pick-opt"
      data-act={`iv2-menu-${key}`}
      disabled={disabled || writing || Boolean(why)}
      title={disabled ? offline : (why ?? undefined)}
      onClick={onClick}
    >
      <b>{label}</b>
    </button>
  )
  const submitClose = (outcome: ManagerIssueCloseOutcome) => {
    if (outcome === 'dropped' && !text.trim()) return
    run(commands.close(id, outcome, text.trim() || undefined))
  }
  return (
    <span className="iv2-menu" ref={root}>
      <button
        type="button"
        className="ibtn"
        data-act="iv2-menu"
        aria-label={t('iv2.menu')}
        title={t('iv2.menu')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        ⋯
      </button>
      {open ? (
        <div className="pick-pop down iv2-menu-pop" role="menu">
          {ended ? (
            item('reopen', t('iv2.reopen'), () => run(commands.reopen(id)))
          ) : (
            <>
              {item(
                'done',
                t('iv2.close.done'),
                () => start({ kind: 'close', outcome: 'done' }),
                block,
              )}
              {item(
                'drop',
                t('iv2.close.drop'),
                () => start({ kind: 'close', outcome: 'dropped' }),
                block,
              )}
              {item('merge', t('iv2.merge'), () => start({ kind: 'merge' }))}
            </>
          )}
          {item('edit', t('iv2.edit'), () => start({ kind: 'edit' }))}
        </div>
      ) : null}
      {step?.kind === 'merge' ? (
        <IssuePickerPanel
          value={undefined}
          specials={[]}
          exclude={id}
          label={t('iv2.merge.title')}
          onPick={(into) => {
            if (into && into !== 'none') run(commands.merge(id, into))
            else setStep(null)
          }}
          onClose={() => setStep(null)}
        />
      ) : null}
      {step?.kind === 'close' ? (
        <form
          className="iv2-step"
          data-iv2-close={step.outcome}
          onSubmit={(event) => {
            event.preventDefault()
            submitClose(step.outcome)
          }}
        >
          <input
            className="req-input grow"
            // biome-ignore lint/a11y/noAutofocus: 原因框是点了菜单项才出现的，直接接着输入
            autoFocus
            value={text}
            placeholder={t(
              step.outcome === 'dropped' ? 'iv2.close.reason.required' : 'iv2.close.reason',
            )}
            aria-label={t(
              step.outcome === 'dropped' ? 'iv2.close.reason.required' : 'iv2.close.reason',
            )}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) setStep(null)
            }}
          />
          <button type="button" className="btn ghost" onClick={() => setStep(null)}>
            {t('manager.cancel')}
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={writing || (step.outcome === 'dropped' && !text.trim())}
          >
            {t(step.outcome === 'done' ? 'iv2.close.done' : 'iv2.close.drop')}
          </button>
        </form>
      ) : null}
      {step?.kind === 'edit' ? (
        <form
          className="iv2-step iv2-edit"
          data-iv2-edit
          onSubmit={(event) => {
            event.preventDefault()
            if (!title.trim()) return
            run(
              issueCommands.update({
                id,
                revision: issue.revision,
                patch: {
                  ...(title.trim() !== issue.title ? { title: title.trim() } : {}),
                  ...(body !== issue.body ? { body } : {}),
                },
                why: t('iv2.edit.why'),
              }),
            )
          }}
        >
          <input
            className="req-input"
            // biome-ignore lint/a11y/noAutofocus: 点“编辑”才出现，直接改标题
            autoFocus
            value={title}
            aria-label={t('iv2.field.title')}
            onChange={(event) => setTitle(event.target.value)}
          />
          <textarea
            className="req-input"
            rows={4}
            value={body}
            aria-label={t('iv2.field.body')}
            onChange={(event) => setBody(event.target.value)}
          />
          <span className="iv2-step-actions">
            <button type="button" className="btn ghost" onClick={() => setStep(null)}>
              {t('manager.cancel')}
            </button>
            <button type="submit" className="btn primary" disabled={!title.trim()}>
              {t('iv2.edit.save')}
            </button>
          </span>
        </form>
      ) : null}
      {error ? (
        <p className="err iv2-step-error" role="alert">
          {error}
        </p>
      ) : null}
    </span>
  )
}
