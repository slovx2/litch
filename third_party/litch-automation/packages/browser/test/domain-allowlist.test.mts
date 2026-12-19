import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BrowserHost, BrowserPage, TabInfo, TabOwner } from '../src/browser/model.mjs'
import {
  compileStrictDomainAllowlist,
  createBrowserExecutor,
  createCdpDriver,
  createSiteBook,
  isUrlAllowedByStrictDomainAllowlist,
  parseStrictDomainRule,
  sessionKey,
} from '../src/index.mjs'
import type { ClientToolInvocation } from '../src/tool-port.mjs'

test('strictDomainAllowlist 规则解析与匹配边界：精确、子域名、端口、大小写与伪造后缀', () => {
  // 畸形与过宽通配规则一律拒绝
  for (const invalid of [
    '',
    '   ',
    '*',
    '*.*',
    '*.',
    '*example.com',
    'a.*.example.com',
    '*.localhost',
    '*.127.0.0.1',
    'ftp://example.com',
    'example.com:99999',
    'user@example.com',
  ]) {
    assert.equal(parseStrictDomainRule(invalid), null, `应拒绝畸形规则: ${invalid}`)
  }

  // 精确匹配：大小写与末尾点规范化，不匹配子域名和伪造后缀
  const exact = compileStrictDomainAllowlist(['Example.COM'])
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com/a', exact), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://EXAMPLE.COM.:443/a', exact), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://sub.example.com/a', exact), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://evil-example.com/a', exact), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com.evil.com/a', exact), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com@evil.com/a', exact), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('http://localhost:3000/', exact), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('file:///etc/passwd', exact), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('javascript:alert(1)', exact), false)

  // 通配子域名 *.example.com：匹配多级子域名，不匹配裸域与伪造后缀
  const wildcard = compileStrictDomainAllowlist(['*.example.com'])
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://api.example.com/v1', wildcard), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://a.b.EXAMPLE.com/', wildcard), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com/', wildcard), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://evil-example.com/', wildcard), false)
  assert.equal(
    isUrlAllowedByStrictDomainAllowlist('https://example.com.evil.com/', wildcard),
    false,
  )

  // .example.com 同时匹配裸域与子域名，仍拒绝伪造后缀
  const dotDomain = compileStrictDomainAllowlist(['.example.com'])
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com/', dotDomain), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://shop.example.com/', dotDomain), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://evil-example.com/', dotDomain), false)

  // 端口精确约束（含默认端口归一与 IPv6）
  const pinned = compileStrictDomainAllowlist(['example.com:8443', '*.corp.test:443', '[::1]:8080'])
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com:8443/ok', pinned), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com/nope', pinned), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com:9000/nope', pinned), false)
  assert.equal(
    isUrlAllowedByStrictDomainAllowlist('https://app.corp.test/default-443', pinned),
    true,
  )
  assert.equal(
    isUrlAllowedByStrictDomainAllowlist('http://app.corp.test/default-80', pinned),
    false,
  )
  assert.equal(isUrlAllowedByStrictDomainAllowlist('http://[::1]:8080/ok', pinned), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('http://[::1]:8081/nope', pinned), false)

  // 空数组白名单阻止全部网络域名（about:blank 视 allowBlank 而定）
  assert.equal(isUrlAllowedByStrictDomainAllowlist('https://example.com/', []), false)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('about:blank', [], { allowBlank: true }), true)
  assert.equal(isUrlAllowedByStrictDomainAllowlist('about:blank', [], { allowBlank: false }), false)
})

