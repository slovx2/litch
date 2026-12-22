// issue 对话归纳（71 号第十二章）的 Electron 冒烟，接在第二版冒烟之后、对着同一个模拟经理 m1。只操作正式界面：
// 列表底部的“外部”组与来源多选“飞书”“GitHub”、时间线里的讨论折叠与就地展开（含已作答条目）、经理归纳的发言、
// “原文 ↗”跳到对话并闪一下、原消息不在当前对话时读原文、对话里“→ X-n”标记打开 issue。
export async function managerIssueChatProbe() {
  const passed: string[] = []
  const one = <T extends HTMLElement = HTMLElement>(selector: string) =>
    document.querySelector<T>(selector)
  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
  const fail = (message: string) =>
    new Error(
      `issue 对话归纳冒烟：${message}；已通过 ${passed.join('、')}；${JSON.stringify({
        groups: all('[data-iv2-state-group]').map((group) => group.dataset.iv2StateGroup),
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
  const toList = async () => {
    one('[data-act="iv2-back"]')?.click()
    await click('[data-iv2-tab="issues"]')
    await until('issue 列表', () => one('[data-iv2-list]'))
  }

  // ---------- 外部组：在“不属于任何 issue”之后、已结束之前，默认收起，展开才读 ----------
  await toList()
  const external = await until('外部组', () => one('[data-iv2-state-group="external"]'))
  const groups = all('[data-iv2-state-group]').map((group) => group.dataset.iv2StateGroup)
  assert(
    groups.indexOf('external') > groups.indexOf('none') &&
      groups.indexOf('external') < groups.indexOf('ended'),
    `外部组位置不对：${groups.join(',')}`,
  )
  assert(!external.querySelector('[data-iv2-issue]'), '外部组应默认收起')
  await click('[data-act="iv2-external"]')
  await until('外部组展开后的行', () => external.querySelector('[data-iv2-issue]'))
  await click('[data-act="iv2-external"]')
  passed.push('外部组的位置、收起与按需加载')

  // ---------- 来源多选“飞书”与“GitHub”：单选与多选分别命中真实条目、外部组隐藏；清除后复原 ----------
  await click('[data-act="iv2-filter-source"]')
  await until('来源多选菜单打开', () => one('[data-origin-menu]'))
  // 单选飞书：菜单保持打开，外部组隐藏，命中飞书条目（含原外部组 X-29），不含 GitHub（X-12）与用户自建（X-16）
  await click('[data-origin-menu] [data-act="iv2-origin-toggle"][data-origin="feishu"]')
  assert(one('[data-origin-menu]'), '单选来源后菜单不应关闭')
  await until('单选飞书生效且隐藏外部组', () => {
    if (one('[data-iv2-state-group="external"]')) return false
    return (
      Boolean(one('[data-iv2-issue="X-15"]')) &&
      Boolean(one('[data-iv2-issue="X-29"]')) &&
      !one('[data-iv2-issue="X-12"]') &&
      !one('[data-iv2-issue="X-16"]')
    )
  })
  // 再勾选 GitHub（多选飞书 + GitHub）：菜单仍保持打开，两类真实条目均命中（含原外部组 X-31），非选中来源 X-16 不出现
  await click('[data-origin-menu] [data-act="iv2-origin-toggle"][data-origin="github"]')
  assert(one('[data-origin-menu]'), '多选来源后菜单不应关闭')
  await until('多选飞书与 GitHub 生效', () => {
    if (one('[data-iv2-state-group="external"]')) return false
    return (
      Boolean(one('[data-iv2-issue="X-15"]')) &&
      Boolean(one('[data-iv2-issue="X-29"]')) &&
      Boolean(one('[data-iv2-issue="X-12"]')) &&
      Boolean(one('[data-iv2-issue="X-31"]')) &&
      !one('[data-iv2-issue="X-16"]')
    )
  })
  assert(
    all('[data-iv2-chips] [data-filter^="origin:"]').length === 2,
    '应显示飞书与 GitHub 两枚来源筛选标签',
  )
  await click('[data-act="iv2-filter-source"]')
  await until('来源多选菜单关闭', () => !one('[data-origin-menu]'))
  await click('[data-act="iv2-filter-clear"]')
  await until('清除后外部组回来', () => one('[data-iv2-state-group="external"]'))
  await until('清除后列表复原（X-16 回来）', () => one('[data-iv2-issue="X-16"]'))
  passed.push('来源多选“飞书”“GitHub”筛选与清除复原')

  // ---------- 时间线：D-40 的连续讨论折成一行，就地展开，本段高亮、更早的收起 ----------
  await click('[data-iv2-issue="X-12"]')
  await until('X-12 详情', () => one('[data-iv2-detail="X-12"]'))
  await click('[data-iv2-disc-fold="D-40"]')
  const thread = await until('D-40 讨论展开', () =>
    one('[data-iv2-disc="D-40"] li') ? one('[data-iv2-disc="D-40"]') : null,
  )
  assert(thread.querySelector('li[data-hl]'), '展开的讨论没有高亮这一段')
  assert(thread.querySelector('.iv2-disc-earlier'), '更早的讨论没有收成“更早 N 条”')
  assert(thread.querySelector('li[data-role="distilled"] .iv2-distilled'), '讨论里的归纳发言缺小标')
  // 已作答的 D-41（属于 X-15）也能展开讨论
  const resolved = await until('已作答行的展开讨论', () =>
    all('[data-iv2-timeline] li[data-kind="item_resolved"]')
      .map((row) => row.querySelector<HTMLElement>('[data-act="iv2-disc-toggle"]'))
      .find(Boolean),
  )
  resolved.click()
  await until('D-41 讨论展开', () => one('[data-iv2-disc="D-41"] li'))
  passed.push('讨论折叠、就地展开与已作答条目的讨论')

  // ---------- 归纳发言：原文 ↗ 定位到对话里的那条消息并闪一下 ----------
  const words = await until('归纳发言行', () =>
    one('[data-iv2-timeline] li[data-kind="user_words"]'),
  )
  assert(words.querySelector('.iv2-distilled'), '归纳发言缺“经理归纳”小标')
  await click('li[data-kind="user_words"] [data-iv2-message="U-31"]')
  const flashed = await until('对话里闪一下', () => one('.mg-chat .umsg[data-flash]'))
  assert(flashed.textContent?.includes('原页面'), `闪的不是原消息：${flashed.textContent}`)
  // 经理重置前旧会话里的消息：读设备留的原文
  await click('li[data-kind="user_words"] [data-iv2-message="U-33"]')
  await until('原文兜底', () => one('[data-iv2-original="U-33"]'))
  passed.push('原文跳回对话与原文兜底')

  // ---------- 对话里的“→ X-n”标记：打开 issue 详情 ----------
  const mark = await until('对话标记', () => one('.mg-chat [data-chat-target="X-17"]'))
  assert(one('.mg-chat [data-chat-target="D-40"]'), '多目标消息缺 D-40 标记')
  mark.click()
  await until('标记打开 X-17', () => one('[data-iv2-detail="X-17"]'))
  passed.push('对话标记打开 issue')

  await toList()
  return { passed }
}
