// 模拟核心的 issue 第二版示例（桌面预览、手机预览、验收共用一份）。时间是秒，协议形状。
// 本机经理 m1 的看板对象（D-15/16/17、R-1、P-1、I-n、工作线 manager-k1..k4，第二版另加 k8、k9）归属到这里的 X-n，
// 覆盖 71 号第八节线框的全部状态：四态与各种原因、需要你（含只有相关的）、现状过时显示“最近”、
// 待整理的快速记录、外部来源与待在原帖回复、issue 之间的相关、已结束三种结果、不属于任何 issue
// （迁移遗留的条目、待办、线，不挂 issue 的线带出的建议和请求），以及 60 个以上 issue 的分页与搜索。
import type { ExternalMandate, ExternalRef } from '../../../protocol/src/external-sources.mjs'
import type { ManagerQuestion } from '../../../protocol/src/manager.mjs'
import type {
  ManagerChatMark,
  ManagerChatOriginal,
} from '../../../protocol/src/manager-issue-chat.mjs'
import {
  MANAGER_ISSUE_ORIGINS,
  type ManagerChatMessageRef,
  type ManagerFeishuThreadBinding,
  type ManagerIssueEvent,
  type ManagerIssueEventActor,
  type ManagerIssueEventBodies,
  type ManagerIssueEventKind,
  type ManagerIssueLine,
  type ManagerIssueNumber,
  type ManagerIssueOrigin,
  type ManagerIssueOutcome,
  type ManagerIssueSource,
  type ManagerIssueWait,
  type ManagerTodo,
} from '../../../protocol/src/manager-issue-v2.mjs'
import { managerIssueV2Samples } from '../../../protocol/src/manager-issue-v2-samples.mjs'
import type { ManagerIssueComment } from '../../../protocol/src/manager-issues.mjs'
import type { ManagerObjectHead } from '../../../protocol/src/manager-paging.mjs'
import type { SessionView } from '../model.mjs'
import type { SampleLang } from './sample-text.mjs'

/** 设备观察到、模拟里直接写定的事实（状态推导按 71 号 4.6 的次序取） */
export interface IssueV2SeedFacts {
  lineFailed?: boolean
  managerDown?: boolean
  lineRunning?: boolean
  manager?: boolean
  externalCi?: boolean
}
export type IssueV2SeedEvent = {
  [K in ManagerIssueEventKind]: {
    kind: K
    at: number
    actor: ManagerIssueEventActor
    body: ManagerIssueEventBodies[K]
    objectId?: string
  }
}[ManagerIssueEventKind]
export interface IssueV2SeedIssue {
  id: ManagerIssueNumber
  title: string
  body: string
  author: 'user' | 'manager'
  origin: ManagerIssueOrigin
  userInvolved?: boolean
  createdAt: number
  summary?: { text: string; at: number }
  capture?: { raw: string; from: 'quick' | 'composer'; at: number; triaged: boolean }
  outcome?: ManagerIssueOutcome
  mergedInto?: ManagerIssueNumber
  ended?: { at: number; by: 'user' | 'manager'; reason: string | null }
  wait?: ManagerIssueWait
  facts: IssueV2SeedFacts
  lines: ManagerIssueLine[]
  sources: ManagerIssueSource[]
  replyOwed: boolean
  todos: ManagerTodo[]
  /** issue 之间的相关（双向，写一边即可） */
  related: ManagerIssueNumber[]
  /** 绑定的 GitHub 线程与接单授权（详情“外部”一节） */
  externalRefs?: ExternalRef[]
  intakeMandates?: ExternalMandate[]
  /** 绑定的飞书线程 */
  feishuThreads?: ManagerFeishuThreadBinding[]
  /** 完整评论列表（协议时间：秒）；不给时由假设备按 comment 事件兜底 */
  comments?: ManagerIssueComment[]
  events: IssueV2SeedEvent[]
}
export interface IssueV2Seed {
  issues: IssueV2SeedIssue[]
  /** 看板对象的归属：null 是迁移遗留（未归类），noIssueLine 是不挂 issue 的线带出的 */
  members: Record<
    string,
    { issue: ManagerIssueNumber | null; related?: ManagerIssueNumber[]; noIssueLine?: true }
  >
  /** 不在看板对象里、只出现在“不属于任何 issue”组的：不挂 issue 的线带出的建议卡 */
  looseObjects: ManagerObjectHead[]
  looseTodos: ManagerTodo[]
  looseLines: { line: ManagerIssueLine; origin: 'migrated' | 'noIssueLine' }[]
  lineRequests: { threadId: string; title: string; request: 'approval' | 'input' | 'question' }[]
  chat?: ReturnType<typeof sampleIssueChat>
}

