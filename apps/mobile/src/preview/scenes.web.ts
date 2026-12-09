// 界面预览的场景：每个场景是从首页出发的几步，走正式的路由和测试链接（src/shell/dev-links.ts），
// 数据全来自模拟核心（packages/core/src/mock/）。每次打开场景都重新载入，模拟数据跟着重置。
// 示例数据里的标识（设备 local、build、nas、gpu，会话 s2、b1 等）见 packages/core/src/mock/sample-data.mts；
// “新建会话说一句”的场景靠模拟核心认的触发词（同目录 mock-*.mts 开头的正则）。
import { type LocalGroup, MODEL_RANKING_ENABLED } from '@litch/core'
import type { RootStackParamList, RouteName } from '../nav/routes'

export type SceneStep =
  | { [R in RouteName]: { nav: R; params: RootStackParamList[R] } }[RouteName]
  | { link: string }

export interface Scene {
  id: string
  group: string
  name: string
  note: string
  steps: SceneStep[]
  /** 开场时这台手机上已有的本机分组（模拟核心的设备与会话标识） */
  localGroups?: LocalGroup[]
  /** 模拟核心带 issue 第二版示例（本机经理 m1） */
  issueV2?: true
}

const nav = <R extends RouteName>(route: R, params: RootStackParamList[R]): SceneStep =>
  ({ nav: route, params }) as SceneStep
const link = (url: string): SceneStep => ({ link: url })
const sessions = (deviceId: string) => nav('Sessions', { deviceId })
const open = (deviceId: string, sessionId: string) =>
  link(`litch://open?device=${deviceId}&session=${sessionId}`)
/** 在本机新建一个会话、说这一句：模拟核心按触发词演一个回合 */
const say = (prompt: string) =>
  link(`litch://new?device=local&prompt=${encodeURIComponent(prompt)}`)

