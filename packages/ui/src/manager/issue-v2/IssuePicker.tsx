// issue 选择器（71 号 8.7）：要选一个 issue 的地方都用它（条目页、工作线页按 issue 筛选，列表的“相关”筛选，
// 改归属，详情的“合并到…”）。点开是浮层：搜索框自动聚焦（编号或标题，“X-12”“12”都能命中），
// 下面先是固定项（筛选时“全部 issue”“不属于任何 issue”），再是未结束的 issue 按最近更新排，滚到底读下一页。
// 键盘：上下键走、Enter 选、Esc 收起并回到触发按钮、Tab 离开即收起；输入法组字中的 Enter 不选。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  ManagerIssueHeadV2,
  ManagerIssueNumber,
} from '../../../../core/src/model-manager-issue-v2.mts'
import { useT } from '../../app/appearance.ts'
import { reasonOf } from '../../app/errors.ts'
import { ago } from '../../app/format.ts'
import { Caret } from '../../app/icons.tsx'
import { type IssuePick, issueTitleIn, useIssueV2 } from './data.ts'
import { StateDot } from './parts.tsx'

/** 输入停多久再搜 */
const SEARCH_DELAY = 200

interface Special {
  key: IssuePick
  text: string
}

export function IssuePickerPanel({
  value,
  specials,
  exclude,
  label,
  onPick,
  onClose,
}: {
  value: IssuePick | undefined
  /** 顶上的固定项（筛选的“全部 issue”“不属于任何 issue”；线改归属的“不属于任何 issue”） */
  specials: Special[]
  /** 不列出的编号（合并到时排除自己） */
  exclude?: ManagerIssueNumber | undefined
  label: string
  /** title：选中的是搜到的 issue 时带上它的标题 */
  onPick(value: IssuePick, title?: string): void
  onClose(): void
}) {
  const t = useT()
  const { commands } = useIssueV2()
  const [query, setQuery] = useState('')
  const [entries, setEntries] = useState<ManagerIssueHeadV2[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [active, setActive] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  /** 只认最近一次搜索的回包 */
  const seq = useRef(0)
  const run = (text: string, after: string | null) => {
    const mine = ++seq.current
    setLoading(true)
    commands.search(text, after ?? undefined).then(
      (page) => {
        if (mine !== seq.current) return
        setEntries((was) => (after ? [...was, ...page.entries] : page.entries))
        setCursor(page.nextCursor)
        setLoading(false)
        setError('')
        setNow(Date.now())
      },
      (cause) => {
        if (mine !== seq.current) return
        setLoading(false)
        setError(reasonOf(cause, t))
      },
    )
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 换了搜索词才重搜，从第一页起
  useEffect(() => {
    setActive(0)
    const timer = setTimeout(() => run(query, null), query ? SEARCH_DELAY : 0)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => field.current?.focus(), [])
  const searching = query.trim().length > 0
  const fixed = searching ? [] : specials
  // 当前选中的排在固定项之后，其余按设备给的顺序（最近更新在前）
  const shown = entries
    .filter((head) => head.id !== exclude)
    .sort((a, b) => Number(!searching && b.id === value) - Number(!searching && a.id === value))
  const total = fixed.length + shown.length
  const more = () => {
    if (loading || !cursor) return
    run(query, cursor)
  }
  const pickAt = (at: number) => {
    const special = fixed[at]
    if (special) return onPick(special.key)
    const head = shown[at - fixed.length]
    if (head) onPick(head.id, head.title)
  }
  useLayoutEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[data-pick-at="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <div className="pick-pop down iv2-picker" data-iv2-picker>
      <input
        ref={field}
        className="pick-search"
        type="search"
        value={query}
        placeholder={t('iv2.picker.search')}
        aria-label={t('iv2.picker.search')}
        aria-controls="iv2-picker-list"
        aria-activedescendant={total ? `iv2-pick-${active}` : undefined}
        role="combobox"
        aria-expanded="true"
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
          } else if (event.key === 'Tab') {
            onClose()
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = Math.max(
              0,
              Math.min(total - 1, active + (event.key === 'ArrowDown' ? 1 : -1)),
            )
            setActive(next)
            if (next >= total - 3) more()
          } else if (event.key === 'Enter') {
            event.preventDefault()
            pickAt(active)
          }
        }}
      />
      <div
        ref={list}
        id="iv2-picker-list"
        className="pick-list iv2-picker-list"
        role="listbox"
        aria-label={label}
        onScroll={(event) => {
          const el = event.currentTarget
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24) more()
        }}
      >
        {fixed.map((special, at) => (
          <button
            type="button"
            role="option"
            id={`iv2-pick-${at}`}
            tabIndex={-1}
            key={special.key ?? '*'}
            className="pick-opt iv2-pick-opt"
            data-pick-at={at}
            data-pick-special={special.key ?? 'all'}
            data-active={at === active || undefined}
            aria-selected={value === special.key}
            onMouseEnter={() => setActive(at)}
            onClick={() => onPick(special.key)}
          >
            <b className="ell">{special.text}</b>
            {value === special.key ? <Check /> : null}
          </button>
        ))}
        {fixed.length && shown.length ? <hr className="iv2-pick-sep" /> : null}
        {shown.map((head, i) => {
          const at = fixed.length + i
          return (
            <button
              type="button"
              role="option"
              id={`iv2-pick-${at}`}
              tabIndex={-1}
              key={head.id}
              className="pick-opt iv2-pick-opt"
              data-pick-at={at}
              data-pick-issue={head.id}
              data-active={at === active || undefined}
              aria-selected={value === head.id}
              aria-label={`${head.id} ${head.title}`}
              title={`${head.id} ${head.title}`}
              onMouseEnter={() => setActive(at)}
              onClick={() => onPick(head.id, head.title)}
            >
              <StateDot state={head.state} outcome={head.outcome} />
              <span className="mono iv2-pick-id">{head.id}</span>
              <b className="ell">{head.title}</b>
              {value === head.id ? <Check /> : null}
              <time className="iv2-pick-time">{ago(head.updatedAt, now, t)}</time>
            </button>
          )
        })}
        {!loading && !error && !shown.length && searching ? (
          <div className="pick-none">{t('iv2.picker.empty')}</div>
        ) : null}
        {error ? (
          <div className="pick-none err" role="alert">
            {error}
          </div>
        ) : null}
        {loading ? <div className="pick-none">{t('manager.loading')}</div> : null}
      </div>
    </div>
  )
}

