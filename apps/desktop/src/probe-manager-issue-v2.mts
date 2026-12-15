// issue 第二版看板的 Electron 冒烟（对着模拟核心的完整示例经理 m1）。只操作正式界面：
// 页签与列表分组的次序、单选状态筛选与清除、详情（需要你、⋯ 菜单的禁用原因、放弃要原因、重开）、
// ⌘I 快速记录（输入法组字中回车不提交）、条目页按 issue 分组与组头折叠、issue 选择器筛选、
// 工作线页分组、经理输入框 ⌘↵ 发成 issue。
export async function managerIssueV2Probe() {
  const passed: string[] = []
  const mac = navigator.userAgent.includes('Mac')
  const one = <T extends HTMLElement = HTMLElement>(
    selector: string,
    root: ParentNode = document,
  ) => root.querySelector<T>(selector)
  const all = (selector: string, root: ParentNode = document) => [
    ...root.querySelectorAll<HTMLElement>(selector),
  ]
  const fail = (message: string) =>
    new Error(
      `issue 第二版冒烟：${message}；已通过 ${passed.join('、')}；${JSON.stringify({
        tabs: all('[data-iv2-tab]').map((tab) => tab.dataset.iv2Tab),
        rows: all('[data-iv2-issue]')
          .slice(0, 12)
          .map((row) => `${row.dataset.iv2Issue}:${row.dataset.state}`),
        errors: all('[role="alert"]').map((alert) => alert.textContent),
      })}`,
    )
  const assert = (ok: unknown, message: string) => {
    if (!ok) throw fail(message)
  }
  const until = async <T,>(what: string, read: () => T | null | undefined | false): Promise<T> => {
    const end = Date.now() + 15_000
    while (Date.now() < end) {
      const value = read()
      if (value) return value
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    throw fail(`等待超时：${what}`)
  }
  const click = async (selector: string) => {
    const button = await until(selector, () => {
      const element = one<HTMLButtonElement>(selector)
      return element && !element.matches(':disabled') ? element : null
    })
    button.click()
  }
  const fill = async (selector: string, value: string) => {
    const input = await until(selector, () => one<HTMLInputElement | HTMLTextAreaElement>(selector))
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const key = (target: EventTarget, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  const mod = (init: KeyboardEventInit): KeyboardEventInit =>
    mac ? { ...init, metaKey: true } : { ...init, ctrlKey: true }
  const rows = () => all('[data-iv2-issue]')

  // ---------- 进入经理 m1：页签一行，issue 在最前、默认选中；现状卡不显示 ----------
  await click('[data-sidebar-mode="manager"]')
  await click('[data-manager-id="m1"] [data-session] > button')
  await until('issue 页签选中', () => one('[data-iv2-tab="issues"][aria-pressed="true"]'))
  const tabs = all('[data-iv2-tab]').map((tab) => tab.dataset.iv2Tab)
  assert(
    tabs.join(',') === 'issues,decisions,suggestions,requests,reports,lines',
    `页签次序不对：${tabs.join(',')}`,
  )
  await until('列表行', () => rows().length > 0)
  assert(!one('.mg-overview'), '第二版不该显示现状卡')
  assert(!one('[data-inbox-tab="decisions"]'), '第二版不该出第一版的控制台页签')
  passed.push('页签与默认 issue 页')

  // ---------- 列表：等你 → 卡住 → 进行中 → 不属于任何 issue →（外部）→ 已结束 ----------
  const groups = all('[data-iv2-state-group]').map((group) => group.dataset.iv2StateGroup)
  const order = ['waiting', 'stuck', 'active', 'none', 'external', 'ended'].filter((name) =>
    groups.includes(name),
  )
  assert(JSON.stringify(groups) === JSON.stringify(order), `分组次序不对：${groups.join(',')}`)
  assert(groups.at(-1) === 'ended' && groups.includes('none'), `缺分组：${groups.join(',')}`)
  assert(!rows().some((row) => row.dataset.state === 'ended'), '已结束默认应收起')
  const toolbar = await until('吸顶工具栏', () => one('[data-iv2-toolbar="issues"]'))
  assert(getComputedStyle(toolbar).position === 'sticky', '工具栏没有吸顶')
  passed.push('列表分组次序、已结束收起、工具栏吸顶')

  // ---------- 状态单选：卡住 → 只剩卡住；生效的筛选成小标签，清除全部复原 ----------
  const before = rows().length
  await click('[data-act="iv2-filter-state"]')
  await click('.iv2-filter-pop [data-choice="stuck"]')
  await until(
    '只剩卡住',
    () => rows().length > 0 && rows().every((row) => row.dataset.state === 'stuck'),
  )
  assert(one('[data-filter="states"], .iv2-chip-filter'), '筛选没有显示成小标签')
  const hide = await until('页签右端的收起入口', () =>
    one('.side-tabs[data-iv2-board] > [data-act="manager-board-hide"]'),
  )
  const rect = hide.getBoundingClientRect()
  assert(
    hide.title === '收起看板' &&
      hide.getAttribute('aria-label') === hide.title &&
      hide.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
    '收起按钮缺少名称或被页签遮挡',
  )
  const width = one('.mg-board')?.offsetWidth
  hide.click()
  const show = await until('收起后焦点回到展开入口', () => {
    const button = one('[data-act="manager-board-toggle"]')
    return button && document.activeElement === button ? button : null
  })
  assert(
    !one('.mg-board')?.offsetWidth &&
      one('.mg-chat')?.offsetWidth === one('.mg-page')?.offsetWidth &&
      show.querySelector('.pill'),
    '看板收起后对话未占满主区或待处理数丢失',
  )
  show.click()
  await until('展开后焦点回到收起入口', () => document.activeElement === hide)
  assert(
    one('.mg-board')?.offsetWidth === width && one('[data-filter="state"]'),
    '重新展开后看板宽度或筛选丢失',
  )
  passed.push('看板收起与展开、待处理数、焦点和筛选恢复')
  await click('[data-act="iv2-filter-clear"]')
  await until('筛选清除后复原', () => rows().length === before)
  passed.push('状态单选与清除')

  // ---------- 已结束展开后才加载 ----------
  await click('[data-act="iv2-ended"]')
  await until('已结束展开', () => rows().some((row) => row.dataset.state === 'ended'))
  await click('[data-act="iv2-ended"]')
  passed.push('已结束按需展开')

  // ---------- 详情：需要你用条目页的卡片；有待处理条目时“完成”禁用并给原因 ----------
  const waiting = await until('等你的行', () =>
    rows().find((row) => row.dataset.state === 'waiting' && row.dataset.iv2Issue === 'X-12'),
  )
  waiting.click()
  const detail = await until('X-12 详情', () => one('[data-iv2-detail="X-12"] .iv2-head'))
  await until('需要你的卡片', () => one('[data-iv2-needs] [data-issue-type]'))
  assert(one('[data-iv2-timeline]'), '详情缺时间线')
  await click('[data-act="iv2-menu"]')
  const done = await until('完成菜单项', () => one<HTMLButtonElement>('[data-act="iv2-menu-done"]'))
  assert(done.disabled && done.title, '还有待处理条目时“完成”应禁用并说明原因')
  key(done, { key: 'Escape' })
  assert(detail.isConnected, '详情不该被菜单关掉')
  await until('X-12 的外部一节', () => one('[data-iv2-detail="X-12"] [data-iv2-external]'))
  await click('[data-act="iv2-back"]')
  await until('回到列表', () => rows().length > 0)
  await click('[data-iv2-issue="X-15"]')
  await until('X-15 的飞书线程', () => one('[data-iv2-detail="X-15"] [data-iv2-feishu]'))
  await click('[data-act="iv2-back"]')
  await until('回到列表', () => rows().length > 0)
  passed.push('详情需要你、菜单禁用原因、外部来源与飞书线程')

  // ---------- ⌘I 快速记录：输入法组字中的回车不提交；回车提交后列表高亮新的一条 ----------
  key(window, mod({ key: 'i', code: 'KeyI', isComposing: true }))
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert(!one('[data-iv2-capture]'), '输入法组字中 ⌘I 不该打开快速记录')
  key(window, mod({ key: 'i', code: 'KeyI' }))
  const input = await until('快速记录弹窗', () =>
    one<HTMLTextAreaElement>('[data-iv2-capture] [data-iv2-capture-input]'),
  )
  assert(document.activeElement === input, '快速记录的输入框没拿到焦点')
  await fill(
    '[data-iv2-capture-input]',
    '冒烟：快速记录一条\n[**D-15**](cmd/codex-harness-adapter/serve.go#L131) · [禁用](file:///example.md) · docs/guide.md',
  )
  assert(
    !key(input, { key: 'Enter', code: 'Enter', isComposing: true }),
    '输入法组字中的回车被拿去提交了',
  )
  assert(!key(input, { key: 'Enter', code: 'Enter', shiftKey: true }), 'Shift+Enter 应是换行')
  assert(key(input, { key: 'Enter', code: 'Enter' }), '回车没有提交')
  const fresh = await until('新建的 issue 高亮', () => one('[data-iv2-issue][data-fresh]'))
  assert(!one('[data-iv2-capture]'), '提交后弹窗应关闭')
  assert(fresh.textContent?.includes('冒烟：快速记录一条'), '高亮的不是刚记下的那条')
  const toastText = () => one('[data-toast="issue-captured"] .toast-text')?.textContent ?? ''
  assert(toastText().includes(fresh.dataset.iv2Issue ?? '?'), '提交后没有提示新编号')
  passed.push('⌘I 快速记录与输入法规则')

  // ---------- 放弃必须写原因；结束后菜单只剩重开与编辑，重开回到进行中 ----------
  // 用刚记下的那条：没有待处理条目、没有线
  const id = fresh.dataset.iv2Issue ?? ''
  await click(`[data-iv2-issue="${id}"]`)
  await until(`${id} 详情`, () => one(`[data-iv2-detail="${id}"] .iv2-head`))
  await click('.iv2-body summary')
  const body = await until('issue 正文', () => one('.iv2-body .mg-markdown'))
  assert(
    all('a, button', body).length === 1 && one('.md-dead', body)?.textContent === '禁用',
    '链接标题内嵌了编号、禁用协议可点或普通路径被自动识别',
  )
  await click('.iv2-body a.file-link')
  await until('正文文件链接打开经理设备的文件并定位行号', () =>
    one('.side .files[data-device="local"] .cl.hl[data-line="131"]')?.textContent?.includes(
      'listenFailure',
    ),
  )
  await click('.side [data-tool="hide"]')
  passed.push('看板正文显式文件链接、行号与禁用协议')
  await click('[data-act="iv2-menu"]')
  await click('[data-act="iv2-menu-drop"]')
  const submit = await until('放弃表单', () =>
    one<HTMLButtonElement>('[data-iv2-close="dropped"] button[type="submit"]'),
  )
  assert(submit.disabled, '没写原因时“放弃”应不能点')
  await fill('[data-iv2-close="dropped"] input', '冒烟：方向改了')
  await click('[data-iv2-close="dropped"] button[type="submit"]')
  await until('已放弃', () => one(`[data-iv2-detail="${id}"] .iv2-chip[data-outcome="dropped"]`))
  await click('[data-act="iv2-menu"]')
  const ended = await until('结束后的菜单', () =>
    all('.iv2-menu-pop [role="menuitem"]').map((item) => item.dataset.act),
  )
  assert(
    ended.join(',') === 'iv2-menu-reopen,iv2-menu-edit',
    `结束后的菜单不对：${ended.join(',')}`,
  )
  await click('[data-act="iv2-menu-reopen"]')
  await until('重开后进行中', () => one(`[data-iv2-detail="${id}"] .iv2-chip[data-state="active"]`))
  await click('[data-act="iv2-back"]')
  await until('回到列表', () => rows().length > 0)
  passed.push('放弃要原因、重开')

  // ---------- 决策页：按归属 issue 分组，“不属于任何 issue”在前；组头可折叠；选一个 issue 就平铺 ----------
  await click('[data-iv2-tab="decisions"]')
  await until('决策卡片', () => one('[data-issue-type="decision"]'))
  const heads = await until('组头', () => {
    const found = all('[data-iv2-group]').map((head) => head.dataset.iv2Group)
    return found.length > 1 ? found : null
  })
  assert(heads[0] === 'none', `“不属于任何 issue”应在最前：${heads.join(',')}`)
  const owned = heads.find((name) => name !== 'none') ?? ''
  const cards = () => all('[data-issue-type="decision"]').length
  const shown = cards()
  await click(`[data-iv2-group-toggle="${owned}"]`)
  await until('组收起', () => cards() < shown)
  await click(`[data-iv2-group-toggle="${owned}"]`)
  await until('组展开', () => cards() === shown)
  assert(one('[data-iv2-toolbar="items"]'), '条目页缺一行工具栏')
  await click('[data-act="iv2-only"]')
  // 选择器走设备搜索：按编号搜出来再点
  await fill('[data-iv2-picker] .pick-search', owned)
  const option = await until(`选择器里的 ${owned}`, () =>
    one<HTMLElement>(`[data-iv2-picker] [data-pick-issue="${owned}"]`),
  )
  option.click()
  await until('按 issue 平铺', () => !one('[data-iv2-group]') && cards() > 0)
  await click('[data-act="iv2-only-clear"]')
  await until('回到分组', () => all('[data-iv2-group]').length > 1)
  assert(one(`[data-iv2-group="${owned}"] .iv2-dot`), `${owned} 的组头没有核心给的状态点`)
  passed.push('条目页分组、组头状态、折叠与 issue 筛选')

  // ---------- 工作线页：同样按 issue 分组 ----------
  await click('[data-iv2-tab="lines"]')
  await until('工作线页', () => one('[data-iv2-lines] [data-iv2-toolbar="items"]'))
  const lineGroups = all('[data-iv2-lines] [data-iv2-group]').map((head) => head.dataset.iv2Group)
  assert(
    lineGroups.some((name) => name !== 'none'),
    `工作线页没有按 issue 分组：${lineGroups.join(',')}`,
  )
  assert(one('[data-iv2-lines] [data-iv2-related]'), '工作线页缺“相关于”标记')
  passed.push('工作线页按 issue 分组与“相关于”')

  // ---------- 经理输入框：⌘↵ 发成 issue，成功后输入框清空 ----------
  const composer = await until('经理输入框', () =>
    one<HTMLTextAreaElement>('.mg-chat textarea.cmp-text'),
  )
  await until('发成 issue 按钮', () => one('.mg-chat [data-act="iv2-send-as-issue"]'))
  const lastToast = toastText()
  await fill('.mg-chat textarea.cmp-text', '冒烟：发成 issue')
  assert(
    !key(composer, mod({ key: 'Enter', code: 'Enter', isComposing: true })),
    '输入法组字中 ⌘↵ 不该发成 issue',
  )
  assert(key(composer, mod({ key: 'Enter', code: 'Enter' })), '⌘↵ 没有发成 issue')
  await until('发成 issue 后清空', () => composer.value === '')
  await until('发成 issue 的提示', () => {
    const toast = toastText()
    return toast && toast !== lastToast
  })
  passed.push('经理输入框 ⌘↵ 发成 issue')

  return { passed }
}
