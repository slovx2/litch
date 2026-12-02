// 独立验收引导：加载正式桌面主入口。页面步骤只点 DOM，不调用核心或设备命令。
// 与引擎验收相同，函数序列化送入沙箱页面；截图由主进程 capturePage 保存。
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { type EnginesKit, installEnginesKit } from './probe-engines-kit.mjs'
import { type FilesKit, installFilesKit } from './probe-files-kit.mjs'

interface Fixture {
  ids: string[]
  cwd: string
  directory: string
  show: boolean
  main: string
}
interface PageState {
  managerId: string
  managerThreadId: string
  lineId: string
  pending: number
  /** 提交答复后看板的反应时间（毫秒） */
  timing?: { sentMs: number; settledMs: number; answeredMs: number }
}
const steps = [
  '01-open',
  '02-decision',
  '03-answers',
  '04-line',
  '05-origin',
  '06-return',
  '06-settings',
  '06-rules',
  '07-ending',
  '07-ended',
]

/** 每一步都等正式页面呈现预期事实；超时把页面正文附在错误里。 */
async function managerRealStep(step: string, harness: string, cwd: string): Promise<object> {
  const page = window as unknown as {
    __filesKit: FilesKit
    __enginesKit: EnginesKit
    __managerReal?: PageState
    __litchLook: { set(patch: { lang: string }): void }
  }
  const { one, all, text, write, frame } = page.__filesKit
  const kit = page.__enginesKit
  const state = (page.__managerReal ??= {
    managerId: '',
    managerThreadId: '',
    lineId: '',
    pending: 0,
  })
  const wait = async <T,>(what: string, read: () => T | null | false | undefined): Promise<T> => {
    const end = Date.now() + 90_000
    while (Date.now() < end) {
      const value = read()
      if (value) return value
      await new Promise((done) => setTimeout(done, 25))
    }
    throw new Error(`等不到 ${what}；页面：${document.body.innerText.slice(-9000)}`)
  }
  const assert = (ok: unknown, what: string) => {
    if (!ok) throw new Error(what)
  }
  const click = async (selector: string) => {
    const button = await wait(selector, () => one<HTMLButtonElement>(selector))
    assert(!button.disabled, `按钮不可用：${selector}`)
    button.click()
    await frame()
  }
  const field = (label: string) =>
    all('.mg-panel:not([hidden]) label').find(
      (entry) => entry.firstChild?.textContent?.trim() === label,
    )
  const fill = async (label: string, value: string) => {
    const input = await wait(label, () =>
      field(label)?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
    )
    write(input, value)
    await frame()
  }
  const row = () => one(`.mg-sidebar-manager[data-manager-id="${CSS.escape(state.managerId)}"]`)
  const pending = () => Number(text(one('[data-sidebar-mode="manager"] .pill')) || 0)
  const decisionCard = '.mg-issue[data-issue-type="decision"]'
  const decisionToggle = `${decisionCard} [data-act="issue-toggle"]`
  const expandDecision = async () => {
    const toggle = await wait('列表里的决策', () => one<HTMLButtonElement>(decisionToggle))
    if (toggle.getAttribute('aria-expanded') !== 'true') await click(decisionToggle)
  }
  // 经理设定在概览页末尾的卡片里；不在概览页时先切过去
  const rulesText = () => {
    const card = one('[data-manager-rules]')
    if (!card) one('[data-board-tab="overview"]')?.click()
    return text(card)
  }
  // 已完成的系统回合默认收起；回合中途送进来的事件收在那个回合的过程里。按界面操作展开后再检查事件卡。
  const revealSystemRun = () => {
    for (const head of all('.mg-chat button.proc-head[aria-expanded="false"]')) head.click()
  }
  const findEvent = (kind: string) => {
    const card = one(`.mg-chat [data-event="${kind}"]`)
    if (!card) revealSystemRun()
    return card
  }
  const reply = async (expected: string, event?: string) => {
    await wait(expected, () =>
      all('.mg-chat .turn > .agent-message > .md').some((entry) => text(entry).includes(expected)),
    )
    await kit.idle()
    assert(kit.foot().includes('完成'), `回合未完成：${kit.where()}`)
    if (event) await wait(`${event} 事件卡`, () => findEvent(event))
  }
  if (step === '01-open') {
    page.__litchLook.set({ lang: 'zh-CN' })
    await click('[data-sidebar-mode="manager"]')
    if (!one('[data-manager="list"]')) await click('.mg-sidebar-group header .ibtn')
    await wait('全部经理页', () => one('[data-manager="list"]'))
    state.pending = pending()
    await click('.sb-top .new')
    await wait('新建经理表单', () => one('[data-manager="form"]'))
    await fill('名称', `${harness} 真实界面经理`)
    await fill('经理设定', '在隔离仓库验收决策、答复、工作线回报和结束流程。')
    await click('.mg-form button[type="submit"]')
    await wait('运行环境步骤', () => one('[data-manager-step="runtime"]'))
    await fill('工作目录', cwd)
    const picker = await wait('经理 harness 选择项', () => {
      const candidate = [...document.querySelectorAll<HTMLSelectElement>('.mg-form select')].find(
        (entry) => [...entry.options].some((option) => option.value === harness),
      )
      return candidate
    })
    picker.value = harness
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    await frame()
    await click('.mg-form button[type="submit"]')
    await wait('任务分配步骤', () => one('[data-manager-step="dispatch"]'))
    // 夹具只验会话回报，不创建额外工作树；通过正式任务分配选项关闭。
    for (const label of all('.mg-form label')) {
      const checkbox = one<HTMLInputElement>('input[type="checkbox"]', label)
      if (checkbox?.checked && /工作树|桌面通知/.test(text(label))) checkbox.click()
    }
    await frame()
    await click('.mg-form button[type="submit"]')
    const manager = await wait('创建后进入经理页', () =>
      one<HTMLElement>('[data-manager="session"]'),
    )
    state.managerId = manager.dataset.managerId ?? ''
    assert(state.managerId, '经理页没有标识')
    await reply('经理已就绪，等待开始。', 'manager-open')
    const session = one('.mg-chat [data-composer-session]')?.getAttribute('data-composer-session')
    state.managerThreadId = JSON.parse(session ?? '[]')[1] ?? ''
    assert(state.managerThreadId, '经理对话没有会话标识')
    const actualHarness = one('.crumb .chip')?.getAttribute('title')
    assert(
      actualHarness === (harness === 'codex' ? 'Codex' : 'Claude Code'),
      `实际 harness 不符：${actualHarness}`,
    )
    return {
      managerId: state.managerId,
      harness,
      actualHarness,
      opening: kit.lastAnswer(),
      foot: kit.foot(),
    }
  }
  if (step === '02-decision') {
    await kit.send(
      `经理：add ${JSON.stringify({
        kind: 'decision',
        decision: {
          title: '是否开始真实界面验收工作线？',
          background: '先由用户在看板确认，再由经理启动隔离工作线并收取回报。',
          options: [{ id: 'go', label: '开始验收', description: '只使用夹具仓库与回环假模型。' }],
          recommend: 'go',
          basis: [{ kind: 'branch', target: 'main', label: '夹具 main 分支' }],
        },
      })}`,
    )
    await reply('经理结果：')
    await click('[data-board-tab="decisions"]')
    await expandDecision()
    await wait(
      '决策与依据',
      () =>
        text(one(decisionToggle)).includes('是否开始真实界面验收工作线？') &&
        text(one(`${decisionCard} [data-evidence]`)).includes('夹具 main 分支'),
    )
    await wait(
      '两个待定数增加',
      () => text(one('small', row())).includes('1 待处理') && pending() === state.pending + 1,
    )
    return { sidebar: text(row()), pending: pending(), decision: text(one('.mg-decision')) }
  }
  if (step === '03-answers') {
    await click('.mg-decision input[type="radio"]')
    write(
      await wait('自由文字', () => one<HTMLTextAreaElement>('.mg-decision textarea')),
      '按此方案执行，只验隔离目录。',
    )
    await frame()
    await wait(
      '选择与文字草稿',
      () =>
        one('.mg-decision[data-draft="true"] input:checked') &&
        one<HTMLTextAreaElement>('.mg-decision textarea')?.value === '按此方案执行，只验隔离目录。',
    )
    // 经理正忙（回合在跑）时提交：看板要立刻反应，不等答复送进经理回合
    await kit.send('中断耗时文字')
    await wait('经理回合在跑', () => one('.mg-chat .running-line'))
    const clicked = performance.now()
    await click('[data-act="manager-submit"]')
    await wait('已发送', () => one('.mg-send[data-sent]'))
    const sentMs = Math.round(performance.now() - clicked)
    await wait('决策不再可编辑', () => !one('.mg-decision textarea'))
    const settledMs = Math.round(performance.now() - clicked)
    await wait('决策离开待处理', () => !one(decisionCard))
    const answeredMs = Math.round(performance.now() - clicked)
    state.timing = { sentMs, settledMs, answeredMs }
    assert(answeredMs < 500, `经理忙时答复后看板 ${answeredMs}ms 才更新（应在 500ms 内）`)
    await reply('收到答复：', 'manager-answers')
    assert(one('[data-issue-filter-status="todo"][aria-checked="true"]'), '提交后切走了待处理')
    await click('[data-issue-filter-status="done"]')
    await expandDecision()
    await wait(
      '决策已答',
      () =>
        one('[data-issue-filter-status="done"][aria-checked="true"]') &&
        text(one('.mg-decision')).includes('开始验收') &&
        text(one('.mg-decision')).includes('按此方案执行，只验隔离目录。'),
    )
    assert(!one('.mg-decision textarea') && !one('.mg-send:not([data-sent])'), '答复未提交')
    await wait('待定数恢复', () => pending() === state.pending)
    return {
      answer: text(one('.mg-decision')),
      reply: kit.lastAnswer(),
      pending: pending(),
      timing: state.timing,
    }
  }
  if (step === '04-line') {
    const title = `${harness} 验收工作线`
    const report = `${harness} 真实界面工作线回报`
    await kit.send(
      `会话：start ${JSON.stringify({
        title,
        kind: 'fresh',
        initiation: 'user_asked',
        background:
          '这是经理真实桌面界面的隔离验收。用户已经在决策看板选择开始并提交自由文字，经理现在开一条工作线，检查回报是否送达经理、工作线是否出现在经理侧栏，不修改真实项目、不访问个人配置、不执行发布。',
        prompt: `${report}：请核对隔离验收背景，汇报完成情况和检查结果。所有操作限定在当前夹具仓库，使用回环假模型，不访问真实项目或个人配置，不发布内容。\n没验：真实模型质量不在本次回环夹具范围内。`,
      })}`,
    )
    await reply('会话结果：')
    assert(
      all('.mg-chat .agent-message > .md').some((entry) =>
        text(entry).includes('Started sub-session'),
      ),
      '会话工具未成功派出工作线',
    )
    const line = await wait('侧栏经理的工作线', () => {
      // 经理行默认收起，下面一行“› N 个子会话”：先展开
      one<HTMLButtonElement>('.tree-kids > .tree-sum', row())?.click()
      return all('.mg-tree [data-session]:not(.projection-group *)', row()).find((entry) =>
        text(entry).includes(title),
      )
    })
    state.lineId = line.dataset.session ?? ''
    assert(state.lineId, '侧栏工作线没有会话标识')
    const shown = await wait('工作线回报送达经理对话', () => {
      const note = one(`.mg-chat .sev-note[data-child="${CSS.escape(state.lineId)}"]`)
      if (text(note).includes(report)) return text(note)
      const toggle = one<HTMLButtonElement>(
        '.mg-chat :is([data-event="wake"],[data-event="notes"]) button.compact-message[aria-expanded="false"]',
      )
      if (toggle) toggle.click()
      else revealSystemRun()
      return null
    })
    await click('[data-sidebar-mode="chat"]')
    await wait(
      '普通对话侧栏',
      () => one('[data-sidebar-mode="chat"][aria-pressed="true"]') && !one('.mg-sidebar-group'),
    )
    const ordinaryRow = (id: string) =>
      one(`.sb-scroll [data-session="${CSS.escape(id)}"]:not(.projection-group *)`)
    assert(!ordinaryRow(state.lineId), '工作线漏入普通对话')
    assert(!ordinaryRow(state.managerThreadId), '经理漏入普通对话')
    await click('[data-sidebar-mode="manager"]')
    await click(`.mg-sidebar-manager[data-manager-id="${CSS.escape(state.managerId)}"] .mg-pick`)
    return { lineId: state.lineId, report: shown, ordinaryChatsExcludeLine: true }
  }
  if (step === '05-origin') {
    await click(
      `.mg-tree [data-session="${CSS.escape(state.lineId)}"]:not(.projection-group *) .ss-row`,
    )
    await wait('来源条', () => text(one('.mg-origin')).includes('由经理创建'))
    await wait('工作线对话读完', () => kit.lastAnswer().includes(`${harness} 真实界面工作线回报`))
    await kit.idle()
    return { origin: text(one('.mg-origin')) }
  }
  if (step === '06-return') {
    await click('.mg-origin button')
    await wait('返回原经理', () =>
      one(`[data-manager="session"][data-manager-id="${CSS.escape(state.managerId)}"]`),
    )
    await wait('返回后对话和看板读完', () => one('.mg-chat .turn') && one('.mg-body .mg-card'))
    await kit.idle()
    assert(one('[data-act="manager-settings"]'), '没有设置入口')
    return { returned: state.managerId }
  }
  if (step === '06-settings') {
    await click('[data-act="manager-settings"]')
    await wait('经理编辑表单', () => one('[data-manager-mode="edit"]'))
    await click('[data-form-tab="runtime"]')
    assert(all('.mg-panel:not([hidden]) .mg-fixed').length === 5, '经理自身配置未只读显示')
    assert(!field('首个任务') && !field('从哪种开始'), '编辑仍显示创建专用字段')
    const fixed = all('.mg-fixed').map(text)
    await click('[data-form-tab="basic"]')
    return { fixed }
  }
  if (step === '06-rules') {
    const rules = await wait('可编辑的经理设定', () =>
      field('经理设定')?.querySelector<HTMLTextAreaElement>('textarea'),
    )
    const addition = `仅在隔离仓库执行 ${harness} 设置验收，完成后等待用户确认。`
    const updated = `${rules.value}\n${addition}`
    write(rules, updated)
    await frame()
    await click('[data-form-tab="dispatch"]')
    await fill('最大并行工作线数', '2')
    await click('[data-form-tab="basic"]')
    assert(rules.value === updated, '任务分配选项覆盖了经理设定')
    await click('.mg-form button[type="submit"]')
    await wait('保存后经理设定更新', () => rulesText().includes(addition))
    await wait('规则回合完成', () => {
      const turn = findEvent('manager-rules')?.closest('.turn')
      return (
        turn?.querySelector('.md') && text(turn.querySelector('.turn-foot span')).includes('完成')
      )
    })
    await kit.idle()
    await click('[data-act="manager-settings"]')
    await click('[data-form-tab="dispatch"]')
    await wait(
      '保存的并发上限',
      () => field('最大并行工作线数')?.querySelector<HTMLInputElement>('input')?.value === '2',
    )
    await click('[data-form-tab="basic"]')
    assert(
      field('经理设定')?.querySelector<HTMLTextAreaElement>('textarea')?.value === updated,
      '保存的经理设定不符',
    )
    await click('.mg-form-foot button[type="button"]')
    const card = await wait('返回后规则事件卡', () => findEvent('manager-rules'))
    card.scrollIntoView({ block: 'center' })
    await frame()
    return { event: text(card), prompt: rulesText(), maxRunningLines: 2, rules: updated }
  }
  if (step === '07-ending') {
    await click('[data-act="manager-end"]')
    await click('.mg-end button:last-child')
    await wait('结束中', () => one('[data-manager-status="ending"]'))
    assert(
      !one('.mg-chat textarea') &&
        !one('.mg-title button:not([data-act="manager-board-toggle"])') &&
        one('.mg-readonly'),
      '结束中仍可写入',
    )
    assert(text(row()).includes('结束中'), '侧栏没有结束中状态')
    return { status: 'ending', readOnly: true }
  }
  if (step === '07-ended') {
    await wait('已结束', () => one('[data-manager-status="ended"]'))
    await wait(
      '结束回复与事件',
      () =>
        text(one('.mg-chat')).includes('经理已结束，未完成事项与决策保留在只读看板。') &&
        findEvent('manager-end'),
    )
    assert(
      !one('.mg-chat textarea') &&
        !one('.mg-title button:not([data-act="manager-board-toggle"])') &&
        one('.mg-readonly'),
      '已结束仍可写入',
    )
    const toggle = one<HTMLButtonElement>('.mg-sidebar-group:last-child .head-toggle')
    if (toggle?.getAttribute('aria-expanded') !== 'true') toggle?.click()
    await wait('已结束侧栏分组', () =>
      one(`.mg-sidebar-group:last-child [data-manager-id="${CSS.escape(state.managerId)}"]`),
    )
    assert(
      !one(`.mg-sidebar-group:first-child [data-manager-id="${CSS.escape(state.managerId)}"]`),
      '已结束仍在进行中',
    )
    one('[data-event="manager-end"]')?.scrollIntoView({ block: 'center' })
    await frame()
    return { status: 'ended', readOnly: true, sidebarEnded: true }
  }
  throw new Error(`未知步骤 ${step}`)
}

