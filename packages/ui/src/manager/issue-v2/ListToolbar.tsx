// issue 列表的筛选栏（71 号 8.2 / X-37）：只占一行，搜索框在左伸缩，右边紧凑的筛选按钮（状态单选、来源多选）；
// 放不下时收成一个“筛选”按钮（带已生效数量），点开是同样两项的竖排面板。已生效的筛选在下面排成可逐个去掉的标签。
// 整块吸在看板滚动区顶上。状态单选带计数；来源多选不关菜单，按 counts.byOrigin 展示计数，未返回时不伪造数字。
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  ManagerIssueFilter,
  ManagerIssueListCounts,
} from '../../../../core/src/model-manager-issue-v2.mts'
import type { ManagerIssueOpenState } from '../../../../protocol/src/manager-issue-v2.mts'
import { useT } from '../../app/appearance.ts'
import { Caret, Check } from '../../app/icons.tsx'
import {
  activeV2FilterCount,
  type IssueOriginCounts,
  MANAGER_ISSUE_ORIGINS,
  type ManagerIssueOrigin,
  patchIssueListFilter,
  readFilterOrigins,
  readOriginCounts,
  toggleOriginSelection,
} from './origin.ts'
import { issueOriginText } from './text.ts'

/** 搜索框停多久再查 */
const SEARCH_DELAY = 300

/** 点到外面收起的浮层 */
export function usePop() {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      setOpen(false)
      root.current?.querySelector<HTMLElement>('button')?.focus()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return { open, setOpen, root }
}

/** 工具栏放不下就收：内容比工具栏宽时为 true，宽回到当时需要的宽度再展开（免得来回跳） */
export function useCompactBar() {
  const bar = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  const needed = useRef(0)
  useLayoutEffect(() => {
    const el = bar.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () =>
      setCompact((was) => {
        if (!was && el.scrollWidth > el.clientWidth + 1) {
          needed.current = el.scrollWidth
          return true
        }
        if (was && el.clientWidth >= needed.current) return false
        return was
      })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  })
  return { bar, compact }
}

/**
 * 一组单选：工具栏里是“名字 ▾”按钮加浮层，收起的筛选面板里是一行“名字 + 分段按钮”。
 * 选了第一项以外的算生效（按钮写选中的那项、换强调色）；always 时按钮一直写选中项（排序）。
 */