function Check() {
  return (
    <span className="iv2-pick-check" aria-hidden="true">
      ✓
    </span>
  )
}

/** 选中值在触发按钮上的样子：全部、不属于任何 issue，或“前缀：编号”（悬停看标题） */
export function pickText(
  t: ReturnType<typeof useT>,
  value: IssuePick,
  allText: string,
  prefix: string,
  /** 选中的 issue 的标题（悬停显示）；不知道为 null */
  issueTitle: string | null,
): { text: string; title: string } {
  if (value === null) return { text: allText, title: '' }
  if (value === 'none') return { text: t('iv2.none.group'), title: '' }
  return {
    text: `${prefix}${t('iv2.colon')}${value}`,
    title: issueTitle ? `${value} ${issueTitle}` : value,
  }
}

/**
 * 带触发按钮的选择器：紧凑的文字按钮加小箭头，点开是浮层。
 * filter：筛选场景，顶上有“全部 issue”“不属于任何 issue”，选了以后旁边给清除。
 * none：改归属时（只用于线）顶上放“不属于任何 issue”。
 */
export function IssuePicker({
  value,
  onChange,
  label,
  filter,
  none,
  allText,
  prefix,
  exclude,
  disabled,
  title,
  act = 'iv2-issue-picker',
}: {
  value: IssuePick
  onChange(value: IssuePick): void
  label: string
  filter?: boolean | undefined
  none?: boolean | undefined
  /** 没选时按钮上的字；缺省“全部 issue” */
  allText?: string | undefined
  /** 选中时的前缀；缺省“issue” */
  prefix?: string | undefined
  exclude?: ManagerIssueNumber | undefined
  disabled?: boolean | undefined
  /** 不能点时的原因 */
  title?: string | undefined
  act?: string | undefined
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const { view } = useIssueV2()
  /** 刚从搜索结果里选的那条的标题；之后以核心给的为准 */
  const [picked, setPicked] = useState<{ id: string; title: string } | null>(null)
  const issueTitle =
    value && value !== 'none'
      ? (issueTitleIn(view, value) ?? (picked?.id === value ? picked.title : null))
      : null
  const shown = pickText(
    t,
    value,
    allText ?? t('iv2.filter.all'),
    prefix ?? t('iv2.issue'),
    issueTitle,
  )
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open])
  const specials: Special[] = filter
    ? [
        { key: null, text: t('iv2.filter.all') },
        { key: 'none', text: t('iv2.none.group') },
      ]
    : none
      ? [{ key: 'none', text: t('iv2.none.group') }]
      : []
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  return (
    <span className="iv2-pick" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="iv2-filter-btn"
        data-act={act}
        data-active={(filter && value !== null) || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? title : shown.title ? `${label}${t('iv2.colon')}${shown.title}` : label}
        onClick={() => setOpen(!open)}
      >
        <span className="ell">{shown.text}</span>
        <Caret />
      </button>
      {filter && value !== null ? (
        <button
          type="button"
          className="iv2-pick-clear"
          data-act={`${act}-clear`}
          aria-label={t('iv2.chip.remove', { label: shown.text })}
          title={t('iv2.chip.remove', { label: shown.text })}
          onClick={() => onChange(null)}
        >
          ×
        </button>
      ) : null}
      {open ? (
        <IssuePickerPanel
          value={value}
          specials={specials}
          exclude={exclude}
          label={label}
          onPick={(next, title) => {
            if (next && next !== 'none' && title) setPicked({ id: next, title })
            onChange(next)
            close()
          }}
          onClose={close}
        />
      ) : null}
    </span>
  )
}
