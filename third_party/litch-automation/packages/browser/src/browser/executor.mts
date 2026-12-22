// litch_browser 命名空间的执行器：核心收到模型的 `item/tool/call`，经主进程交到这里。
// 这里管几件和具体工具无关的事：参数校验、挑标签（只许动这个会话里代理自己开的）、按来源审批（context.ask）、
// 把页面上攒下的提示和开着的对话框带进结果、回合结束时收拾。各个工具怎么做在 tools-*.mts。
// 不碰 Electron：页面由宿主（model.mts 的 BrowserHost）给，单元测试用假的宿主。
import { realpathSync, statSync } from 'node:fs'
import { BROWSER_NAMESPACE } from '../../../automation-contracts/src/litch/client-tools-browser.mjs'
import type {
  ClientToolContext,
  ClientToolDevice,
  ClientToolExecutor,
  ClientToolInvocation,
} from '../tool-port.mjs'
import {
  type ClientToolCallResponse,
  type ClientToolContentItem,
  clientToolFailure,
} from '../tool-port.mjs'
import { type Args, BadArgs, objectOf, str } from './args.mjs'
import { newRefBook, type RefBook } from './ax.mjs'
import { runBrowserActions } from './batch.mjs'
import { CdpRefused } from './cdp-allow.mjs'
import {
  domainNotAllowedDetail,
  isUrlAllowedByStrictDomainAllowlist,
  type StrictDomainAllowlist,
} from './domain-allowlist.mjs'
import { guardedPage } from './guarded-page.mjs'
import type { BrowserHost, BrowserPage, TabOwner } from './model.mjs'
import { type SiteBook, sessionKey } from './sites.mjs'
import { TOOLS } from './tools.mjs'
import { needsApproval, originOf } from './url.mjs'
import { userTabs } from './user-tabs.mjs'

interface FrameOrigins {
  frame: { url: string }
  childFrames?: FrameOrigins[]
}

/** 每个标签上执行器自己记的东西 */
export interface TabState {
  documentStamp?: string
  /** 快照里的编号 */
  book: RefBook
  /** 上一次快照的行，给 diff 用 */
  lastSnapshot: string[] | null
  /** 上一次截图里一个 CSS 像素合多少截图像素；还没截过是 1 */
  shotScale: number
  /** 上一次告诉模型的转发说明：同一句不再重复，换了（端口变了、ssh 报了问题）才再说 */
  forwardNote: string | null
}

/** 一次工具调用里各个工具能用的东西 */
export interface Call {
  invocation: ClientToolInvocation
  context: ClientToolContext
  args: Args
  owner: TabOwner
  host: BrowserHost
  /** 导航前改写网址的钩子（远端 localhost 转发用） */
  resolveUrl(url: string): Promise<string>
  /** 这个地址是远端 localhost 转发出来的话，给模型的一句说明；不是是 null */
  describeUrl(url: string): string | null
  /** 挑这次要动的标签：给了 tabId 用它（必须是这个会话里代理的），没给用当前的。都没有时抛错 */
  pick(): BrowserPage
  /** 同上，但没有标签时回 null */
  pickMaybe(): BrowserPage | null
  /** 当前标签换成它 */
  setCurrent(page: BrowserPage | null): void
  /** 这个会话现在的标签 */
  current(): BrowserPage | null
  state(page: BrowserPage): TabState
  /** 要访问这个地址行不行；不用问或者问了答应了回 null，不然回给模型的失败答复 */
  admit(url: string): Promise<ClientToolCallResponse | null>
  /** 页面现在的地址行不行（读、点之前查） */
  admitPage(page: BrowserPage): Promise<ClientToolCallResponse | null>
  /** 拼成功的答复：文字后面带上页面攒下的提示、开着的对话框 */
  done(page: BrowserPage | null, text: string, images?: string[]): ClientToolCallResponse
  /** 查一个本机文件（上传用） */
  statFile(path: string): { file: boolean; size: number } | null
  /** 外部 Chrome 通过有界分块传文件内容，不要求扩展读取 file://。 */
  uploadFiles?(
    page: BrowserPage,
    node: number,
    paths: string[],
    mode: 'input' | 'drop',
  ): Promise<void>
  uploadMaxBytes?: number
  /** 交给人登录；没装（测试的宿主）是 null */
  handover: BrowserHandover | null
  /** 内置用户标签的显式认领入口，不改变原会话归属。 */
  userTabs?: {
    token(page: BrowserPage): string
    take(token: string): BrowserPage
    owns(page: BrowserPage): boolean
    claim(page: BrowserPage): Promise<ClientToolCallResponse | null>
    release(page: BrowserPage): void
  }
}