/** 场景名：完整示例给 m1；其余经理是空列表（只有快速记录）。 */
export const ISSUE_V2_SAMPLE_MANAGER = 'm1'
export const ISSUE_CHAT_SAMPLE = {
  name: 'issue-chat',
  deviceId: 'local',
  managerId: ISSUE_V2_SAMPLE_MANAGER,
  threadId: 'm1',
  issue: 'X-12',
  foldedDiscussion: 'D-40',
  resolvedDiscussion: 'D-41',
  marksIssue: 'X-17',
  external: ['X-31', 'X-29', 'X-27'],
} as const

export function sampleIssueChat(now: number, lang: SampleLang) {
  const t = (zh: string, en: string) => (lang === 'zh-CN' ? zh : en)
  const contract = managerIssueV2Samples.chat
  const reference = contract.timeline.entries.find((event) => event.kind === 'user_words')!.body
    .messages[0]!
  const ref = <Id extends ManagerChatMessageRef['id']>(
    id: Id,
    minutes: number,
    extra: Partial<Pick<ManagerChatMessageRef, 'threadId' | 'ordinal'>> = {},
  ): ManagerChatMessageRef & { id: Id } => ({
    ...reference,
    at: now - minutes * 60,
    threadId: ISSUE_CHAT_SAMPLE.threadId,
    turnId: `issue-chat-${id}`,
    clientMessageId: `issue-chat-message-${id}`,
    ...extra,
    id,
  })
  const notification = ref('U-30', 121)
  const redirect = ref('U-31', 120)
  const { clientMessageId: _without, ...fallback } = ref('U-32', 44)
  const redirectDetail: ManagerChatMessageRef & { id: 'U-32' } = fallback
  const older = ref('U-33', 125, { threadId: 'm1-before-reset' })
  const texts = {
    'U-30': t('手机通知声音太吵，夜里会响', 'Phone notifications are too loud at night.'),
    'U-31': t(
      '顺便看下登录跳转那个，原页面比较好',
      'Also check the login redirect. The original page is better.',
    ),
    'U-32': t('那就原页面', 'Then return to the original page.'),
    'U-33': t('首页太远了。', 'The home page is too far away.'),
  }
  const redirectTitle = t('登录后跳回首页', 'Login redirects to the home page')
  const d40Title = t('回跳到原页面吗？', 'Return to the original page?')
  const d41Title = t('是否保留旧链接？', 'Keep the old link?')
  const mark = (
    { id, turnId, ordinal, clientMessageId }: ManagerChatMessageRef,
    targets: ManagerChatMark['targets'],
  ): ManagerChatMark => ({
    id,
    turnId,
    ordinal,
    targets,
    ...(clientMessageId ? { clientMessageId } : {}),
  })
  const marks = [
    mark(notification, [{ id: 'X-17', title: texts['U-30'] }]),
    mark(redirect, [
      { id: 'X-12', title: redirectTitle },
      { id: 'D-40', title: d40Title },
    ]),
    mark(redirectDetail, [{ id: 'D-40', title: d40Title }]),
  ]
  const history: Pick<SessionView, 'turns' | 'items'> = { turns: [], items: {} }
  const originals = new Map<
    ManagerChatMessageRef['id'],
    ManagerChatOriginal & { threadId: string }
  >()
  for (const { id, at, threadId, turnId, clientMessageId } of [
    notification,
    redirect,
    redirectDetail,
    older,
  ]) {
    originals.set(id, { threadId, text: texts[id], attachments: 0 })
    if (threadId !== ISSUE_CHAT_SAMPLE.threadId) continue
    const itemId = `${turnId}-user`
    history.turns.push({
      id: turnId,
      itemIds: [itemId],
      startedAt: at * 1000,
      status: 'completed',
      durationMs: 0,
      error: null,
    })
    history.items[itemId] = {
      id: itemId,
      kind: 'userMessage',
      text: texts[id],
      attachments: [],
      ...(clientMessageId ? { clientId: clientMessageId } : {}),
    }
  }
  const question = (id: string, minutes: number, text: string): ManagerQuestion => ({
    id,
    question: text,
    answer: null,
    mode: 'manager',
    status: 'completed',
    refreshed: false,
    at: now - minutes * 60,
  })
  const distilled: ManagerQuestion = {
    ...contract.discussion,
    at: redirectDetail.at,
    question: texts['U-32'],
    messages: [redirect, redirectDetail],
  }
  const comment = (id: string, minutes: number, body: string): ManagerIssueComment => ({
    id,
    body,
    revision: 1,
    replyTo: null,
    author: { kind: 'manager' },
    createdAt: now - minutes * 60,
    updatedAt: now - minutes * 60,
  })
  return {
    refs: { notification, redirect, older },
    titles: { d40: d40Title, d41: d41Title },
    history,
    marks,
    originals,
    questions: {
      'D-40': [
        question('q-chat-earlier', 69, t('手机也会这样吗？', 'Does this happen on mobile too?')),
        {
          ...question(
            'q-chat-redirect',
            50,
            t('原页面是指登录前那一页吗？', 'Does original page mean the page before login?'),
          ),
          answer: t(
            '是，回跳参数里带着原路径。',
            'Yes. The redirect parameter carries the original path.',
          ),
          answeredAt: now - 45 * 60,
        },
        distilled,
      ],
      'D-41': [],
    },
    comments: {
      'D-40': [
        comment(
          'c-chat-earlier',
          68,
          t('先核对登录回跳参数。', 'Check the login redirect parameter first.'),
        ),
      ],
      'D-41': [
        comment('c-chat-retain', 42, t('旧链接仍有使用记录。', 'The old link is still in use.')),
      ],
    },
  }
}
/** 经理对话里提到 issue 的一段（编号可点） */
export function sampleIssueV2Chat(lang: SampleLang): string {
  return lang === 'zh-CN'
    ? 'issue 进展：X-12 等你选回跳策略，X-14 两条线在跑，X-20 的线测试超时卡住了。'
    : 'Issue status: X-12 needs your redirect choice, X-14 has two lines running, and the X-20 line is stuck on a test timeout.'
}
/** 示例 GitHub 仓库 org/repo 的数字 ID */
const REPO_ID = '20394867'

