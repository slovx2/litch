// 隐藏 Electron 窗口验收正式 issue V2 来源多选筛选与详情来源编辑（由 scripts/check-issue-origin-ui.mjs 启动）。
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { app, BrowserWindow } = require('electron')
if (!process.env.HOME?.includes('litch-issue-origin-ui-')) throw new Error('必须隔离 HOME')
app.setPath('userData', join(process.env.HOME, 'profile'))

const output = process.env.LITCH_ISSUE_ORIGIN_OUTPUT
const originUrl = process.env.LITCH_ISSUE_ORIGIN_URL

void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    width: 920,
    height: 700,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  })
  const errors = []
  window.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(message)
  })
  const run = (source) => window.webContents.executeJavaScript(source)
  const wait = async (source, name = source) => {
    const end = Date.now() + 15_000
    while (Date.now() < end) {
      if (await run(`Boolean(${source})`)) return
      await delay(40)
    }
    throw new Error(`未等到 ${name}`)
  }
  const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const click = async (selector) => {
    await wait(q(selector), selector)
    await run(`${q(selector)}.click()`)
  }
  const shot = async (name) => {
    await run('document.fonts.ready')
    await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    await delay(150)
    await writeFile(join(output, `${name}.png`), (await window.webContents.capturePage()).toPNG())
  }

  try {
    await window.loadURL(
      `${originUrl}/test/issue-origin-fixture.html?lang=zh-CN&skin=standard&theme=dark`,
    )
    await wait(`${q('[data-iv2-toolbar="issues"]')} && window.__issueOriginFixture`, 'toolbar')

    // 1. 验证页签完整保留且移除旧筛选（需要你 / 相关 / 待整理）
    const tabs = await run(`[...document.querySelectorAll('.iv2-tabs button')].map(b=>b.innerText)`)
    assert.ok(tabs.some((t) => t.startsWith('issue')))
    assert.ok(tabs.some((t) => t.startsWith('决策')))
    assert.ok(tabs.some((t) => t.startsWith('GitHub')))
    assert.ok(tabs.some((t) => t.startsWith('审批')))
    const barText = await run(`document.querySelector('[data-iv2-toolbar="issues"]').innerText`)
    assert.ok(!barText.includes('需要你'), '不应再有“需要你”筛选')
    assert.ok(!barText.includes('相关'), '不应再有“相关”筛选')
    assert.ok(!barText.includes('待整理'), '不应再有“待整理”筛选')

    // 2. 注入旧记忆残留筛选，验证自动清理不暗中过滤
    await run('window.__issueOriginFixture.seedLegacyFilter()')
    await wait(`document.querySelectorAll('.iv2-row').length === 9`, '自动清除旧残留筛选回 9 条')
    const cleanedFilter = await run('window.__issueOriginFixture.getLastQueryFilter()')
    assert.equal(cleanedFilter.needs, undefined)
    assert.equal(cleanedFilter.relatedTo, undefined)
    assert.equal(cleanedFilter.untriaged, undefined)
    assert.equal(cleanedFilter.sources, undefined)
    assert.equal(cleanedFilter.externalSources, undefined)

    // 3. 展开来源多选菜单，勾选「飞书」+「由我创建」，验证不关菜单、byOrigin 计数准确、标签不重复堆叠
    await click('[data-act="iv2-filter-source"]')
    await wait(q('[data-origin-menu]'), 'origin menu')
    const menuNums = await run(
      `[...document.querySelectorAll('[data-origin-menu] .iv2-opt-num')].map(e=>e.textContent)`,
    )
    assert.deepEqual(menuNums, ['9', '2', '2', '2', '2', '1'], 'byOrigin 计数应准确')

    await click('[data-act="iv2-origin-toggle"][data-origin="feishu"]')
    assert.equal(await run(`Boolean(${q('[data-origin-menu]')})`), true, '勾选一项不关菜单')
    await click('[data-act="iv2-origin-toggle"][data-origin="user"]')
    assert.equal(await run(`Boolean(${q('[data-origin-menu]')})`), true, '勾选多项不关菜单')

    const chips = await run(
      `[...document.querySelectorAll('.iv2-chip-filter .ell')].map(e=>e.textContent)`,
    )
    assert.deepEqual(chips, ['来源：飞书', '来源：由我创建'], '已选标签不重复堆叠')
    assert.equal(await run(`document.querySelector('[data-origin-count]').textContent`), '2')

    const filteredIds = await run(
      `[...document.querySelectorAll('.iv2-row')].map(e=>e.dataset.iv2Issue)`,
    )
    assert.deepEqual(filteredIds, ['X-108', 'X-106', 'X-105', 'X-107'])
    await shot('desktop-01-multiselect')

    // 4. 验证旧设备未返回 byOrigin 时绝不伪造数字
    await run('window.__issueOriginFixture.setIncludeByOrigin(false)')
    await wait(
      `document.querySelectorAll('[data-origin-menu] .iv2-opt-num').length === 0`,
      '无伪造数字',
    )
    await run('window.__issueOriginFixture.setIncludeByOrigin(true)')
    await wait(
      `document.querySelectorAll('[data-origin-menu] .iv2-opt-num').length === 6`,
      '恢复计数',
    )

    // 5. 关闭菜单，点进经理代建 X-106 详情，验证展示与来源编辑
    await click('[data-act="iv2-filter-source"]')
    await wait(`!${q('[data-origin-menu]')}`, 'close origin menu')
    await click('.iv2-row[data-iv2-issue="X-106"]')
    await wait(q('[data-iv2-detail="X-106"]'), 'detail X-106')
    assert.equal(
      await run(`document.querySelector('[data-iv2-origin-label]').textContent`),
      '由我创建',
    )
    assert.equal(await run(`document.querySelector('[data-proxy="true"]').textContent`), '经理代建')

    await click('[data-act="iv2-origin-edit"]')
    await wait(q('[data-iv2-origin-menu]'), 'detail origin menu')
    await shot('desktop-02-detail-edit')

    // 6. 校验失败与旧设备静默忽略均可恢复：先模拟 update 报错，再模拟旧设备忽略 patch.origin 返回旧值，最后成功改为「由经理创建」
    await run(`window.__issueOriginFixture.failNextUpdate('来源校验失败：版本冲突，请重试')`)
    await click('[data-act="iv2-origin-pick"][data-origin="manager"]')
    await wait(q('[data-iv2-origin-error]'), 'origin update error')
    assert.equal(
      await run(`document.querySelector('[data-iv2-origin-label]').textContent`),
      '由我创建',
      '失败后原来源不得损坏',
    )

    await run('window.__issueOriginFixture.ignoreNextOriginUpdate()')
    await click('[data-act="iv2-origin-edit"]')
    await wait(q('[data-iv2-origin-menu]'), 'reopen detail origin menu for legacy device check')
    await click('[data-act="iv2-origin-pick"][data-origin="manager"]')
    await wait(q('[data-iv2-origin-error]'), 'old device ignoring patch.origin must report error')
    assert.equal(
      await run(`Boolean(${q('[data-iv2-origin-saved]')})`),
      false,
      '旧设备忽略来源修改时不得提示已更新',
    )
    assert.ok(
      await run(
        `document.querySelector('[data-iv2-origin-error]').innerText.includes('不支持修改来源')`,
      ),
      '旧设备忽略来源修改应明确提示不支持',
    )
    assert.equal(
      await run(`document.querySelector('[data-iv2-origin-label]').textContent`),
      '由我创建',
      '旧设备忽略后原来源保持不变',
    )

    await click('[data-act="iv2-origin-edit"]')
    await wait(q('[data-iv2-origin-menu]'), 'reopen detail origin menu')
    await click('[data-act="iv2-origin-pick"][data-origin="manager"]')
    await wait(q('[data-iv2-origin-saved]'), 'origin update saved')
    assert.equal(
      await run(`document.querySelector('[data-iv2-origin-label]').textContent`),
      '由经理创建',
    )
    assert.equal(
      await run(`Boolean(${q('[data-iv2-origin-excluded]')})`),
      true,
      '应提示不在当前列表筛选中',
    )
    const tlFirst = await run(`document.querySelector('.iv2-timeline li').innerText`)
    assert.ok(
      tlFirst.includes('修改了来源：由我创建 → 由经理创建'),
      `时间线应体现来源改动: ${tlFirst}`,
    )
    await shot('desktop-03-detail-after-edit')

    // 7. 返回列表验证 X-106 按筛选联动移出
    await click('[data-act="iv2-back"]')
    await wait(q('[data-iv2-list]'), 'back to list')
    const afterSyncIds = await run(
      `[...document.querySelectorAll('.iv2-row')].map(e=>e.dataset.iv2Issue)`,
    )
    assert.deepEqual(afterSyncIds, ['X-108', 'X-105', 'X-107'])
    await shot('desktop-04-list-after-sync')

    // 8. 验证改带外部绑定的 X-108 来源不破坏外部绑定区与回帖义务标记
    await click('.iv2-row[data-iv2-issue="X-108"]')
    await wait(q('[data-iv2-detail="X-108"]'), 'detail X-108')
    await click('[data-act="iv2-origin-edit"]')
    await click('[data-act="iv2-origin-pick"][data-origin="other"]')
    await wait(q('[data-iv2-origin-saved]'), 'X-108 origin saved')
    assert.equal(
      await run(`Boolean(${q('[data-iv2-feishu]')})`),
      true,
      '修改来源不得移除飞书外部绑定',
    )
    assert.equal(
      await run(`Boolean(${q('[data-reply-owed]')})`),
      true,
      '修改来源不得移除待在原帖回复标志',
    )
    await click('[data-act="iv2-back"]')
    await wait(q('[data-iv2-list]'), 'back to list after X-108')

    // 9. 验证移除单个标签、清空筛选回全部、全选五项归一、以及一键全部
    await click('[data-act="iv2-filter-clear"]')
    await wait(`document.querySelectorAll('.iv2-row').length === 9`, '清空筛选回到全部 9 条')
    assert.equal(await run(`document.querySelectorAll('[data-iv2-chips]').length`), 0)

    await click('[data-act="iv2-filter-source"]')
    for (const origin of ['feishu', 'github', 'user', 'manager', 'other']) {
      await click(`[data-act="iv2-origin-toggle"][data-origin="${origin}"]`)
    }
    await wait(`document.querySelectorAll('[data-iv2-chips]').length === 0`, '五项全选归一为不限')
    await click('[data-act="iv2-origin-toggle"][data-origin="feishu"]')
    await click('[data-act="iv2-origin-toggle"][data-origin="manager"]')
    await wait(`document.querySelectorAll('.iv2-chip-filter').length === 2`, '两项生效')

    // 10. 窄宽验收（480px 与 360px 紧凑收起态）
    window.setSize(480, 700)
    await delay(250)
    const box480 = await run(`(() => {
      const m = document.querySelector('[data-origin-menu]')?.getBoundingClientRect()
      return {
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        inView: Boolean(m && m.left >= 0 && m.right <= window.innerWidth + 1),
      }
    })()`)
    assert.equal(box480.overflow, false, '480px 不应横向溢出')
    assert.equal(box480.inView, true, '480px 来源菜单不应越界')
    await shot('desktop-05-narrow-480')

    await click('[data-act="iv2-filter-source"]')
    window.setSize(360, 700)
    await delay(250)
    assert.equal(
      await run('document.documentElement.scrollWidth > document.documentElement.clientWidth'),
      false,
      '360px 看板最窄宽度单行工具栏不应横向溢出',
    )
    await shot('desktop-06-narrow-360')

    // 极窄 280px 触发 compact 收起成“筛选”按钮，验证 inline 来源多选行与英文文案
    window.setSize(280, 700)
    await wait(q('[data-act="iv2-filters"]'), '280px 收起成筛选按钮')
    await click('[data-act="iv2-filters"]')
    await wait(q('[data-origin-inline]'), '280px 筛选浮层内含来源多选行')

    // 11. 英文文案抽检
    await run(`window.__litchLook?.set({ lang: 'en', skin: 'standard', theme: 'dark' })`)
    await wait(
      `document.querySelector('[data-origin-inline]').innerText.includes('Created by me')`,
      'en copy',
    )

    assert.deepEqual(errors, [], `控制台不应有报错: ${errors.join('; ')}`)
    console.log('PASS desktop issue-v2 origin UI (Electron hidden window)')
    app.exit(0)
  } catch (error) {
    console.error(error)
    await shot('desktop-failure').catch(() => {})
    app.exit(1)
  }
})
