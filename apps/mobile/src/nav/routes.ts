// 全部页面和各自的参数，是页面之间互相跳转的约定，改这里要连带看所有用到它的页面。参数只放标识和少量首帧要用的字（标题），数据一律从核心订阅，不经路由传。
import type { DiffScope, FileRef } from '@litch/core'

export type RootStackParamList = {
  /** 经理目录：按设备分组，先进行中、后已结束 */
  Managers: undefined
  /**
   * 一位经理的工作台：对话、控制台、工作线、概览四格；未指定 tab 或 issue 时进对话。
   * issue 给了就落到控制台（经理事项落到概览）并定位到那一项（#D-n 等编号、受阻事项、经理事件）
   */
  ManagerConsole: {
    deviceId: string
    managerId: string
    tab?: ManagerTab
    issue?: string
    /** 打开就拉起快速记录（设备有 issue 第二版时） */
    capture?: boolean
  }
  /** 新建经理：设备、harness、项目或目录、模型强度权限、名称、首个任务、经理设定。deviceId 给了就先选这台 */
  NewManager: { deviceId?: string }
  /** 一位经理的设置：基本信息、运行环境（只读）、上下文维护、任务分配与通知 */
  ManagerSettings: { deviceId: string; managerId: string }
  /** 经理 issue 的完整讨论页：原帖、状态与跟进、关联、评论时间线和输入框（从控制台抽屉或卡片进来） */
  ManagerIssue: { deviceId: string; managerId: string; id: string }
  /** 首页：设备列表。每台设备一行（连接状态、忙闲、待处理数），点进去是这台设备的会话 */
  Devices: undefined
  /** 加一台设备：填主机、端口、用户，生成或导入密钥，核对主机指纹 */
  AddDevice: undefined
  /** 扫码添加：扫电脑上的配对二维码或者粘贴配对文本，确认后登记并添加。配对文本是秘密，不经路由传 */
  PairDevice: { tailscaleReady?: boolean } | undefined
  /**
   * 一台设备的详情：连接信息、密钥、重连、去掉；harness 的启用和设置（设备有设置接口时）。
   * section 给了 ranking 就展开模型等级排序（越级提示里的“调整模型等级”）
   */
  DeviceDetail: { deviceId: string; section?: 'ranking' }
  /** 一台设备上一个 harness 的详情设置：配置、账号（登录、API key、provider）、MCP 与指令文件（只读）。name 是 harness 的名字，首帧就画 */
  HarnessSettings: {
    deviceId: string
    harness: string
    name?: string
    tab?: 'runtime' | 'config' | 'accounts' | 'models' | 'mcp' | 'instructions'
  }
  /** 在一台设备上添加飞书应用（创建向导）：填机器人名、打开飞书创建页、等设备检测完成 */
  FeishuAdd: { deviceId: string }
  /** 一台设备上一个飞书应用的详情：状态、启用、经理、能力自检与补申请、移除。title 是机器人名，首帧就画 */
  FeishuApp: { deviceId: string; appId: string; title?: string }
  /** 飞书应用的一个群：未接入的是接入页，已接入的是群设置页。title 是群名，首帧就画 */
  FeishuChat: { deviceId: string; appId: string; chatId: string; title?: string }
  /** 一个本机分组（只存在这台手机上，混装各台设备的会话）：成员、长按的动作单。title 是组名，首帧就画 */
  LocalGroup: { groupId: string; title?: string }
  /** 一台设备上的工作区和会话（相当于桌面端侧栏里这台设备的那一段），含已归档 */
  Sessions: { deviceId: string }
  /**
   * 新会话：选 harness、工作区或目录、模型和权限，写第一条消息。发出去之后换成详情页。
   * workspaceId 是 null 时建不属于项目的会话；不给就从上次在这台设备上的位置开始
   */
  NewSession: { deviceId: string; workspaceId?: string | null }
  /** 按会话标识打开；经理统一转到工作台。title 是列表里的标题，首帧就画出来（F1） */
  Detail: { deviceId: string; sessionId: string; title?: string; permissionNotice?: string }
  /**
   * 引擎自己派出的一个子代理（对话里子代理那一行点进来）：状态、类型、用时、任务、失败原因，下面是它的对话。
   * parentId 是派出它的会话，title 是那一行上的描述，首帧就画
   */
  Agent: { deviceId: string; parentId: string; agentId: string; title?: string }
  /** 一个会话里的建议任务（模型提的子会话提案）：等着的在上、了结的在下，点一条回到对话里那张卡片。title 是会话名，首帧就画 */
  Proposals: { deviceId: string; sessionId: string; title?: string }
  /**
   * 一个会话的后台任务：后台命令、引擎自己派出的子代理、会话树里的子会话合在一张（运行中在上），
   * 每行类型、名称、用时、状态，在跑的能停；点子代理、子会话进它的详情页。title 是会话名，首帧就画
   */
  Background: { deviceId: string; sessionId: string; title?: string }
  /** 提案的“改了再开始”：照提案预填，harness、模型、强度、项目、目录、权限、全新还是带上下文、标题、简报、完成后唤醒都能改 */
  ProposalStart: { deviceId: string; sessionId: string; proposalId: string; note?: string }
  /** 终端。root 是开在哪个目录（工作区的根或会话的工作目录）；terminalId 给了就直接打开那一个 */
  Terminal: { deviceId: string; root: string | null; terminalId?: string }
  /** 未提交的改动：文件列表和逐个文件的差异 */
  Diff: { deviceId: string; root: string; scope: DiffScope; sessionId: string | null }
  /** 文件：浏览一个根下面的目录、看文件内容。path 是完整路径，是目录就列它，是文件就打开看；line 是打开后定位到第几行（从 1 起，对话区里的文件引用会带） */
  Files: {
    deviceId: string
    sessionId?: string
    workspaceId?: string | null
    defaultRoot?: string
    browsing?: boolean
    linkPath?: string
    root: string
    path?: string
    line?: number
    fragment?: string
    ref?: FileRef
    href?: string
    unrecognized?: boolean
  }
  /** 定时任务：按设备分组列出（名字、日程、下一次、最近一次、没看过的运行）。deviceId 给了只列这一台 */
  Tasks: { deviceId?: string }
  /** 新建或编辑一个定时任务。taskId 给了是编辑；sessionId 给了是新建“在这个会话里接着发”的任务 */
  TaskEdit: { deviceId: string; taskId?: string; sessionId?: string }
  /** 一个定时任务的详情：立即运行、暂停继续、编辑、删除，运行记录（点进会话）。title 是任务名，首帧就画 */
  TaskDetail: { deviceId: string; taskId: string; title?: string }
  /** 应用设置：语言、明暗、关于 */
  Settings: undefined
  Diagnostics: undefined
  Tailscale: { adding?: boolean; pairing?: 'login' | 'switch' } | undefined
  /** 开发用：WebView 吞吐测试（scripts/bench.mjs 的 webview 场景） */
  Bench: undefined
}

export type RouteName = keyof RootStackParamList
/**
 * 经理页的页签。设备有 issue 第二版时是 issues（issue 列表）和四个条目页 decision/suggestion/request/report，
 * 没有 console、overview；旧设备是 console（含四类）和 overview。两边的名字互相换算，见 ManagerConsoleScreen。
 */
export type ManagerTab =
  | 'chat'
  | 'console'
  | 'github'
  | 'feishu'
  | 'reviews'
  | 'lines'
  | 'overview'
  | 'issues'
  | 'decision'
  | 'suggestion'
  | 'request'
  | 'report'