async function run(window: BrowserWindow, fixture: Fixture): Promise<void> {
  if (window.isVisible() !== fixture.show) throw new Error('窗口显示状态与 --show 不符')
  const inPage = async <T, A extends unknown[]>(
    fn: (...args: A) => T,
    ...args: A
  ): Promise<Awaited<T>> =>
    window.webContents.executeJavaScript(
      `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(',')})`,
      true,
    )
  await inPage(installFilesKit)
  await inPage(installEnginesKit)
  const looks = async (step: string) => {
    for (const skin of ['standard', 'retro', 'human']) {
      for (const theme of ['light', 'dark']) {
        await inPage(
          async (skin: string, theme: string, step: string) => {
            const page = globalThis as unknown as {
              __litchLook: { set(patch: { skin: string; theme: string }): void }
              __filesKit: FilesKit
            }
            page.__litchLook.set({ skin, theme })
            document.querySelector('.arch-body')?.scrollTo(0, 0)
            await page.__filesKit.frame()
            await page.__filesKit.frame()
            // 隐藏窗口的合成帧晚于 DOM 更新；留出绘制时间，避免截到上一套外观。
            await page.__filesKit.sleep(200)
            if (
              document.documentElement.dataset.skin !== skin ||
              document.documentElement.dataset.theme !== theme
            )
              throw new Error(`${skin}/${theme} 外观未应用`)
            const root = document.querySelector(step === '06-settings' ? '.mg-form' : '.mg-title')
            if (!root || root.scrollWidth > root.clientWidth + 1)
              throw new Error(`${skin}/${theme} 设置区域溢出或不可见`)
          },
          skin,
          theme,
          step,
        )
        await writeFile(
          join(fixture.directory, `${step}-${skin}-${theme}.png`),
          (await window.webContents.capturePage()).toPNG(),
        )
        if (step === '06-settings') {
          await inPage(async () => {
            document.querySelector('.mg-form-foot')?.scrollIntoView({ block: 'end' })
            await (globalThis as unknown as { __filesKit: FilesKit }).__filesKit.frame()
            await (globalThis as unknown as { __filesKit: FilesKit }).__filesKit.sleep(200)
          })
          await writeFile(
            join(fixture.directory, `${step}-${skin}-${theme}-bottom.png`),
            (await window.webContents.capturePage()).toPNG(),
          )
        }
      }
    }
    await inPage(() => {
      ;(
        globalThis as unknown as {
          __litchLook: { set(patch: { skin: string; theme: string }): void }
        }
      ).__litchLook.set({ skin: 'standard', theme: 'light' })
      document.querySelector('.arch-body')?.scrollTo(0, 0)
    })
  }
  const rows: Record<
    string,
    Record<string, { status: string; evidence?: object; screenshot: string }>
  > = {}
  const failed: string[] = []
  for (const id of fixture.ids) {
    const row: NonNullable<(typeof rows)[string]> = (rows[id] = {})
    for (const step of steps) {
      const screenshot = join(fixture.directory, `${id}-${step}.png`)
      try {
        const evidence = await inPage(managerRealStep, step, id, fixture.cwd)
        if (id === fixture.ids[0] && (step === '06-return' || step === '06-settings'))
          await looks(step)
        await writeFile(screenshot, (await window.webContents.capturePage()).toPNG())
        row[step] = {
          status: 'skipped' in evidence ? String(evidence.skipped) : '通过',
          evidence,
          screenshot,
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        failed.push(`${id} ${step}：${reason}`)
        await writeFile(screenshot, (await window.webContents.capturePage()).toPNG()).catch(
          () => {},
        )
        row[step] = { status: `失败：${reason}`, screenshot }
      }
      console.log(`LITCH_MANAGER_REAL ${JSON.stringify({ harness: id, step, ...row[step] })}`)
      if (row[step]?.status.startsWith('失败')) break
    }
  }
  console.log(`LITCH_MANAGER_RESULT ${JSON.stringify({ steps, rows, failed })}`)
  // 正式退出路径负责停止核心；没有仍在运行的经理时不会弹退出确认。
  app.quit()
}

const fixture = JSON.parse(process.env.LITCH_MANAGER_REAL ?? '{}') as Fixture
if (!fixture.main || !fixture.directory || !fixture.ids?.length)
  throw new Error('缺少经理验收夹具配置')
let attached = false
app.on('browser-window-created', (_event, window) => {
  if (attached) return
  attached = true
  window.setSize(1500, 1000)
  window.webContents.setBackgroundThrottling(false)
  // 仅独立验收引导里控制显示；正式主入口仍照常创建沙箱窗口、核心与预加载。
  if (!fixture.show) {
    window.show = () => {}
    app.dock?.hide()
  }
  window.webContents.once('did-finish-load', () => {
    void (async () => {
      // 与其它桌面自检相同跳过首次配置向导，保留正式界面和真实核心。
      const url = new URL(window.webContents.getURL())
      url.searchParams.set('onboarding', 'off')
      await window.loadURL(url.href)
      await run(window, fixture)
    })().catch((error: unknown) => {
      console.error(error)
      app.exit(1)
    })
  })
})
await import(fixture.main)
