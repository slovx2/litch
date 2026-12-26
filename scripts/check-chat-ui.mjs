// 在仓库外安装三份真实 tarball，执行严格类型检查、二次 Vite 构建及浏览器交互。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from '../packages/ui/node_modules/vite/dist/node/index.js'
import { packageClientPackages } from './package-client-packages.mjs'
import { browserFixture } from './ui-browser-fixture.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'chat-consumer-'))
const ui = join(repo, 'packages/ui')
let server
try {
  const { packages } = await packageClientPackages({
    withChat: true,
    outDir: join(work, 'packages'),
    skipBuild: process.argv.includes('--no-build'),
  })
  const chat = packages.find((entry) => entry.name === '@litch/chat-ui')
  for (const file of ['dist/index.d.ts', 'dist/index.js', 'dist/style.css'])
    assert.ok(chat.files.includes(file))
  const deps = Object.fromEntries(packages.map((entry) => [entry.name, `file:${entry.file}`]))
  // React 是宿主单例；复用本次 npm ci 的精确版本，测试不走公网。
  for (const name of ['react', 'react-dom']) deps[name] = `file:${join(ui, 'node_modules', name)}`
  writeFileSync(
    join(work, 'package.json'),
    JSON.stringify({ type: 'module', private: true, dependencies: deps }),
  )
  const npm = process.env.npm_execpath
  execFileSync(
    npm ? process.execPath : process.platform === 'win32' ? 'npm.cmd' : 'npm',
    [...(npm ? [npm] : []), 'install', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'],
    {
      cwd: work,
      env: {
        ...process.env,
        HOME: work,
        npm_config_cache: join(work, 'cache'),
        npm_config_userconfig: join(work, '.npmrc'),
      },
    },
  )
  symlinkSync(join(ui, 'node_modules/@types'), join(work, 'node_modules/@types'), 'junction')
  for (const name of ['fake-server.mts', 'fixtures.mts']) {
    const source = readFileSync(join(repo, 'packages/core/test', name), 'utf8')
    writeFileSync(
      join(work, name),
      source
        .replace('../../protocol/src/index.mjs', '@litch/protocol')
        .replace('../src/index.mjs', '@litch/core'),
    )
  }
  copyFileSync(join(ui, 'test/chat-consumer.tsx'), join(work, 'main.tsx'))
  writeFileSync(
    join(work, 'index.html'),
    `<!doctype html><html lang="es" data-theme="light">
    <style>body { --host-ink: rgb(220, 221, 222); margin: 17px } #mount { height: 780px }</style>
    <button id="other" class="btn">Host</button><div id="mount"></div><script type="module" src="/main.tsx"></script></html>`,
  )
  for (const mode of ['Bundler', 'NodeNext']) {
    execFileSync(
      process.execPath,
      [
        join(repo, 'node_modules/typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--allowImportingTsExtensions',
        '--jsx',
        'react-jsx',
        '--target',
        'es2023',
        '--moduleResolution',
        mode,
        '--module',
        mode === 'Bundler' ? 'ESNext' : mode,
        '--types',
        'react,react-dom',
        '--noUncheckedSideEffectImports',
        'main.tsx',
      ],
      { cwd: work, stdio: 'inherit' },
    )
  }
  const config = { root: work, base: './', configFile: false, logLevel: 'error' }
  await build(config)
  server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
  await browserFixture(
    { page: server.resolvedUrls.local[0] },
    async ({ read, wait, click, call }) => {
      await wait(
        '!!document.querySelector(".cmp textarea") && !!document.querySelector(".tr table")',
      )
      const topics = await read('probe.topics()')
      for (const kind of ['app', 'sidebar', 'session']) assert.ok(topics.includes(kind), kind)
      for (const kind of ['organizer', 'terminals', 'tasks', 'managers', 'suggestions'])
        assert.ok(!topics.includes(kind), kind)
      for (const kind of ['model', 'effort', 'permission']) {
        await wait(`!!document.querySelector('.cmp .pick[data-kind="${kind}"]')`)
      }
      const speed = 'document.querySelector(".cmp .pick[data-kind=speed]")'
      await wait(`!!${speed}`)
      const initial = await read(`${speed}.textContent`)
      await read('probe.render("consumer", false)')
      await wait(`!${speed}`)
      await read('probe.render("consumer", true)')
      await wait(`!!${speed}`)
      assert.equal(await read(`${speed}.textContent`), initial)
      assert.ok(await read('!!document.querySelector(".cmp [data-act=attach]")'))
      assert.deepEqual(
        await read(`[document.documentElement.lang,document.documentElement.dataset.theme,
      getComputedStyle(document.body).margin,getComputedStyle(document.querySelector(".litch-chat")).color,
      getComputedStyle(document.querySelector(".tr-scroll")).display,typeof window.__litchLook]`),
        ['es', 'light', '17px', 'rgb(220, 221, 222)', 'flex', 'undefined'],
      )
      await click('.tr a[href^="https:"]')
      await wait('probe.events.includes("https://example.org/")')
      await wait('!!document.querySelector(".tr .file-link")')
      await click('.tr .file-link')
      await wait(
        'document.querySelector(".chat-preview[open]")?.textContent.includes("PreviewBody")',
      )
      await click('.chat-preview .modal-head button')
      await wait('!document.querySelector(".chat-preview")')
      assert.deepEqual(await read('Object.keys(window).filter(key=>key.startsWith("__litch"))'), [])
      await read('document.querySelector(".cmp textarea").focus()')
      await call('Input.insertText', { text: 'Queue me' })
      await click('.cmp .send')
      await wait('document.querySelector(".tray-row")?.textContent.includes("Queue me")')
      await click('.tray-row .tray-acts button:last-child')
      await wait('!document.querySelector(".tray-row")')
      await read('probe.error(true)')
      await wait('document.querySelector(".running-retry")?.textContent.includes("Reconnecting")')
      await read('probe.recovery()')
      await wait('!!document.querySelector("[data-turn-recovery=wake]")')
      await read('probe.approval()')
      await wait('!!document.querySelector(".req [data-option=accept]")')
      await click('.req [data-option=accept]')
      await wait('probe.events.some(e=>e.result?.decision==="accept")')
      await read('probe.question()')
      await wait('!!document.querySelector(".req [role=radio]")')
      await click('.req [data-option="1"]')
      await click('.req-actions .primary')
      await wait('probe.events.some(e=>e.result?.answers?.q.answers[0]==="B")')
      await read('probe.error(false)')
      await wait(
        'document.querySelector(".errbox")?.innerText.includes("Invalid API key") && !document.querySelector(".running-retry")',
      )
      await read('probe.fail()')
      await wait(
        '!document.querySelector(".turn-recovery") && document.querySelector(".errbox")?.innerText.includes("Provider detail")',
      )
      assert.equal(
        await read('document.querySelector("[data-act=open-account]").innerText'),
        'Konto',
      )
      await click('[data-act=open-account]')
      // 单引擎连接把 claude-code 投影成 claude；按钮必须传当前会话的标识。
      assert.equal(await read('probe.events.at(-1)'), 'claude')
      await read('document.querySelector(".cmp textarea").focus()')
      await call('Input.insertText', { text: '/' })
      await wait('!!document.querySelector(\'[data-entry="cmd:new"]\')')
      const terminal = '!!document.querySelector(\'[data-entry="cmd:terminal"]\')'
      assert.equal(await read(terminal), false)
      await read('probe.render("developer")')
      await wait(terminal)
      await read('document.querySelector(".cmp textarea").focus()')
      const modifiers = (await read('/mac/i.test(navigator.platform)')) ? 4 : 2
      await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', modifiers })
      await wait('!!document.querySelector(".search-bar input")')
      await call('Input.insertText', { text: 'FindMe' })
      await wait('!!document.querySelector(".search-count[aria-label]")')
      await wait('!!document.querySelector(".mmd-fig svg")')
      await read('probe.unmount()')
      await wait('probe.topics().length === 0')
      assert.equal(await read('document.querySelector("#mount").childElementCount'), 0)
    },
  )
  console.log('嵌入包仓外安装、类型、构建、会话交互通过')
} finally {
  await server?.close()
  rmSync(work, { recursive: true, force: true })
}