export function sampleIssueV2(now: number, lang: SampleLang, issueChat = false): IssueV2Seed {
  const t = (zh: string, en: string) => (lang === 'zh-CN' ? zh : en)
  const ago = (minutes: number) => now - minutes * 60
  const user: ManagerIssueEventActor = { kind: 'user' }
  const manager: ManagerIssueEventActor = { kind: 'manager' }
  const lineActor = (threadId: string, title: string): ManagerIssueEventActor => ({
    kind: 'line',
    threadId,
    title,
  })
  const ev = <K extends ManagerIssueEventKind>(
    kind: K,
    minutes: number,
    actor: ManagerIssueEventActor,
    body: ManagerIssueEventBodies[K],
    objectId?: string,
  ) =>
    ({ kind, at: ago(minutes), actor, body, ...(objectId ? { objectId } : {}) }) as IssueV2SeedEvent
  const line = (
    threadId: string,
    title: string,
    extra: Partial<ManagerIssueLine> = {},
  ): ManagerIssueLine => ({
    threadId,
    title,
    status: 'idle',
    running: false,
    failed: false,
    branch: null,
    ahead: null,
    merged: null,
    reportPreview: null,
    unverifiedCount: 0,
    ...extra,
  })
  const todo = (
    id: number,
    issue: ManagerIssueNumber | null,
    title: string,
    state: ManagerTodo['state'],
    minutes: number,
    owner: ManagerTodo['owner'] = { kind: 'manager' },
  ): ManagerTodo => ({
    id: `I-${id}`,
    issue,
    title,
    state,
    owner,
    links: [],
    ...(state === 'dropped' ? { closedReason: t('不再需要', 'No longer needed') } : {}),
    revision: 1,
    createdAt: ago(minutes),
    updatedAt: ago(minutes),
    ...(state === 'open' ? {} : { closedAt: ago(minutes - 1) }),
  })
  const defaultOrigin = (extra: Partial<IssueV2SeedIssue>): ManagerIssueOrigin => {
    if (extra.origin) return extra.origin
    if (extra.capture || extra.author === 'user') return 'user'
    if (extra.sources?.includes('feishu')) return 'feishu'
    if (extra.sources?.includes('github')) return 'github'
    return 'manager'
  }
  const base = (
    id: ManagerIssueNumber,
    title: string,
    minutes: number,
    extra: Partial<IssueV2SeedIssue> = {},
  ): IssueV2SeedIssue => {
    const origin = defaultOrigin(extra)
    return {
      id,
      title,
      body: '',
      author: 'manager',
      origin,
      createdAt: ago(minutes),
      facts: {},
      lines: [],
      sources: [],
      replyOwed: false,
      todos: [],
      related: [],
      events: [ev('created', minutes, manager, { title, via: 'manager', origin })],
      ...extra,
    }
  }
  const githubRef = (
    issueId: ManagerIssueNumber,
    number: string,
    kind: ExternalRef['kind'],
    origin: ExternalRef['origin'],
    minutes: number,
  ): ExternalRef => ({
    provider: 'github',
    repoId: REPO_ID,
    number,
    kind,
    url: `https://github.com/org/repo/${kind === 'issue' ? 'issues' : 'pull'}/${number}`,
    managerId: ISSUE_V2_SAMPLE_MANAGER,
    issueId,
    origin,
    createdAt: ago(minutes),
  })
  const k1 = t('复现登录跳转', 'Reproduce login redirect')
  const k3 = t('桌面端重试', 'Desktop retry')
  const k2 = t('搜索高亮', 'Search highlight')
  const x12CommentBody = t(
    [
      '优先保证桌面端，同时请核对以下回跳边界，避免长评论在手机端被截断或丢失格式：',
      '',
      '- 从深链打开详情页后登录，完成后应回到原页面而不是首页',
      '- 外部跳入时校验来源域名，不放行非本应用路径，详见 [登录回跳规范](https://example.invalid/redirect-spec) 与 https://example.invalid/checklist',
      '- 处理完后同步检查 #D-15 的决策选项',
      '',
      '```ts',
      'export function resolveReturnPath(raw: string | null): string {',
      '  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/"',
      '}',
      '```',
      '',
      '| 端 | 当前行为 | 预期行为 |',
      '| --- | --- | --- |',
      '| 桌面端 | 回首页 | 回到原页面 |',
      '| 手机端 | 回首页 | 回到原页面<br>**保留参数** |',
      '',
      '<details><summary>复现细节</summary><p>使用 <code>returnTo=/issues/X-12</code> 进入登录页，提交后观察跳转记录；末尾验证字样：长评论完整可见。</p></details>',
    ].join('\n'),
    [
      'Desktop first, please. Check these redirect edge cases as well so long Markdown comments stay intact on mobile:',
      '',
      '- After signing in from a deep link, return to the original page instead of home',
      '- Reject external redirect targets; see [Redirect spec](https://example.invalid/redirect-spec) and https://example.invalid/checklist',
      '- Cross-check the options on #D-15 once verified',
      '',
      '```ts',
      'export function resolveReturnPath(raw: string | null): string {',
      '  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/"',
      '}',
      '```',
      '',
      '| Client | Current | Expected |',
      '| --- | --- | --- |',
      '| Desktop | Home | Original page |',
      '| Mobile | Home | Original page<br>**Keep params** |',
      '',
      '<details><summary>Repro details</summary><p>Open sign-in with <code>returnTo=/issues/X-12</code> and inspect the final route; tail marker: full comment visible.</p></details>',
    ].join('\n'),
  )
  const issues: IssueV2SeedIssue[] = [
    // 等你：两项归属的需要你，外部 GitHub 待在原帖回复，与 X-15 相关
    base('X-12', t('登录后跳回首页', 'Login redirects to the home page'), 180, {
      body: t(
        [
          '登录完成后应回到原页面，现在总是回首页。',
          '',
          '- 复现入口：`returnTo=/issues/X-12`',
          '- 相关决策见 #D-15',
        ].join('\n'),
        [
          'After login the app should return to the original page; it always goes home.',
          '',
          '- Repro entry: `returnTo=/issues/X-12`',
          '- Related decision: #D-15',
        ].join('\n'),
      ),
      summary: {
        text: t(
          '等你选回跳策略；线 A 已复现',
          'Waiting for your redirect choice; line A reproduced it',
        ),
        at: ago(60),
      },
      sources: ['github'],
      replyOwed: true,
      related: ['X-15'],
      externalRefs: [githubRef('X-12', '108', 'issue', 'intake', 178)],
      intakeMandates: [
        {
          mandateId: 'mandate-x12',
          managerId: ISSUE_V2_SAMPLE_MANAGER,
          issueId: 'X-12',
          subjectKey: `github/${REPO_ID}/108`,
          decision: 'accept',
          requesterUserId: '41623758',
          observedRole: 'owner',
          eventKeys: ['github:108'],
          ruleId: 'owner_comment',
          rulesVersion: 1,
          routeId: 'default',
          acceptedBy: 'desktop',
          acceptedAt: ago(178),
          policyRevision: 1,
          authorizedScope: {
            repoId: REPO_ID,
            subjectKey: `github/${REPO_ID}/108`,
            actions: ['comment', 'draft_pr'],
          },
        },
      ],
      lines: [
        line('manager-k1', k1, {
          branch: 'feat/login-redirect',
          ahead: 2,
          reportPreview: t(
            '已复现，原因是回跳参数丢失',
            'Reproduced; the return parameter is lost',
          ),
          unverifiedCount: 1,
        }),
      ],
      todos: [
        todo(
          1,
          'X-12',
          t('补登录回跳的单测', 'Add a unit test for the return redirect'),
          'open',
          100,
          { kind: 'line', threadId: 'manager-k1' },
        ),
        todo(2, 'X-12', t('核对手机端同样的问题', 'Check the same issue on mobile'), 'open', 90),
        todo(7, 'X-12', t('收集复现步骤', 'Collect reproduction steps'), 'done', 170),
      ],
      events: [
        ev('created', 180, user, {
          title: t('登录后跳回首页', 'Login redirects to the home page'),
          via: 'capture',
          from: 'quick',
        }),
        ev('edited', 175, manager, { fields: ['title', 'body'] }),
        ev(
          'line_started',
          150,
          lineActor('manager-k1', k1),
          { threadId: 'manager-k1', title: k1, branch: 'feat/login-redirect' },
          'thread:manager-k1',
        ),
        ev(
          'line_reported',
          70,
          lineActor('manager-k1', k1),
          {
            threadId: 'manager-k1',
            title: k1,
            firstLine: t('已复现，原因是回跳参数丢失', 'Reproduced; the return parameter is lost'),
            unverified: 1,
          },
          'thread:manager-k1',
        ),
        ev(
          'line_reported',
          65,
          lineActor('manager-k1', k1),
          {
            threadId: 'manager-k1',
            title: k1,
            firstLine: t('补了回跳参数的日志', 'Added logging for the return parameter'),
            unverified: 0,
          },
          'thread:manager-k1',
        ),
        ev('summary', 60, manager, {
          text: t(
            '等你选回跳策略；线 A 已复现',
            'Waiting for your redirect choice; line A reproduced it',
          ),
        }),
        ev(
          'item_created',
          58,
          manager,
          {
            id: 'D-15',
            kind: 'decision',
            title: t('回跳到哪一页？', 'Where should login return to?'),
          },
          'D-15',
        ),
        ev(
          'todo_added',
          57,
          manager,
          { id: 'I-1', title: t('补登录回跳的单测', 'Add a unit test for the return redirect') },
          'I-1',
        ),
        ev(
          'todo_added',
          56,
          manager,
          { id: 'I-2', title: t('核对手机端同样的问题', 'Check the same issue on mobile') },
          'I-2',
        ),
        ev(
          'item_created',
          55,
          manager,
          {
            id: 'R-1',
            kind: 'request',
            title: t('请在真机复验编辑流程', 'Verify editing on your device'),
          },
          'R-1',
        ),
        ev(
          'external',
          50,
          { kind: 'external', provider: 'github', login: 'alice' },
          {
            provider: 'github',
            type: 'comment',
            ref: 'org/repo#108',
            url: 'https://github.com/org/repo/issues/108',
          },
        ),
        ev('comment', 40, user, {
          commentId: 'c-x12-1',
          preview: Array.from(x12CommentBody).slice(0, 160).join(''),
        }),
      ],
      comments: [
        {
          id: 'c-x12-1',
          revision: 1,
          author: { kind: 'user' },
          body: x12CommentBody,
          replyTo: null,
          createdAt: ago(40),
          updatedAt: ago(40),
        },
      ],
    }),
    // 等你：需要你只有一项、来自现状过时 → 列表显示“最近：”
    base('X-15', t('飞书私聊绑定失败', 'Feishu direct-message binding fails'), 1500, {
      summary: {
        text: t('等飞书后台加权限', 'Waiting for the Feishu admin permission'),
        at: ago(1400),
      },
      sources: ['feishu'],
      feishuThreads: [
        {
          appId: 'cli_sample',
          chatId: 'oc_feishu',
          threadKey: 'om_root',
          url: 'https://applink.feishu.cn/client/chat/open?openChatId=oc_feishu',
          at: ago(1500),
        },
      ],
      events: [
        ev(
          'created',
          1500,
          { kind: 'external', provider: 'feishu', login: 'ou_7d1' },
          { title: t('飞书私聊绑定失败', 'Feishu direct-message binding fails'), via: 'external' },
        ),
        ev('summary', 1400, manager, {
          text: t('等飞书后台加权限', 'Waiting for the Feishu admin permission'),
        }),
        ev(
          'external',
          1300,
          { kind: 'external', provider: 'feishu', login: t('王磊', 'Lei Wang') },
          { provider: 'feishu', type: 'message', ref: 'oc_feishu:om_root', url: null },
        ),
        ev(
          'item_created',
          1200,
          manager,
          { id: 'D-16', kind: 'decision', title: t('是否保留旧 token', 'Keep the old token?') },
          'D-16',
        ),
      ],
    }),
    // 等你：只有相关条目（D-15 属于 X-12、相关到 X-16）；经理代用户创建样例
    base('X-16', t('登录态在多窗口间不同步', 'Login state differs across windows'), 600, {
      origin: 'user',
      summary: {
        text: t('与 X-12 的回跳策略一起定', 'Decide together with the X-12 redirect'),
        at: ago(500),
      },
      related: ['X-12'],
    }),
    // 卡住：等 CI（设备观察）；经理自主发起并关联 GitHub PR，验证 origin 与 sources 独立
    base('X-9', t('发版 0.54', 'Release 0.54'), 2000, {
      origin: 'manager',
      summary: {
        text: t('PR #640 合并前等 CI', 'Waiting for CI before merging PR #640'),
        at: ago(30),
      },
      sources: ['github'],
      facts: { externalCi: true },
      externalRefs: [githubRef('X-9', '640', 'pull_request', 'write_receipt', 40)],
      events: [
        ev('created', 2000, manager, { title: t('发版 0.54', 'Release 0.54'), via: 'manager' }),
        ev(
          'external',
          25,
          { kind: 'external', provider: 'github', login: null },
          {
            provider: 'github',
            type: 'ci',
            ref: 'org/repo#640',
            url: 'https://github.com/org/repo/pull/640',
            conclusion: 'pending',
          },
        ),
        ev('summary', 30, manager, {
          text: t('PR #640 合并前等 CI', 'Waiting for CI before merging PR #640'),
        }),
        ev('merged', 20, manager, {
          from: 'X-10',
          into: 'X-9',
          title: t('0.54 发布说明', '0.54 release notes'),
        }),
      ],
    }),
    // 卡住：线失败，没有现状 → “最近：线回合失败”
    base('X-20', t('搜索高亮错位', 'Search highlight is misplaced'), 300, {
      facts: { lineFailed: true },
      lines: [line('manager-k2', k2, { failed: true, branch: 'fix/search-highlight' })],
      events: [
        ev('created', 300, manager, {
          title: t('搜索高亮错位', 'Search highlight is misplaced'),
          via: 'manager',
        }),
        ev(
          'line_started',
          200,
          lineActor('manager-k2', k2),
          { threadId: 'manager-k2', title: k2, branch: 'fix/search-highlight' },
          'thread:manager-k2',
        ),
        ev(
          'line_failed',
          120,
          lineActor('manager-k2', k2),
          { threadId: 'manager-k2', title: k2, error: t('测试超时', 'Tests timed out') },
          'thread:manager-k2',
        ),
      ],
    }),
    // 卡住：经理标的外部等待，已过复查时间
    base('X-21', t('等上游 SDK 修复流式中断', 'Wait for the upstream SDK streaming fix'), 4000, {
      summary: { text: t('等上游发 2.3.1', 'Waiting for upstream 2.3.1'), at: ago(3000) },
      wait: {
        on: 'other',
        what: t('上游发 2.3.1', 'Upstream releases 2.3.1'),
        checkAt: ago(600),
        at: ago(3000),
      },
      events: [
        ev('created', 4000, manager, {
          title: t('等上游 SDK 修复流式中断', 'Wait for the upstream SDK streaming fix'),
          via: 'manager',
        }),
        ev('wait', 3000, manager, {
          wait: {
            on: 'other',
            what: t('上游发 2.3.1', 'Upstream releases 2.3.1'),
            checkAt: ago(600),
            at: ago(3000),
          },
        }),
      ],
    }),
    // 卡住：经理没在运行而有排队的投递
    base('X-22', t('夜间备份脚本报错', 'Nightly backup script fails'), 900, {
      facts: { managerDown: true },
      author: 'user',
      events: [
        ev('created', 900, user, {
          title: t('夜间备份脚本报错', 'Nightly backup script fails'),
          via: 'user',
        }),
      ],
    }),
    // 卡住：闲置（3 天没动静）；历史无依据来源归 other
    base('X-23', t('旧设置项迁移', 'Migrate old settings'), 6000, {
      origin: 'other',
      summary: { text: t('先观察一周再定', 'Observe for a week first'), at: ago(4400) },
      events: [
        ev('created', 6000, manager, {
          title: t('旧设置项迁移', 'Migrate old settings'),
          via: 'manager',
          origin: 'other',
        }),
        ev('summary', 4400, manager, { text: t('先观察一周再定', 'Observe for a week first') }),
      ],
    }),
    // 进行中：快速记录待整理，经理处理中
    base('X-17', t('手机通知声音太吵', 'Phone notification sound is too loud'), 1, {
      author: 'user',
      body: t('夜里会响', 'It rings at night'),
      capture: {
        raw: t(
          '手机通知声音太吵\n夜里会响',
          'Phone notification sound is too loud\nIt rings at night',
        ),
        from: 'quick',
        at: ago(1),
        triaged: false,
      },
      facts: { manager: true },
      events: [
        ev('created', 1, user, {
          title: t('手机通知声音太吵', 'Phone notification sound is too loud'),
          via: 'capture',
          from: 'quick',
        }),
      ],
    }),
    // 进行中：两条线在跑（经理代用户创建）
    base('X-14', t('设备离线重连', 'Device offline reconnect'), 400, {
      origin: 'user',
      summary: {
        text: t('两条线分别修 SSH 与桌面端重试', 'Two lines fix SSH and desktop retry'),
        at: ago(40),
      },
      facts: { lineRunning: true },
      lines: [
        line('manager-k3', k3, { status: 'running', running: true, branch: 'fix/desktop-retry' }),
        line('manager-k8', t('SSH 重连', 'SSH reconnect'), {
          status: 'running',
          running: true,
          branch: 'fix/ssh-reconnect',
        }),
      ],
      todos: [
        todo(
          3,
          'X-14',
          t('桌面端重试的退避上限', 'Backoff ceiling for desktop retry'),
          'open',
          300,
          { kind: 'line', threadId: 'manager-k3' },
        ),
      ],
      related: ['X-22'],
    }),
    // 进行中：近期有动静，飞书来源
    base('X-18', t('周报改成按 issue 汇总', 'Weekly report grouped by issue'), 200, {
      summary: { text: t('草稿已发飞书群', 'Draft posted to the Feishu group'), at: ago(150) },
      sources: ['feishu'],
    }),
    // 已结束：完成、放弃、并入
    base('X-8', t('设置页滚动卡顿', 'Settings page scroll jank'), 9000, {
      author: 'user',
      origin: 'user',
      outcome: 'done',
      ended: { at: ago(300), by: 'user', reason: null },
      summary: { text: t('已随 0.53.2 发布', 'Shipped in 0.53.2'), at: ago(310) },
    }),
    base('X-7', t('支持旧版 Windows 7', 'Support legacy Windows 7'), 12000, {
      origin: 'other',
      outcome: 'dropped',
      ended: {
        at: ago(2000),
        by: 'manager',
        reason: t('Electron 已不支持', 'Electron no longer supports it'),
      },
    }),
    base('X-10', t('0.54 发布说明', '0.54 release notes'), 2100, {
      origin: 'manager',
      outcome: 'merged',
      mergedInto: 'X-9',
      ended: { at: ago(20), by: 'manager', reason: t('与 X-9 重复', 'Duplicate of X-9') },
    }),
  ]
  // 填充：让进行中、已结束各超过一页（再显示 30 条、搜索、选择器分页）
  const topics =
    lang === 'zh-CN'
      ? ['缓存', '滚动', '输入框', '深色表格', '图片预览', '终端', '快捷键', '同步', '通知', '搜索']
      : [
          'cache',
          'scrolling',
          'composer',
          'dark tables',
          'image preview',
          'terminal',
          'shortcuts',
          'sync',
          'notifications',
          'search',
        ]
  const activeFillerOrigins: readonly ManagerIssueOrigin[] = [
    'manager',
    'user',
    'other',
    'manager',
    'user',
  ]
  for (let i = 0; i < 40; i++) {
    const topic = topics[i % topics.length]!
    const origin = activeFillerOrigins[i % activeFillerOrigins.length]!
    issues.push(
      base(
        `X-${30 + i}`,
        t(`${topic}：小问题 ${i + 1}`, `${topic}: small issue ${i + 1}`),
        30 + i * 20,
        {
          author: i % 5 === 1 ? 'user' : 'manager',
          origin,
          summary: { text: t(`在看${topic}`, `Looking at ${topic}`), at: ago(20 + i * 20) },
        },
      ),
    )
  }
  for (let i = 0; i < 36; i++) {
    const topic = topics[(i + 3) % topics.length]!
    const origin = MANAGER_ISSUE_ORIGINS[i % MANAGER_ISSUE_ORIGINS.length]!
    issues.push(
      base(
        `X-${100 + i}`,
        t(`${topic}：已处理 ${i + 1}`, `${topic}: handled ${i + 1}`),
        10000 + i * 60,
        {
          author: origin === 'user' ? 'user' : 'manager',
          origin,
          outcome: i % 5 === 4 ? 'dropped' : 'done',
          ended: {
            at: ago(3000 + i * 60),
            by: i % 2 ? 'user' : 'manager',
            reason: i % 5 === 4 ? t('不再需要', 'No longer needed') : null,
          },
        },
      ),
    )
  }
  const chat = issueChat ? sampleIssueChat(now, lang) : undefined
  if (chat) {
    const x12 = issues.find(({ id }) => id === 'X-12')!
    const x15 = issues.find(({ id }) => id === 'X-15')!
    const x17 = issues.find(({ id }) => id === 'X-17')!
    const d40 = { id: 'D-40', kind: 'decision', title: chat.titles.d40 } as const
    const d41 = { id: 'D-41', kind: 'decision', title: chat.titles.d41 } as const
    const discuss = (
      n: number,
      actor: ManagerIssueEventActor,
      object: typeof d40 | typeof d41,
      entryId: string,
      role: ManagerIssueEventBodies['item_discussed']['role'],
    ) => ev('item_discussed', n, actor, { ...object, entryId, role }, object.id)
    x12.events.push(
      ev('user_words', 120, user, {
        text: t(
          '回跳到原页面比较好，首页太远了。',
          'Return to the original page. The home page is too far away.',
        ),
        messages: [chat.refs.redirect, chat.refs.older],
        distilledBy: 'manager',
      }),
      ev('edited', 110, manager, { fields: ['title', 'body'] }),
      ev('item_created', 72, manager, d40, d40.id),
      discuss(69, user, d40, 'q-chat-earlier', 'question'),
      discuss(68, manager, d40, 'c-chat-earlier', 'comment'),
      discuss(50, user, d40, 'q-chat-redirect', 'question'),
      discuss(45, manager, d40, 'q-chat-redirect', 'answer'),
      discuss(44, user, d40, chat.questions['D-40'][2]!.id, 'distilled'),
    )
    x15.events.push(
      discuss(42, manager, d41, 'c-chat-retain', 'comment'),
      ev('item_resolved', 41, user, { ...d41, result: 'answered' }, d41.id),
    )
    x17.events.push(
      ev('user_words', 121, user, {
        text: t('手机通知夜间声音太大。', 'Phone notifications are too loud at night.'),
        messages: [chat.refs.notification],
        distilledBy: 'manager',
      }),
    )
    // 旧场景里的外部 issue 都有用户参与；另外造出完整的折叠组，含两种来源和两种状态。
    for (const one of issues) if (one.sources.length) one.userInvolved = true
    issues.splice(
      issues.findIndex((one) => one.id === 'X-31'),
      1,
    )
    issues.push(
      base('X-31', t('导出 CSV 乱码', 'CSV export has garbled text'), 12, {
        sources: ['github'],
        facts: { externalCi: true },
      }),
      base('X-29', t('测试群：打包脚本报错', 'Test group: packaging script fails'), 60, {
        sources: ['feishu'],
        facts: { lineRunning: true },
        lines: [
          line('manager-k29', t('复现打包脚本', 'Reproduce packaging failure'), {
            running: true,
            status: 'running',
          }),
        ],
      }),
      base('X-27', t('文档链接 404', 'Documentation link returns 404'), 2880, {
        sources: ['github'],
      }),
    )
    for (let i = 0; i < 39; i++)
      issues.push(
        base(`X-${300 + i}`, t(`外部反馈 ${i + 1}`, `External feedback ${i + 1}`), 90 + i * 10, {
          sources: [i % 2 === 0 ? 'github' : 'feishu'],
        }),
      )
  }
  return {
    issues,
    members: {
      'D-15': { issue: 'X-12', related: ['X-16'] },
      'R-1': { issue: 'X-12' },
      'P-1': { issue: 'X-12' },
      'D-16': { issue: 'X-15' },
      ...(chat
        ? ({ 'D-40': { issue: 'X-12' }, 'D-41': { issue: 'X-15', related: ['X-12'] } } as const)
        : {}),
      'D-13': { issue: 'X-14' },
      'D-11': { issue: 'X-8' },
      'D-12': { issue: null },
      // 未归类、还没答的：进“不属于任何 issue”且带“需要你 1”
      'D-17': { issue: null },
      'S-preview-discussed': { issue: 'X-18' },
      // 线的归属看它在哪个 issue 的 lines 里；这里只记相关（工作线页“相关于”）
      'thread:manager-k3': { issue: 'X-14', related: ['X-16'] },
    },
    looseObjects: [
      {
        id: 'S-tidy-tags',
        kind: 'suggestion',
        title: t('清理仓库里过期的标签', 'Clean up stale repository tags'),
        preview: t('整理线发现 40 个过期标签。', 'The tidy line found 40 stale tags.'),
        status: 'pending',
        pending: true,
        revision: 1,
        createdAt: ago(45),
        updatedAt: ago(45),
        issue: null,
        relatedIssues: [],
        issueTitle: null,
      },
    ],
    looseTodos: [
      todo(5, null, t('旧事项：整理测试夹具', 'Old item: tidy test fixtures'), 'open', 5000),
    ],
    looseLines: [
      {
        line: line('manager-k4', t('旧线：文档链接检查', 'Old line: doc link check')),
        origin: 'migrated',
      },
      {
        line: line('manager-k9', t('整理仓库标签', 'Tidy repository tags'), {
          status: 'waiting',
          running: true,
        }),
        origin: 'noIssueLine',
      },
    ],
    lineRequests: [
      {
        threadId: 'manager-k9',
        title: t('整理仓库标签', 'Tidy repository tags'),
        request: 'approval',
      },
    ],
    ...(chat ? { chat } : {}),
  }
}

/** 事件补上序号与归属（设备写入时给），新在后 */
export function seedEvents(issue: IssueV2SeedIssue, next: () => number): ManagerIssueEvent[] {
  return [...issue.events]
    .sort((a, b) => a.at - b.at)
    .map(
      (event) =>
        ({
          ...event,
          seq: next(),
          issueId: issue.id,
          objectId: (event.objectId ?? null) as ManagerIssueEvent['objectId'],
        }) as ManagerIssueEvent,
    )
}