export function Options<V extends string>({
  name,
  value,
  choices,
  onChange,
  inline,
  always,
  act,
}: {
  name: string
  value: V
  choices: [V, string][]
  onChange(value: V): void
  inline?: boolean | undefined
  always?: boolean | undefined
  act?: string | undefined
}) {
  const { open, setOpen, root } = usePop()
  const current = choices.find(([key]) => key === value)
  const active = !always && value !== choices[0]?.[0]
  if (inline)
    return (
      <div className="iv2-filter-row">
        <span className="dim">{name}</span>
        <fieldset className="seg iv2-filter-seg" aria-label={name}>
          {choices.map(([key, text]) => (
            <button
              type="button"
              key={key}
              data-choice={key}
              aria-pressed={key === value}
              onClick={() => onChange(key)}
            >
              {text}
            </button>
          ))}
        </fieldset>
      </div>
    )
  return (
    <span className="iv2-pick" ref={root}>
      <button
        type="button"
        className="iv2-filter-btn"
        data-act={act}
        data-active={active || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={name}
        onClick={() => setOpen(!open)}
      >
        <span className="ell">{active || always ? current?.[1] : name}</span>
        <Caret />
      </button>
      {open ? (
        <div className="pick-pop down iv2-filter-pop">
          <div className="pick-list" role="listbox" aria-label={name}>
            {choices.map(([key, text]) => (
              <button
                type="button"
                role="option"
                key={key}
                data-choice={key}
                className="pick-opt"
                aria-selected={key === value}
                onClick={() => {
                  onChange(key)
                  setOpen(false)
                }}
              >
                <b>{text}</b>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </span>
  )
}

type StateChoice = ManagerIssueOpenState | 'any'

const stateOf = (filter: ManagerIssueFilter): StateChoice =>
  filter.states?.length === 1 ? (filter.states[0] ?? 'any') : 'any'

/** 改筛选的补丁：值为 undefined 的键是去掉这一项 */
type FilterPatch = Parameters<typeof patchIssueListFilter>[1]

/** 来源多选：工具栏里是“来源 [N] ▾”按钮加不关菜单的复选浮层；收起面板里是一行复选按钮 */
function OriginPicker({
  selected,
  counts,
  inline,
  onChange,
}: {
  selected: readonly ManagerIssueOrigin[]
  counts: IssueOriginCounts | null
  inline?: boolean | undefined
  onChange(next: ManagerIssueOrigin[]): void
}) {
  const t = useT()
  const { open, setOpen, root } = usePop()
  const active = selected.length > 0
  if (inline)
    return (
      <div className="iv2-filter-row" data-origin-inline>
        <span className="dim">{t('iv2.filter.source')}</span>
        <fieldset className="iv2-origin-inline" aria-label={t('iv2.filter.source')}>
          <button
            type="button"
            className="iv2-origin-chip"
            data-act="iv2-origin-all"
            aria-pressed={!active}
            onClick={() => onChange([])}
          >
            <span>{t('iv2.filter.source.any')}</span>
            {counts ? <span className="iv2-opt-num">{counts.all}</span> : null}
          </button>
          {MANAGER_ISSUE_ORIGINS.map((origin) => {
            const checked = selected.includes(origin)
            return (
              // biome-ignore lint/a11y/useSemanticElements: 自定义方框复选按钮与皮肤一致
              <button
                type="button"
                role="checkbox"
                key={origin}
                className="iv2-origin-chip"
                data-act="iv2-origin-toggle"
                data-origin={origin}
                aria-checked={checked}
                title={t(`iv2.origin.${origin}.desc`)}
                onClick={() => onChange(toggleOriginSelection(selected, origin))}
              >
                <span className="iv2-origin-box" aria-hidden="true">
                  {checked ? <Check /> : null}
                </span>
                <span>{issueOriginText(t, origin)}</span>
                {counts ? <span className="iv2-opt-num">{counts.byOrigin[origin]}</span> : null}
              </button>
            )
          })}
        </fieldset>
      </div>
    )
  return (
    <span className="iv2-pick" ref={root}>
      <button
        type="button"
        className="iv2-filter-btn"
        data-act="iv2-filter-source"
        data-active={active || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('iv2.filter.source.tip')}
        onClick={() => setOpen(!open)}
      >
        <span className="ell">{t('iv2.filter.source')}</span>
        {active ? (
          <span className="iv2-filter-count" data-origin-count>
            {selected.length}
          </span>
        ) : null}
        <Caret />
      </button>
      {open ? (
        <div
          className="pick-pop down iv2-filter-pop iv2-origin-pop"
          role="dialog"
          aria-label={t('iv2.filter.source')}
          data-origin-menu
        >
          <div className="pick-list">
            <button
              type="button"
              className="pick-opt iv2-origin-opt"
              data-act="iv2-origin-all"
              aria-pressed={!active}
              onClick={() => onChange([])}
            >
              <span className="iv2-origin-mark" aria-hidden="true">
                {!active ? <Check /> : null}
              </span>
              <span className="iv2-origin-main">
                <b>{t('iv2.filter.source.any')}</b>
              </span>
              {counts ? <span className="iv2-opt-num">{counts.all}</span> : null}
            </button>
            <hr className="iv2-pop-sep" />
            {MANAGER_ISSUE_ORIGINS.map((origin) => {
              const checked = selected.includes(origin)
              return (
                // biome-ignore lint/a11y/useSemanticElements: 浮层内带方框的多选项
                <button
                  type="button"
                  role="checkbox"
                  key={origin}
                  className="pick-opt iv2-origin-opt"
                  data-act="iv2-origin-toggle"
                  data-origin={origin}
                  aria-checked={checked}
                  title={t(`iv2.origin.${origin}.desc`)}
                  onClick={() => onChange(toggleOriginSelection(selected, origin))}
                >
                  <span className="iv2-origin-box" aria-hidden="true">
                    {checked ? <Check /> : null}
                  </span>
                  <span className="iv2-origin-main">
                    <span className="iv2-origin-line">
                      <b>{issueOriginText(t, origin)}</b>
                      {origin === 'user' ? (
                        <span className="iv2-opt-sub">{t('iv2.origin.user.short')}</span>
                      ) : null}
                    </span>
                  </span>
                  {counts ? <span className="iv2-opt-num">{counts.byOrigin[origin]}</span> : null}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </span>
  )
}

function Filters({
  filter,
  set,
  inline,
  counts,
}: {
  filter: ManagerIssueFilter
  set(patch: FilterPatch): void
  inline?: boolean | undefined
  counts: ManagerIssueListCounts | null
}) {
  const t = useT()
  const n = (state: ManagerIssueOpenState) => (counts ? ` ${counts[state]}` : '')
  const origins = readFilterOrigins(filter)
  const originCounts = readOriginCounts(counts)
  return (
    <>
      <Options<StateChoice>
        name={t('iv2.filter.state')}
        value={stateOf(filter)}
        inline={inline}
        act="iv2-filter-state"
        choices={[
          ['any', t('iv2.filter.state.any')],
          ['waiting', `${t('iv2.state.waiting')}${n('waiting')}`],
          ['stuck', `${t('iv2.state.stuck')}${n('stuck')}`],
          ['active', `${t('iv2.state.active')}${n('active')}`],
        ]}
        onChange={(state) => set({ states: state === 'any' ? undefined : [state] })}
      />
      <OriginPicker
        selected={origins}
        counts={originCounts}
        inline={inline}
        onChange={(next) => set({ origins: next.length ? next : undefined })}
      />
    </>
  )
}

/** 已生效的筛选：一枚一枚的小标签（不重复堆叠），紧跟“清除筛选” */
function Chips({
  filter,
  set,
  clear,
}: {
  filter: ManagerIssueFilter
  set(patch: FilterPatch): void
  clear(): void
}) {
  const t = useT()
  const chips: { key: string; text: string; clear: FilterPatch }[] = []
  const state = stateOf(filter)
  if (state !== 'any')
    chips.push({
      key: 'state',
      text: `${t('iv2.filter.state')}${t('iv2.colon')}${t(`iv2.state.${state}`)}`,
      clear: { states: undefined },
    })
  const origins = readFilterOrigins(filter)
  for (const origin of origins) {
    const rest = origins.filter((item) => item !== origin)
    chips.push({
      key: `origin:${origin}`,
      text: `${t('iv2.filter.source')}${t('iv2.colon')}${issueOriginText(t, origin)}`,
      clear: { origins: rest.length ? rest : undefined },
    })
  }
  if (!chips.length) return null
  return (
    <div className="iv2-chips" data-iv2-chips>
      {chips.map((chip) => (
        <span key={chip.key} className="iv2-chip-filter" data-filter={chip.key}>
          <span className="ell">{chip.text}</span>
          <button
            type="button"
            aria-label={t('iv2.chip.remove', { label: chip.text })}
            title={t('iv2.chip.remove', { label: chip.text })}
            onClick={() => set(chip.clear)}
          >
            ×
          </button>
        </span>
      ))}
      <button type="button" className="iv2-chips-clear" data-act="iv2-filter-clear" onClick={clear}>
        {t('iv2.filter.clear')}
      </button>
    </div>
  )
}

export function ListToolbar({
  filter,
  onFilter,
  counts,
  trailing,
}: {
  filter: ManagerIssueFilter
  onFilter(filter: ManagerIssueFilter): void
  counts: ManagerIssueListCounts | null
  trailing?: ReactNode
}) {
  const t = useT()
  const { bar, compact } = useCompactBar()
  const { open, setOpen, root } = usePop()
  // 搜索框先改本地字，停 SEARCH_DELAY 再换筛选；外面换了筛选（清除全部、换经理）时跟上
  const [text, setText] = useState(filter.text ?? '')
  const latest = useRef(filter)
  latest.current = filter
  useEffect(() => setText(filter.text ?? ''), [filter.text])
  useEffect(() => {
    if (text === (latest.current.text ?? '')) return
    const timer = setTimeout(
      () => onFilter(patchIssueListFilter(latest.current, { text: text || undefined })),
      SEARCH_DELAY,
    )
    return () => clearTimeout(timer)
  }, [text, onFilter])
  const set = (patch: FilterPatch) => onFilter(patchIssueListFilter(filter, patch))
  const count = activeV2FilterCount(filter)
  return (
    <div className="iv2-sticky" data-iv2-toolbar="issues">
      <div className="iv2-toolbar" ref={bar} data-compact={compact || undefined}>
        <input
          className="req-input iv2-search"
          type="search"
          data-act="iv2-search"
          placeholder={t('iv2.search')}
          aria-label={t('iv2.search')}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {compact ? (
          <span className="iv2-pick" ref={root}>
            <button
              type="button"
              className="iv2-filter-btn"
              data-act="iv2-filters"
              data-active={count || undefined}
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {t('iv2.filters')}
              {count ? <span className="iv2-filter-count">{count}</span> : null}
              <Caret />
            </button>
            {open ? (
              <div
                className="pick-pop down iv2-filters-pop"
                role="dialog"
                aria-label={t('iv2.filters')}
              >
                <Filters filter={filter} set={set} inline counts={counts} />
              </div>
            ) : null}
          </span>
        ) : (
          <Filters filter={filter} set={set} counts={counts} />
        )}
        {trailing}
      </div>
      <Chips
        filter={filter}
        set={set}
        clear={() => onFilter(filter.text ? { text: filter.text } : {})}
      />
    </div>
  )
}