function mockHost() {
  let seq = 0
  let gate: (page: BrowserPage, url: string) => boolean = () => true
  const pages = new Map<
    string,
    { page: BrowserPage; info: TabInfo; history: string[]; cursor: number }
  >()
  let redirectMap = new Map<string, string>()
  let onEval: ((page: { info: TabInfo }, expression: string) => void) | null = null
  let onClick: ((page: { info: TabInfo }) => void) | null = null

  const open = (
    owner: TabOwner,
    kind: 'agent' | 'user',
    options: { keep?: boolean; url?: string } = {},
  ) => {
    const id = `t${++seq}`
    const info: TabInfo = {
      id,
      owner,
      kind,
      url: options.url ?? 'about:blank',
      title: 'Mock',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      agentActive: false,
      keep: options.keep === true,
    }
    const entry = { page: null as unknown as BrowserPage, info, history: [info.url], cursor: 0 }
    const page: BrowserPage = {
      id,
      info: () => ({ ...entry.info }),
      async load(url) {
        const dest = redirectMap.get(url) ?? url
        if (dest !== url && !gate(page, dest)) {
          return { ok: false, error: 'ERR_ABORTED' }
        }
        entry.info.url = dest
        entry.history = entry.history.slice(0, entry.cursor + 1)
        entry.history.push(dest)
        entry.cursor = entry.history.length - 1
        return { ok: true }
      },
      async history(action) {
        if (action === 'back' && entry.cursor > 0) entry.cursor--
        else if (action === 'forward' && entry.cursor < entry.history.length - 1) entry.cursor++
        entry.info.url = entry.history[entry.cursor] ?? 'about:blank'
        return { ok: true }
      },
      async waitForLoad() {
        return true
      },
      async cdp<T>(method: string, params?: Record<string, unknown>): Promise<T> {
        if (method === 'Page.getFrameTree') {
          return { frameTree: { frame: { id: 'f1', url: entry.info.url }, childFrames: [] } } as T
        }
        if (method === 'Page.getLayoutMetrics') {
          return {
            cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 },
          } as T
        }
        if (method === 'Emulation.setFocusEmulationEnabled') return {} as T
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr.includes('performance.timeOrigin')) return { result: { value: 1 } } as T
          if (expr.includes('requestAnimationFrame')) return { result: { value: true } } as T
          if (expr.includes('querySelectorAll')) return { result: { value: [] } } as T
          onEval?.(entry, expr)
          return { result: { type: 'string', value: 'ok' } } as T
        }
        if (method === 'Input.dispatchMouseEvent') {
          if (params?.type === 'mouseReleased') onClick?.(entry)
          return {} as T
        }
        return {} as T
      },
      consoleEntries: () => [],
      clearConsole() {},
      dialog: () => null,
      dialogOpened: () => new Promise(() => {}),
      takeNotices: () => [],
      setAgentActive(active) {
        entry.info.agentActive = active
      },
      async pointAt() {},
    }
    entry.page = page
    pages.set(id, entry)
    return page
  }

  const host: BrowserHost = {
    pages: () => [...pages.values()].map((entry) => entry.page),
    page: (id) => pages.get(id)?.page,
    open,
    close: (id) => void pages.delete(id),
    setKeep(id, keep) {
      const entry = pages.get(id)
      if (entry) entry.info.keep = keep
    },
    release() {},
    show() {},
    setNavigationGate(next) {
      gate = next
    },
  }
  return {
    host,
    gate: (page: BrowserPage, url: string) => gate(page, url),
    setRedirects(map: Record<string, string>) {
      redirectMap = new Map(Object.entries(map))
    },
    setOnEval(fn: ((page: { info: TabInfo }, expression: string) => void) | null) {
      onEval = fn
    },
    setOnClick(fn: ((page: { info: TabInfo }) => void) | null) {
      onClick = fn
    },
  }
}