export type Tool = (call: Call) => Promise<ClientToolCallResponse>

/**
 * request_sign_in 的结果。人自己登录的（方案 A）：done 交还了、cancel 拒绝或取消、closed 标签被关了、
 * failed 没能安全地重新载入（标签已关掉）、busy 这个标签已经在等人（这一次什么都没动）、aborted 不等了。
 * 另有：declined 同一回合里人已经拒绝过这个源（不出卡片）；origin_changed 代理给的源和页面的不一样（不出卡片）；
 * expired 定时任务的回合，卡片到点没人答；filled、fillFailed 是 Litch 代填的（方案 B）
 */
export type SignInOutcome =
  | 'done'
  | 'cancel'
  | 'closed'
  | 'aborted'
  | 'failed'
  | 'busy'
  | 'declined'
  | 'origin_changed'
  | 'expired'

/** 代理请人登录时给的东西 */
export interface SignInAsk {
  /** 给人看的站名、原因（代理说的） */
  site: string
  reason: string
  /** 代理认为要登录的源；给了就要和页面的真实源一样 */
  origin: string | null
  /** 冻结之前给代理指的编号加的一次性标记的口令（tools-signin.mts）；没有是 null */
  hintToken: string | null
  /** 代理给了登录按钮的编号 */
  submitHint: boolean
  /** 这一回合是哪个定时任务跑的 */
  task: { id: string; name: string } | null
  turnId: string
  /** 在对话里挂一张同样的卡片（不等答复）；不给就只在浏览器面板上 */
  show?: ClientToolContext['show']
}

/**
 * 把代理的标签交给人登录（passwords/handover.mts 是真的那一份）。交出去的这段时间里，代理对这个标签的
 * 一切工具调用都被拒绝
 */
export interface BrowserHandover {
  /** 这个标签现在在不在人手里 */
  active(tabId: string): boolean
  /** tabs list、show 里要藏起来的标签：在人手里的，和交接期间网页开出来的弹窗 */
  hides(tabId: string): boolean
  /** 代理在这个标签当前的文档里执行过脚本（evaluate）：交给人之前要重新载入 */
  markScripted(tabId: string): void
  /** 出卡片，等人选：代填、自己登录（交还前清空各框架里密码框的值）、拒绝。signal 中止时回 aborted */
  request(page: BrowserPage, ask: SignInAsk, signal: AbortSignal): Promise<SignInOutcome>
  /** 核心转来的手机答复（验过签名才认） */
  phoneAnswer?(answer: unknown): void
  /** 回合结束：同一回合里被拒的记录不要了 */
  turnEnded?(session: string, turnId: string): void
}

/** 交给人登录的标签上，代理的调用一律回这一句 */
export const SIGNING_IN =
  'The user is signing in on this tab. Wait for `request_sign_in` to return before using it again.'

export interface BrowserExecutorOptions {
  host: BrowserHost
  sites: SiteBook
  /** 可选的按回合/会话严格域名白名单；激活时严格禁止重定向/跳转/新开页离开白名单域名 */
  strictDomainAllowlist?:
    | StrictDomainAllowlist
    | ((scope: {
        deviceId: string
        threadId: string
        turnId: string
      }) => StrictDomainAllowlist | undefined)
  /**
   * 导航之前改写网址：ssh 设备上的 localhost 经端口转发打开（browser/forwarding.mts）。不给就原样
   */
  resolveUrl?: (url: string, device: ClientToolDevice) => Promise<string> | string
  /** 转发出来的地址给模型的说明（每次答复里，页面在这种地址上时带一句）。不给就没有 */
  describeUrl?: (url: string, device: ClientToolDevice) => string | null
  statFile?: (path: string) => { file: boolean; size: number } | null
  handover?: BrowserHandover
}