export const SCENES: Scene[] = [
  {
    id: 'markdown-math',
    group: '对话',
    name: '数学公式',
    note: '短公式在文字行内，长公式在列表项内单独占一行并可横滑，金额和代码保留原文。',
    steps: [say('markdown math fixture')],
  },
  {
    id: 'manager-issues-v2',
    group: '经理',
    name: 'issue 列表（第二版）',
    note: '搜索框下三个状态数量按钮（单选、再点回全部）；等你、卡住、进行中各自“加载更多”；“不属于任何 issue”默认收起，点开可归到 issue；“已结束”点开才读。右上角＋快速记录',
    issueV2: true,
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'issues' })],
  },
  {
    id: 'manager-issue-v2-detail',
    group: '经理',
    name: 'issue 详情（第二版）',
    note: 'X-12：等你、现状、需要你（照旧的决策卡，相关条目标“属于 X-n”）、时间线 [全部|讨论] 与折叠行、工作线/报告/经理待办/外部/相关折叠；⋯ 完成、放弃、合并到…',
    issueV2: true,
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', issue: 'X-12' })],
  },
  {
    id: 'manager-issue-v2-capture',
    group: '经理',
    name: '快速记录（第二版）',
    note: '约 85% 屏高的底部弹层，只新建 issue；草稿按设备 + 经理存本机，提交后底部提示“已记为 X-n”、新行加粗框，3 秒后经理整理',
    issueV2: true,
    steps: [
      nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'issues', capture: true }),
    ],
  },
  {
    id: 'manager-items-v2',
    group: '经理',
    name: '条目页按 issue 分组（第二版）',
    note: '决策页：一行“全部 issue ▾”（底部弹层选择器）和“筛选”（状态、排序、按 issue 分组）；组头点了收起，右侧箭头进 issue 详情；未归类的在“不属于任何 issue”组',
    issueV2: true,
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'decision' })],
  },
  {
    id: 'manager-lines-v2',
    group: '经理',
    name: '工作线按 issue 分组（第二版）',
    note: '工作线页按所属 issue 分组，组头带状态点、点了收起、右侧箭头进详情；一行“全部 issue ▾”只看某个 issue（含相关）或不属于任何 issue',
    issueV2: true,
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'lines' })],
  },
  {
    id: 'manager-chat-v2',
    group: '经理',
    name: '对话里的 X-n（第二版）',
    note: '直接打开经理默认进入对话；开场回答里的 X-12、X-14、X-20 可点，点了拉起 issue 半屏卡，卡里能进详情',
    issueV2: true,
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1' })],
  },
  {
    id: 'manager-issue-chat-timeline',
    group: '经理',
    name: 'issue 时间线：条目讨论与归纳发言',
    note: 'X-12 时间线：“你 · 经理归纳”发言带“原文 ↗”（点了切到对话定位）；“D-40 上讨论 n 条”点开就地展开（本次几条高亮、更早 n 条、打开卡片）；D-41 已作答行右侧“展开 ▸”',
    issueV2: true,
    steps: [
      nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'issues' }),
      nav('ManagerIssue', { deviceId: 'local', managerId: 'm1', id: 'X-12' }),
    ],
  },
  {
    id: 'manager-issues-external',
    group: '经理',
    name: 'issue 列表：外部组',
    note: '列表底部“外部 n (?)”默认收起，点开才读（X-31、X-29、X-27 带来源标签和状态原因）；问号点开一行说明；搜索时没有这一组',
    issueV2: true,
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'issues' })],
  },
  {
    id: 'manager-chat-marks',
    group: '经理',
    name: '经理对话：归纳标记',
    note: '被经理归纳过的用户消息下方“→ X-17”“→ X-12 · D-40”，X-n 进 issue 详情，D-n 打开条目卡',
    issueV2: true,
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'chat' })],
  },
  {
    id: 'manager-timed-allow',
    group: '经理',
    name: '工作线 · 经理限时允许',
    note: '工作线显示经理授予的命令授权；点剩余时长修改，点叉撤销整棵工作线的授权。',
    steps: [
      link('litch://test-send?device=local&session=m1&text=preview%20manager%20timed%20grant'),
      open('local', 'manager-k1'),
    ],
  },
  {
    id: 'session-report-parent',
    group: '会话',
    name: '子会话 · 停止回报主对话',
    note: '在工作线详情点右上 ⋯ 停止回报；再次打开菜单可恢复回报。',
    steps: [sessions('local'), open('local', 'manager-k2')],
  },
  {
    id: 'manager-reset',
    group: '经理',
    name: '经理接班设置',
    note: '正式接班表单与确认；phase=settings|waiting|summaryFailed|handoverFailed|old-device，设备和目录固定',
    steps: [],
  },
  {
    id: 'local-workspace',
    group: '设备',
    name: '本地分组 · 项目',
    note: '含项目成员的 v2 文件；首页正常运行并保持文件不变，不恢复本地分组入口',
    localGroups: [
      {
        id: 'workspace-group',
        name: '开发项目',
        members: [
          { kind: 'workspace', deviceId: 'local', workspaceId: 'litch' },
          { kind: 'session', deviceId: 'local', sessionId: 's2' },
          { kind: 'workspace', deviceId: 'nas', workspaceId: 'missing' },
        ],
      },
      { id: 'review-group', name: '验收', members: [] },
    ],
    steps: [],
  },
  {
    id: 'board-actions',
    group: '经理',
    name: '长卡片操作栏',
    note: '五类卡片吸底、卡片边界与末行留白',
    steps: [],
  },
  {
    id: 'board-mermaid',
    group: '经理',
    name: '看板 Mermaid',
    note: '复用对话的图卡、源码回退与全屏查看',
    steps: [],
  },
  {
    id: 'compose-state',
    group: '会话',
    name: '离线草稿与压缩插话',
    note: '真实核心、JSON-RPC 假设备；离线附件保留本地，压缩结束后自动插话',
    steps: [],
  },
  {
    id: 'manager-line-suggestions',
    group: '经理',
    name: '工作线建议',
    note: '工作线提的建议在经理控制台显示；从看板和对话开始后都是经理的直属工作线',
    steps: [
      nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'console' }),
      link(
        `litch://test-send?device=local&session=manager-k1&text=${encodeURIComponent('提个子会话')}`,
      ),
    ],
  },
  {
    id: 'agy-accounts',
    group: '设备',
    name: 'Antigravity 订阅账号',
    note: '账号选择、登录与退出、各账户额度，使用模拟的设备状态',
    steps: [],
  },
  {
    id: 'antigravity-quota',
    group: '会话',
    name: 'Antigravity 订阅额度',
    note: '正式用量页显示模型组的 5 小时／每周额度、耗尽与重置时间，数据来自模拟核心',
    steps: [],
  },
  {
    id: 'pair-ts-login',
    group: '设备',
    name: '扫码 · Tailscale 未登录',
    note: '粘贴配对文本后提示登录或直接连接；模拟登录完成后自动继续配对，不连接真实网络',
    steps: [nav('PairDevice', undefined)],
  },
  {
    id: 'pair-ts-account',
    group: '设备',
    name: '扫码 · Tailscale 已登录',
    note: '显示当前网络 personal.example，确认账号或更换为 engineering.example 后自动继续配对',
    steps: [nav('PairDevice', undefined)],
  },
  {
    id: 'managers',
    group: '经理',
    name: '经理目录',
    note: '首页经理入口进入：进行中按设备分组；已结束汇总在默认折叠的一组；页头“＋”新建经理',
    steps: [nav('Managers', undefined)],
  },
  {
    id: 'manager-new',
    group: '经理',
    name: '新建经理',
    note: '经理目录页头“＋”进入：名称、首个任务、经理设定，设备、harness、项目或目录、模型强度权限',
    steps: [nav('Managers', undefined), nav('NewManager', {})],
  },
  {
    id: 'manager-settings',
    group: '经理',
    name: '经理设置',
    note: '经理页头齿轮进入：基本信息、运行环境（只读）、上下文维护、任务分配、通知',
    steps: [
      nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'chat' }),
      nav('ManagerSettings', { deviceId: 'local', managerId: 'm1' }),
    ],
  },
  {
    id: 'manager-chat',
    group: '经理',
    name: '经理工作台 · 对话',
    note: '显式打开对话；页签“对话 · 控制台 · 工作线 · 概览”，正文里的 #D-n 点了拉起半屏议题卡',
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'chat' })],
  },
  {
    id: 'manager-lines',
    group: '经理',
    name: '经理工作台 · 工作线',
    note: '等人、出错在前，状态 · 分支 +领先数，没验 N；已合并收在“已结束”',
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'lines' })],
  },
  {
    id: 'manager-line-origin',
    group: '经理',
    name: '工作线回经理',
    note: '直接打开一条工作线：副标题前半段“↰ 经理名”，点了推一个落在工作线页签的经理页',
    steps: [open('local', 'manager-k1')],
  },
  {
    id: 'manager-overview',
    group: '经理',
    name: '经理概览',
    note: '现状、几个数、请你做、受阻事项、最近动态，末尾“经理事项 N”',
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'overview' })],
  },
  {
    id: 'manager-console',
    group: '经理',
    name: '控制台与 issue',
    note: '默认决策；胶囊行下常驻状态分组（待处理、进行中、未完成、已完成、已撤销、全部），各页签默认待处理。加载、失败和空列表都有提示；各页签记住条件，筛选按钮带生效数，底部抽屉里有类型多选、细分、只看、排序和清除筛选，另有新建、评论与讨论',
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'console' })],
  },
  {
    id: 'manager-issue-discussion',
    group: '经理',
    name: 'issue · 完整讨论',
    note: '决策有独立提交按钮；经理实质更新保留，关联、依据默认收起，活动不显示开关或缺失时间的记录',
    steps: [nav('ManagerIssue', { deviceId: 'local', managerId: 'm1', id: 'D-15' })],
  },
  {
    id: 'manager-file-links',
    group: '经理',
    name: '议题 · 文件关联',
    note: '打开关联中的文件并定位到第 131 行，或定位到所在目录',
    steps: [nav('ManagerIssue', { deviceId: 'local', managerId: 'm1', id: 'X-5' })],
  },
  {
    id: 'manager-issues-many',
    group: '经理',
    name: 'issue · 大量',
    note: '经理“移动端体验打磨”有 120 条 issue，默认待处理集合超过一页；可切全部或其他分组、每页 30 条加载更多',
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm3', tab: 'console' })],
  },
  {
    id: 'manager-issues-empty',
    group: '经理',
    name: 'issue · 空列表',
    note: '经理“支付网关稳定性”还没有 issue；右上角新建',
    steps: [nav('ManagerConsole', { deviceId: 'build', managerId: 'm2', tab: 'console' })],
  },
  {
    id: 'manager-old-device',
    group: '经理',
    name: '设备服务较旧',
    note: '本机在跑旧版设备服务：控制台回到四类，页顶写明哪些不可用（含 issue）、去设备详情升级，忽略、追问、交付禁用并写原因，答复照常',
    steps: [
      say('服务旧而忙'),
      nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'console' }),
    ],
  },
  {
    id: 'cjk-emphasis',
    group: '对话',
    name: '中文强调定界符',
    note: '加粗、斜体、删除线及代码与链接的共同用例',
    steps: [],
  },
  {
    id: 'system-runs',
    group: '对话',
    name: '系统回合收起',
    note: '回报、会话间消息、后台任务结束、定时任务开的回合各收成一块，各露自己的结尾文字；回合里插进来的系统消息不切块',
    steps: [open('local', 'd7')],
  },
  {
    id: 'collapsed-turn',
    group: '对话',
    name: '回合过程收起',
    note: '后台续做、回合中途补充、分段过程、长回答与唯一的完成行',
    steps: [],
  },
  {
    id: 'manager-events',
    group: '会话',
    name: '经理事件',
    note: '四种经理事件与未知类型兜底；仅展开正文，无看板操作',
    steps: [],
  },
  ...(MODEL_RANKING_ENABLED
    ? [
        {
          id: 'model-ranking',
          group: '设备',
          name: '模型等级排序',
          note: '地址加 rank=off|on|unranked|partial|limit：分组阶梯、共用阶梯、未分级、读不到、越级提示',
          steps: [],
        },
      ]
    : []),
  {
    id: 'wake-off',
    group: '会话',
    name: '子会话不唤醒',
    note: '关闭自动唤醒的子会话在列表中显示弱提示',
    steps: [link('litch://spawn?device=local&parent=s2&title=后台调研'), sessions('local')],
  },
  {
    id: 'stall-recovery',
    group: '会话',
    name: '唤醒后无进展',
    note: '继续等待、中断并继续；只由用户操作',
    steps: [say('恢复观察')],
  },
  {
    id: 'system-cards',
    group: '会话',
    name: '系统卡片',
    note: '定时任务、简报、交接、带长 Markdown 回报的“在这里做”、别的会话发来的话、重启后继续；点开看展开样子',
    steps: [say('看看系统消息')],
  },
  {
    id: 'home',
    group: '设备',
    name: '首页',
    note: '设备列表、定时任务入口、离线设备的原因',
    steps: [],
  },
  {
    id: 'home-recent',
    group: '设备',
    name: '首页 · 最近',
    note: '两台设备上各有主动操作（派子会话）后的「最近」组，线色区分设备',
    steps: [
      link('litch://spawn?device=local&parent=s2&title=调研'),
      link('litch://spawn?device=build&parent=b2&title=复测'),
      link('litch://spawn?device=local&parent=s4&title=整理'),
    ],
  },
  {
    id: 'home-recent-more',
    group: '设备',
    name: '首页 · 最近 · 显示更多',
    note: '七个主对话有过主动操作，默认显示 5 条，其余在“显示更多”里',
    steps: ['s1', 's2', 's3', 's4', 's5']
      .map((parent) => link(`litch://spawn?device=local&parent=${parent}&title=跟进`))
      .concat(
        ['b1', 'b2'].map((parent) =>
          link(`litch://spawn?device=build&parent=${parent}&title=复测`),
        ),
      ),
  },
  {
    id: 'home-recent-managers',
    group: '设备',
    name: '首页 · 最近经理',
    note: '工作线操作归入经理主项，点击经理打开与经理目录相同的工作台',
    steps: [
      link('litch://spawn?device=local&parent=manager-k1&title=经理工作线跟进'),
      link('litch://spawn?device=build&parent=m2&title=远程经理跟进'),
    ],
  },
  {
    id: 'manager-session-link',
    group: '经理',
    name: '会话链接打开经理',
    note: '开发深链只给会话 ID，经公共入口进入经理工作台；返回回到首页',
    steps: [open('local', 'm1')],
  },
  {
    id: 'add-device',
    group: '设备',
    name: '添加设备',
    note: '主机、端口、用户、密钥',
    steps: [nav('AddDevice', undefined)],
  },
  {
    id: 'pair',
    group: '设备',
    name: '扫码添加',
    note: '扫码或粘贴配对文本（预览里没有相机）',
    steps: [nav('PairDevice', undefined)],
  },
  {
    id: 'device',
    group: '设备',
    name: '设备详情',
    note: '连接信息、harness 的启用与设置',
    steps: [nav('DeviceDetail', { deviceId: 'local' })],
  },
  {
    id: 'feishu-app',
    group: '设备',
    name: '飞书 · 应用详情',
    note: '本机的示例应用：连接状态、启用、经理、能力缺项与补申请、群列表、移除',
    steps: [
      nav('DeviceDetail', { deviceId: 'local' }),
      nav('FeishuApp', { deviceId: 'local', appId: 'cli_a1b2c3d4e5f60718' }),
    ],
  },
  {
    id: 'feishu-inbox',
    group: '经理',
    name: '飞书 · 经理收件箱',
    note: '经理 m1 绑了示例应用：页签“飞书”带排队中的条数；待处理两条（排队中、已送进回合），已处理两条（其中一条过了保留期只剩编号）；点一条就地展开全文与各个时间',
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'feishu' })],
  },
  {
    id: 'feishu-reviews',
    group: '经理',
    name: '飞书 · 审批',
    note: '经理 m1 的“审批”页签带待批数 2：A-2（图片，剩不到一小时，标红）、A-3（富文本、@ 一人、回复一条消息）在前，已拒的 A-1 在后带理由；点开待批的一条可填理由并批准或拒绝，模拟核心随即改状态',
    steps: [nav('ManagerConsole', { deviceId: 'local', managerId: 'm1', tab: 'reviews' })],
  },
  {
    id: 'feishu-bindings',
    group: '设备',
    name: '飞书 · 私聊绑定',
    note: '示例应用详情往下滚到“私聊绑定”：待确认配对 1；点“输入配对码”，在弹出的框里填 ABCD-EFGH 查找能查到“示例访客”并确认绑定；列表里示例负责人（创建者、审批人）、示例同事、已撤销的示例前同事，点一行可改审批人、保留天数或撤销',
    steps: [
      nav('DeviceDetail', { deviceId: 'local' }),
      nav('FeishuApp', { deviceId: 'local', appId: 'cli_a1b2c3d4e5f60718' }),
    ],
  },
  {
    id: 'feishu-add',
    group: '设备',
    name: '飞书 · 添加应用',
    note: '创建向导：填机器人名后开始，模拟核心两秒后完成',
    steps: [nav('DeviceDetail', { deviceId: 'local' }), nav('FeishuAdd', { deviceId: 'local' })],
  },
  {
    id: 'feishu-chat-access',
    group: '设备',
    name: '飞书 · 接入外部群',
    note: '未接入的外部群：发言模式预选审批，要勾外部群确认才能接入；成员选择单可搜、可多选',
    steps: [
      nav('DeviceDetail', { deviceId: 'local' }),
      nav('FeishuApp', { deviceId: 'local', appId: 'cli_a1b2c3d4e5f60718' }),
      nav('FeishuChat', {
        deviceId: 'local',
        appId: 'cli_a1b2c3d4e5f60718',
        chatId: 'oc_mock_partner',
      }),
    ],
  },
  {
    id: 'feishu-chat-settings',
    group: '设备',
    name: '飞书 · 群设置',
    note: '已接入、自由发言的群：只提交改了的字段；底部取消接入（默认同时删除记录）',
    steps: [
      nav('DeviceDetail', { deviceId: 'local' }),
      nav('FeishuApp', { deviceId: 'local', appId: 'cli_a1b2c3d4e5f60718' }),
      nav('FeishuChat', {
        deviceId: 'local',
        appId: 'cli_a1b2c3d4e5f60718',
        chatId: 'oc_mock_project',
      }),
    ],
  },
  {
    id: 'feishu-chat-records',
    group: '设备',
    name: '飞书 · 有记录与补历史',
    note: '示例项目群的记录一节：326 条、接入时补历史已完成、最近一次补缺口；下方补更早的消息（两个日期框，模拟核心直接补完）',
    steps: [
      nav('DeviceDetail', { deviceId: 'local' }),
      nav('FeishuApp', { deviceId: 'local', appId: 'cli_a1b2c3d4e5f60718' }),
      nav('FeishuChat', {
        deviceId: 'local',
        appId: 'cli_a1b2c3d4e5f60718',
        chatId: 'oc_mock_project',
      }),
    ],
  },
  {
    id: 'feishu-chat-left',
    group: '设备',
    name: '飞书 · 机器人已离开的群',
    note: '仍接入（审批发言）但机器人已不在群里：41 条记录；成员选择与补更早的消息不可用并写明原因，其余设置照样能改',
    steps: [
      nav('DeviceDetail', { deviceId: 'local' }),
      nav('FeishuApp', { deviceId: 'local', appId: 'cli_a1b2c3d4e5f60718' }),
      nav('FeishuChat', {
        deviceId: 'local',
        appId: 'cli_a1b2c3d4e5f60718',
        chatId: 'oc_mock_left',
      }),
    ],
  },
  {
    id: 'external-states',
    group: '设备',
    name: '无人值守 · 受阻',
    note: '隔离模拟核心里注入通知权限缺失、经理工具过期和两条未回原帖；地址加 at=device|console|github|overview 换落点',
    steps: [],
  },
  {
    id: 'device-offline',
    group: '设备',
    name: '设备详情 · 离线',
    note: '连不上的设备',
    steps: [nav('DeviceDetail', { deviceId: 'gpu' })],
  },
  {
    id: 'hconfig',
    group: '设备',
    name: 'harness 详情设置',
    note: 'Claude Code 的配置、账号、MCP',
    steps: [link('litch://hconfig?device=local&harness=claude')],
  },
  {
    id: 'hconfig-codex',
    group: '设备',
    name: 'harness 详情设置 · Codex',
    note: '模型清单在“模型”页',
    steps: [link('litch://hconfig?device=build&harness=codex')],
  },
  {
    id: 'settings',
    group: '设备',
    name: '应用设置',
    note: '语言、明暗、任务卡、更新、关于',
    steps: [nav('Settings', undefined)],
  },

  {
    id: 'sessions',
    group: '会话',
    name: '会话列表',
    note: '置顶、分区、项目、工作区、无项目',
    steps: [sessions('local')],
  },
  {
    id: 'sessions-build',
    group: '会话',
    name: '会话列表 · 等人与出错',
    note: '等回答、出错的会话',
    steps: [sessions('build')],
  },
  {
    id: 'sessions-offline',
    group: '会话',
    name: '会话列表 · 离线设备',
    note: '设备连不上时的横条',
    steps: [sessions('gpu')],
  },
  {
    id: 'new-session',
    group: '会话',
    name: '新建会话',
    note: 'harness、项目、模型和权限',
    steps: [sessions('local'), nav('NewSession', { deviceId: 'local' })],
  },

  {
    id: 'approval',
    group: '对话',
    name: '等审批',
    note: '命令和 MCP 工具两张审批排着',
    steps: [sessions('local'), open('local', 's2')],
  },
  {
    id: 'sign-in-approval',
    group: '对话',
    name: '批准电脑上的登录',
    note: '代理请求登录的卡片：打码的账号、批准前过指纹（模拟核心里每台设备第一个不在等人答的会话上一张）',
    steps: [sessions('local'), open('local', 'p1')],
  },
  {
    id: 'archived-session',
    group: '对话',
    name: '已归档的会话',
    note: '打开本机已归档的会话 a1（会话列表底部“已归档”里点开）：只读，输入区换成归档提示和恢复入口',
    steps: [sessions('local')],
  },
  {
    id: 'chrome-instance',
    group: '对话',
    name: 'Chrome 实例审批',
    note: '代理要列这台电脑上一个 Chrome 实例的标签页',
    steps: [say('用 Chrome')],
  },
  {
    id: 'chrome-site',
    group: '对话',
    name: 'Chrome 网站审批',
    note: '代理要在 Chrome 里打开没去过的网站',
    steps: [say('用 Chrome 打开网站')],
  },
  {
    id: 'chrome-sign-in',
    group: '对话',
    name: 'Chrome 登录',
    note: '代理请人在 Chrome 里登录，登录完点“已完成登录”',
    steps: [say('用 Chrome 登录')],
  },
  {
    id: 'pending-questions',
    group: '对话',
    name: '跨回合待答问题',
    note: '问题的时长、回报数和忽略操作',
    steps: [say('收尾后回报')],
  },
  {
    id: 'question',
    group: '对话',
    name: '提问与表单',
    note: '三道题的提问，答完是一张 MCP 表单',
    steps: [sessions('build'), open('build', 'b1')],
  },
  {
    id: 'running',
    group: '对话',
    name: '回合进行中',
    note: '正在工作、过程区',
    steps: [sessions('local'), open('local', 's1')],
  },
  {
    id: 'error',
    group: '对话',
    name: '出错的会话',
    note: '回合失败',
    steps: [sessions('build'), open('build', 'b4')],
  },
  {
    id: 'goal',
    group: '对话',
    name: '持续目标',
    note: 'Codex 会话：输入框打 / 选 /goal',
    steps: [sessions('build'), open('build', 'b6')],
  },
  {
    id: 'unread',
    group: '对话',
    name: '读完的回答',
    note: 'Pi 会话的完整回合',
    steps: [sessions('local'), open('local', 's3')],
  },
  {
    id: 'proposals',
    group: '对话',
    name: '建议任务卡片',
    note: '三张提案卡、顶上的建议任务条',
    steps: [say('提个子会话')],
  },
  {
    id: 'wrapup',
    group: '对话',
    name: '收尾建议',
    note: '回答下面的问题和按钮',
    steps: [say('收尾建议')],
  },
  {
    id: 'background',
    group: '对话',
    name: '后台任务',
    note: '输入框上方一行、过程摘要末尾',
    steps: [say('后台任务')],
  },
  {
    id: 'agents',
    group: '对话',
    name: '子代理',
    note: '子代理一行和它的状态',
    steps: [say('用子代理')],
  },
  {
    id: 'ask-inline',
    group: '对话',
    name: '提问卡片',
    note: '回合里问几道题',
    steps: [say('提问')],
  },
  { id: 'todos', group: '对话', name: '待办', note: '回合里的待办清单', steps: [say('待办')] },
  {
    id: 'edits',
    group: '对话',
    name: '改文件',
    note: '改了哪些文件和一小段差异',
    steps: [say('改文件')],
  },
  {
    id: 'mermaid',
    group: '对话',
    name: '图表',
    note: 'Mermaid 卡片，第二张有语法错',
    steps: [say('画图')],
  },
  {
    id: 'mermaid-many',
    group: '对话',
    name: '多张图',
    note: '一长段回答里七张 Mermaid：滚动、进屏才画',
    steps: [say('画几张图')],
  },
  {
    id: 'markdown',
    group: '对话',
    name: 'Markdown 样例',
    note: '各种写法：列表互相嵌套、多位数序号、任务列表、引用、表格、代码、分隔线、图片、长行折行（渲染回归，安卓上另在模拟器里看）',
    steps: [say('markdown 样例')],
  },
  {
    id: 'retry',
    group: '对话',
    name: '重试中',
    note: '模型请求在重试：状态行写第几次和原因',
    steps: [say('重试请求')],
  },
  {
    id: 'report',
    group: '对话',
    name: '长报告',
    note: '标题、列表、表格、代码',
    steps: [say('长报告')],
  },
  { id: 'comments', group: '对话', name: '评论', note: '选中回答文字加评论', steps: [say('评论')] },
  {
    id: 'peer',
    group: '对话',
    name: '会话间消息',
    note: '来自别的会话的消息',
    steps: [say('别的会话')],
  },
  {
    id: 'child-requests',
    group: '对话',
    name: '子会话待处理',
    note: '子会话停下要审批，在父会话里代答',
    steps: [say('子会话待审批')],
  },
  {
    id: 'delegated',
    group: '对话',
    name: '代答记录',
    note: '别的会话替这个会话答过的请求',
    steps: [say('代答记录')],
  },
  {
    id: 'system-cards',
    group: '对话',
    name: '系统消息',
    note: '定时任务、子会话的启动指令、在这里做画成的卡片',
    steps: [say('系统消息')],
  },
  {
    id: 'browser',
    group: '对话',
    name: '内置浏览器',
    note: '代理用浏览器的步骤',
    steps: [say('用浏览器')],
  },

  {
    id: 'terminal',
    group: '工具',
    name: '终端',
    note: 'xterm 和底下的按键条',
    steps: [sessions('local'), link('litch://terminal?device=local')],
  },
  {
    id: 'diff',
    group: '工具',
    name: '未提交的改动',
    note: '文件列表和逐个文件的差异',
    steps: [sessions('local'), link('litch://diff?device=local')],
  },
  {
    id: 'files',
    group: '工具',
    name: '文件',
    note: '目录和文件内容',
    steps: [sessions('local'), nav('Files', { deviceId: 'local', root: '~/work/litch' })],
  },
  {
    id: 'file-links',
    group: '工具',
    name: '对话文件链接',
    note: '标准链接、行号、目录展开和失败详情，使用模拟核心',
    steps: [say('看文件')],
  },
  {
    id: 'outside-previews',
    group: '工具',
    name: '根外图片与 PDF',
    note: '对话绝对链接 → 核心临时根 → 手机受限预览，全程模拟设备',
    steps: [say('根外预览')],
  },

  {
    id: 'tasks',
    group: '定时任务',
    name: '任务列表',
    note: '按设备分组，名字、日程、下一次',
    steps: [nav('Tasks', {})],
  },
  {
    id: 'task',
    group: '定时任务',
    name: '任务详情',
    note: '立即运行、暂停、运行记录',
    steps: [nav('Tasks', {}), nav('TaskDetail', { deviceId: 'local', taskId: 'task-standup' })],
  },
  {
    id: 'task-new',
    group: '定时任务',
    name: '新建任务',
    note: '日程、目标、要说的话',
    steps: [nav('Tasks', {}), nav('TaskEdit', { deviceId: 'local' })],
  },
]

export const sceneById = (id: string | null): Scene | undefined =>
  SCENES.find((scene) => scene.id === id)
