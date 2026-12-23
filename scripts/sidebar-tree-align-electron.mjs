// 隐藏 Electron 窗口验收桌面对话树混排同级对齐与统一展开入口（由 scripts/check-sidebar-tree-align.mjs 启动）。
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { app, BrowserWindow } = require('electron')
if (!process.env.HOME?.includes('litch-sb-align-')) throw new Error('必须隔离 HOME')
app.setPath('userData', join(process.env.HOME, 'profile'))

const originUrl = process.env.LITCH_SIDEBAR_ALIGN_URL
const output = process.env.LITCH_SIDEBAR_ALIGN_OUTPUT

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1120,
    height: 820,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  })
  const errors = []
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3 && !message.includes('Encountered two children with the same key'))
      errors.push(message)
  })
  const run = (src) => win.webContents.executeJavaScript(src)
  const wait = async (expr, name = expr) => {
    const end = Date.now() + 15_000
    while (Date.now() < end) {
      if (await run(`Boolean(${expr})`)) return
      await delay(40)
    }
    throw new Error(`未等到 ${name}`)
  }
  const settle = async () => {
    await run('document.fonts.ready')
    await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
    await delay(120)
  }
  const shot = async (name, width = 325, height = 640) => {
    await settle()
    const img = await win.webContents.capturePage(
      { x: 0, y: 0, width, height },
      { stayHidden: true },
    )
    await writeFile(join(output, `${name}.png`), img.toPNG())
  }

  try {
    await win.loadURL(`${originUrl}/test/manager-open-fixture.html?lang=zh-CN`)
    await wait('document.querySelector(".ss-row") && window.__managerOpen', 'app')

    // 注入 319px 本地分组混排夹具：折叠多子项经理、普通父会话、无色点项目、展开工作线经理、带定时叶子会话、有色点项目、占位行
    await run(`(async () => {
      const { setSidebarWidth } = await import('/src/sidebar/state.ts')
      setSidebarWidth(319)
      window.__litchLook.set({ skin: 'human', theme: 'dark', lang: 'zh-CN' })
      const { store, keys } = window.__managerOpen
      const ws = store.get(keys.workspaces('local')) || []
      const groups = store.get(keys.groups('local')) || {}
      const children = store.get(keys.children('local')) || {}
      const base = store.get(keys.summary('local', 's1'))
      const extraKids = Array.from({ length: 11 }, (_, i) => 'demo-k' + (i + 1))
      store.set(keys.summary('local', 'm-alpha'), {
        ...base,
        id: 'm-alpha',
        title: '示例项目开发经理',
        status: 'idle',
        unread: false,
        harness: 'codex',
      })
      store.set(keys.manager('local', 'mgr-alpha'), {
        id: 'mgr-alpha',
        deviceId: 'local',
        threadId: 'm-alpha',
        name: '示例项目开发经理',
        harness: 'codex',
        status: 'active',
        runningLines: 0,
        pendingDecisions: 0,
        pendingRequests: 0,
        pendingSuggestions: 0,
      })
      for (const k of extraKids) {
        store.set(keys.summary('local', k), {
          ...base,
          id: k,
          title: '子工作线 ' + k,
          status: 'idle',
          unread: false,
          lineage: { parentId: 'm-alpha', reportParent: true },
        })
      }
      store.set(keys.summary('local', 'm1'), {
        ...store.get(keys.summary('local', 'm1')),
        title: '核心服务开发经理',
      })
      store.set(keys.summary('local', 's1'), {
        ...store.get(keys.summary('local', 's1')),
        title: 'Client-app',
        status: 'idle',
        unread: false,
      })
      store.set(keys.summary('local', 's3'), {
        ...store.get(keys.summary('local', 's3')),
        title: '普通叶子对话',
        status: 'idle',
        unread: false,
      })
      const mgrIds = store.get(keys.managerIds('local')) || []
      if (!mgrIds.includes('mgr-alpha')) store.set(keys.managerIds('local'), [...mgrIds, 'mgr-alpha'])
      store.set(keys.workspaces('local'), [
        ...ws,
        {
          id: 'ws-sample',
          name: 'sample-web-client',
          roots: ['/tmp/sample-web-client'],
          color: null,
          pinned: false,
          sectionId: null,
        },
      ])
      store.set(keys.groups('local'), { ...groups, 'ws-sample': ['s4', 's5'] })
      store.set(keys.children('local'), {
        ...children,
        'm-alpha': extraKids,
        s1: ['s2'],
        s2: ['s6'],
      })
      store.set(keys.organizer, {
        status: 'ok',
        revision: 2,
        pinOrder: [],
        folds: {},
        groups: [
          {
            id: 'fav',
            name: '常用',
            members: [
              { kind: 'session', deviceId: 'local', sessionId: 'm-alpha' },
              { kind: 'session', deviceId: 'local', sessionId: 's1' },
              { kind: 'workspace', deviceId: 'local', workspaceId: 'ws-sample' },
              { kind: 'session', deviceId: 'local', sessionId: 'm1' },
              { kind: 'session', deviceId: 'local', sessionId: 's3' },
              { kind: 'workspace', deviceId: 'local', workspaceId: 'litch' },
              { kind: 'session', deviceId: 'local', sessionId: 'missing-session' },
            ],
          },
        ],
      })
    })()`)
    await wait("document.querySelector('[data-local-group=fav] [data-workspace=ws-sample]')", 'fav')

    // 1. 先打开普通叶子对话，再点经理与普通父会话左侧箭头，验证点击箭头不打开/切换对话
    await run(
      `document.querySelector('[data-local-group="fav"] [data-session="s3"] > .ss-row').click()`,
    )
    await wait(
      `document.querySelector('.cmp-text')?.dataset.composerSession === '["local","s3"]'`,
      's3 opened',
    )

    await run(
      `document.querySelector('[data-local-group="fav"] [data-session="s1"] > .tree-fold').click()`,
    )
    await wait("document.querySelector('[data-local-group=fav] [data-session=s2]')", 's1 expanded')
    await run(
      `document.querySelector('[data-local-group="fav"] [data-session="m1"] > .tree-fold').click()`,
    )
    await wait(
      "document.querySelector('[data-local-group=fav] [data-session=manager-k1]')",
      'm1 expanded',
    )

    assert.equal(
      await run(`document.querySelector('.cmp-text')?.dataset.composerSession`),
      '["local","s3"]',
      '点击展开箭头不切换或打开对话',
    )

    // 2. 验证三皮肤 × 明暗 × 宽度（319px 与 240px 窄侧栏）全部同级与子级几何对齐
    const report = []
    for (const skin of ['human', 'standard', 'retro']) {
      for (const theme of ['dark', 'light']) {
        for (const width of [319, 240]) {
          await run(`(async () => {
            const { setSidebarWidth } = await import('/src/sidebar/state.ts')
            setSidebarWidth(${width})
            window.__litchLook.set(${JSON.stringify({ skin, theme })})
          })()`)
          await settle()

          const seen = await run(`(() => {
            const box = (el) => {
              if (!el) return null
              const r = el.getBoundingClientRect()
              return { x: +r.x.toFixed(1), right: +r.right.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }
            }
            const fav = document.querySelector('[data-local-group="fav"]')
            const topItems = [...fav.querySelectorAll(':scope > .sc-body > .sc-item')].map((item) => {
              const line = item.querySelector(':scope > .tree-node > .row-line, :scope > .sc-ws > .row-line, :scope > .row-line')
              const caret = line.querySelector(':scope > .tree-fold .caret-ic, :scope > .ws-row .caret-ic')
              const foldBtn = line.querySelector(':scope > .tree-fold')
              const tick = line.querySelector('.dev-tick')
              const mark = line.querySelector('.st, .ws-mark')
              const title = line.querySelector('.title, .name')
              const count = line.querySelector('.tree-count')
              return {
                id: line.dataset.workspace || line.dataset.session || '',
                row: box(line),
                caret: box(caret),
                foldOpacity: foldBtn ? getComputedStyle(foldBtn).opacity : null,
                tick: box(tick),
                mark: box(mark),
                title: box(title),
                count: count ? count.textContent.trim() : null,
              }
            })
            const childRows = [
              fav.querySelector('[data-session="s2"]'),
              fav.querySelector('[data-session="manager-k1"]'),
            ].map((line) => ({
              id: line.dataset.session,
              mark: box(line.querySelector('.st')),
              title: box(line.querySelector('.title')),
              count: line.querySelector('.tree-count')?.textContent?.trim() ?? null,
            }))
            const sb = document.querySelector('.sb')
            const overflow = [...document.querySelectorAll('.sc-body, .projection-body')].some(
              (e) => e.scrollWidth > e.clientWidth + 1,
            )
            const treeSums = document.querySelectorAll('.sb-scroll[data-sidebar-tree="chat"] .tree-sum').length
            return { width: Math.round(sb.getBoundingClientRect().width), topItems, childRows, overflow, treeSums }
          })()`)

          const tag = `${skin}/${theme}/${width}`
          assert.equal(seen.width, width, `${tag} 侧栏宽度准确`)
          assert.equal(seen.overflow, false, `${tag} 无横向溢出`)
          assert.equal(seen.treeSums, 0, `${tag} 桌面对话树无独立 tree-sum 假层级`)
          assert.equal(seen.topItems.length, 7, `${tag} 覆盖 7 类同级成员`)

          const baseRow = seen.topItems[0]
          for (const item of seen.topItems) {
            assert.ok(
              Math.abs(item.row.x - baseRow.row.x) <= 0.5,
              `${tag} 同级行左缘一致：${JSON.stringify(item)}`,
            )
            assert.ok(
              Math.abs(item.row.h - baseRow.row.h) <= 0.5,
              `${tag} 同级行高一致：${JSON.stringify(item)}`,
            )
            assert.ok(
              Math.abs(item.tick.x - baseRow.tick.x) <= 0.5,
              `${tag} 同级设备色条对齐：${JSON.stringify(item)}`,
            )
            assert.ok(
              Math.abs(item.mark.x - baseRow.mark.x) <= 0.5,
              `${tag} 同级标志槽对齐：${JSON.stringify(item)}`,
            )
            assert.ok(
              Math.abs(item.title.x - baseRow.title.x) <= 0.5,
              `${tag} 同级标题起点对齐：${JSON.stringify(item)}`,
            )
            if (item.caret) {
              assert.ok(
                Math.abs(item.caret.x - baseRow.caret.x) <= 0.5,
                `${tag} 同级展开箭头对齐：${JSON.stringify(item)}`,
              )
              assert.ok(item.caret.right < item.tick.x, `${tag} 箭头位于色条左侧`)
            }
            if (item.foldOpacity !== null) {
              assert.equal(item.foldOpacity, '1', `${tag} 展开箭头常驻可见：${item.id}`)
            }
          }
          assert.equal(seen.topItems[0].count, '11', `${tag} 折叠经理数量 11 收进本行`)
          for (const child of seen.childRows) {
            assert.ok(
              Math.abs(child.mark.x - baseRow.title.x) <= 0.5,
              `${tag} 真子项标志对齐父标题：${JSON.stringify({ child, parentTitle: baseRow.title.x })}`,
            )
            assert.ok(
              Math.abs(child.title.x - baseRow.title.x - 18) <= 0.5,
              `${tag} 真子项标题多缩进 18px：${JSON.stringify({ child, parentTitle: baseRow.title.x })}`,
            )
          }
          assert.equal(seen.childRows[0].count, '1', `${tag} 二级折叠子项计数收进本行`)

          report.push({
            tag,
            caretX: baseRow.caret.x,
            tickX: baseRow.tick.x,
            markX: baseRow.mark.x,
            titleX: baseRow.title.x,
            childTitleX: seen.childRows[0].title.x,
          })

          if (width === 319) await shot(`after-${skin}-${theme}-319`)
          if (width === 240 && skin === 'human' && theme === 'dark')
            await shot('after-human-dark-240', 248, 640)
        }
      }
    }

    // 3. 切回 319px 深色人文：展开项目快捷行，验证项目内真子项缩进 18px 且与同级经理区分清楚
    await run(`(async () => {
      const { setSidebarWidth } = await import('/src/sidebar/state.ts')
      setSidebarWidth(319)
      window.__litchLook.set({ skin: 'human', theme: 'dark' })
    })()`)
    await settle()
    await run(
      `document.querySelector('[data-local-group="fav"] [data-workspace="ws-sample"] .ws-row').click()`,
    )
    await wait(
      "document.querySelector('[data-local-group=fav] .sc-ws .tree-kids [data-session=s4]')",
      'ws-sample expanded',
    )
    await settle()
    const wsCheck = await run(`(() => {
      const fav = document.querySelector('[data-local-group="fav"]')
      const wsTitle = fav.querySelector('[data-workspace="ws-sample"] .name').getBoundingClientRect().x
      const wsChild = fav.querySelector('.sc-ws .tree-kids [data-session="s4"] > .ss-row')
      const wsChildTitle = wsChild.querySelector('.title').getBoundingClientRect().x
      const wsChildHasTick = !!wsChild.querySelector('.dev-tick')
      const nextMgrTitle = fav.querySelector('[data-session="m1"] > .ss-row .title').getBoundingClientRect().x
      return { wsTitle, wsChildTitle, wsChildHasTick, nextMgrTitle }
    })()`)
    assert.equal(wsCheck.wsChildHasTick, false, '项目展开子会话不重复画设备色条')
    assert.ok(
      Math.abs(wsCheck.wsChildTitle - wsCheck.wsTitle - 18) <= 0.5,
      '项目内真子项相对项目缩进 18px',
    )
    assert.ok(
      Math.abs(wsCheck.nextMgrTitle - wsCheck.wsTitle) <= 0.5,
      '项目下方同级经理与项目标题同列',
    )
    await shot('after-human-dark-319-ws-open', 325, 700)

    // 4. 验证展开/收起不跳位，且项目/普通对话/经理的“更多”菜单均可正常打开
    await run(
      `document.querySelector('[data-local-group="fav"] [data-session="m-alpha"] > .tree-fold').click()`,
    )
    await wait(
      "document.querySelector('[data-local-group=fav] [data-session=demo-k1]')",
      'm-alpha expanded',
    )
    await run(
      `document.querySelector('[data-local-group="fav"] [data-session="m-alpha"] > .tree-fold').click()`,
    )
    await wait(
      "!document.querySelector('[data-local-group=fav] [data-session=demo-k1]')",
      'm-alpha collapsed',
    )

    for (const sel of [
      '[data-local-group="fav"] [data-workspace="ws-sample"] .row-more > button',
      '[data-local-group="fav"] [data-session="s1"] .row-more > button',
      '[data-local-group="fav"] [data-session="m1"] .row-more > button',
    ]) {
      await run(`document.querySelector(${JSON.stringify(sel)}).click()`)
      await wait("document.querySelector('.pick-pop')", `menu for ${sel}`)
      const count = await run(`document.querySelectorAll('.pick-pop button').length`)
      assert.ok(count > 0, `更多菜单有选项：${sel}`)
      await run(`document.querySelector(${JSON.stringify(sel)}).click()`)
      await delay(80)
    }

    // 5. 验证「最近 / 未读」切换按项目聚合后，项目头与项目内会话对齐且无横向溢出
    await run(
      `document.querySelector('[data-projection="recent"] .projection-head .row-more button').click()`,
    )
    await wait("document.querySelector('[data-action=project]')", 'recent project toggle')
    await run(`document.querySelector('[data-action="project"]').click()`)
    await wait("document.querySelector('[data-projection=recent] .ws-row')", 'recent byProject')
    await run(`document.querySelector('[data-projection="recent"] .ws-row').click()`)
    await wait(
      "document.querySelector('[data-projection=recent] .tree-kids .ss-row')",
      'recent project expanded',
    )
    const projCheck = await run(`(() => {
      const block = document.querySelector('[data-projection="recent"] .projection-block')
      const head = block.querySelector('.ws-row')
      const child = block.querySelector('.tree-kids .ss-row')
      return {
        headTitle: head.querySelector('.name').getBoundingClientRect().x,
        childTitle: child.querySelector('.title').getBoundingClientRect().x,
        childHasTick: !!child.querySelector('.dev-tick'),
        overflow: document.querySelector('[data-projection="recent"] .projection-body').scrollWidth >
          document.querySelector('[data-projection="recent"] .projection-body').clientWidth + 1,
      }
    })()`)
    assert.equal(projCheck.childHasTick, false, '最近按项目聚合展开子项不重复画色条')
    assert.ok(
      Math.abs(projCheck.childTitle - projCheck.headTitle - 18) <= 0.5,
      '最近按项目聚合子项缩进 18px',
    )
    assert.equal(projCheck.overflow, false, '最近按项目聚合无横向溢出')

    assert.deepEqual(errors, [], `不应有渲染错误：${JSON.stringify(errors)}`)
    await writeFile(
      join(output, 'align-report.json'),
      JSON.stringify({ report, wsCheck, projCheck }, null, 2),
    )
    console.log('SIDEBAR_TREE_ALIGN_ELECTRON_PASS', JSON.stringify(report[0]))
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