/** 标签在人手里 */
class SigningIn extends Error {}

/** 严格域名白名单或站点访问被拒绝，保留结构化响应供上层直接返回 */
class AccessRefused extends Error {
  readonly response: ClientToolCallResponse
  constructor(response: ClientToolCallResponse) {
    super(
      response.contentItems
        .filter((item) => item.type === 'inputText')
        .map((item) => item.text)
        .join('\n'),
    )
    this.response = response
  }
}

const defaultStat = (path: string) => {
  try {
    const stat = statSync(path)
    return { file: stat.isFile(), size: stat.size }
  } catch {
    return null
  }
}

export interface BrowserExecutor extends ClientToolExecutor {
  turnEnded(turn: { deviceId: string; threadId: string; turnId: string }): void
  /** 给测试和自检看：某个会话现在的标签 */
  currentTab(deviceId: string, threadId: string): string | null
}

export function createBrowserExecutor(options: BrowserExecutorOptions): BrowserExecutor {
  const { host, sites } = options
  const statFile = (path: string) => {
    try {
      if (
        host.downloads &&
        (host.downloads.blocksPath(path) || host.downloads.blocksPath(realpathSync(path)))
      )
        return null
    } catch {
      return null
    }
    return (options.statFile ?? defaultStat)(path)
  }
  const tabStates = new Map<string, TabState>()
  /** 会话 → 当前标签 */
  const currents = new Map<string, string>()
  /** 会话 → 正在进行的回合（导航闸门要按回合查“这一次”的允许） */
  const turns = new Map<string, string>()
  /** 回合级严格域名白名单缓存（随 context.strictDomainAllowlist 写入，回合结束清理） */
  const turnAllowlists = new Map<string, StrictDomainAllowlist>()
  const ended = new Set<string>()
  const busy = new Map<string, symbol>()
  const users = userTabs(host, (id) => {
    tabStates.delete(id)
    for (const [session, current] of currents) if (current === id) currents.delete(session)
  })

  const ownerKey = (owner: TabOwner) => sessionKey(owner.deviceId, owner.threadId)
  const stateOf = (page: BrowserPage): TabState => {
    let state = tabStates.get(page.id)
    if (!state)
      tabStates.set(
        page.id,
        (state = { book: newRefBook(), lastSnapshot: null, shotScale: 1, forwardNote: null }),
      )
    return state
  }

  const activeAllowlists = (
    owner: TabOwner,
    turnId: string,
    contextAllowlist?: StrictDomainAllowlist,
  ): StrictDomainAllowlist[] => {
    const session = ownerKey(owner)
    const lists: StrictDomainAllowlist[] = []
    const configured =
      typeof options.strictDomainAllowlist === 'function'
        ? options.strictDomainAllowlist({
            deviceId: owner.deviceId,
            threadId: owner.threadId,
            turnId,
          })
        : options.strictDomainAllowlist
    if (configured !== undefined) lists.push(configured)
    for (const fromBook of sites.strictAllowlists?.(session, turnId) ?? []) lists.push(fromBook)
    const fromTurn = turnAllowlists.get(JSON.stringify([session, turnId]))
    if (fromTurn !== undefined) lists.push(fromTurn)
    if (contextAllowlist !== undefined) lists.push(contextAllowlist)
    return lists
  }

  const strictRefusal = (
    url: string,
    owner: TabOwner,
    turnId: string,
    contextAllowlist?: StrictDomainAllowlist,
  ): ClientToolCallResponse | null => {
    const lists = activeAllowlists(owner, turnId, contextAllowlist)
    for (const allowlist of lists) {
      if (!isUrlAllowedByStrictDomainAllowlist(url, allowlist)) {
        const detail = domainNotAllowedDetail(url, allowlist)
        return clientToolFailure('blocked', detail.message, { ...detail })
      }
    }
    return null
  }

  // 代理在用的标签上，网页自己跳去没审批过或不在严格域名白名单内的来源一律拦下
  host.setNavigationGate((page, url) => {
    const owner = users.controller(page) ?? page.info().owner
    const session = ownerKey(owner)
    const turnId = turns.get(session) ?? ''
    const lists = activeAllowlists(owner, turnId)
    for (const allowlist of lists) {
      if (!isUrlAllowedByStrictDomainAllowlist(url, allowlist)) return false
    }
    if (!needsApproval(url)) return true
    const origin = originOf(url)
    if (!origin) return false
    return sites.verdict(session, turnId, origin) === 'allow'
  })

  const declined = (origin: string) =>
    clientToolFailure(
      'declined',
      `The user declined access to ${origin}. Do not try to reach this site another way (other tabs, redirects, links, evaluate or other tools). Tell the user and ask how to proceed.`,
    )
  const blocked = (origin: string) =>
    clientToolFailure(
      'declined',
      `${origin} is on the user's blocklist in Litch's browser settings, so it cannot be opened. Do not try to reach this site another way (other tabs, redirects, links, evaluate or other tools). Tell the user and ask how to proceed.`,
    )

  async function call(
    invocation: ClientToolInvocation,
    context: ClientToolContext,
  ): Promise<ClientToolCallResponse> {
    if (invocation.namespace !== BROWSER_NAMESPACE) {
      return clientToolFailure('invalid', `unknown namespace ${String(invocation.namespace)}`)
    }
    if (invocation.tool === 'run_actions')
      return runBrowserActions(invocation, context, call, false)
    const tool = TOOLS[invocation.tool]
    if (!tool) {
      return clientToolFailure(
        'invalid',
        `unknown tool ${invocation.tool}; available: ${Object.keys(TOOLS).join(', ')}`,
      )
    }
    const owner: TabOwner = { deviceId: invocation.device.id, threadId: invocation.threadId }
    const session = ownerKey(owner)
    const turnKey = JSON.stringify([session, invocation.turnId])
    if (ended.has(turnKey)) return clientToolFailure('failed', 'This turn has ended.')
    turns.set(session, invocation.turnId)
    if (context.strictDomainAllowlist !== undefined) {
      turnAllowlists.set(turnKey, [...context.strictDomainAllowlist])
    }
    const used = new Set<BrowserPage>()
    const guarded = new Map<string, ReturnType<typeof guardedPage>>()
    const lock = Symbol()
    const hold = (page: BrowserPage) => {
      if (page.info().kind !== 'user') return
      if (busy.has(page.id) && busy.get(page.id) !== lock)
        throw new BadArgs(
          'This tab has another browser action in progress. Wait for it to finish before continuing.',
        )
      busy.set(page.id, lock)
    }
    const owns = (page: BrowserPage) =>
      page.info().kind === 'user'
        ? users.owns(page, owner, invocation.turnId)
        : ownerKey(page.info().owner) === session

    const ensureAgent = (page: BrowserPage): BrowserPage => {
      const info = page.info()
      if (info.kind === 'agent' && ownerKey(info.owner) !== session)
        throw new BadArgs(`no tab ${page.id} in this conversation`)
      if (info.kind === 'user') users.check(page, owner, invocation.turnId)
      if (options.handover?.active(page.id)) throw new SigningIn()
      hold(page)
      if (!used.has(page)) {
        used.add(page)
        page.setAgentActive(true, info.kind === 'user' ? owner : undefined)
      }
      let wrapped = guarded.get(page.id)
      if (!wrapped) {
        const input = ['click', 'type', 'press', 'scroll', 'upload'].includes(invocation.tool)
        const observation =
          !input ||
          !(
            invocation.browserBatch ||
            callArgs.ref !== undefined ||
            callArgs.x !== undefined ||
            callArgs.y !== undefined
          )
        wrapped = guardedPage(
          page,
          async () => {
            if (context.signal.aborted || ended.has(turnKey))
              throw new Error('The call was cancelled.')
            if (host.page(page.id) !== page || !owns(page))
              throw new BadArgs('The tab was released or closed.')
            if (options.handover?.active(page.id)) throw new SigningIn()
            const refusal = await admitPage(page)
            if (refusal) throw new AccessRefused(refusal)
          },
          stateOf(page).documentStamp,
          () => {
            const state = stateOf(page)
            state.book = newRefBook()
            state.lastSnapshot = null
          },
          observation,
        )
        guarded.set(page.id, wrapped)
      }
      return wrapped.page
    }

    const currentPage = (): BrowserPage | null => {
      const id = currents.get(session)
      const page = id ? host.page(id) : undefined
      if (page && owns(page)) return page
      // 当前的那个没了：退到这个会话最近开的代理标签
      const mine = host
        .pages()
        .filter((one) => ownerKey(one.info().owner) === session && one.info().kind === 'agent')
      const last = mine.at(-1) ?? null
      if (last) currents.set(session, last.id)
      else currents.delete(session)
      return last
    }

    const pickMaybe = (): BrowserPage | null => {
      const tabId = str(callArgs, 'tabId')
      if (tabId !== undefined) {
        const page = host.page(tabId)
        if (!page) throw new BadArgs(`no tab ${tabId}; call \`tabs\` with action "list"`)
        return ensureAgent(page)
      }
      const page = currentPage()
      return page ? ensureAgent(page) : null
    }

    const admit = async (url: string): Promise<ClientToolCallResponse | null> => {
      const strict = strictRefusal(url, owner, invocation.turnId, context.strictDomainAllowlist)
      if (strict) return strict
      if (!needsApproval(url)) return null
      const origin = originOf(url)
      if (!origin) {
        return clientToolFailure(
          'invalid',
          `only http, https and about:blank can be opened: ${url}`,
        )
      }
      const verdict = sites.verdict(session, invocation.turnId, origin)
      if (verdict === 'allow') return null
      if (verdict === 'decline') return declined(origin)
      if (verdict === 'blocked') return blocked(origin)
      const answer = await context.ask({ kind: 'site', origin, url })
      switch (answer) {
        case 'once':
          sites.allowOnce(session, invocation.turnId, origin)
          return null
        case 'session':
          sites.allowSession(session, origin)
          return null
        case 'always':
          sites.allowAlways(origin)
          return null
        case 'decline':
          sites.decline(session, invocation.turnId, origin)
          return declined(origin)
        default:
          return clientToolFailure(
            'failed',
            `the approval for ${origin} was cancelled before the user answered`,
          )
      }
    }

    const admitPage = async (page: BrowserPage): Promise<ClientToolCallResponse | null> => {
      page = host.page(page.id) ?? page
      const refusal = await admit(page.info().url)
      if (refusal || page.info().kind !== 'user') return refusal
      users.check(page, owner, invocation.turnId)
      // 用户页在认领前已经载入的框架没有经过代理导航闸，必须在观察前逐一核对。
      // 只取框架身份和来源，不读取正文；检查期间接管、换页则拒绝这次观察。
      const tree = await page.cdp<{ frameTree: FrameOrigins }>('Page.getFrameTree')
      const origins = new Set<string>()
      const visit = (frame: FrameOrigins): void => {
        if (originOf(frame.frame.url)) origins.add(frame.frame.url)
        for (const child of frame.childFrames ?? []) visit(child)
      }
      visit(tree.frameTree)
      for (const url of origins) {
        const denied = await admit(url)
        if (denied) return denied
      }
      if (
        context.signal.aborted ||
        ended.has(turnKey) ||
        !users.owns(page, owner, invocation.turnId)
      )
        throw new BadArgs('The user tab was released or the user took over.')
      const current = await page.cdp('Page.getFrameTree')
      users.check(page, owner, invocation.turnId)
      if (JSON.stringify(current) !== JSON.stringify(tree))
        throw new BadArgs('The document changed during site approval. Claim the tab again.')
      return null
    }

    let callArgs: Args = {}
    const kit: Call = {
      invocation,
      context,
      args: callArgs,
      owner,
      host,
      resolveUrl: async (url) =>
        options.resolveUrl ? options.resolveUrl(url, invocation.device) : url,
      describeUrl: (url) => options.describeUrl?.(url, invocation.device) ?? null,
      pick() {
        const page = pickMaybe()
        if (!page) {
          throw new BadArgs(
            'this conversation has no browser tab yet; call `navigate` with a url first',
          )
        }
        return page
      },
      pickMaybe,
      setCurrent(page) {
        if (page) {
          ensureAgent(page)
          currents.set(session, page.id)
        } else currents.delete(session)
      },
      current: currentPage,
      state: stateOf,
      admit,
      admitPage,
      done(page, text, images = []) {
        const lines = [text]
        if (
          page &&
          !strictRefusal(
            page.info().url,
            owner,
            invocation.turnId,
            context.strictDomainAllowlist,
          ) &&
          (!needsApproval(page.info().url) ||
            sites.verdict(session, invocation.turnId, originOf(page.info().url) ?? '') === 'allow')
        ) {
          // 单独成段，免得接在快照最后一行后面像是网页上的字
          const forwarded = kit.describeUrl(page.info().url)
          const state = stateOf(page)
          if (forwarded && forwarded !== state.forwardNote) lines.push('', forwarded)
          state.forwardNote = forwarded
          const notices = page.takeNotices()
          if (notices.length > 0) lines.push('', 'Notices:', ...notices.map((one) => `- ${one}`))
          const dialog = page.dialog()
          if (dialog) {
            lines.push(
              '',
              `A ${dialog.type} dialog is open and blocks the page: ${JSON.stringify(dialog.message)}. Answer it with \`dialog\`.`,
            )
          }
        }
        const contentItems: ClientToolContentItem[] = [
          { type: 'inputText', text: lines.join('\n') },
        ]
        for (const imageUrl of images) contentItems.push({ type: 'inputImage', imageUrl })
        return { success: true, contentItems }
      },
      statFile,
      handover: options.handover ?? null,
      userTabs: {
        token: (page) => users.token(page, owner, invocation.turnId),
        take: (token) => users.take(token, owner, invocation.turnId),
        owns: (page) => users.owns(page, owner, invocation.turnId),
        async claim(page) {
          if (page.info().kind !== 'user') {
            ensureAgent(page)
            return admit(page.info().url)
          }
          if (options.handover?.hides(page.id)) throw new SigningIn()
          hold(page)
          users.acquire(page, owner, invocation.turnId)
          try {
            const refusal = await admitPage(page)
            if (context.signal.aborted || ended.has(turnKey))
              throw new Error('The call was cancelled.')
            users.check(page, owner, invocation.turnId)
            if (refusal) users.release(page.id, owner, invocation.turnId)
            return refusal
          } catch (error) {
            users.release(page.id, owner, invocation.turnId)
            throw error
          }
        },
        release(page) {
          if (page.info().kind !== 'user')
            throw new BadArgs(
              'release only returns user tabs. Keep an agent tab or close it with tabs.',
            )
          users.release(page.id, owner, invocation.turnId)
        },
      },
    }

    let onCancel: (() => void) | undefined
    const knownDownloads = new Map(
      host.downloads?.list(owner, true).map((item) => [item.id, item.status]),
    )
    try {
      callArgs = objectOf(invocation.arguments)
      kit.args = callArgs
      if (context.signal.aborted) return clientToolFailure('failed', 'the call was cancelled')
      // 回合被打断、连接断了：当场回失败，不等手上那一步（加载、等元素）自己做完
      const cancelled = new Promise<ClientToolCallResponse>((resolve) => {
        onCancel = () => resolve(clientToolFailure('failed', 'the call was cancelled'))
        context.signal.addEventListener('abort', onCancel, { once: true })
      })
      const work = tool(kit)
      // 上传持有私有磁盘暂存与页面分块；取消响应前必须完成它自己的 finally 清理。
      const result = await (invocation.tool === 'upload' && context.prepareUpload
        ? work
        : Promise.race([work, cancelled]))
      if (host.downloads && !context.signal.aborted && ![...used].some((page) => page.dialog())) {
        // 下载响应可能晚于点击返回；延迟更长的仍留在面板，下一次 downloads 可领取审批。
        if (['click', 'navigate', 'press', 'type', 'evaluate'].includes(invocation.tool))
          await new Promise((resolve) => setTimeout(resolve, 150))
        const visible = (tabId: string) => !options.handover?.hides(tabId)
        await host.downloads.askPending(owner, context, visible)
        const downloads = host.downloads.list(owner, true).filter((item) => visible(item.tabId))
        // 附件响应不会生成页面，Chromium 用 ERR_ABORTED 结束导航；它不代表下载失败。
        if (
          ['navigate', 'tabs'].includes(invocation.tool) &&
          downloads.some(
            (item) =>
              !knownDownloads.has(item.id) && [...used].some((page) => page.id === item.tabId),
          ) &&
          (result.success ||
            result.contentItems.some(
              (item) => item.type === 'inputText' && item.text.includes('ERR_ABORTED'),
            ))
        ) {
          result.success = true
          result.contentItems = [
            {
              type: 'inputText',
              text: 'The URL returned a download instead of a document. Its status follows; do not navigate to the one-time URL again.',
            },
          ]
        }
        if (downloads.length)
          result.contentItems.push({
            type: 'inputText',
            text: `Downloads on the controlling desktop (not the remote device): ${JSON.stringify(downloads)}`,
          })
        if (
          downloads.some(
            (item) =>
              ['declined', 'failed'].includes(item.status) &&
              (!knownDownloads.has(item.id) || knownDownloads.get(item.id) === 'pending'),
          )
        ) {
          // 批量动作遇到下载拒绝或失败必须停下，不能继续下一次点击。
          result.success = false
          result.contentItems.push({
            type: 'inputText',
            text: 'The download was declined or failed. Stop here; do not retry the link or bypass the refusal.',
          })
        }
      }
      if (result.success && ['snapshot', 'screenshot'].includes(invocation.tool))
        for (const [id, wrapped] of guarded) {
          const page = host.page(id)
          const stamp = wrapped.stamp()
          if (page && stamp !== undefined) stateOf(page).documentStamp = stamp
        }
      return result
    } catch (error) {
      if (error instanceof AccessRefused) return error.response
      if (error instanceof SigningIn) return clientToolFailure('failed', SIGNING_IN)
      if (error instanceof BadArgs)
        return clientToolFailure((error as { code?: string }).code ?? 'invalid', error.message)
      if (error instanceof CdpRefused) return clientToolFailure('failed', error.message)
      if (context.signal.aborted) return clientToolFailure('failed', 'the call was cancelled')
      return clientToolFailure('failed', error instanceof Error ? error.message : String(error))
    } finally {
      if (onCancel) context.signal.removeEventListener('abort', onCancel)
      if (context.signal.aborted) users.end(owner, invocation.turnId)
      for (const [id, held] of busy) if (held === lock) busy.delete(id)
    }
  }

  function turnEnded(turn: { deviceId: string; threadId: string; turnId: string }): void {
    const session = sessionKey(turn.deviceId, turn.threadId)
    ended.add(JSON.stringify([session, turn.turnId]))
    users.end({ deviceId: turn.deviceId, threadId: turn.threadId }, turn.turnId)
    if (ended.size > 512) ended.delete(ended.values().next().value ?? '')
    for (const page of host.pages()) {
      const info = page.info()
      if (ownerKey(info.owner) !== session || (info.kind === 'user' && users.controller(page)))
        continue
      if (info.kind === 'agent' && !info.keep) {
        host.close(page.id)
        tabStates.delete(page.id)
      } else host.release(page.id)
    }
    sites.turnEnded(session, turn.turnId)
    turnAllowlists.delete(JSON.stringify([session, turn.turnId]))
    options.handover?.turnEnded?.(session, turn.turnId)
    if (turns.get(session) === turn.turnId) turns.delete(session)
    const current = currents.get(session)
    if (current && !host.page(current)) currents.delete(session)
  }

  return {
    namespace: BROWSER_NAMESPACE,
    call,
    turnEnded,
    phoneAnswer: (answer) => options.handover?.phoneAnswer?.(answer),
    currentTab: (deviceId, threadId) => currents.get(sessionKey(deviceId, threadId)) ?? null,
  }
}