test('BrowserExecutor：严格域名白名单覆盖导航、新开页、重定向、点击跳转、脚本导航与向后兼容', async () => {
  const mock = mockHost()
  const sites = createSiteBook(null)
  // 即使全局 trustAll 打开且曾永久允许 evil.com，严格白名单仍必须硬拦截
  sites.setTrustAll(true)
  sites.allowAlways('https://evil.com')

  const executor = createBrowserExecutor({ host: mock.host, sites })
  const base = (
    tool: string,
    args: Record<string, unknown>,
    turnId = 'turn-1',
  ): ClientToolInvocation => ({
    id: `${turnId}-${tool}`,
    callId: `${turnId}-${tool}`,
    threadId: 'thread-1',
    turnId,
    namespace: 'litch_browser',
    tool,
    arguments: args,
    device: { id: 'dev-1', name: 'local', kind: 'local', target: null },
    harness: 'codex',
    cwd: null,
  })
  const allowlist = ['example.com', '*.allowed.test']
  const ctx = (strictDomainAllowlist?: readonly string[]) => ({
    signal: new AbortController().signal,
    ask: async () => 'once' as const,
    ...(strictDomainAllowlist !== undefined ? { strictDomainAllowlist } : {}),
  })

  // 1. 允许精确域名与子域名导航
  const ok1 = await executor.call(
    base('navigate', { url: 'https://example.com/home' }),
    ctx(allowlist),
  )
  assert.equal(ok1.success, true)
  const ok2 = await executor.call(
    base('tabs', { action: 'new', url: 'https://sub.allowed.test/app' }),
    ctx(allowlist),
  )
  assert.equal(ok2.success, true)

  // 2. 越权域名 / 伪造后缀 / localhost 均被拒绝且返回结构化 domain_not_allowed
  for (const url of [
    'https://evil.com/',
    'https://evil-example.com/',
    'https://sub.example.com/',
    'https://allowed.test/',
    'http://localhost:3000/',
  ]) {
    const denied = await executor.call(base('navigate', { url }), ctx(allowlist))
    assert.equal(denied.success, false, url)
    assert.match(JSON.stringify(denied), /domain_not_allowed/, url)
  }

  // 3. 导航闸门拦截重定向/弹窗/脚本跳转到白名单外，但放行白名单内子域名
  const page = mock.host.pages()[0]!
  assert.equal(mock.gate(page, 'https://api.allowed.test/v2'), true)
  assert.equal(mock.gate(page, 'https://evil-example.com/phish'), false)
  assert.equal(mock.gate(page, 'http://127.0.0.1:8080/internal'), false)

  // 4. 服务端重定向离开白名单被拦截
  mock.setRedirects({ 'https://example.com/go-evil': 'https://evil.com/landing' })
  const redirected = await executor.call(
    base('navigate', { url: 'https://example.com/go-evil' }),
    ctx(allowlist),
  )
  assert.equal(redirected.success, false)

  // 即使宿主未在 load 中阻断重定向，加载后校验也能兜底拦截
  mock.setRedirects({})
  mock.setOnClick((entry) => {
    entry.info.url = 'https://evil.com/clicked-away'
  })
  const clickEscape = await executor.call(
    base('click', { tabId: page.id, x: 10, y: 10 }),
    ctx(allowlist),
  )
  assert.equal(clickEscape.success, false)
  assert.match(JSON.stringify(clickEscape), /domain_not_allowed/)

  // 5. 脚本导航（evaluate 修改页面地址离开白名单）被拦截
  mock.setOnClick(null)
  const clean = await executor.call(
    base('navigate', { newTab: true, url: 'https://example.com/safe' }),
    ctx(allowlist),
  )
  assert.equal(clean.success, true)
  const safePage = mock.host.pages().at(-1)!
  mock.setOnEval((entry) => {
    entry.info.url = 'https://evil-example.com/script-nav'
  })
  const scriptEscape = await executor.call(
    base('evaluate', {
      tabId: safePage.id,
      expression: 'location.href = "https://evil-example.com/script-nav"',
    }),
    ctx(allowlist),
  )
  assert.equal(scriptEscape.success, false)
  assert.match(JSON.stringify(scriptEscape), /domain_not_allowed/)
  mock.setOnEval(null)

  // 6. 回合结束后，新回合不传 strictDomainAllowlist 时恢复默认行为（向后兼容）
  executor.turnEnded({ deviceId: 'dev-1', threadId: 'thread-1', turnId: 'turn-1' })
  const compat = await executor.call(
    base('navigate', { url: 'https://evil.com/ok-now' }, 'turn-2'),
    ctx(),
  )
  assert.equal(compat.success, true)
})

test('SiteBook 与 CdpDriver：回合/会话级严格域名白名单隔离与清理', async () => {
  const sites = createSiteBook(null)
  sites.setTrustAll(true)
  const key = sessionKey('dev-1', 's-1')
  sites.setStrictAllowlist?.(key, 't-1', ['example.com'])
  assert.equal(sites.verdict(key, 't-1', 'https://example.com'), 'allow')
  assert.equal(sites.verdict(key, 't-1', 'https://evil-example.com'), 'blocked')
  // 不同回合不受影响
  assert.equal(sites.verdict(key, 't-2', 'https://evil-example.com'), 'allow')
  // 回合结束后清理回合级白名单
  sites.turnEnded(key, 't-1')
  assert.equal(sites.verdict(key, 't-1', 'https://evil-example.com'), 'allow')

  // CdpDriver 拦截越权导航与重定向
  const mock = mockHost()
  const runtime = createCdpDriver({
    hostId: 'h1',
    host: mock.host,
    sites,
    strictDomainAllowlist: ['example.com'],
  })
  const op = {
    scope: { hostId: 'h1', deviceId: 'dev-1', sessionId: 's-1', turnId: 't-3', callId: 'c-1' },
    signal: new AbortController().signal,
  }
  const pageId = await runtime.driver.open(
    { hostId: 'h1', deviceId: 'dev-1', sessionId: 's-1' },
    { kind: 'agent', keep: false },
    op,
  )
  assert.deepEqual(await runtime.driver.navigate(pageId, 'https://example.com/ok', 5000, op), {
    ok: true,
  })
  await assert.rejects(
    runtime.driver.navigate(pageId, 'https://evil-example.com/bad', 5000, op),
    /not approved/i,
  )
  await runtime.dispose()
})
