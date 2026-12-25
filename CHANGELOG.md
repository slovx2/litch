# Changelog

All notable public-facing changes for Codex Harness Adapter are summarized here.
The project is still private in `package.json`; this file tracks release notes
for maintainers preparing the next public release and does not change package
versioning or publishing metadata.

## 0.62.1（2026-12-25）

### 中文

> **macOS 升级提醒：** 使用 Antigravity 官方 ACP 标准目录布局时，如果升级后当前选中的非默认已保存账号提示需要重新登录，请在「设置 → 设备 → Antigravity → 账号」的**原账号行**选择「重新登录」，用**原 Google 邮箱**登录一次。核验通过后即可继续原有会话。

- 修复 Antigravity 在未登录、账号身份不符或缺少已保存的登录凭据时无法启动、打不开账号页的问题。现在可以进入设置重新登录，核验前不会改用默认账号发送消息。
- 修复桌面和手机打开 Antigravity 设置时读取不支持的配置而报错的问题。「账号」按鉴权方式显示 Google 订阅账号或 Gemini API key 设置，不再显示不支持的 MCP 和指令文件页签。

### English

> **macOS upgrade notice:** If you use the standard directory layout of the official Antigravity ACP and your selected non-default saved account needs to sign in again after the upgrade, go to Settings → Devices → Antigravity → Accounts. Choose **Sign in again** on the **existing account row** and use the **same Google email address**. Once verified, you can continue your previous conversations.

- Fixed an issue that prevented Antigravity from starting and blocked access to Accounts when you were signed out, a saved sign-in was missing, or the account identity didn’t match. You can now sign in again from Settings. Litch won’t send messages through the default account as a fallback.
- Fixed errors when opening Antigravity settings on desktop and mobile. Accounts now shows Google subscription accounts or the Gemini API key setting based on your authentication method. Unsupported MCP and instruction file tabs are hidden.

## 0.62.0（2026-12-24）

### 中文

> **macOS 升级提醒：** 使用 Antigravity 官方 ACP 标准目录布局时，Litch 现在将已保存账号的登录文件与设备默认登录分开。如果升级时选中的是非默认的已保存账号，请在「设置 → 设备 → Antigravity → 账号」的**原账号行**选择「重新登录」，用**原 Google 邮箱**登录一次。之后可以继续原有会话。

- Antigravity 切换账号等待空闲时，可确认「停止并切换」，结束当前账号运行中的回合和后台任务。修复了接回会话时工具清单超时和模型列表暂时为空后不恢复的问题。桌面使用简体中文时，新建的非受限会话会请求中文工具摘要。
- 桌面和手机的经理看板都可以按多个来源筛选议题，区分本人创建、经理创建和外部来源，并在详情中修改来源。修复手机评论时键盘遮挡输入区的问题。
- 桌面经理菜单新增「派出工作线」页面，可以为本次派出调整引擎、模型、权限和工作树。手动派出的子会话沿用父会话的项目和目录。对话树中同级会话对齐，折叠数量显示在同一行。
- 可以单独停止一项后台任务。macOS 的电脑操作优先在后台操作目标窗口，减少焦点切换。修复 Android 上横向滚动宽表格时被外层点击和链接打断的问题。
- 飞书和钉钉支持配置多个机器人、管理员路由、受限服务和收发自测。私人助手默认只接待本人。设备管理员可以在本机逐回合授权受限服务并下发规则。
- 设备服务支持直连 WSS，可按明确配置的权限范围授予远端拥有者管理权限。经授权的工作机可在本机执行电脑操作。

### English

> **macOS upgrade notice:** With the standard directory layout of the official Antigravity ACP, Litch now keeps saved sign-ins separate from the device’s default sign-in. If a saved, non-default account is selected when you upgrade, go to Settings → Devices → Antigravity → Accounts. Choose **Sign in again** on the **existing account row** and use the **same Google email address** once. You can then continue your previous conversations.

- When Antigravity is waiting to switch accounts, you can now confirm “Stop and switch” to end the current account’s active turns and background tasks. Fixed tool-list timeouts on resume and model lists that stayed empty after a temporary outage. New unrestricted sessions request Chinese tool summaries when the desktop language is Simplified Chinese.
- Filter manager board issues by multiple sources on desktop and mobile, distinguish issues created by you or the manager from external reports, and edit the source in issue details. The mobile keyboard no longer covers the comment field.
- Start a workline from the desktop manager menu and adjust the engine, model, permissions and worktree for that run. Manually started child sessions inherit their parent’s project and directory. Sibling conversations now line up in the tree, with collapsed counts shown inline.
- Stop individual background tasks. Computer Use on macOS now targets windows in the background when possible to reduce focus changes. On Android, links and tap handlers no longer interrupt horizontal scrolling in wide tables.
- Feishu and DingTalk now support multiple bots, administrator routing, restricted services and send/receive checks. Personal assistants respond only to their owner by default. Local device administrators can authorize each restricted turn and supply its rules.
- Device services support direct WSS connections. Explicit scopes can grant remote owners administrator access. Authorized work machines can run Computer Use locally.

## 0.61.1（2026-12-19）

### 中文

- 已保存账号的 Antigravity 进程重启时自动核对账号身份；核对通过后，有后台命令运行时也可继续原会话。
- 修复 Antigravity 在同一进程中接回会话且工具清单变化时，沿用旧工具连接导致 Litch 设备工具加载超时的问题。
- 修复手机经理对话中打开其他类别报告预览时可能出现的渲染错误。在对话中点击决策、建议、请你做或报告编号会直接打开条目卡，保留列表筛选条件，查看报告不会自动标记已阅。

### English

- Automatically verifies saved account identity when Antigravity restarts, allowing existing sessions to continue even while background commands are running.
- Fixed Antigravity tool-list timeouts when resuming a session in the same process after its available Litch tools change.
- Fixed a rendering error when previewing a report from another category in mobile manager chat. Tapping a decision, suggestion, request, or report number in chat now opens its card over the conversation while keeping list filters intact, and viewing a report no longer marks it as read automatically.

## 0.61.0（2026-12-16）

### 中文

- 桌面端可以收起经理看板，让对话占满主区。再次展开时会恢复页签、筛选和阅读位置。修复了看板筛选栏遮挡右侧面板的问题。
- 桌面和手机都能点击看板正文中的 Markdown 文件链接，在经理所在的设备上只读查看文件。相对路径按经理会话的工作目录和项目根目录查找。
- Antigravity 已保存账号的登录相互隔离。添加或重新登录其他账号不会切换当前账号；需要等待空闲的操作可以取消。登录失败时会显示具体原因和重试入口。
- Antigravity「完全访问」改用会话级 Default 模式。Litch 仅在该会话中逐次允许工具请求，避免等待 Auto 自动审查，不更改全局设置。
- Android 可直接从系统照片选择器添加图片或拍照。支持解码的设备会将 HEIC/HEIF 转为 JPEG，并尝试缩小过大的 JPEG 照片。取消选择会保留原草稿。
- 修复手机查看多图回复时出现空白的问题。滚动到图片附近时会加载缩略图，超出自动预览额度后可逐张加载。图片草稿的大小计算也更准确，减少了添加大图时的卡顿。

### English

- Collapse the manager board on desktop to give the conversation more room. Reopening the board restores your tab, filters, and reading position. Fixed the filter bar covering the right panel.
- Open Markdown file links in board posts on desktop and mobile to read files on the manager’s device. Relative paths resolve from the manager session’s working directory and project roots.
- Saved Antigravity accounts now sign in separately. Adding or signing in to another account leaves the active account in place. You can cancel operations that are waiting for Antigravity to become idle, and sign-in errors now explain what went wrong and how to retry.
- Full access in Antigravity now uses Default mode for that session. Litch allows each tool request once in the session, avoiding delays from Auto review without changing global settings.
- On Android, take a photo or add images directly from the system photo picker. Supported devices convert HEIC and HEIF images to JPEG and try to shrink oversized JPEG photos. Canceling keeps your draft intact.
- Fixed blank images in replies with multiple pictures on mobile. Thumbnails load as you scroll, and you can load individual images beyond the automatic preview limit. Drafts measure image size more accurately and stay responsive when you add large pictures.

## 0.60.0（2026-12-14）

### 中文

- Antigravity 订阅会话可从已完成的回合分叉，新会话保留到该回合为止的对话和步骤清单。需要支持分叉和历史回放的 agy 1.5.30 或更高版本。
- 切回 Antigravity 默认账号时会核对实际登录邮箱。若与已保存的账号冲突，可重新登录或核验后切换，无需删除账号。更新 agy 不再影响已保存的账号状态。
- 新建或换过会话的 Antigravity 经理可以在原会话中更新自定义指令和刷新工具清单。若操作会使下一轮前缀缓存失效，保存前会提示确认。
- Antigravity 转到后台的原生命令和子代理会显示在后台任务栏中。修复插话时计时不准、模型报错后回合卡住，以及重开会话后看护标记丢失的问题。
- 桌面和手机优先显示 ACP 提供的命令摘要，展开后仍可查看原始命令与输出。步骤清单会随会话历史恢复，工具调用、命令输出和行内差异都能切换自动换行。
- 通过异步审批读取文本文件时，每次最多可读取 64 KiB。超过上限时会提示如何分段读取。
- 修复定时任务重复跟进后台命令、侧栏偶尔丢失未读或等待状态，以及窄屏看板中关联标记挤压标题的问题。

### English

- Fork an Antigravity subscription session at a completed turn to keep the conversation and plan through that point. Requires agy 1.5.30 or later with fork and history replay support.
- Litch checks the signed-in email when switching back to the default Antigravity account. If it matches another saved account, sign in again or verify and switch without deleting either account. Updating agy no longer affects saved account status.
- Antigravity managers can refresh tools and update custom instructions in place in new or reset sessions. Litch asks for confirmation if the change will invalidate the next turn’s prefix cache.
- Native commands and subagents that Antigravity moves to the background now appear in the background task bar. Fixed inaccurate timing during mid-turn messages, stalled turns after model errors, and missing task monitoring indicators when reopening a session.
- Desktop and mobile now show command summaries from ACP when available. Expand a step to see the original command and output. Plans are restored with session history, and you can toggle line wrapping for tool calls, command output, and inline diffs.
- File reads with asynchronous approval now support up to 64 KiB of text per request and explain how to read larger files in chunks.
- Fixed duplicate follow-ups for scheduled background commands, missing unread and waiting indicators in the sidebar, and crowded board titles on narrow screens.

## 0.59.0（2026-12-10）

### 中文

- 支持接入钉钉企业内部机器人，可将钉钉消息转发到经理收件箱，并读取引用正文与 HTTPS 附件。
- Antigravity 多账号共享会话历史：在账号页一键切换当前账号后直接沿用原会话，不再需要新建接班会话。
- 修复 Antigravity 系统回合抢先导致的发送插话失败，以及经理跨引擎切入 Antigravity 时的工具初始化超时。
- 经理换会话接班改为设备侧生成结构化交接包，不再等待旧摘要回合；经理可按需向前翻页读取完整历史。接班失败告警在新经理成功回复后自动清除，也可在桌面和手机端手动重试或忽略。
- 设置中新增 Antigravity 思考过程按正文显示的全局开关，思考内容在回合结束后自动收起。
- 修复 macOS 电脑操作中浮动窗口、弹窗及未取得辅助功能焦点的浮动菜单的识别、截图与输入归属。
- Antigravity 经理和工作线的受控 Git 与 GitHub 工具支持原生参数透传，同时保持设备安全边界与机器人身份校验。

### English

- Added DingTalk enterprise bot inbound support, routing DingTalk messages to the manager inbox along with quoted text and HTTPS attachments.
- Multiple Antigravity accounts now share session history: switching the active account from the Accounts screen continues the current session without starting a handover session.
- Fixed Antigravity message sends failing when a system turn preempts input, and resolved tool-initialization timeouts when a manager switches into Antigravity from another harness.
- Manager session resets now pass a device-built structured handover package instead of waiting on a summary turn, and managers can page backward through earlier conversation history on demand. Failed-handover banners clear automatically once the new manager completes a turn, with manual retry and dismiss actions on desktop and mobile.
- Added a global setting to display Antigravity thinking inline with responses, automatically collapsing it when a turn finishes.
- Fixed macOS Computer Use detection, capture, and input routing for floating windows, popups, and floating menus without accessibility focus.
- Upgraded the controlled Git and GitHub tools for Antigravity managers and worklines to native argument pass-through while preserving device safety guards and bot identity checks.

## 0.58.0（2026-12-09）

### 中文

- 普通 Antigravity（agy）对话可以直接使用宿主的 `git` 和 `gh`。经理和各级工作线可以在本地暂存、提交和查看记录；联网操作仍通过受控工具。
- 桌面和手机的 Antigravity 账号页合并为一个列表，可查看邮箱和当前账号。退出或删除账号只清除凭据，已有会话会保留。设置里也可以关闭 Antigravity CLI 的自动更新。
- 支持 Antigravity 1.5.26 的 MCP 工具调用；模型服务返回错误时，该回合会标记为失败。
- 修复经理接班后遗留的待投递状态，以及设备重启后把空闲压缩误报为工作线回报的问题。经理换绑后看板只刷新一次，议题列表加载和刷新更快。
- 经理回复已进入收件箱的 GitHub 议题或 PR 时，会提示从收件流程回复，避免绕过原有确认。
- 手机经理目录新增独立的新建和设置页。议题详情可展开正文，完整讨论支持 Markdown、受限 HTML 和可点击的裸链接。
- 手机端可在设置中查看崩溃诊断；经理页面遇到渲染错误时，可以在当前页面尝试恢复。
- 桌面和手机的对话 Markdown 支持行内和独立成行的数学公式。
- 修复桌面完整讨论页的输入区错位，扩大图片查看器顶栏的点击区，并把缩放选项集中在一起。Cmd/Ctrl+W 优先关闭最上层预览或详情。
- 修复定时任务在目标暂时不可用时被误暂停、Claude 切换会话时请求明确未受理却不重试，以及 Codex 工作线后台任务无法登记接续的问题。

### English

- Regular Antigravity (agy) chats can use the host’s `git` and `gh` directly. Managers and their worklines can stage files, commit, and read local history. Remote operations still go through the controlled tools.
- The Antigravity Accounts screen now shows a single list with email addresses and the current account on desktop and mobile. Signing out or removing an account clears its credentials and keeps existing sessions. You can also turn off Antigravity CLI auto-updates in Settings.
- Antigravity 1.5.26 MCP tool calls are now recognized. Errors from the model service mark the turn as failed.
- Fixed stale delivery indicators after a manager handoff and stopped reporting idle compaction as a workline update after a device restart. The board refreshes once after a manager is rebound, and issue lists load and refresh faster.
- Managers are directed to the inbox reply flow when responding to a GitHub issue or PR already routed to their inbox, preserving the existing confirmation.
- The mobile manager directory has dedicated creation and settings screens. Issue details have an expandable description, and full discussions support Markdown, limited HTML, and clickable plain URLs.
- Mobile Settings now includes crash diagnostics. A manager page can offer recovery in place if it hits a rendering error.
- Chat Markdown on desktop and mobile now renders inline and display math.
- Fixed the composer layout in full discussions and improved the desktop image viewer toolbar with larger click targets and grouped zoom controls. Cmd/Ctrl+W closes the topmost preview or detail view first.
- Fixed scheduled tasks pausing when their target was temporarily unavailable, declined requests not retrying during a Claude session change, and Codex worklines failing to register background continuations.

## 0.57.0（2026-12-08）

### 中文

- Antigravity 可以担任经理：派出全新的工作线、换会话接班，并使用专属的受控 Git、GitHub 和飞书工具。经理和工作线支持空闲压缩；登记的后台任务完成后可以唤醒会话。
- Antigravity 支持多个 Google 账号：新建会话时可选择账号，也可以换账号接班。各账号的额度分别显示。
- Antigravity 在完全访问下不再弹出审批卡。思考内容会在过程区完整显示。
- Antigravity 遇到 Google 账号验证或登录失效时，会显示完整说明和可点击的验证链接；需要验证时，“账号”页也会提示。
- 桌面和手机的对话 Markdown 支持受限的内嵌 HTML。例如，表格中的 `<br>` 会换行，`<details>` 可以折叠。
- 手机经理决策面板的操作栏固定在底部，滚到底时不会挡住最后一个选项。
- 修复 iOS 27 上打开应用即崩溃的问题。手机经理工作台的“对话”页签回到第一位，直接打开工作台时默认显示对话。

### English

- Antigravity can act as a manager. It can start fresh worklines, hand off to a new session, and use dedicated tools for controlled Git, GitHub, and Feishu operations. Managers and worklines support idle compaction, and registered background tasks can wake the session when they finish.
- Antigravity supports multiple Google accounts. Choose an account when starting a session or switch accounts during a handoff. Usage limits are shown separately for each account.
- Antigravity no longer shows approval cards in Full Access. Its thinking text appears in full in the activity area.
- When a Google account needs verification or its sign-in expires, Antigravity shows the full explanation and a link you can open. The Accounts screen also indicates when verification is needed.
- Chat Markdown on desktop and mobile supports a limited set of inline HTML. For example, `<br>` adds a line break inside tables, and `<details>` creates a collapsible section.
- The action bar on mobile manager decision panels stays at the bottom, so the last option remains visible when you scroll down.
- Fixed a crash on launch on iOS 27. The Chat tab is first again in the mobile manager workspace and opens by default.

## 0.56.0（2026-12-05）

### 中文

- 经理议题的讨论进入时间线。GitHub 和飞书的外部议题集中显示，可按需展开；经理可把对话归纳成议题或补进现有议题，点“原文”即可回到对应消息。
- 远程设备读取超时时，已知的经理仍保留在列表里，设备会在后台重试。
- SSH 握手等待放宽到 25 秒；断开时会记录连接失败的原因，便于排查。
- 启用了 GitHub 机器人身份的工作线，在登录 shell 里也会继续使用指定身份。
- 工作线请求操作 Mac 时，可在所属经理的对话或看板“审批”页批准。
- 经理看板总览更精简；需要更多条目时，经理可用只读工具 `litch_manager.board_list` 分页查询。
- 看板读取失败时显示出错条，区分超时、离线和其他原因，并提供重试。
- Antigravity 调用 Litch 自有工具时不再重复弹审批；第三方 MCP 工具的审批卡会显示工具名。
- 手机子会话详情的“⋯”菜单可以停止或恢复向主对话回报。
- 选择“限时允许”后审批卡更快收起；切换会话后，不会再显示或操作错位的审批卡。

### English

- Manager issue discussions now appear on the timeline. GitHub and Feishu issues have an expandable external section. Managers can turn chat into a new issue or add it to an existing one, with a link back to the original message.
- Known managers stay in the list when a remote device times out, and the device retries in the background.
- SSH connections now allow up to 25 seconds for the handshake. Disconnect diagnostics make connection failures easier to investigate.
- Worklines configured to use a GitHub bot identity keep using that identity in login shells.
- Worklines can request Mac operations. Approve them in the parent manager’s chat or the board’s Approvals tab.
- The manager board overview is smaller. Managers can page through more entries using the read-only `litch_manager.board_list` tool.
- Board errors now distinguish timeouts, offline devices, and other failures, and offer a retry button.
- Antigravity no longer asks for duplicate approval when calling Litch tools. Approval cards for third-party MCP tools show the tool name.
- On mobile, the child session’s `…` menu can pause or resume reports to the parent conversation.
- Approval cards close sooner after granting timed access, and switching sessions no longer shows or acts on a card from the wrong session.

## 0.55.0（2026-12-04）

- 经理看板的议题改版：按“等你、卡住、进行中、已结束”分组，支持快速记录。详情汇总现状、时间线和相关工作；决策、建议、请求、报告和工作线可按议题分组或筛选。
- GitHub 议题和 PR、飞书线程可以关联到经理议题，后续消息进入时间线。经理只在等后台任务时，飞书消息、GitHub 评论和评审也能及时送达。
- 桌面和手机的议题样式与文案更新。切换看板时先显示上次的内容；后台读取稍慢时，右上角的小呼吸点提示刷新。
- 只等后台任务的工作线不占经理的并行额度；即使额度已满，已登记的后台任务完成后也可以继续。
- 经理的限时允许可覆盖整棵工作线，剩余时间可以修改，也可随时撤销。新建会话会按已显示的权限发送，不再因已选的完全访问要求再次确认。
- Claude 回合结束时发送消息，如果引擎明确还没接收，消息会转到下一回合；没收到确认时会保留待发内容，避免重复发送。
- 修复 Windows 停止设备服务和引擎时长时间卡住的问题。GitHub 或飞书存储目录的权限设置失败时，其他设备功能仍可使用。
- 经理创建向导会等模型清单加载后再启用提交；加载失败可以重试。

## 0.54.0（2026-12-03）

- 远程设备忙时不再断线：SSH 心跳一时没有回音时，先确认主机还连得上，连得上就在侧栏标“响应慢”继续等（最多 60 秒），设备缓过来后照常使用；断线重连后，各处的重新读取分批发出，不再一下子压到设备上。
- 远程设备更快：SSH 连接启用压缩；会话列表、经理看板不再为每一行重读工作树和工具清单；工具截图存储移到独立线程，不再拖慢设备服务。
- 经理看板操作点下即生效：写入、建议的忽略与开始、追问与转交先显示结果，失败自动撤回；切换页签或经理时先显示上次的内容，后台更新只显示一条细进度条。
- 飞书消息进入经理收件箱时，机器人加的表情默认改为“敲键盘”；每个飞书应用可以在设置里换别的表情，或者不加。
- Antigravity：完全访问改用 agy 原生的 Auto 模式，支持回合中途插话；Litch 的会话说明作为系统提示传入，压缩使用 agy 的 /compact；换了账号后自动换新进程，新建会话不再报“没有模型”；登录正常时静默看门狗不再停掉回合。
- 停止或重启设备服务时，各 harness 会先收尾、关好数据库再退出（最多等 15 秒），被作废的审批不再让模型继续写下去。设备服务启动检查遇到正在写入的日志时不再起不来。
- 对话过程：系统回合各自收成一块、露出自己的结尾；回合中途插入的系统消息收在过程里；派出卡和交接卡默认一行。
- 文件预览：桌面可铺满工作区、收起文件树，图片支持灯箱查看；手机文件页按文档显示 Markdown。
- 停止回合后还有待发消息时，按回车会把待发消息和新消息按顺序一起发出。
- 同一台设备上的同一个目录不会再建出第二个项目；新建会话时手动改过的访问权限和位置，换项目后不再被覆盖。
- 全应用界面文字精简；上下文圆环恢复为 0.52.0 的样子，弹层不再列 Litch 工具加载明细；手机会话列表在设备上没有会话时不再显示“项目 0”；界面循环动画降帧，窗口不在前台时停止。

## 0.53.0（2026-11-30）

- 修复远程设备上的会话与本机之间复制文件时，SSH 连接悄悄失联后一直卡住的问题：没有回应的连接会被及时回收。同一台桌面重新连上后，之前批准的本机操作限时授权继续有效，不必重新批准。
- 经理在看板上提决策、记事项、提请求或写报告后，对话里给出可点击的编号（如 D-3），在桌面和手机上点开即可看到看板上的详情；对话里只写简短结论，不再复述正文。编号属于其他经理或已不存在时会给出提示。
- 飞书消息进入经理收件箱后，机器人立即在这条消息上加“OK”表情，经理处理完后移除；在可自由发言的群和私聊里，经理会先简短回应再开始处理。此功能需要飞书应用的新权限 `im:message.reactions:write_only`，可在飞书设置里点“补申请”添加。
- Claude 会话常驻工具大幅减少：Litch 自己的工具和说明明显精简，“工具按需加载”的自动模式也适用于自定义网关（ANTHROPIC_BASE_URL），只在关闭工具搜索、使用 Bedrock/Vertex/Foundry 或 Claude 3 模型时全部常驻。经理会话每次请求带的 Litch 内容约减少六成。
- 压缩之后、下一次请求之前，上下文用量标为估计值，不再把只含摘要的数字当成实际占用。
- 已归档对话页选中设备的会话数在复古浅色皮肤下更清晰。

## 0.52.0（2026-11-29）

- 无人值守的会话控制本机时不再卡住：文件复制（双向，最大 100 MiB）、Computer Use、执行桌面的内置浏览器和 Chrome 操作，会在对话里出现不阻塞的审批卡，批准后在后台执行或唤醒会话重试；已选过“总是允许”的直接放行。Litch 自身、敏感位置和登录照旧直接拒绝。
- 所有经理默认启用空闲自动压缩，不再要求绑定 GitHub 仓库。桌面和手机都可调整空闲时长和上下文占用阈值。
- 修复弹窗里的下拉框点不动的问题（共 14 处，包括新建子会话、配对、浏览器导入、harness 设置、飞书设置等）。
- 升级设备服务的弹窗可以按设备分别选择“不升级”“空闲时自动升级”或“立即升级”；本机进了弹窗后也等你点“应用选择”才升级。
- Antigravity 查询模型清单时不再在 agy 数据目录里留下空会话。
- 修复手机上展开经理建议卡时长简报来回闪烁的问题。

## 0.51.3（2026-11-27）

- 修复 Antigravity 新建对话的模型清单一直停在旧缓存的问题：现在每次打开新建页都向设备读取当前账号可用的全部模型和思考强度，更新 agy 或切换账号后重新打开即可看到；读取失败时不再显示过期的选项。

## 0.51.2（2026-11-27）

- 修复 Antigravity 会话回合结束后多开一轮收尾提醒、并因此弹出多余审批的问题：现在在原回合里收尾；回合已结束时迟到的审批请求，在默认权限下自动取消，不再打扰。
- 已归档对话页改版：可以按设备切换、即时搜索标题，列表按日期分组，长列表滚动时逐步加载。

## 0.51.1（2026-11-27）

- 修复 Android 上展开 7 天内创建的经理建议时应用闪退的问题；日期在中文界面下也按中文显示。
- 修复设备服务计划重启后，会话里刚向后台任务唤醒的回合插过话，就不再自动续接的问题。
- 修复经理长期有排队的子会话回报时，空闲压缩一直无法进行的问题；能立即送达的回报会先送达，工作线做完维护后，等着的经理也会被及时唤醒。

## 0.51.0（2026-11-26）

- 无人值守的经理和子会话在 Mac 上做有限的读写、列目录和非交互命令时，不再卡住回合：会话里显示“不阻塞 · 等你批准”的卡片，会话可以继续。24 小时内可在执行操作的 Mac 上选“仅允许本次”“限时允许”或“拒绝”；批准后作为会话的后台任务执行，可随时停止，完成、拒绝或到期的结果会送回原会话。侧栏和经理页会标出“待批准”。
- 已与这台 Mac 核对确认码并绑定的手机，可以直接在手机上为这些卡片选择同样三个选项；手机的答复带签名，Mac 核对通过后才执行。撤销手机后，它不能再答卡；其他桌面、未配对的手机只能查看卡片。
- 本机操作的限时允许只在批准它的那台 Mac 上生效，连接断开或应用重启后需要重新批准。

## 0.50.1（2026-11-25）

- 修复设备服务由系统自启动（Linux、macOS、Windows）时，升级后找不到 codex 等命令行工具的问题：自启服务现在会带上常用的安装位置，Windows 上与登录后的环境一致。
- 飞书应用绑定到 Claude Code 经理后，经理空闲时会自动装上飞书工具，无需手动重置；其他 harness 的经理仍需在经理页重置会话。
- 飞书创建向导会一并申请用户身份的权限；创建后如果仍有缺项，会自动补申请并提交新版本。
- 审批通过后如果发送失败，飞书审批卡片和 Litch 的审批详情会标出“已批准 · 发送失败”及原因。

## 0.50.0（2026-11-25）

- 飞书发言与审批（预览）：经理可以以机器人身份在已接入的群里发言，或私聊已绑定的人，支持文字、图片和文件，可以按成员名 @ 人。设为“审批发言”的群，发言会先冻结内容、等人批准后原样发出；桌面和手机的经理页新增“审批”页签，应用详情新增“发件”一节，可查看发言状态，或撤下尚未发出的发言。
- 飞书私聊绑定与卡片审批：未绑定的人私聊机器人时会收到配对码，你在应用详情的“私聊绑定”里确认后完成绑定；已绑定的人私聊会叫醒经理。审批人可以直接在飞书私聊收到的审批卡片上批准或拒绝。
- 飞书 lark-cli：经理和它的工作线可以用飞书官方命令行 lark-cli 调用文档、表格、多维表格、日程、任务、通讯录等其他飞书接口。设备首次使用时下载固定版本并核对校验和，请求经设备代理转发，令牌不离开设备；发消息、回复、群公告等对外发言同样经过发言权限，审批发言的群照常转审批。
- 飞书用户身份：已绑定的人本人在飞书里点同意授权后，Agent 可以以这个人的身份调用 lark-cli，能用到应用已开通的全部用户权限（不只是 Litch 申请的那些，比如读他能看的文档和他的全部会话、以他的名义发消息）；发言仍按群的发言规则走审批。授权只能由本人完成，设备会核对点同意的是否就是被邀请的人；授权可在“私聊绑定”里逐人撤销，连续 30 天没用自动失效。

## 0.49.0（2026-11-24）

- 审批卡新增“N 小时内允许所有动作”：按会话、按类别限时放行，MCP 工具审批可按服务放行；到期或撤销后恢复逐条审批，设备重启后仍然有效。表单填写、打开网址等需要你本人回答的请求照常询问。
- 看板上的普通 issue 改为全屏阅读页（桌面在控制台内打开，手机直接进入完整讨论页），返回后筛选和滚动位置保持不变。
- 普通 issue 会自动判断“下一步在谁”：列表和阅读页显示“待处理 / 进行中 / 可能卡住”及原因，待处理数量和角标只计算等你处理的项；判断有误时，经理可以纠正。
- 连续的系统回合（子会话回报、会话间消息、后台任务结束、定时任务、看板动态、目标续做等）在对话区收成一行，只显示最后一段结尾文字，展开后按时间查看每条消息和过程；你自己说的话会照常把它们隔开。
- 飞书接入（预览）：设备可以接入飞书自建应用，支持创建向导或手动填写 App ID / App Secret，提供长连接状态、能力检查和补申请；可以查看机器人所在的群，按群明确接入并设置发言方式、叫醒名单和保留天数，已接入群的消息会记录在设备上，支持补历史。叫醒名单里的人 @ 机器人或回复机器人时，消息会攒批送进经理的回合，经理可用飞书工具查看收件箱、群成员、历史记录和附件，经理控制台新增“飞书”页签；绑定飞书的经理按无人值守处理。经理在群里发言将在后续版本提供。
- 无人值守的经理及其工作线遇到提问或审批时，会当场拒绝并附上提示，不再一直等待。
- 空闲自动压缩扩展到 Claude Code 和 Pi 子会话，设置对所有经理开放。
- 修复部分 GitHub 待分拣项漏提醒经理的问题：已结束事项上新的 @ 仍会提醒；已提醒但未分拣的项有新触发时会再次提醒；触发内容被编辑或删除导致失效时，说明原因，并自动移到已处理。
- 外部请求收件箱的每一行显示实际触发人的 GitHub 登录名。
- 各 harness 自己运行的命令会带上 Litch 会话号，经理的 GitHub 身份注入对这些命令同样生效。
- 由系统自启动管理的本机或远程设备服务会在空闲时自动换上新版本。
- 受控 Chrome 页面打开新页面后，会把前台交还给原来的应用。
- 手机看板抽屉加高至屏幕的八成并加上遮罩，关联移到正文之后；桌面看板卡的关联位置也做了同样调整。

## 0.48.0（2026-11-23）

- 经理绑定了 GitHub 身份并开启凭据注入时，经理和它的工作线在任何目录下运行 gh 和访问 github.com 的 Git，都使用经理的 GitHub 身份（SSH 地址自动改用 HTTPS）；凭据失效或身份配置有误时命令直接报出原因，不再改用系统 gh 或系统 Git 凭据。
- 修复设备服务的 Git 包装在部分情况下反复拉起大量进程、耗尽内存的问题；普通 git 命令直接使用宿主 Git，GitHub 凭据与版本探测限制并发并复用结果。
- 经理看板上的文件关联在桌面和手机上都能直接打开，带行号的链接直接跳到对应行。
- 设置 → 内置浏览器新增“在系统浏览器中打开网页链接”开关（默认关闭），对对话、看板和侧面板中的网页链接生效。
- “加权限”提示只在缺少通知权限时显示；收件详情不再出现重复的恢复按钮；手机经理目录中一组只有一台设备时不再显示设备名；Chrome 网站审批卡更紧凑。
- 桌面和手机多处界面排版更紧凑：设备页引擎重启入口、经理决策卡尾、无人值守设置与受阻提示、归档只读条、配对对话框等。

## 0.47.0（2026-11-22）

### 中文

- GitHub 无人值守优先通过机器人通知发现 @ 提及、任务指派和评审请求，并保留仓库事件兜底；缺少通知权限时会提示降级，仍可接收请求。
- 修复修改经理规则或重置后，GitHub 请求被“工具待更新”挡住的问题；确需更新工具时显示原因和恢复入口，等待中的请求会保留。
- 外部请求完成或提交人工评审时，提醒经理在原 issue 或 PR 回复处理结果；收尾时核对回帖，遗漏时显示“未回原帖”，补回确认后清除。
- 完善外部请求 X-n 的状态跟进：受阻项显示等待原因，包括升级前已记录的原因；原帖已关闭或合并且已回帖时，提醒经理更新仍未收尾的看板状态，并修正列表角标与筛选结果不一致的问题。
- GitHub issue 或 PR 关闭、合并后，自动将尚未接单的待分拣项标为已处理，并取消未发送的提醒。
- 支持通过命令行导出、导入经理看板，便于迁移到其他设备；重复导入不会新增重复项。
- 无人值守的 Claude Code 经理在空闲 50 分钟且上下文超过 70% 时自动压缩，赶在提示缓存失效前减少额度消耗；默认开启，可在经理设置中关闭或调整时长与比例。
- 手机端默认折叠已结束的经理；“对话”页签放在首位，从目录进入时默认打开。
- 已归档会话不再重新出现在活动对话树或经理工作线列表中；可查看归档历史并恢复会话，继续发送消息。
- 手机配对出码时提示 SSH 跳板、别名和内网地址的直连风险，并提供设备的 Tailscale 地址候选。
- 设备 Chrome 设置更紧凑，连接成功后自动收起设置步骤，命令可完整复制。
- Chrome 内部页、网上应用店等受限标签不再混入可接管列表；接管失败时提供更明确的原因和操作提示。
- 修复 Codex 会话自动标题无法生成的问题，使用当前模型提供商生成标题，不覆盖手动命名。
- 远程命令默认执行时限延长至 10 分钟，最长可设为 60 分钟。
- 暂停桌面和手机的模型等级排序与派发等级限制，已保存的排序配置保留。

### English

- Unattended GitHub workflows now prioritize the bot’s notifications for mentions, assignments, and review requests, with repository events as a fallback. Missing notification permissions show a warning without stopping request collection.
- Fixed GitHub delivery getting stuck behind a tools-update check after manager rules were edited or the manager was reset. When an update is needed, Litch shows the reason and recovery actions while keeping queued requests.
- Managers are reminded to reply on the original issue or PR when completing an external request or handing it back for review. Closing checks flag missing result replies, and the warning clears once a reply is confirmed.
- Improved status tracking for external requests (X-n). Blocked items show their waiting reason, including reasons recorded before upgrading. Managers are reminded to finish board items after the linked GitHub thread closes or merges and a result reply is confirmed. List badges now match the selected filter.
- Unclaimed inbox items are automatically marked handled when their GitHub issue or PR closes or merges, and unsent reminders are canceled.
- Export and import manager boards from the command line to move them between devices. Importing the same board again does not create duplicates.
- Unattended Claude Code managers automatically compact their context after 50 minutes of inactivity when context usage exceeds 70%, reducing quota consumption before the prompt cache expires. This is enabled by default; turn it off or adjust the idle time and context threshold in manager settings.
- On mobile, finished managers are collapsed by default. Chat is the first manager tab and opens by default when entering from the Managers list.
- Archived conversations no longer reappear in the active conversation tree or manager workline list. Read their archived history or restore them to continue messaging.
- Phone pairing now warns about SSH jump hosts, aliases, and private addresses that may not be directly reachable from the phone, and offers the device’s Tailscale addresses as alternatives.
- Device Chrome settings are more compact, collapse setup steps after connecting, and let you copy complete commands.
- Restricted Chrome tabs, including internal pages and the Chrome Web Store, no longer appear in the list of claimable tabs. Failed claims provide clearer reasons and guidance.
- Fixed missing automatic Codex conversation titles. Titles use the active model provider and preserve names you set manually.
- Remote commands now have a default execution timeout of 10 minutes, configurable up to 60 minutes.
- Paused model ranking and model-rank limits for sub-session dispatch on desktop and mobile. Saved rankings are retained.

## 0.46.1（2026-11-21）

- 修复远程设备的“无人值守”页无法配置的问题，现在可管理 GitHub 身份、仓库、经理分配和设备服务自启。
- 修复机器人发布状态评论或添加反应后，经理接单被误判为原文已修改的问题；原始请求正文未变时可正常接单。

## 0.46.0（2026-11-21）

### 中文

- 新增 GitHub 无人值守：设备定时采集事件，有人 @ 机器人、指派任务、请求 review 或打上 `litch` 标签时，进入经理收件箱供分拣、接单或并入已有议题，并即时在 GitHub 回复接收或排队状态。
- GitHub 身份支持设备码授权；在设备详情的“无人值守”配置仓库与经理，在经理控制台的 GitHub 页签处理收件箱，在设置中登记 GitHub 账号。
- 支持设备服务开机自启；客户端断开后，设备仍可继续采集 GitHub 事件并通知经理。
- 无人值守就绪检查提供中英文诊断，点击“重新检查”后显示最新结果和身份提醒。
- 修复 AI 操作 Chrome 时标签组和扩展图标高频闪烁的问题；认领期间保持标记，交还、停止或断线时恢复。
- 修复 Mermaid 图放大后只显示屏幕中间一小块的问题，放大视图支持全窗口显示、缩放和平移。

### English

- Added unattended GitHub workflows: devices poll for mentions of the bot, assignments, review requests, and the `litch` label. Events enter the manager’s inbox for triage, acceptance, or merging into an existing issue, with immediate receipt or queue status comments on GitHub.
- Authorize GitHub identities with a device code. Configure repositories and managers under **Unattended** in device details, handle the inbox in the manager Console’s **GitHub** tab, and register your GitHub account in Settings.
- Device services can now start automatically. GitHub collection and manager notifications continue when the client disconnects.
- Unattended readiness checks now show localized diagnostics and display fresh results and identity warnings after rechecking.
- Fixed Chrome tab groups and the extension icon flickering during AI operations. Indicators remain stable while tabs are claimed and clear on release, stop, or disconnect.
- Fixed enlarged Mermaid diagrams being clipped to a small area in the middle of the screen. The viewer now fills the window and supports zooming and panning.

## 0.45.0（2026-11-20）

### 中文

- 新增远程 Linux 设备 Chrome 控制试用，默认关闭；同一会话可同时使用本机和远程设备的 Chrome，设备页提供状态和准备命令。
- 内置浏览器中的 AI 可直接认领你打开的标签，无需逐个审批，网站许可规则不变；你操作标签时立即交还控制。
- 修复本机发送的附件在历史消息中误报“请在发送文件的设备上打开”的问题。
- 修复来源会话已归档的经理建议卡无法开始的问题。

### English

- Added experimental Chrome control on remote Linux devices, off by default. A session can use Chrome on both this computer and a remote device, with status and setup commands on the device page.
- AI can now claim tabs you open in the built-in browser without approval for each tab. Site permissions still apply, and control returns immediately when you interact with a tab.
- Fixed attachments sent from this computer incorrectly asking you to open them on the sending device when viewed in message history.
- Fixed manager suggestions failing to start after their source session was archived.

## 0.44.1（2026-11-18）

### 中文

- 切换推理级别、模型等会话参数后立即保存生效，定时任务、回报唤醒等回合不再覆盖为旧值。
- 经理 Console 中决策、请你做和建议的回复框默认展开。
- 修复历史较多的设备上 Claude Code 启动超时失败的问题；设备列表中卡在启动中、启动失败或已停止的 harness 可直接重启。

### English

- Changes to reasoning effort, model, and other session settings now take effect immediately. Scheduled tasks and wake-ups from reports no longer restore older values.
- Reply fields for decisions, requests, and suggestions are now expanded by default in the manager Console.
- Fixed Claude Code startup timing out on devices with large histories. Restart a harness directly from the device list when it is stuck starting, fails to start, or has stopped.

## 0.44.0（2026-11-16）

### 中文

- 新增“远程设备运行任务时阻止本机休眠”选项，默认关闭；“运行任务时阻止休眠”只控制本机任务。
- 设置主页平铺所有设备，每个 harness 都有独立设置页；桌面和手机均支持。
- Windows 上 Codex 启动失败时显示具体原因；遇到启动锁目录权限问题，可在设备页确认后一键修复并重试。
- 修复重新打开会话时首屏工具图片缺失，以及折叠过程组中首次点击图片无法打开查看器的问题。
- 修复手机议题抽屉中建议详情空白、无法开始任务的问题。

### English

- Added an option to keep this computer awake while remote devices run tasks, off by default. The existing sleep prevention option now applies only to local tasks.
- Settings now lists all devices on its home page, with a separate settings page for each harness on desktop and mobile.
- Windows now shows the specific reason when Codex fails to start. For startup lock directory permission errors, confirm a repair on the device page to fix permissions and retry.
- Fixed tool images missing from the first screen after reopening a session, and the image viewer failing to open on the first click inside a collapsed process group.
- Fixed blank suggestion details and unavailable task actions in the mobile issue drawer.

## 0.43.1（2026-11-13）

### 中文

- 重新打开会话后，后台任务完成的通知会显示成一段原始 JSON 的用户消息；现在显示为“后台任务完成”事件。远程设备需要把设备服务更新到这个版本。

### English

- Fixed background task completion notifications appearing as user messages containing raw JSON after reopening a session. They now appear as “Background task completed” events. Update the device service on remote devices to this version.

## 0.43.0（2026-11-13）

### 中文

- 经理重置时可选择接班的 harness、模型和强度，也可设置派线默认值；桌面和手机均支持。
- 对话图片新增右键菜单，可在 Finder 或文件管理器中显示、保存和复制；远程设备图片可保存到本机，用户发送的图片和大图查看器同样支持。
- 本地分组可以收纳项目，支持从置顶区拖入或通过菜单加入。
- 从置顶区打开的会话也会出现在“最近”中。
- Chrome 工具会按当前网站许可处理页面动态加载的新来源（例如 iframe），减少重复授权和错误。
- 修复 Codex 会话提示“expected active turn id … but found …”后无法停止或继续对话的问题。
- 后台任务完成结果可在当前回合进行中即时送达，无须等回合结束。

### English

- Choose the successor harness, model, and reasoning effort when resetting a manager, and configure defaults for new worklines on desktop and mobile.
- Transcript images now have a context menu to reveal, save, or copy them. Save remote images to your computer, with the same actions available for your own images and in the full-size viewer.
- Local groups can now contain projects. Drag projects from Pins into a group or add them from the menu.
- Sessions opened from Pins now also appear in Recent.
- Chrome tools apply the current site permission to dynamically loaded origins, such as iframes, reducing repeated permission prompts and errors.
- Fixed Codex sessions becoming impossible to stop or continue after an “expected active turn id … but found …” error.
- Background task results now arrive during an active turn instead of waiting for the turn to finish.

## 0.42.0（2026-11-12）

- 桌面侧栏新增“+”菜单，可新建对话、添加项目、本地分组和设备；空白处右键也可打开。分组移到侧栏最外层，组内经理保留经理框，收起时显示子会话数量。
- 桌面和手机文件页支持浏览项目外目录、返回上一级或设备主目录；显式打开软链接可前往真实目标并查看原始路径。
- 两端文件页支持短音视频预览，手机可将设备文件另存到本机；改进文件读取边界和缓存回收。
- 修复 Chrome 跨会话交还后仍显示占用的问题，空闲控制可自动回收，占用提示显示会话标题，并清理残留的代理指针。
- 离线时仍可添加和编辑附件草稿；压缩期间发送的消息会在压缩结束后自动送出，压缩请求失败时也可恢复投递。
- 命令过程行改用状态图标，长命令可展开查看和复制完整内容，运行中也可展开查看已产生的输出。
- 经理看板支持 Mermaid 图表，复制、放大改为图标按钮；文件查看器的技术详情收进信息图标浮层。
- 重做经理看板的类别和状态筛选，支持类型多选、窄屏筛选入口和清除条件；修复概览类别计数跳到错误列表的问题。
- 经理看板长卡片的操作栏可随卡片吸附在可视区域底部，五类卡片统一操作布局；建议卡的次要操作收进“⋯”，类别分段在窄窗口保持单行。
- 决策和建议卡的补充说明默认收起，按需展开；手机未审核建议直接显示正文和操作，改进英文按钮及选中态图标的可见性。
- 经理报告默认开启跟进，用户评论可以唤醒经理；显式暂停和经理自己的评论不会触发唤醒。
- 确认或直接发送文字评论后，焦点回到会话输入框末尾；发送失败回填评论时也恢复焦点，手机评论、补充说明和回复输入框随内容自动增高。
- 修复手机看板打开关联文件后返回时关联区自动收起的问题，保留卡片展开状态和阅读位置。
- 修复 Markdown 显式链接被再次识别成文件路径、产生嵌套链接的问题；链接错误弹层改为纵向布局，技术详情默认折叠。

## 0.41.0（2026-11-11）

- 添加远程设备时，桌面和手机可一键安装、启动并连接设备服务；失败时显示具体原因并提供手动命令。
- 浏览器上传支持直接选择上传按钮或区域，兼容隐藏和动态创建的文件框；系统原生窗口可结合 Computer Use 操作。
- 远程会话可向内置浏览器和 Chrome 上传会话所在设备上的文件。
- 网页链接新增右键菜单，可复制链接或选择系统、内置浏览器；手机支持长按复制或在系统浏览器打开。
- 跨 harness 比较模型等级改为独立开关，默认关闭；自定义排序不再自动限制其他 harness。
- 重做桌面和手机的模型等级排序页，支持分组、拖动和菜单调级，并明确展示未分级模型及读取失败原因。
- 建议卡和派子会话越级时显示具体原因，可改用允许的模型或前往设置调整；经理默认模型设置支持即时越级提示。
- 经理页新增待办卡片，修复 Claude 将系统待办提醒复述到对话正文的问题。
- 经理讨论抽屉集中展示讨论，条目正文可按需查看；桌面和手机采用一致的操作方式。
- 修复历史较长的会话无法开始或恢复定时任务；失败通知显示时间与原因，并打开任务运行记录。
- 修复经理看板在问题较多时卡顿、请求超时的问题。
- 手机长按菜单的“选择文字”恢复为在原消息上直接选字。

## 0.40.0（2026-11-10）

- 新对话的项目选择器支持按名称和完整路径搜索，桌面和手机使用相同规则。
- 修复 Codex 等引擎没有可读推理摘要时显示空白思考步骤、覆盖过程汇总标题的问题。
- 内置浏览器与 Chrome 可使用任务已授权的凭据直接登录，移除密码、验证码和支付信息的输入禁令。
- 收紧桌面侧栏会话树的留白，统一展开箭头、状态记号、设备色条和子会话的对齐，修复选中行的叠线并调整经理标记大小。
- 置顶项目展开后先显示 5 个对话，支持显示更多和收起；搜索或通知定位时自动显示目标对话。

## 0.39.0（2026-11-10）

- 新增子会话模型等级上限；桌面和手机可在设备设置中调整模型等级排序。
- Claude 工具支持按需加载，可选择自动、开启或关闭，并覆盖指定工具；外部传入的动态工具也可声明按需加载。
- 完全访问模式下，内置浏览器和 Chrome 的网站权限、下载与登录提示不再阻塞 Agent；需要用户登录时立即返回并给出非阻塞提示。
- 移除代理“替你登录”及手机代填批准；保留用户自行保存密码和自动填充。
- 手机点击“评论这条消息”直接打开整条消息的评论框，“选择文字”继续提供全文选字。
- 修复切回前台或重连同步期间插队发送丢失、插队消息变成排队的问题，并显示同步与压缩状态。
- 修复手机经理控制台加载后整片空白的问题；加载、失败和空列表提示保持可见，状态过滤行常驻。
- 修复经理看板编号链接跳到错误状态标签、条目收起后消失的问题；桌面和手机按目标实际状态定位。
- 子会话回报点击“立即处理”后立即显示进度，读取子线状态更快，切页后仍保留失败和重试入口。
- 会话和设备菜单支持标为已读与全部标为已读，覆盖子会话和工作线；已读状态在桌面和手机之间同步。
- Claude 安全策略拦截会显示为回合失败，并保留原文与侧栏错误提示。
- 长会话的后台续跑与唤醒不再因读取历史过慢而误报“CLI 已退出”；接入窗口结束时明确说明状态。
- 修复设备服务停止或升级时的偶发报错和连接清理卡住问题。
- 建议卡支持开始前补充说明；确认后立即显示启动进度，失败时可重试。
- 补齐经理完整讨论页的决策提交操作，简化活动记录，并改进桌面和手机的讨论布局。
- 远程设备服务支持尚未安装新版时强制升级，升级方式默认选择空闲时升级。
- 设备服务计划重启或升级后，带后台任务或看护的会话也纳入自动恢复，并提醒核对后台结果。
- 侧栏置顶、最近、未读里不属于项目的会话，色条与项目对齐；置顶里的项目首次默认收起并记住展开状态；手机最近、未读里的项目也可以折叠。

## 0.38.2

- Claude 会话里，外部通过动态工具传入的工具，可以声明按需加载，不再一律常驻。

## 0.38.1（2026-11-09）

- 修复经理或工作线读取超长子会话历史时连接断开、无限重试，并导致新会话也无法连接的问题。
- Claude 子代理详情显示完整分派任务，桌面和手机均可滚动查看。
- 桌面上下文窗口大小未知时，仍显示已报告的 token 用量。
- 修复 Codex 等待后台命令或 CI 时未登记续跑、回合结束后无法继续跟进的问题。
- 修复 Antigravity 等会话的右键菜单被裁切、归档选项不可见的问题。
- 桌面侧栏的定时任务小时钟可直接打开任务详情，并支持键盘操作；桌面和手机会话行省去重复的设备名。
- 决策、请你做等页签默认显示开放内容，报告默认显示未读；建议页默认显示待开始。对应筛选项排第一，全部排最后，保留用户已选的筛选条件。

## 0.38.0（2026-11-08）

### 新增功能

- 经理看板支持 issue：集中查看议题、决策、建议、请你做和报告，支持评论、状态与跟进管理、未读提示及完整讨论页。
- issue 页签支持类型多选，默认显示 X-n；开启过讨论的决策、建议、请求和报告可加入列表，桌面和手机分别记住各页签的过滤与排序。
- 看板评论、追问和答复支持回车发送、Shift+回车换行；多行编辑支持 Cmd/Ctrl+回车提交，并防止输入法误发送和重复提交。

### 改进

- 浏览器与电脑操作的完整说明改为按需读取的技能，减少会话中的重复说明；不支持原生技能的引擎仍可读取操作指南。
- Antigravity 登录一律使用复制链接，支持取消和超时提示；移除 Gemini Enterprise 登录按钮，当前 agy 登录流程仅支持 Google 个人账号。
- Antigravity 首次使用即可选择模型和推理强度。ACP 完全访问模式自动批准当前会话的工具请求，切回原生模式后恢复审批，权限展示和命令审批文案更清楚。
- 建议卡继承经理的新工作树设置，开始前检查目录；工作线提出建议后自动通知经理审核。
- 减少电脑操作抢占前台，改善浏览器控制恢复、失效页面引用提示，并精简观察结果。

### 修复

- 修复 ACP 回合结束后的回答丢失；Antigravity 子任务的新结果继续追加到对话，避免重复旧回答。
- 修复已归档工作线的建议无法开始新工作线的问题。
- 修复建议已经审核或处理后，经理仍收到重复审核提醒的问题。
- 修复经理控制台过滤条件覆盖加载更多结果的问题；新客户端连接旧设备时保留 X-n 列表，避免不支持的讨论字段导致报错。
- 修复侧栏设备色条与子会话展开箭头重叠。
- 修复启用浏览器工具后 Codex 因说明过长而无法创建会话的问题。

## 0.37.0（2026-11-08）

### 新增功能

- 经理看板的建议卡重新设计：和决策同一种卡，卡头显示短编号和标题；收起时显示背景首句，展开后来源、设备、目录和时间排成一行，背景、任务分段显示，长内容先折起；桌面和手机同步。
- 经理设定移到看板“概览”末尾的卡片，保留换行和 Markdown 格式，长内容可展开全文，卡上可直接编辑。
- 从经理看板的建议来源、决策、事项等链接打开会话后，可用后退按钮、快捷键、鼠标侧键或手机返回回到原来的看板标签和滚动位置。
- 设备服务支持强制重启（本机和远程），远程设备已装好新版时可强制升级；重启前正在运行的回合在新服务启动后自动继续，对话中显示“重启后自动继续”。
- Antigravity 显示订阅额度：桌面用量圆环弹层和手机“用量与额度”页按模型组列出 5 小时与每周的已用比例和重置时间。

### 改进

- 停止和应用消息编辑时立即显示等待状态并禁止重复提交，超时和失败明确提示；Claude 大历史回退只读取切口，编辑插话后只补回被截断的回合。
- 缩短长会话编辑后清理历史的界面阻塞，并减少桌面发送、停止时对历史通知和会话卡片的重复渲染。
- 自动更新在已下载、待重启时仍会继续检查；发现更高版本后在后台下载并校验，成功后替换待装包，下载期间和失败后原来的安装入口仍可用。
- 有运行中子会话的会话现在不能归档：桌面、手机、经理看板和归档工具统一提示先停止子会话，并列出会话名称。
- 手机用量环移入“+”菜单，直接显示用量与百分比，点击查看详情，为输入框留出空间。
- 桌面对话图片以全窗半透明深色遮罩查看，点击空白处关闭，拖动或缩放不会误关；保留原有工具栏。
- 手机全屏图片支持双指缩放、双击放大，单击直接关闭，手势松手不会误判为单击。
- Claude 跨供应商切换仅在上下文占用超过 50% 时提醒先压缩，占用未知或不超过 50% 时直接切换。

### 修复

- 修复工作线提出的建议不出现在经理看板默认列表、开始后挂到来源工作线下的问题；现在统一作为经理直属工作线创建并计入并发限制，桌面和手机保留建议来源。
- 修复 Chrome 在后台标签、被遮挡或最小化的窗口中点击和输入返回“未派发”的问题，页面不绘制时不再阻塞输入。
- 修复 Android 输入框在原生重新布局后按单行文字收窄；空闲发送和运行插话始终撑满可用宽度。
- 修复 Claude 冷启动压缩误把后台任务通知当成结束的问题，压缩期间不接受插话；压缩失败不再显示已完成。
- 修复在“建议”窗口里按 Esc 或取消“编辑后开始”时连带关掉整个建议窗口的问题。
- 修复经理看板宽度约 560 时事项的关联列表没有靠右排列的问题。

## 0.36.0（2026-11-07）

### 新增功能

- 对话里显示 AI 读取的图片：工具摘要旁出现缩略图，点开可全屏查看、前后切换和缩放；桌面和手机都支持，可在设备隐私设置中关闭。
- 内置浏览器支持受控下载：用户标签自动保存到系统“下载”，代理标签逐文件审批；保留一次性请求、显示进度与保存位置、同名不覆盖，临时下载受容量和时限限制并自动清理。
- Antigravity 可在设备上检测并一键安装官方 CLI；通用 ACP 入口改名为“其他 ACP Agent”，用于接入 Gemini、Qwen 或自定义命令。
- 经理看板的“请你做”请求可忽略并填写选填理由；桌面和手机独立显示已忽略状态，经理收到明确答复，待处理及历史筛选同步更新。

### 改进

- Chrome 控制改为一个总开关加远程设备范围：开启后不再单独审批 Chrome 实例和标签，页面访问只受站点许可约束；登录、密码和支付规则不变。
- Chrome 本地文件上传改为分块传送文件内容，无需“允许访问文件网址”；支持文件输入框和拖放区域，每次最多 32 个文件、总计 512 MiB。失败时明确提示由用户在页面选择文件。
- Chrome 后台标签的点击和输入不再需要切到前台，新标签在后台打开，登录等待也不抢焦点；操作结果区分是否已派发和页面是否变化，不再把派发当作业务成功。
- Chrome 标签列表标出最后获得焦点窗口中的活动标签；用户说“这个页面”或“当前标签”时，代理可优先认领对应页面。
- 桌面和手机建议卡默认显示背景首句摘要，完整简报按需展开。
- 经理自行发现、用户尚未要求的工作默认生成建议卡，用户已交代的工作仍直接开线；工作线也可为任务外发现提卡，提卡不打断经理。
- 经理自己提出的建议卡保留开始新工作线、编辑后开始和忽略，移除“在这里做”。
- 文件面板自动对账：展开目录中的新增、删除和重命名自动更新，当前预览随文件改写重新读取，窗口重新获得焦点时补读一次。
- 手机界面统一换成图标与图形记号，三种皮肤区分更清楚；经理看板、会话列表、设置等页的按钮、加载态和错误提示统一。
- iOS 的 AI 数据同意改为首次启动时明确选择，发送不再等待同意框；Android 继续直接发送。

### 修复

- 修复 Claude、Pi、OpenCode 等入口的回答文字随回合结束被收起的问题，只有工具步骤收起。
- 修复终端断线或输入发送失败后残缺输入继续执行的问题：终端暂停输入并提示，确认后再恢复。
- 修复切换会话后侧栏的运行、等待与后台任务标识不再更新的问题。
- 修复经理侧栏草稿的幽灵计数；草稿数量可跳到提交条，决策更新后保留选项和文字待确认。
- 修复新版 Gemini CLI 的 Litch 工具调用识别，不再多出一次 Gemini 侧的审批。
- 修复 Windows Computer Use 在停止、Esc 或回合结束后仍继续执行已派发输入的问题。
- Android 正式包不再接受测试用深链。

## 0.35.1（2026-11-07）

### 修复

- 修复手机输入框越来越窄、输入多行时不自动增高的问题。
- Android 不再弹出 AI 数据去向说明，设置中新增隐私政策入口；iOS 上同一设备和服务同意一次后不再重复询问。
- 手机暂时移除跨设备的全局置顶和本机分组，设备内原有的置顶和分区照常可用；桌面不受影响。

## 0.35.0（2026-11-07）

### 新增功能

- 全局置顶与本机分组：侧栏顶部的置顶区汇总所有设备的置顶对话和项目，可拖动或上移下移排序；本机分组可新建、改名、删除和排序，成员可混装不同设备的会话，从会话菜单“加入本机分组”。手机和平板首页同样提供置顶、本机分组、最近与未读，长按管理分组。
- 对话里直接显示图片：回答中的 `![说明](路径或地址)` 在桌面和手机上显示缩略图，点开可放大；桌面支持缩放、拖动、切换上下张、复制、保存和在文件管理器中定位，手机支持双指缩放。网页图片由会话所在设备下载，不带 Cookie 和来源信息，只连接公网地址。
- 输入框里 @ 的会话显示为标签：光标不会进入标签，退格整体删除，撤销、复制和粘贴都保留会话；排队消息、编辑已发消息和手机输入框同样适用，草稿重开后标签仍在。
- iPad 与 Android 平板按窗口宽度自动分栏：左侧为设备、会话或经理目录，右侧为对话；更宽时打开终端、文件、差异等工具会在右侧并排显示。旋转或分屏时草稿和阅读位置保留；外接键盘按 Enter 发送、Shift+Enter 换行。
- 手机首次向 AI 服务发起操作前会说明消息、附件和会话上下文的数据去向，可取消；同意按设备与服务保存，可在设置中撤回。
- 应用更新后提示逐台升级设备服务：本机空闲时自动换上新版本，忙时可选择不升级、空闲时自动升级或强制升级；远程设备可选择空闲时自动升级，等待状态在设备详情中显示并可取消。

### 改进

- 手机扫码连接前，如果地址可能属于 Tailscale，会先确认当前 tailnet，或引导登录、更换账号、直接连接。
- 手机配对前先验证 SSH 入口能否执行配对命令，并分别提示网络不通、钥匙无法写入和命令执行失败；地址修改后自动重新检查。
- 手机设备列表优先完整显示设备名称，过长时截断。
- 手机设置新增“反馈或举报内容”和“第三方许可”入口；隐私查询、删除请求及内容举报可发邮件至 admin@datawake.cc。
- 会话输入区持续显示 harness 不可用的原因和下一步（安装、启用、升级或重启），恢复后自动收起；设备断线时显示连接提示。
- 经理侧栏的经理行改用设备色块，与普通对话对齐。
- `litch_sessions.list` 默认排除已归档会话，每条记录增加归档状态；可用 `archived: "only"` 或 `"include"` 查找归档会话。

### 修复

- 修复经理工作线并发受普通会话默认上限限制的问题，改以经理设置为准，超限时说明当前数量与限制来源。
- 经理看板帖子的追问输入框随内容自动增高，达到上限后滚动。
- 修复内置浏览器退出或更新应用后丢失登录状态的问题。
- 修复内置浏览器登录交接后多出一张“标签已关掉”提示的问题。
- 修复 macOS Computer Use 漏收键鼠释放事件后一直误报输入占用的问题。
- 修复桌面和手机看板编号链接沿用旧筛选、定位不到对象的问题。
- 修复对话正在工作时侧栏工作线缺少运行标识的问题。
- 修复手机提问卡片在键盘弹起后输入框被裁切的问题。
- 修复手机讨论抽屉遮挡数据同意框的问题。
- 修复手机评论弹窗在键盘打开后内容滚出视口的问题；弹窗中需要数据同意时在当前弹窗上方显示，取消同意后保留编辑内容。
- 修复手机端配对页按钮被键盘遮挡、会话引用长按误跳转的问题。

## 0.34.1（2026-11-06）

### 修复

- 修复长用户消息截断后缺少展开入口的问题，支持展开全文和重新收起。
- 修复扫码配对误判主机密钥的问题；密钥不一致或无法确认时，展示指纹并在用户确认后生成配对码。

## 0.34.0（2026-11-05）

### 新增功能

- 本机文件和附件可直接“在 Finder 中打开”或“在文件管理器中打开”，定位到所在目录；远程文件仍可另存到本地。
- 本机设备详情新增重启入口，等待更新时可选择“立即换上”，确认后中断当前工作并启动新版本。
- Chrome 设置新增站点权限，可按本回合、本会话或一直允许保存授权，并管理信任所有网站和黑名单。
- Chrome 设置新增商店安装入口，自动准备连接并显示扩展连接状态，同时保留手动安装方式。

### 改进

- Android 内嵌 Tailscale 登录会自动打开浏览器，返回应用后自动核对状态，重开应用可恢复已保存的节点。
- Android 设备连接默认自动选择系统网络或内嵌 Tailscale，也可指定总是或从不使用内嵌网络，并显示实际连接路径。
- Computer Use 与日常操作更容易共用电脑：查看窗口、移动鼠标和滚动不再中止操作，前台输入冲突只影响当前一步，按 Esc 或停止按钮可随时让它停下。

### 修复

- 修复手机经理对话重新进入时丢失阅读位置的问题，返回时恢复原消息位置，原先在底部则继续跟随最新消息。
- 修复侧栏项目未读数与展开后的会话树不一致、未读子会话被折叠隐藏的问题。
- 修复设备服务升级或计划重启后，子会话和运行中的经理回合未自动恢复的问题，恢复后的子会话结果继续回报原会话。
- 修复 Android 内嵌 Tailscale 切换网络后连接不恢复的问题，并区分等待管理员批准、节点恢复中和网络连接失败等状态。

## 0.33.0（2026-11-05）

### 新增功能

- Android 内嵌 Tailscale 网络，可按设备启用，通过 MagicDNS 或 tailnet IP 连接远程设备，并支持自建 Headscale 控制服务器，无需占用系统 VPN；在设置中登录 Tailscale，添加设备时有引导。
- 桌面和手机自动保存未发送的草稿图片，退出后重新打开仍可继续编辑和发送。
- Computer Use 操作 Litch 自身时需要你授权，可选仅本次、本对话内、24 小时内对所有对话，授权可以在设置里撤销，也可以用已配对的手机批准。

### 改进

- 经理概览集中展示决策、请你做、报告和建议的数量，可直接跳转对应列表；现状按“正在做、等你、接下来”分节呈现。
- 经理概览不再显示时间线，桌面经理事项移至独立页签，手机经理事项收至底部，信息更集中。
- 经理看板记住各页签的展开状态与滚动位置，切换后回到原处。
- 决策页新增“下一个”，依次展开尚待答复的决策并定位到卡片顶部。
- 经理和工作线对话中的有效看板编号可直接打开对应决策、事项、请求、报告或建议。
- “请你做”卡片的完成和回复按钮直接提交当前卡片，提交成功后清除该卡草稿。
- 对话中的回报、经理更新、跨会话消息和任务简报采用紧凑布局，展开后支持 Markdown 和文件链接。

### 修复

- 修复停止后旧回合状态阻塞待发消息，以及迟到的空闲通知导致后续消息一直排队的问题。
- 修复新建会话进入对话页时正文和提问卡短暂消失、首个计划问题无法正常作答的问题。
- 修复 Android 看板、设置和长表单被键盘遮挡的问题，保持主要操作可见，支持滚动收起键盘和多行输入框内滚动。

## 0.32.1（2026-11-04）

- 修复经理重置时会话被锁住的问题：只等待当前回合结束，后台任务不再阻塞重置。
- 等待重置期间仍可查看会话和附件；可手动取消重置，发送消息或插话也会自动取消，保留本次消息。
- 设备服务重启后自动继续经理重置，桌面与手机自动恢复会话订阅。

## 0.32.0（2026-11-04）

- Chrome 按会话分组标签，显示 AI 操作标记并自动修复分组；内置浏览器与 Chrome 支持批量动作。
- ACP 补齐会话控制、表单征询和子代理能力，桌面与手机按每个会话的实际后端呈现功能。
- 新增 Antigravity 入口，支持官方 ACP 订阅和 API Key；桌面与手机支持查看登录状态、登录和退出。
- 经理可代答或撤回自己子树的异步和收尾问题，立即清除桌面、手机的待答提示；原题保留处理记录，用户可重新回答覆盖。
- 决策讨论可转交经理；经理更新决策后，输入框恢复可编辑。
- 看板卡片整张可点击展开，展开、收起和移除时增加过渡动画。
- 输入框中待发送的图片可点击预览。
- 修复计划模式下新建会话失败，以及滚轮切回会话时首帧位置跳动的问题。
- 同一设备装有多份 harness CLI 时自动选择版本最高的一份，设备详情显示实际路径及候选。
- Claude Code 低于 2.1.299 时，配置了压缩窗口的会话仍可运行，并提示该设置未生效。

## 0.31.1（2026-11-04）

- 决策卡收起时显示草稿摘要和状态，提交条固定在列表底部，手机也能批量提交。
- 从“最近”打开经理对话不再跳到经理页，切换导航树不改变正在看的会话。
- 修复切换导航树时可能取消正在打开的会话的问题。

## 0.31.0（2026-11-04）

- “请你做”等控制台卡片改为原地展开，整张卡头都可点击。
- 关联链接去掉重复显示，文件、会话、提交等关联可以点开，打不开时有提示。
- 发送的文件显示为文件卡片；会话能访问本机时直接引用路径，否则上传到目标设备。上传附件保留 30 天，清理后在卡片上提示。
- 浏览器页面打开新标签时自动切换到新标签。
- 回答操作与回合状态合并为一行；运行中的过程区不再因提前出现回答而收起。
- 修复问题作答后答复被原卡片隐藏的问题，保留作答位置。
- 远程设备升级前检查磁盘空间；空间不足时在界面直接显示原因，避免下载、解压到一半失败。
- 恢复旧会话或重置经理时，按当前设备开关补齐客户端工具。
- 从侧栏、最近会话等入口打开经理，统一进入带看板的经理工作台。

## 0.30.1（2026-11-03）

- 设备服务未升级时，输入框不再显示“读取失败”，底栏保持单行。

## 0.30.0（2026-11-03）

### 文件与远程操作

- 修复对话中的文件链接，统一桌面和手机的路径解析，扩大可读范围，支持打开目录。
- 文件树和预览随磁盘变化自动刷新；远程文件可以另存到本地。
- 桌面和手机共用目录选择器，新建经理时逐步校验目录和参数，避免无效配置进入下一步。
- Windows 桌面端支持代理远程操作本机文件。

### 通知、权限与工具

- 系统通知显示回答正文，会话未打开时也能收到完成摘要；点击侧栏经理时保留列表位置。
- 新建对话按设备、实际目录和引擎分别记住访问权限，桌面与手机共用；切换引擎不沿用其他引擎的权限。设备服务过旧、读取或保存失败时明确提示，仍按所选权限新建；读取失败可重试，重连后自动恢复。
- 浏览器、Computer Use 和「操作这台电脑」工具统一遵循设备设置，经理、子会话和从手机创建的会话也会加载；补齐经理和子会话的定时任务工具。
- @ 会话候选、定时任务目标和应用图标未读数纳入经理与工作线；手机「最近」支持显示、收起子对话。
- 修复大块 Base64 数据校验导致的栈溢出。

### 构建与验证

- 改进桌面滚动、文件刷新等自动验收的取样稳定性，增加夜间检查监测和基础设施失败恢复机制；自动恢复默认关闭。

### 经理与工作线

- 经理看板按页加载，首屏只取摘要，减少打开大型看板时的等待。
- 修复经理的推理强度、分叉、结束后只读及任务卡开关边界；关闭普通子会话功能不影响经理派发工作线。
- 手机经理页的“⋯”菜单新增「重置经理会话」，能力落后时显示等待色记号；复用桌面端二次确认及有损交接说明，取消不执行，重置期间禁止重复提交。
- 手机经理页改成工作台：页签“对话 · 控制台 · 工作线 · 概览”，默认落在和经理的对话，切页签时对话、草稿和滚动位置都保留；新增工作线列表（状态、分支、没验项，已合并的收起），工作线会话页副标题“↰ 经理名”一点回到经理；对话里点 D-n 等编号就地拉起半屏议题卡作答；经理事项并入概览，首页「最近」的经理行带“经理”标签。
- 经理页新增「重置经理会话」和能力更新提示，点击后统一二次确认。Claude 保留原会话与完整历史，在下一轮加载新工具和指令；其他引擎先生成交接摘要，再新建同引擎会话接手原看板与工作线。旧经理对话保留为只读历史，回报在重置期间排队，提交前失败不改变经理绑定。

## 0.29.0（2026-11-02）

### 经理与工作线

- 控制台讨论移到桌面看板底部分屏，可调整并记住高度，支持 Esc 关闭和返回卡片；手机使用可拖到全屏的半屏抽屉。卡片保留讨论入口、回复数与新回复记号。
- 看板跟随对话字号，追问支持回车发送、收起帖子和讨论、直接续问；新建经理记住上次成功创建的参数，并恢复项目与目录、检查已失效的选择。
- 决策可以忽略并撤销忽略，不再计入待处理或提醒；经理只能在情况变化时写明理由重新打开。议题在别处结束后，未提交草稿不再计数或随提交发出，卡片上仍可查看、丢弃；重新打开后恢复草稿。
- 答复决策后保持控制台位置并接续待处理列表焦点。经理及工作线纳入「最近」「未读」，切换视图保留原来的选中来源。
- 经理临时追问可读取所属经理和有效工作线（包括跨引擎后代），并可在起始仓库内调用 Git，支持读写与联网；修复 Linux/macOS 查询失败。其他会话仍不在可操作范围内。
- 旧设备服务上的决策答复可以正常提交；不支持的追问、交付、报告已阅及忽略等入口禁用并说明原因，引导升级设备服务，桌面与手机一致。

### 长会话与消息发送

- 长会话先载入最近十个回合，向上翻页再读取更早历史；对话内搜索会逐页补齐。Claude 服务端按页读取，旧设备仍可完整载入；修复远程大回包持续传输时被心跳误判为断线。
- 桌面上下键历史保存本机输入框实际提交的原文，每会话保留最近 100 条；停止待发、发送失败和新建会话首句都可找回。系统通知、跨端消息及技能或命令展开不再混入，不回填升级前或其他客户端的历史。
- 上一条消息仍在发送时再次按回车也会接住，按发送方式排队或插入当前回合。修复回合号尚未返回时无法停止、停止后仍插入，以及迟到失败重复恢复输入的问题。
- 停止后的待发托盘提供全部发送及逐条发送、编辑、移除；有新输入时可选择连同待发一起发送。发送与立即插入使用不同图标，消息交付状态改为紧凑记号。
- 修复读完最后一个未读子会话时整棵树立即消失：保持原位与展开状态并恢复已读样式，切换其他树或离开对话后才移出。

### 桌面与手机界面

- 桌面设置与设备详情改为模态窗口，增加导航历史和自动定位开关；建议及定时任务窗口按内容定高。对话内查找栏收紧到右上角，定时任务列表明确显示上次、下次运行与未读徽标。
- 侧栏经理与普通对话使用一致的树层级，工作线默认折叠；「进行中」「已结束」分组可折叠，经理记号带细框便于识别。
- 手机首页增加「最近」会话组；设置中的单选项改为一行选择，建议任务保留两个主要操作，无法启动时禁用按钮并说明原因。
- 手机输入区的模型、强度、速度、权限与计划模式收进「+」，上下文用量改为圆环，定时任务来源移到标题栏。复制消息收进长按菜单，发送与停止使用圆形按钮。
- 手机过程摘要合为一行，后台任务使用紧凑胶囊；步骤间在活动行显示「正在工作」和用时。任务卡开关每台设备汇总为一行，待发「全部发送」按钮扩大点击区域。

### 引擎与稳定性

- 修复原生 Codex 子会话、提案和经理工作线创建时覆盖工具清单，导致后台任务登记被误判为未安装；更新经理规则时保留已安装工具和后台接续指令。已有异常记录不自动补装，需要新建会话。
- Codex 后台自动继续明确要求 0.163.0 及以上；旧版本显示升级提示，后台任务页说明版本或登记工具限制。等待一次消息、邮件或构建完成后退出的有限命令需要登记，常驻服务与无限监听不登记。
- 修复原生 Codex 的分页历史暂时不可读时恢复失败，对上游暂不支持读取的错误进行有限重试。
- 修复 OpenCode 启动、恢复时偶发的健康检查连接重置，避免重启后复用旧进程连接。
- 修复 Claude Code 手动压缩后，后台通知接续回合偶尔仍沿用只读权限、拒绝写文件的问题。

## 0.28.2（2026-11-02）

- 修复 0.28.0、0.28.1 的设备服务在第一次启动时把 0.27.x 的设备库删掉重建的问题：项目、会话归属、分组和置顶会全部丢失。现在改为保留原库逐级升级；遇到无法识别的旧库会拒绝打开并保留原文件，不再删除

## 0.28.1（2026-11-02）

- 修复 macOS 上从 0.27.x 自动更新到 0.28.0 一直装不上的问题：应用里的部分第三方许可文件是只读的，更新程序替换应用时失败并退回旧版。打包时会拦下这类文件
- 在 Homebrew 的 Go 下构建适配器时也能找到 Go 的许可文件

## 0.28.0（2026-11-02）

- 经理页新增“控制台”，与概览、经理事项并列：决策、建议、请你做（`R-n`）和报告四类议题集中处理。每个议题可以直接追问经理，答复、交付和追问在同一处草稿里一起提交；已答的决策可修改答案，已关闭的可重新打开，原帖修改留有历史。报告未读不计入待处理合计。看板可隐藏或拖动调宽，事项与决策带 `I-n`、`D-n` 编号，说明里引用编号可直接跳转；手机端也有控制台入口
- 经理可按任务为工作线单独指定工作树或共享目录；工作线只在有重大变更、重大发现或需要决策时才中途回报
- 桌面侧栏新增“未读”“最近”两组：未读沿用新结果标记；连续在前台查看满 5 秒或有过操作的对话进入“最近”。两组可分别收起、按项目聚合、调整默认条数
- 对话内查找（`Cmd/Ctrl+F`）：搜索已读取的消息、回答、过程说明、代码块和卡片文字，命中在收起的过程里时临时展开定位，关闭后恢复原样；全局搜索（`Cmd/Ctrl+Shift+F`）按标题搜索所有设备的会话，含归档，可按设备筛选
- 桌面端和手机端每条消息都可一键复制全文，长回答分块显示时仍复制完整 Markdown
- Litch 升级、重启设备服务或重启 harness 时，进行中的普通回合会在重启后自动继续一次，对话里标“重启后自动继续”；设备恢复期间客户端自动重试订阅，不再误标为只读
- Claude Code 新增 TUI 驱动后端（设置项 `harness.claude-code.backend`，默认仍是 SDK），可随时切换、下一回合生效；TUI 要求 Claude Code 2.1.316 及以上，第一版不支持计划模式、子代理、后台任务等，详见产品手册
- Claude Code 默认验证版本升到 2.1.316；适配新版的账号识别、项目凭据规则与额度归属，子代理正文不再夹带工具清单，计划确认按正文顺序显示
- Claude Code 自动压缩窗口可按供应商和模型分别设置（设备详情的“配置 → 上下文窗口”）
- 原生 Codex（0.163.0 及以上）可登记后台命令，完成后自动接续回合；在 Codex 配置页的“后台任务自动继续”开关，默认开启
- 控制端 Chrome 支持 Windows 和 Linux：“准备扩展”会注册原生宿主（Windows 写注册表，卸载时删除；Linux 同时写 Chrome 和 Chromium 的目录）。扩展与 Litch 按协议范围判断兼容，不兼容时提示该更新哪一边；扩展有了图标
- 访问权限按项目目录记住，跨 harness、桌面和手机共用；子会话默认继承父会话权限，不能越权
- 停止或回合失败后，本客户端还没发出的消息改为暂停待发，可一起发送、单条发送、编辑或移除，不再自动开启下一回合；插话气泡区分排队、已发送、待发送和状态待确认
- 桌面输入框在开头按上下方向键可回忆本会话的输入，不再混入系统消息；macOS 上 `Ctrl+C` 清空草稿、`Cmd+Z` 撤销
- 修复：安卓倒置列表里选字把手错位；收起过程时在亚像素缩放下重复补偿滚动；侧栏滚动后新打开的会话菜单被误关；矮窗口里请求按钮挤占草稿空间；插话在残留的回合状态下一直排队

## 0.27.5

- 修复从大对话切到其他会话时长时间卡死的问题，尤其是打开后台任务面板时；旧会话状态整批清理，多键订阅每批只通知一次

## 0.27.4

- Claude Code 切换供应商（包括账号）前可选择先压缩、直接切换或取消；回合进行中提示先停止，压缩成功后才切换，桌面端和手机端一致
- 修复手动压缩结束时后台通知继续沿用只读权限的问题：续跑改为独立普通回合，沿用会话原有权限并完整记录工具步骤
- 同一回合中的多段最终回答均保留在过程折叠区外，避免回复插入消息后的短答把此前完整结论收起
- Codex 会话在首条文字消息发送成功后立即独立命名，不再等待回合结束；打断和编辑重发不取消命名，保留手动修改的名称

## 0.27.3

- Claude Code 主对话的提示缓存默认保留 1 小时，子代理保持 5 分钟；保留跟随官方默认的选项和已有明确设置
- 桌面端和手机端将各 harness 的运行设置移入“详情设置 → 运行设置”，设备页保留状态和常用操作

## 0.27.2

- 统一 Codex 与其他入口的子代理活动展示：复用 Claude Code 的紧凑状态行和详情入口，合并重复活动标记，桌面端与手机端一致
- 修复长会话切回后轻滚一下突然跳到很早历史的问题：纵向滚轮位移与历史补画同步处理，保留内部滚动和缩放手势
- 桌面端与手机端的待答问题点击选项即发送答案，自行填写时才需要点“发送”
- 全局建议支持打开来源会话，已归档来源可只读查看并返回原列表；建议卡片按窗口宽度自动分列，侧栏底部四个入口改为同排
- 桌面端打开长对话时分批渲染历史、延后屏外排版，恢复旧滚动位置也不再一次渲染大量回合，减少对侧栏点击和连续切换的阻塞

## 0.27.1

- 桌面端与手机端去掉回合中途消息上的“本回合补充”标识，保留按消息位置分段收起过程

- 桌面侧栏收起父会话后，在子会话竖线内显示“N 个子会话”；部分子会话仍显示时，只计入尚未显示的数量，写为“还有 N 个子会话”。点击该行展开。增加子会话缩进并加深实线，明确后续平级会话的层级

## 0.27.0

- 经理的新建流程分为三步，设置按页签编辑；移除模板选择，改为可选的“经理设定”，运行规则由设备自动生成，工作树默认关闭。界面文案统一，经理出现新决策时发送桌面通知
- 对话与经理视图分别记住打开的会话，切换后恢复原来的位置；从通知等入口打开会话时，侧栏自动展开并定位到该会话
- 建议任务集中到统一列表，可以按经理筛选；留存时间可在设备设置里调整，默认 7 天。来源会话归档后建议仍保留，并标注来源已归档
- 通知范围可以选择“全部对话”或“仅主会话”；对话字号设置覆盖评论浮层等相关面板
- 待答问题只在输入区显示，回答后才进入对话，桌面端与手机端不再重复显示同一张问题卡
- 回合中途发出的补充消息标注“本回合补充”，过程按补充消息的位置分段收起；收起入口更醒目，续做标记归到所属回合，桌面端与手机端保持一致
- Computer Use 减少重复读取并支持批量连续动作，可以操作尚未打开窗口的应用；修复快捷键修饰键残留及保存面板输入问题，回合结束后隐藏虚拟光标
- 未打开的后台子会话调用内置浏览器、Computer Use 等客户端工具时，可以使用父会话连接的桌面端；没有可执行的桌面端时立即说明原因，不再一直等待
- 远程设备尚未获准操作本机时，可以直接在对话里引导开启并继续操作
- 桌面端与手机端修复中文标点紧贴文字时的加粗、斜体和删除线渲染
- 重整产品手册与配置技能，补齐 `litch config` 的经理和桌面偏好设置；创建经理或扩大派活范围前明确请求确认

## 0.26.0

- 经理：管其他会话的会话。侧栏顶上切到“经理”开一个经理，它按你给的目标拆出工作线（子会话）、记决策和事项，在看板上请你答复；线做完它自己核对、合并、归档。能改经理的范围和规矩，经理开出的线只挂在经理下面
- 侧面板能直接打开文件看渲染效果：Markdown（含相对路径的图片与 Mermaid）、图片、SVG、PDF（翻页、缩放、选文字）、CSV/TSV 表格、静态 HTML、短音视频、Word 与 Excel。全部在本机受限渲染：不执行脚本、不加载外链、不上传转换，超出大小或页数时说明原因，可随时切回源码
- 子会话可以“停止回报主对话”（桌面右键、手机长按），停了以后它结束、等你处理、后台跑完都不再通知主会话，行上标“已停报”；恢复时只补报当时还在等你的事。主会话也能用工具关开某个子会话的自动唤醒
- 你已经让它拆会话时，任何回合都能直接开子会话（每回合最多 16 个、同时 8 个、整棵树 24 个、深 4 层），不再只限你刚说话的那一回合
- 主会话被子会话回报唤醒时，会带上你还没答的提问，不再被回报顶掉；问题卡显示问了多久、之后来过几次回报，可以忽略
- 设置里可以分别调“会话列表字号”和“对话字号”
- 手机切到后台超过设定时间（默认 5 分钟）就断开 SSH 省电，回到前台自动重连；设置里有电池优化的引导
- 合盖、断网后回合卡在“工作中”：设备会提醒没有进展，可以手动恢复，并显示正在跑的 CLI
- 代理可以操作控制端（你面前这台电脑）上的 Chrome，远程设备的会话也能用，带虚拟光标与审批；Computer Use 支持后台输入和本机画中画
- 本机设备服务可以防休眠，顶栏有“接电常开”开关
- 子会话卡在审批或提问时，主会话里能看到并可以代答
- 修复：手机任务卡点“忽略”或重复点“开始”报“引擎不支持”；客户端工具调用被误当成要你审批；Pi 模型重试成功后回合仍报失败；开过终端后长会话打字卡顿；直连 Claude Code、OpenCode、ACP 时预览超限不说原因

## 0.25.0

- 桌面端点开远程会话不再每次白屏等加载（手机端 0.24.0 已改，桌面端这次跟上）：刚看过的会话切走后在后台留 10 分钟（最多 6 个），切回来直接显示，不再经 ssh 整份重新拉；关掉过的、或者重启应用后，先摆出这台电脑上存的上次内容（最近 40 个回合，最多 24 个会话、合计约 12M 字，应用换版本作废），最新的载入完整份换上。摆着旧内容时照常能发，提示“正在载入最新内容”，消息先排着，载入完自动发出
- 子会话回报唤醒父会话的规则再向 Claude 桌面端靠：父会话或兄弟子会话还有后台任务在跑时不唤醒（以前算停下、照样唤醒），回报等后台跑完——引擎自己接着做的那一回合开始时插进去，不接着做的（原生 Codex、全被停掉）跑完时再唤醒；用户发话、定时任务回合照旧带上。父会话最后一个回合结束超过 24 小时的，任何回报都不再主动唤醒它，排在输入框上方的回报按钮里，点开用“立即处理”交出去
- 桌面端会话很长时在输入框里打字不再跟着卡：输入框、编辑消息框、评论框跟着内容长高改由样式做（`field-sizing: content`），以前每打一个字都先把框收回去再量高度，整页重新布局两次。模拟核心 300 个回合的会话里，真实窗口量到每个字的耗时从约 5.3 毫秒降到约 2.5–3 毫秒
- 输入框能收文件夹了（拖进来、粘贴都行，参照 Codex 和 Claude 桌面端）：本机设备的会话里按路径提到文件夹，片上是文件夹图标，不上传、不展开目录；远程设备的会话里，这台电脑上的文件夹、二进制文件在那台设备开了“操作本机”时按这台电脑上的路径带过去，模型用 `litch_machine` 读；没开时说明原因并提示去设备设置打开。Claude Code 会话里提到的路径带空格时写成 `@"路径"`

## 0.24.0

- Claude Code 会话回合进行中插话可以带图片了（以前提示“带图片的消息不能在回合中途插入”）：这是 Litch 的 Claude 入口自己的限制，插话只把文字交给 CLI；CLI 本身回合中途收到带图片的消息照样交给模型。现在插话和回合开头一样把图片发成内容块，入口声明的插话输入种类加上图片；回合进行中再发一条带图片的消息（并进当前回合）也不再被拒。其他 harness 核过：Pi、DSH、OpenCode、原生 Codex 本来就带图片，ACP 入口不支持回合中途插话
- 添加项目的对话框加了目录选择：本机设备照旧弹系统的选文件夹对话框，远程设备（以前只能手填）和手机端在对话框里浏览设备上的目录，“上一级”、点目录进去，走到哪层就填哪层，从设备的主目录开始（栏里填了绝对路径就从那里开始）；隐藏目录不列。核心加了 `folders.list`（只列目录名，不受工作区根的限制）
- 会话间通信不再要求桌面或手机连着：引擎自己开的回合（Claude 会话收到别的会话发来的消息、后台跑完续跑）落在没人打开的会话上时，`litch_sessions`、`litch_tasks`（发消息、派子会话、任务卡、收尾、定时任务）交给设备服务自己执行，不再报“没有连着能执行 litch_sessions 的 Litch 桌面端”。协议扩展 clientTools 加了 `litchClientTools.anyThread`（不看会话的命名空间），设备服务在客户端都断开后给每个 harness 留一条自己的连接。内置浏览器、Computer Use、操作桌面这类仍要桌面端，失败时的说明改成分别讲清楚
- 桌面端打开历史很长的会话不再卡死界面（远程会话离开期间更新了很多时最明显，以前点开那一下整个窗口卡住一秒多）：先画最后几个回合（上次停在更早的位置就画到包住它），更早的分批在空闲时补上，补的时候照常能点能滚。模拟核心加了“造长历史”（一次造 300 个回合）用来复现
- 对话消息加时间（参照 Codex 桌面端的写法）：回合结尾那一行在用时后面写回合结束的时刻，用户消息写发送的时刻（桌面端鼠标移到消息上才出、在分叉和编辑按钮左边；手机端常显在气泡下面）。当天只写时分，六天内带星期，更早带月日，不是今年再带年；桌面端悬停看完整的年月日时分。时刻取回合的开始时刻和用时，回合中途插进来的话没有自己的时刻、不写；对面没报开始时刻或用时的不写
- 手机端 Markdown：嵌在无序列表（或别的列表、引用）里的有序列表，序号不再压在文字上（安卓上组件按“各层缩进相同”算序号位置，外层是无序列表时差出一截）；嵌套有序列表按自己的序号宽度缩进，两位数序号也和文字分开；分隔线上下的空白收到和桌面一样。模拟核心加了一份覆盖各种写法的样例（说“markdown 样例”），预览里有“Markdown 样例”场景
- 手机端对话区加“回到底部”（照桌面端）：往上翻离开底部时对话区下沿正中出一个按钮，点了滚到最新、恢复跟随；回到底部附近自己收起
- 手机端打开会话不再白屏：最近打开过的会话在手机上留一份（最近 40 个回合，最多 24 个会话、合计约 12 MB，应用换版本作废），打开时先摆上次的内容，设备没连上或最新内容还没到时对话区顶上一条细字写“正在连接设备…”“正在加载最新内容…”，到了整份换上、停在原来的位置。以前离开会话超过一分钟、或者应用在后台被系统杀掉后，要等重新连上、整份历史拉完才显示
- 点了停止的回合不再收成一行（照 Codex 桌面端）：过程、中途插的话之间做的事、写了一半的回答都摊在对话里，以前整段收起、收起那一行又在回合开头（长回合压缩过、插过很多话时在很上面），看着像中间的消息全没了，只剩“已中断”。没有最终回答就结束的回合同样不收。条目本身一直都在（Claude Code、Pi 实测打断后实时、重开都在），只是被藏了。桌面端和手机端都改了
- 手机端选字回复：长按回答、点“选择文字”后直接选中按住的那个词，带两个把手和系统选字菜单（以前要再长按一次才出）；点“回复”弹出写评论的对话框、键盘一起出来，写完点“加上”作为评论片加到输入框上面（照桌面端选字后的“评论”，以前直接加一条空评论，要点评论片才能写）。只改了安卓，iOS 的选字照旧
- 模型问用户的题（Claude Code 的 AskUserQuestion、OpenCode、DSH 的提问）答完以后在对话里画成问答卡片：每题的题头、题目、选项（选中的打勾）、自己写的回答，没答的写“已跳过”，不再显示成带 JSON 参数的工具调用；过程收起时卡片还在。Claude Code 读别处开的会话时以前把提问整个藏掉，现在按 CLI 交给模型的那句话把回答认回来，同样画成卡片。桌面端和手机端都改了
- 手机端对话的过程区和桌面端分组一致：思考是步骤组里的一步，不再一段段单独成行把“活动 · N 步”切碎（Claude Code 接 deepseek 这类思考很多的模型时最明显）；过程里的说明段和步骤按时间排；回合结束（或最终回答写完）后整段过程收成一行“已处理 N 秒 · N 段说明 · N 步”，点开看各段，回合里手动展开过、还有子代理没做完时不自动收。两端用同一份分块（核心的 `blockInput`、`bucketItems`）
- 会话间发消息再放宽：两个会话之间只要发过一次消息（`litch_sessions.send`、打断、用户 @、派子会话和它的回报、Claude 收件箱发来的消息，谁发给谁都算），之后两边一直可以互相发，归档再恢复也照旧；子会话因此也能直接给父会话发消息。关系记在设备的 `sessions.sqlite`，以前 @ 过的、派出过的都算。打断仍只限自己的子孙会话或用户发起的回合
- 任务卡和收尾不再要求桌面或手机连着：远程设备上的会话在没有客户端时照常出卡片、收尾，模型照常拿到结果，之后连上再看到卡片、处理。以前客户端一断开（或者后台任务跑完、引擎自己续跑的回合没有客户端在看），模型调 `litch_sessions`、`litch_tasks` 都当场失败
- 后台任务页里的子代理行都能点进它的子代理页（和对话里子代理那一行点进去的是同一页）：Claude 的后台子代理在集合里带上它的子线程（`agentThreadId`），按子线程和子代理列表合成一行，不再按标题对，子代理列表还没来时也能点；手机端点子代理也进子代理页（以前进的是会话详情）。后台命令、监视照旧不能点
- 子会话回报不再“懒”：父会话上的定时任务回合带上排着的回报（以前要等用户下一句话），任务回合在跑时到的回报照常插进去；没有客户端连着（桌面没开、手机切走）也照样唤醒父会话，设备进程重启后不等客户端就接着盯子会话；用户刚打断父会话、或它上一回合出错时不再立刻冒出一个唤醒回合，回报等用户下一句话带上（同 Claude 桌面端）。输入框上方排着的回报浮窗里加“立即处理”：父会话在跑就插进去，停着就马上开一个回合处理，不等别的子会话。协议加 `litch/thread/queuedNotes/deliver`。唤醒那一行改写“子会话有结果了，已唤醒当前会话”。桌面和手机同样
- 桌面端右键：输入框里出系统那几项（撤销、重做、剪切、拷贝、粘贴、全选），别处选中了文字出“拷贝”；以前右键没反应。不带“检查元素”
- 评论直接发送跟着“回合进行中发消息”的设置：选了立即发送且会话插得了话，回合在跑时直接插进当前回合（以前一律排队）；选了排队或插不了话时排队，评论框上的按钮和提示这时写“排队”。输入框上的评论片、对话里选字新加的评论都一样；手机端没有单条评论直接发送，不涉及
- 桌面端会话通知的时机照 Claude 桌面端：只有正在前台看着这个会话时不发，看着别的会话照发；子会话回合结束也发，藏着的派出会话不发；每个会话最多留一条回合结束的、一条要人处理的，新的盖掉旧的，处理掉了、点开会话了就收回；等审批、等回答时窗口在后台 Dock 图标跳动
- 桌面端会话通知写实际内容：标题是会话标题，下面一行小字是项目和设备；正文是最后一条回答的开头（去掉 Markdown，掐到 100 字）、出错的原因、要批准的命令或文件、要回答的问题本身。拿不到时退回原来那句
- Dock 角标只数未读的会话（回合结束、出错时没在看的），审批、提问照发通知但不进角标；未读的会话在侧栏里收起的父会话下面、“展示更多”后面也照样露出来，角标上的每一个都能在侧栏里找到带点的那一行
- 侧聊：从眼前会话临时分出一段对话，带着它到最近一个结束的回合为止的上下文（主回合在跑也能开，主会话不受影响），在侧面板的“侧聊”标签里聊，不进侧栏，关掉、重开应用就没了。两个入口：侧面板的“侧聊”标签（开始侧聊），或在回答里选字后点“侧聊”（选中的文字作为引用放进侧聊的输入框）；在侧聊的回答里选字可以“带回主会话”。每个会话同时一个侧聊，用主会话的模型和权限。只有 Claude Code、Pi、Codex 的会话有：OpenCode 和通用 ACP 的临时会话不带历史，DSH 不会分叉。协议的能力位新加可选的 `ephemeralFork`
- Litch 替用户发进会话的话画成卡片，不再画成用户的气泡：定时任务的那条（“定时任务 · 名字”，手动运行的标出来）、子会话启动时的指令（“子会话的启动指令”“分叉的启动指令”“交接的任务”，写来自哪个会话、点了打开）、提案卡上点的“在这里做”（“任务卡 · 在这里做”）。卡片上是标题和任务开头两行，“展开全文”看发给模型的原文、可收起；定时任务的回合不再另写“定时任务触发”那一行。别的会话用 `litch_sessions.send` 发来的照 Claude 收件箱来的画成“来自 X 的消息”（能点回那个会话），这类消息先收成四行。桌面和手机同样
- 复古皮肤去掉标题前面的 “## ”：侧栏的分区、分组标题（置顶、项目、无项目……），设备详情各节的标题，手机端设置、任务、设备等页的分组小标题和选择弹层的标题。其他皮肤不变

## 0.23.0

- 侧栏单独查看一组时，行尾的“新建会话”“更多”还在（以前只剩设备名）
- 手机端会话列表：“项目”后面的数算上里面各工作区的会话（以前一直是 0）
- 手机端选字：长按选字时手指轻微抖动不再取消系统的选字，双柄选择照常出现
- 过程区计时实时走：在跑的一组从第一步起累计、每秒刷新；在跑的命令、工具行尾显示已用时间。桌面和手机同样
- 删除线只认两个波浪号：`147~155级`、`~/路径` 这类单个 `~` 照原样显示。桌面和手机同样
- 信息栏能从标题栏整栏收起，收起时不占宽度、待办回到对话里，收没收起记在这台电脑上
- 桌面端系统通知与 Dock 角标：窗口不在前台时，回合结束、出错、要审批或回答发系统通知，点了打开那个会话；角标是要人看一眼的会话数。设置“通知”和 `litch config notify sessions` 里能关
- 侧面板看哪个标签也按会话记：A 开着浏览器、B 开着文件，切回 A 还是浏览器；没选过的会话看最近一次选的
- 收尾留的问题过期后不再显示：插话之后回合接着跑完、另写了话的不留那一行，只有点过回复按钮的折成“已回复”
- 排着的子会话回报不再占对话区末尾：照 Claude 桌面端收成一个小按钮，放在输入框上方“后台任务”右边，几条合成一个（一条写“收到“某某”的回报”，多条写“收到 N 条子会话的回报”），点开再看、点一条进那个子会话；交出去之后画在带着它的那条消息上，头一行和交出去的一样写“子会话的回报”，不再写“下一回合交给模型”。桌面和手机同样
- 输入框：macOS 上 Cmd+←/→ 跳到行首、行尾（折行后看到的那一行），加 Shift 选中；Windows、Linux 照惯例 Home/End
- 会话间发消息放宽：用户发起的回合里，`litch_sessions.send`、`interrupt` 对任何会话都可以；两个会话之间用户 @ 过（谁在谁里面 @ 的都算），随时可以互相发消息，打断不算。@ 记在设备的 `sessions.sqlite` 里（新加一张表，库自动升级）
- Computer Use 不再按应用授权：设备和 harness 两级的开关打开后，代理可直接操作任意有窗口的应用，不再出“操作应用”的批准卡片（桌面、对话、手机都没有了），远程设备上的会话同样不问。设置页的“始终允许的应用”、`litch config computer apps`、`computer forget` 删掉；原来一律拒绝的应用（Litch 自身、密码管理器、钥匙串、系统设置，Windows 上的安全软件、控制面板、任务管理器等）也不再拦。macOS 的辅助功能和屏幕录制照旧要用户授予；Esc 停止、回合结束释放控制不变；Windows 上以管理员身份运行的窗口照旧操作不了

### 升级须知

- 行为变化：CU 不再逐个应用授权。打开 Computer Use 开关就等于允许代理操作这台电脑上的任意应用，包括来自远程设备的会话。原来存在用户数据目录 `computer-use-approvals.json` 里的“始终允许”清单不再读取，可以手动删掉

## 0.22.0

- 手机端：回答里的 mermaid 代码块画成图（以前只显示源码、提示去桌面端看）。对话里是一张固定高度的卡片，里面是整张图等比缩小的样子，块头可切到源码、复制源码；点卡片全屏看，双指缩放、拖动、双击复原，可切到源码、复制，返回键关掉。还在输出、代码块没写完时先显示源码，写完再画；画不出来（语法错）时显示源码并在块头写原因。颜色跟皮肤和深浅主题。用应用自带的 mermaid（和桌面端同一版本 12.1.0）画，不联网；卡片进了屏幕才画，画过的记着。安卓安装包大约大了 2.1 MB
- 建议任务卡：回合中途模型用 `litch_sessions.start` 提的提案卡（连同开始后挂在下面的子会话那一行）排在提出它的位置，随对话滚动，后面的过程和回答接着往下长；以前一直钉在回合最下方，直到回合结束都在最后。只有收尾（`wrap_up`）带的建议和问题仍在回合结束后排到最终回答下面。桌面和手机同样
- 手机端待办：不再整块跟着对话滚走。输入框上方、后台任务那一行旁边多一个小按钮“待办 2/6”（还有没做完的步骤、或者它的回合还在跑时出），点开在输入框上方展开整份清单，跟着待办实时更新，可收起；对话里每份待办只留一行（进度和正在做的那一步），点一下在原处展开
- 手机端：回合进行中输入框里有字时，发送按钮跟着“回合进行中发消息”的设置写：插进当前回合的写“发送”（以前一律写“排队”，和实际插话对不上），选了排队、或者这个会话插不了话退回排队、或者带着图片而 harness 插话不收图片时写“排队”。和桌面端说法一致
- 会话树：父会话的回合还在跑时，子会话一结束一个回合，它的回报当场插进父会话这一回合（照 Claude 桌面端），模型在同一回合里就看到，不用等回合结束、也不多开唤醒回合；出错、被打断的回报同样插进去。界面上画成回合中间的一条“子会话的回报”，不再显示“下一回合交给模型”。几个子会话差不多同时做完时合成一条插。回合正好在收尾、引擎不支持插话（通用 ACP 入口）时照旧排着，等父会话下一回合带上或唤醒时交出去。桌面和手机同样
- 后台任务：会话树里派出的子会话不再算后台任务，后台任务页（桌面右侧、手机）不列，输入框上方那一行的数也不算；引擎的子代理、后台命令、监视照旧算。子会话照旧挂在侧栏的父会话下面、对话里照旧有卡片和回报，要停到子会话自己的页面里停
- 后台任务：引擎的子代理早就跑完了，后台任务页和输入框上方那一行却一直写“进行中”、带着“停止”。子代理结束时这台客户端没在看父会话（手机切到别的会话、断开重连过）就收不到回合结束的通知，客户端一直留着之前问来的“在跑”。现在会话状态说它不在跑了、重连之后、再列子代理时，都重问它最近的回合：跑完的显示完成，设备服务重启时停在半路的显示已停止。桌面和手机同样

## 0.21.0

- Claude Code：Litch 转给 CLI 的 MCP 工具不再一律标成常驻，照服务自己的声明，和 CLI 自己连时一样“用到再找”。以前工具多的服务（比如两百多个工具的 rea）每个请求都带着全部定义，压缩也压不掉，会话一开头就占掉大半上下文，跑几步就自动压缩一次
- 对话里用户消息上的“回退”改成“编辑”：桌面端点了之后那条消息原地变成编辑框（带原文，Esc 或“取消”恢复原样），手机端从长按菜单打开编辑框；点“发送”才生效：先回退到这条消息之前（回合进行中插进来的话切在它之前），成了再用改过的字开新回合。回退没成时什么都不改、编辑框和字留着并写明原因；回退成了发送没成时字放回输入框。评论、提到的会话、能显示的图片照带，设备上的图片、音频、文件、技能带不上，编辑框里写明。分叉不变
- 插话消息上编辑（原先的回退）、分叉，切在这条插话之前，不再退回整个回合（以前手机端的长按菜单只认整回合）。不支持切在回合中间的 harness、别的会话发来的和还没被设备确认的插话上不出回退、编辑、分叉；Claude Code 在分叉出来、回退过的会话里也找得到插话的切口，找不到就报错、什么都不改
- 设备：侧栏设备行“⋯”菜单加“设置”（进这台设备的详情）和“重启设备服务”（本机和远程设备都有，手机设备列表的菜单里同样有“重启设备服务”）。重启时请服务停下、等旧进程完全退出、再拉起并重连，行上写“重启中”，做完提示成没成、没成的原因；有会话在跑回合或后台任务时先列出会被打断的会话确认，服务说还有别的在忙（终端、设备进程）时列出来再问。被打断的回合不自动续上，会话末尾写“设备服务已重启，回合被打断。发送消息即可继续。”。没连上、只连了单个 harness、服务由前台或服务管理器启动、正在升级时这一项淡下去并写原因；重启不升级

## 0.20.0

- 内置浏览器：代理请人登录时，登录卡片（浏览器面板和对话里各一张）列出密码库里这个网站的已存账号，人批准后由 Litch 代填并提交，代理拿不到密码；也可以照旧自己登录或拒绝。设置里可要求代填前过 Touch ID。手机远程批准是实验功能，默认关（设备详情“手机”一节的开关），打开后登录卡片经会话所在设备发到已绑定的手机，在手机上验证身份后批准；协议扩展 `clientApprovals`
  - 库里没有这个网站的账号时卡片只有“我自己登录”“拒绝”；预检不过的账号置灰并写原因（比如出卡片后页面换了网站）；同一回合拒绝过的网站不再出卡片；定时任务回合里的卡片有“以后直接用这个账号”的勾选和过期倒计时；卡片上写明是桌面端还是哪台手机批准的
  - `request_sign_in` 多了可选的 `origin` 和登录框的编号提示（`usernameRef`、`passwordRef`、`submitRef`），原有参数不变；代填后、交还后清掉那个标签的历史
  - 手机端：会话页输入框上方的登录卡片突出显示网站的可注册域名、账号打码，批准前过指纹、面容或锁屏密码；手机设置里显示批准钥匙的指纹，桌面端设备详情“手机”一节里能看到并删掉。对话里代理请人登录的询问在手机上写明只能在桌面端登录、这里只能拒绝
- 对话区：桌面端加精简、详细两档视图，在标题栏会话标题后面的“···”里切，按会话记住（新会话是精简）。详细视图里整段过程、步骤组、工具条目和思考一律展开，回合结束也不收；换档时视口停在原来那一行附近
- 后台任务：后台命令、引擎的子代理、会话树里的子会话合到右侧同一张“后台任务”页（类型、名称、用时、状态，运行中在上），原来的“子代理”标签并入。点子代理开子代理页、点命令看输出、点子会话打开它。在跑的子会话有“停止”，没打开过的也停得掉；命令、监视和子代理按 harness 能不能停才出“停止”：DSH 的后台任务只能列、不出按钮；Claude Code 的子代理能单独停，停一个不影响回合和别的子代理，它的监视（monitor）也停得掉。用户停掉的后台任务不唤醒会话，模型下一回合会被告知是用户停的（Claude Code、Pi、OpenCode、通用 ACP 入口）。输入框上方那一行的数也算上在跑的子代理和子会话。手机端同样：底部弹层换成单独一页，从那一行或右上角菜单“后台任务”进。协议扩展：`runtime/info` 的 harness 能力加 `stopBackground`。另外修掉后台任务那一行在引擎重发会话开始通知后无故消失的问题，并在那一行消失时记诊断日志
- 定时任务：任务回合里的命令、改文件、权限申请、提问和 MCP 征询改由设备服务接住等人答（以前 Pi 等引擎直接被回“没人可送”），打开会话就能答；没人答的到时替人拒绝（提问跳过）并记进运行记录。等待时间是设备设置 `tasks.approvalTimeoutMinutes`，默认 30 分钟。桌面端的任务列表和运行记录、手机端同样标“等你处理”，新来时弹系统通知
- 定时任务：开新会话的任务可以选“每次在新工作树里跑”（目录是 git 仓库时出），每次运行从默认分支切一个新工作树、会话开在里面；建不成这次就失败，不退回原目录。桌面和手机的任务表单都有，`litch config` 的 `tasks create --worktree`、`tasks update --worktree on|off` 同样。协议扩展 `deviceTasks` 的任务目标加 `worktree`
- 工作树：手机端也能用了：新建页在 git 仓库里选位置（本地 / 新工作树）和起点分支（按设备加工作区记住），任务卡和“改了再开始”有“新工作树”开关，会话行写分支，会话菜单“工作树”一页能开终端、合入基础分支、复制路径、恢复。桌面端：终端跟着会话开在它的工作树里；侧栏会话菜单加“删除工作树”（删目录，会话和分支留着，改动存快照、下次打开建回）；删除会话时确认框写明工作树一起删；设备设置的工作树列表对主人已归档的写“标题（已归档）”；恢复工作树时照新建时一样复制 `.worktreeinclude` 列的文件和各 harness 的本地配置
- 会话树：`litch_sessions` 加 `options`，模型开子会话、提任务卡前能查可用的 harness、型号（Claude Code 带供应商，写成“[供应商] 型号”）、强度、缺省型号和自己现在用的。模型在开子会话、补简报、收尾建议里给了不认识的 harness 或型号时当场拒绝并附可选项，不开会话、不出卡片；沿用父会话的、用户在界面上选的不查
- 建议任务卡：选了“新会话”的卡片，模型补的简报要开到收不紧父会话沙箱的 harness 上时，不再直接开，改成一张普通提案卡，写明原因（改用了哪个 harness、会以哪一档沙箱运行），由用户在卡上开始；模型会被告知原因转告用户。桌面和手机同样。答复提案的协议方法可带所属会话 `threadId`，给了就核对
- 会话树：过程汇总里 `litch_sessions` 的读取、列出算作调用工具，不再写成读取文件、列出目录
- 会话树：子会话出错、被打断的回合（含第一回合、含模型用 `litch_sessions` 打断的）照 Claude 桌面端只回报、不唤醒父会话，等父会话下一回合，或别的子会话的回报唤醒父会话时一起交给模型。还没交给模型的回报当场显示在父会话对话区末尾（“子会话的回报 · 下一回合交给模型”），交出去后画在带着它的那条消息上；回报上能看到出错的原文。子会话的后台任务被停、引擎不接着跑时补一条收尾回报，是用户停的写明且不唤醒父会话。桌面和手机同样。协议扩展 `sessionTree` 加通知 `litch/thread/queuedNotes/updated` 和会话对象字段 `litchQueuedNotes`
- 归档：归档一个会话（侧栏、手机或模型归档）时，它已经停下、没置顶的子会话和子会话的子会话跟着归档，还在干活的（回合在跑、等人答、有后台任务）和置顶的留在列表里；恢复只恢复它自己。`litch_sessions` 加 `archive`、`unarchive`：模型只在用户自己发消息的回合里能归档本设备的会话（包括它自己，等回合结束再归档），在干活的、置顶的不归档，规则要求它先征得用户同意；自己的子会话随时可以恢复，别的会话同样要在用户发消息的回合里。模型归档的子会话不算用户停的，回报照常唤醒父会话
- 原生 Codex：Litch 给的规则和客户端给的开发者指令不再在会话压缩后丢掉。以前会话从磁盘重新装载过（codex 重启或空闲卸载）后再压缩，这些指令就没了；现在恢复、分叉时补回，经设备服务的由设备进程补，直连原生 codex 的由 Litch 自己补
- 原生 Codex：选过的速度（快速）按会话记住。以前 codex 重启、空闲卸载、切走切回、桌面端重启或设备重连后显示和实际都回到配置的默认；分叉没指定时沿用源会话的
- 原生 Codex：Windows 设备上也能用了；给设备装 harness 在 Windows 上也能经 npm 装 codex
- harness 详情设置：有没保存的改动（配置、模型清单、指令文件）时，切标签、返回、去别的页、开别的设备、关窗口或退出前先问“保存 / 放弃 / 取消”，手机上切标签和返回同样问。原生 Codex 的模型清单里和自带同名的模型，以自带的为底、用户写的字段盖上去，再读再写都留着。DSH 的内置插件里运行离不开的那些开着时只读、不让关（已被关掉的可以打开并提示）；模型目录等读不到时插件页照样能打开；不该列的几个插件不再列进插件组
- Claude Code：后台命令的时长上限从 2 小时放宽到 24 小时（Litch 起 CLI 时设 `BASH_MAX_TIMEOUT_MS=86400000`；harness 环境、启动环境或 settings.json 里自己写了的照用户的）。CLI 里这个变量也是前台命令超时的上限，一起变成 24 小时
- Claude Code：恢复 CLI 自带的模型请求重试（连接中断、5xx、529 等，默认最多 10 次；harness 环境里设了 `CLAUDE_CODE_MAX_RETRIES` 的照用户的），以前 Litch 起 CLI 时把它关成了 0，网络一断回合就失败。重试时回合状态行写“重试中 x/y · 原因”（桌面和手机），作废的半截回答撤掉；连接类错误归成连接失败而不是服务器错误。协议扩展 `apiRetry`（`litch/turn/apiRetry/updated`）
- Claude Code：网关供应商的每个型号能配上下文窗口。详情设置“账号”页编辑供应商时，型号清单每行后面写 `| 1M`、`| 200K` 或整数（如 `deepseek-v4 = DeepSeek | 1M`）；从网关拉取型号时带上它声明的窗口（`max_input_tokens`、`context_length` 等），清单里没写窗口的行顺带补上，手写的不动。起 CLI 时作为 `CLAUDE_CODE_MAX_CONTEXT_TOKENS` 给，用量百分比和自动压缩门槛跟着变；改了以后老会话下一轮换进程就生效。以前认不出的型号一律按 200K 算。Claude 自家型号名的窗口仍由 Claude Code 定（要 1M 在型号 ID 后加 `[1m]`）。协议扩展 `harnessConfig` 的 `providers/discoverModels` 每个型号加可选的 `contextWindow`
- Claude Code：供应商删掉或没填密钥后，还在用它的型号的会话底栏照样显示“[供应商] 型号”，不露原始标识；新建页不再按记着的上一次选择选中这种型号（以前新会话第一轮就报没有这家供应商）
- Claude Code：模型开子会话时给的完整型号（如 `claude-opus-5-5`）记成眼下指向它的别名那一行，底栏不再显示原始 ID，重连后模型选单里也不再多出一行同名的
- Claude Code：导进来的原生会话没有标题时不再拿 CLI 记的最后一句话当名字（以前会被改名成后来说的某句，连带 Litch 拼在正文后面的提及块），只用用户或 CLI 起的标题
- DSH：没打开过的会话在列表里也显示模型起的名字，不再是无标题
- 未读：开着的会话上新出现的未读当场清掉（以前摘要比选中晚到就清不掉）。手机端以前点进会话再退回来未读标记还在，现在进会话就清；离开一个还在跑的会话后，它跑完照常标未读。侧栏收起的分组上的汇总在只有后台任务数变了时也会刷新
- 侧栏：设备服务比应用旧时，设备行名字后面出和设备列表里同样的记号，点了进设备详情、打开“设备服务”一节并把焦点放到升级（或立即重试）上
- 侧栏：会话行、设备行行尾的“更多”和“新建会话”按钮在悬停、按下、菜单开着时底色不再半透明。以前底下的时间会透出来，复古皮肤反白的选中行上“更多”按钮整个看不见
- 侧栏：设备、组、工作区和带子会话的会话，收起状态按设备记住，重启后照旧，新出现的默认展开。手机会话列表同样
- 界面：滚动条统一成细的、颜色跟着皮肤
- 桌面端：启动它的终端关掉或父进程先退出时，不再弹出 EPIPE 的错误框；日志文件照写
- 文件监视：macOS 上刚开始监视的那一小段时间里的文件变更不再漏掉（以前目标在这段里出现时监视会停在上一层）
- 手机端：回合进行中发消息默认插话（照桌面端“回合进行中发消息”，会话插不了话时退回排队），设置页新加“对话”一组可改成排队；收尾提问的回复按钮也跟着这个设置
- 手机端：过程区对齐桌面端：摘要在上、步骤往下展开，末尾一行“收起”，点开、收起时其他内容原地不动；派出子代理的调用不再进过程组，每个子代理一行（类型、描述、用时、状态），点了进子代理页（任务、失败原因、子代理的对话）；用时的写法和桌面端一致（如“2 分 08 秒”）
- 手机端：回合进行中往上翻不再被拉回正在流的回答开头，也不再被新出的字顶走；回到底部恢复跟随
- 手机端：回答里折行的行内代码，上一行的底框只包到这一行的字为止，不再画到行尾；表格、代码块斜着滑也能横向滚动，不再整页跟着动、也不误触长按菜单

## 0.19.0

- 工作树：新建会话可以放进一个新的 git 工作树（新建页选位置和起点分支），侧栏有记号、信息栏有卡片，设备设置里能看所有工作树。子会话、任务卡、交接默认跟着父会话所在的目录，卡片和派子会话的弹窗上可以换。会话归档时干净的工作树删目录（分支留着），有改动的留着；取消归档、重新打开时建回来（有快照从快照恢复，分支动过就三方合）；删会话前先转给还在用它的会话。自动清理只收已归档会话的工作树，置顶、正在跑、刚建的不动。差异对着工作树的起点，可以合回基础分支。协议扩展 `worktrees`
- 后台命令：Pi、OpenCode 和通用 ACP 入口也能在后台跑 shell（Litch 注入的 `litch_shell`），跑完叫醒模型接着做，进输入框上方的后台任务那一行；放到后台的子进程按进程组跟着。设备设置里每个 harness 各有开关，默认开；Gemini、Qwen 不带。Claude Code、DSH 用它们自带的，Codex 照旧不在跑完时叫醒
- 输入框里 @ 一个会话：单子里多一组“会话”，选中写成 @[标题]，对话里画成能点的会话片；模型拿到的是会话号，能用 `litch_sessions` 读，读不到的附最近一个回合的摘录。侧栏会话菜单有“在输入框里引用”。手机端同样
- 后台任务那一行在新回合进行中也照样显示（以前一发消息就不见了，后台的任务其实还在跑）。桌面和手机
- Claude Code：过程里“发消息给 uds:/tmp/cc-socks/…”改写成对方会话的名字，是 Litch 的会话时用 Litch 里的标题、能点过去
- 建议任务卡“在这里做”照 Claude 桌面端：那句话进输入队列，回合在跑就排着（看得见、能撤），不再要等回合结束才发；卡片写“已交给这个会话”
- 给设备装 harness：npm 装的升级后版本不变的问题修掉。新版装进了 npm 全局目录、却被 PATH 上更早的旧版挡住（或那个目录不在 PATH 上）时，改用新装的那份并写进命令行路径
- 手机端：会话列表按主子关系画成树，照桌面侧栏（子会话挂在父会话下、可收起）
- 手机端：深色主题下回答里的表格、引用等看得清了（以前落到组件的浅色默认值）；浅色主题下代码块的语法高亮不再发白
- 手机端：输入区的“＋”、输入框、发送/停止三者始终等高，回合进行中占位文字折行时不再上下错开；开着键盘锁屏再亮屏，输入区不再浮在屏幕中间
- Claude Code：官方账号（只有一个）和用户自己加的多个供应商（Anthropic API key、Anthropic 兼容网关）共存，不再三选一。各家的型号进同一个模型选单，能用的多于一家时显示成“[供应商] 型号”、ID 写成 `<供应商>/<型号>`；每个会话按所选型号的供应商起 CLI，下一回合可以换，新会话照上一次选的。供应商的密钥由适配器存在状态目录的 `provider-secrets.json`（0600），不进 `~/.claude`，不改账号的登录；没填密钥的供应商报错，绝不退回账号的凭据。网关可以手填型号或从它的 `/v1/models` 拉取（协议扩展：`litch/harness/providers/discoverModels`）；Claude Code 自己配置里的凭据或网关列成只读的“Claude Code”。以前的 `LITCH_CLAUDE_*` 变量与“当前供应商”不再使用（不迁移）。桌面端：详情设置“账号”页按两种模板加改供应商，编辑网关时“从 provider 拉取型号”列出来勾选后写回清单（模板上的 `discoverModels` 指着那一栏）；会话中途选了另一家的型号，输入框下面提示下一轮起换到哪家；供应商或登录变了模型选单重新取。手机端同样：详情设置“账号”页编辑网关时可以拉取型号勾选，会话中途换了供应商在输入框上面提示一行。复古皮肤下带供应商前缀的型号不再外面再套一层方括号（以前显示成“[[Account] Sonnet 5.5]”）。供应商删掉后，还在用它的型号的会话报“没有这个供应商”，不再改走账号；网关的额外请求头和密钥一起存在密钥文件里，读出去只有末四位；改供应商的主机或密钥位置要重填密钥；账号会话不再沿用 settings.json 里写给另配模型服务的型号映射
- Claude Code：会话之间的消息不再因为对方换了进程而发不到。会话的收件箱地址按会话固定（`cc-socks/litch-<会话号>.sock`，经 CLI 的 `--messaging-socket-path`），打断回合、空闲回收后再开回合换了进程，别的会话照着旧地址（收到的消息里的回信地址）照样发得到。以前这时报 ENOENT，模型会说对方不在线
- Claude Code：Litch 的会话给本机另一个没在跑的 Litch 会话发消息（按地址或按名字）时，先把对方拉起来再发：对方开一个来历为“来自其他会话”的回合，和对方在线时一样。拉起来了却没等到消息（发送失败）的，那一回合 60 秒后写一句说明收尾。Claude 桌面端、终端里的会话发来的照旧只在对方进程活着时收得到
- 扫码绑定手机：设备走 Tailscale SSH、桌面端按 MagicDNS 名（或短名）连它时，出码对话框的主机默认填它的 tailnet IP（手机上开着别的 VPN 时 `*.ts.net` 常常解析不了）；主机一栏旁加下拉，在 IP、MagicDNS 全名、短名之间换。设备服务在 `litch/pair/start` 的结果里多带 `tailnet`（名字和地址）。`codex-harness-adapter pair` 选 Tailscale 方式又没给 `--host` 时也用 tailnet IP
- 手机端：回答里的行内代码照桌面端画，左右留白、圆角、框只包住字不占满行高、不描边；列表、引用、文件链接里的行内代码也是等宽字了（以前被画回正文字体、框和字对不齐）
- 手机端：输入区下面“上下文 N% ›”或会话菜单“用量与额度”打开用量页，上下文占用和账号订阅额度（Claude Code 的 Anthropic 订阅、Codex 的 ChatGPT 登录：各窗口用了多少、多久后重置）；会话菜单和用量页都能“压缩上下文”，harness 不会压缩时不出
- 手机端：长按回答的菜单里加“选择文字”，选中一段后在系统菜单里点“回复”，那段作为引用加到输入框上面（和桌面选字评论同一种评论片）
- 手机端应用更新：更新横条在会话列表顶上也出；点了“更新”之后装不上（签名和装着的不同、不是新版本、文件不对）时横条说明原因，不再一闪就没。签名不同多半是装过测试用的包，卸载后装一次发布版即可；下载中途断网时横条可以重试，失败横条可以关掉（同一个包不再提示，有新包再说）

## 0.18.0

- 输入区：回合在跑时连按两下 Esc 停止（照 ChatGPT 桌面端，两下之间不超过 2 秒），输入框里有字也行、焦点不在输入框也行，停了字留着、焦点回到输入框。第一下在底栏写“再按一次 Esc 停止”，停止按钮在的话描一圈。弹层、菜单、“/”“@”单子、对话框里的 Esc 只关它们；焦点在别的输入框、终端里不算；有审批、提问等着时 Esc 留给卡片。侧面板子代理页里按的归子代理自己的回合。设置页快捷键里有这一条
- 会话树：收尾带的建议卡片和问题等回合结束再出现，位置不变（最终回答下面），看着回合结束时滑进来（关了动效不播）。以前模型照规矩先收尾、再写回答，卡片比回答先出来、没头没尾。回合中途 start 提的提案照旧收到就出，侧面板“建议任务”不受影响。手机端同样（不播动画）
- 会话树：没调收尾时设备进程替用户提醒模型补调的那一回合对用户透明：不再画“上一回合未调用收尾，已提醒模型收尾”、过程和用时，只留补调收尾带出来的建议卡片和问题，看起来就接在上一回合下面。手机端同样
- Claude Code：子代理自己派出的后台子代理不再一派出就显示“完成 · 0 毫秒”、结果是启动回执；照常显示进行中，等它真的结束才收尾。那条启动回执不带结构化结果，以前没认出是后台启动
- Claude Code：工具调用之间那段说明（旁白，送来时装在 thinking 块里、签名标了 narration）照 Claude 桌面端画成说明文字，不再画成思考；真思考照旧。读原生记录、子代理同样。思考文字改成一块收完再出，默认设置下真思考本来没有字，看不出差别；打开了思考摘要时摘要整块出现
- Claude Code：空闲的会话也收得到别的会话发来的消息。设备设置 Claude Code 一组加“空闲会话保持在线”（`harness.claude-code.idleKeepAlive`：关、15 分钟、1 小时、4 小时，默认 1 小时，改了重启 harness）：回合结束、没有后台命令时 CLI 进程再留这么久，接着聊也不用重起。最多同时留 8 个（和看管后台命令的进程共用上限），满了先关闲得最久的；每个约占 100–200MB 内存。只在开着“接收别的 Claude 会话的消息”时生效；`CHA_CLAUDE_KEEP_ALIVE_IDLE_SECONDS` 没设时，开着收件箱就留 1 小时，关着不留
  - 开着收件箱时，客户端全断开不再马上关掉空闲的进程，照样到时退出，桌面端关了别的会话也还发得进来
  - 起标题、侧聊这类临时会话不做空闲保留
  - 留着的进程起来之后，Claude 的登录或模型服务设置（环境变量、`settings.json` 里的凭据）变了，下一回合换一个新进程，不再用旧凭据
- Claude Code：收件箱里的登记名用会话名（用户改的或起好的标题），别的会话 `ListAgents` 看到、`SendMessage` 发往的是“修 CI”这样的名字；进程开着时改名当场跟着换（同时记成原生会话的标题）
- 新建会话与切换模型：一档强度也没得选的模型不再发强度。以前会发它在模型清单里报的默认档，DSH 上没配推理档的模型（`cordis.patch.yml` 里自己加的供应商常这样）报的是 `off`，发过去整个选择被拒（“does not support reasoning effort "off"”），会话建不起来
- 新建会话页：harness 选单里没装的那一项只写“未安装”，旁边一个“去安装”，点了打开那台设备的设置页去装
- 插话（回合进行中发消息）：设置是“立即发送”却总在排队、要手动点“现在就说”的问题修掉了。插话的消息号以前每次启动都从头数，Claude Code、Pi 入口按“会话 + 消息号”永久记账，重启后在老会话里撞上以前用过的号就被拒（“消息 ID 已被不同内容使用”），而自动插话被拒时不出声。现在消息号带着每次运行的记号；自动插话没插成时会话里写明原因，消息照常排着
- Claude Code：回合进行中插进来的话上也有“回退到此处”和“分叉”，照 Claude 桌面端的做法切在这条话之前（回退把它放回输入框；分叉带上它和模型回它的话，到下一条插进来的话之前）。其他引擎不会切在回合中间，插进来的话上不出这两个按钮。协议扩展：能力位 `features.revert.byItemId`，`thread/revert`、`thread/fork` 多一个可选的 `beforeItemId`

## 0.17.1

- 依赖安全升级：Claude Code 入口用的 `@modelcontextprotocol/sdk` 升到 1.32.1，守护进程与适配器改用 Go 1.26.10 编译（源码构建的最低 Go 版本随之改为 1.26.10），修掉 `cha-v<版本>.tar.gz` 里这两处的已知漏洞

## 0.17.0

- 对话区：回合结束后滚到靠近最上面时收起步骤组、整段过程、思考或命令，被点的那一行不再往上跳（以前会跳走收起的高度，眼前的内容滚出屏幕）；展开、收起都留在原位
- 对话区：回合末尾“{harness} 正在工作”那一行不再随命令、工具调用、思考的开始和结束闪一下，只在说明或回答正文出字、等人答复时让开，出完字约 0.3 秒后回来，用时照常走；在想的时候步骤组那一行不再也写“正在工作”，只有思考的头一行。手机端同样
- 发版：发布页多一份给集成方的 Claude 入口包 `cha-v<版本>.tar.gz`（编译输出、运行依赖、记版本的 `cha-build.json`）和它的校验和清单 `cha-SHA256SUMS.txt`，在钉了摘要的容器里出，同一个提交在哪出都是同一个 sha256（`scripts/package-cha.sh`）；0.16.0 的那份已补传
- 设置页“按 harness 开关”那棵树只列设备上启用着的 harness：在设备设置里停用的不出行，设备那一格的三态和点了设整列也不算它；开关值不清，启用后出现、照旧生效。手机端任务卡那一列同样
- 持续目标：达成后照官方 ChatGPT.app 自动清掉目标（`thread/goal/clear`），输入框上方那一行随之消失，在达成它的那一轮最后一条回答下面写“目标已达成 · 用时 N”；再设新目标时这一句跟着拿掉
- 持续目标：手机端也有了，规则和桌面一致——只在会持续目标的会话（原生 Codex、Claude Code）出现；输入框上方一行（状态、用时、目标的话，可暂停、继续、清除，清除不弹确认）；斜杠单子里有 `/goal`（新会话页也能用，只收文字）；续做回合开头一行“目标未达成，自动继续”；达成后自动清掉、回答下写用时
- 侧栏底部改成横排三个小按钮：定时任务、外观、设置。“外观”往上弹一小块，可直接改皮肤、明暗、语言，其余项在设置页的“外观”里；设置图标重画成齿轮（原来的样子像太阳，容易被当成深浅切换）
- 界面文案全面改写：桌面、手机、核心报到界面上的错误和主进程弹窗改成书面、简洁的说法，删掉含义已经明确的说明；产品名统一写作 Codex、Claude Code、Pi、DSH、OpenCode
- Claude Code：会话之间能互发消息。设备设置 Claude Code 一组加“接收其他会话的消息”（`harness.claude-code.crossSessionInbox`，默认开，改了重启 harness）：开着时这台机器上别的 Claude 会话（Claude 桌面端、终端里的 CLI、Litch 里别的 Claude 会话）可以用 `SendMessage` 发消息进来，不论对方是不是跳过确认档都直接投递，按接收会话自己的权限执行。收到的消息照 Claude 桌面端画在用户位置，上面写“来自 X 的消息”，对方跳过确认时有标记，来自 Claude 桌面端的会话可以点回去；空闲时收到的那一回合不再写“后台任务”的来历；发送方的 `SendMessage` 收成“发消息给 X”。只在 Litch 的 CLI 进程活着时收得到（回合在跑、有后台任务）。新协议扩展 `peerMessages`，没声明的连接看到的是普通用户消息。手机端同样
- Claude Code：子代理看门狗按“多久没有子代理活动”计时，而且逐个子代理计时、只停没动静的那个，回合和别的子代理照常，告诉模型是 Litch 停的；主模型用 `SendMessage` 续跑子代理时在子线程上开回合
- Claude Code：文件改动的差异带行号和行数的 hunk 头，客户端认得出补丁、增删能染色，空行不再丢；第一个回合的上下文用量就带窗口大小；连不上的 MCP 服务跳过、不再让整个回合失败（ACP 的客户端工具桥起不来时这次不挂）
- 用量环弹层显示账号额度：Claude Code 订阅的 5 小时、每周与按模型分的额度和重置时间；上下文与额度用同一种行，压缩上下文改成整宽按钮
- 远程设备服务一键升级：设备上的服务比应用旧时，设备详情里提示，确认后经 ssh 装应用这一版，空闲时换上并重连。手机端只提示
- 日志：设备侧统一进 `<状态目录>/logs/`，桌面端进 `~/Library/Logs/Litch/`，按大小、个数、天数轮转清理（`LITCH_LOG_MAX_BYTES`、`LITCH_LOG_KEEP`、`LITCH_LOG_MAX_AGE_DAYS`），记协议请求摘要；诊断页能打开日志文件夹
- 外观加“对话区宽度”：宽（正文最宽 1280，默认）和紧凑（760）
- 信息栏照 Claude 桌面端右侧栏重做外观；对话区和信息栏的滚动条改成悬浮式
- 扫码绑定支持开着 Tailscale SSH 的设备：手机走 tailnet 地址时用自己的钥匙登进去执行登记
- 会话树：子会话的回报带回合的错误原文；用户亲手停掉、归档的子会话只记回报不唤醒父会话；删会话时一并删它带的动态工具；`litch_*` 工具在不在 Litch 里的会话报不支持时不再反复调用

## 0.16.0

- 后台任务：回合结束后还在跑的工作（Claude Code 的后台命令和子任务、原生 Codex 回合结束时还在跑的命令、dsh 的后台作业）有了统一的集合（协议扩展 `backgroundTasks`）。桌面端输入框上方一行写几个在跑，点开右侧“后台任务”页看运行中和已结束的（名称、用时、来源回合）；侧栏有记号；后台跑完引擎自己接着做的回合开头写一行。手机端同样
- Claude Code：和 Claude 桌面端接力同一个会话。别处的进程（Claude 桌面端、终端）开着导进来的会话时，Litch 这边只读（协议扩展 `nativeOwner`），输入框置灰说明；Claude 桌面端换号后的旧会话不再重复列出
- 任务卡第二轮：规则照 Claude 桌面端现行的写法改写（什么才值得单开一个会话、接着刚查明的事往下做就留在这里、没做完没验到的仍是这个任务、大多数回合没有后续）；`wrap_up` 加 `ask`、`actions`，回合最后可以问一句并给一两个回复按钮；一个回合的建议卡和问题固定画在最终回答下面；卡片上加“在这里做”；起子会话没写的模型、强度一律沿用父会话当下的设置（以前用 harness 的默认模型）
- 按“设备 → harness”两级开关：设置页新的一节，一棵树三列（任务卡、内置浏览器、Computer Use），勾整台设备就是勾上它的全部 harness；任务卡存在设备上（`harness.<id>.taskCards`，关着时这个 harness 的会话不带建议和收尾，已有会话当场生效），浏览器和 Computer Use 存在桌面端，关着的建会话时不挂那组工具；卡片右上角“⋯”里可以直接对这个 harness 关任务卡；`litch config tools set` 加 `--harness`、`--task-cards`。手机端有任务卡那一列
- 持续目标（goal）：原生 Codex 和 Claude Code 会话可以用 `/goal` 设一个目标，没达成时自动接着做；输入框上方一行显示目标，可暂停、清除、修改，右侧有“目标”页，停止回合时先暂停目标。其他 harness 不显示
- 设置页加“回合进行中发消息”：立即发送（默认，插进正在进行的回合）或排队；插不了话的 harness 自动排队；收尾的回复按钮也跟着它走
- 侧栏：底部只留“定时任务”和设置齿轮，设备、已归档对话、版本收进设置页；按 harness 筛选时不再藏项目和组，会话全被筛掉的写一句“有 N 个对话被筛选过滤”带“关闭筛选”；“更多”里加“永远显示活动对话”（默认开）；组和“项目”能拖着排先后，拖着整理改成插入线
- 对话区：过程收起行和步骤组上不再写“N 条失败”；没有可显示文字的思考不画，有文字的是一行浅字、点开看全文；步骤组的用时是这一组从头到尾的时长；“{harness} 正在工作”后面带本回合用时
- Pi：上下文满了、自动压缩失败的回合报成失败并写明原因（以前静默显示完成，接着发话每次都撞同一堵墙），之后不再开提醒收尾的回合
- 设备服务：为会话树订阅的会话用完就退订，原生 Codex 闲置后放开会话，ChatGPT.app 不再一直提示“已在另一个应用中打开”；退出 Litch 时可以选择是否一起关后台服务（可记住选择，“文件”菜单里改回）
- 内置浏览器从 Chrome 等导入时能导入已保存的密码了（以前密码库没接进导入，一律显示“这台电脑上还读不了”）
- 新建对话页：点过一次“配置助手”后不再每次新建都预填它；换项目、换设备不再把选好的 harness 和设置还原成默认
- 输入框底栏：强度、速度、权限菜单只列名字，说明挪进提示；计划模式改成开关

## 0.15.0

- Claude Code：新增 `CHA_CLAUDE_KEEP_ALIVE_IDLE_SECONDS`，回合结束后没有后台命令的 CLI 进程再留这么多秒，同一会话的下个回合直接用，不再重起；默认 `0`，和原来一样回合结束就退出。和后台命令共用 `CHA_CLAUDE_KEEP_ALIVE_SESSIONS` 的上限，满了先回收闲得最久的空闲进程；会话归档、删除、卸载、回退，全部客户端断开，改技能配置，适配器停止时马上回收
- Claude Code：计划模式里模型说的话照上游 codex 记成回答（agentMessage），回合的最终文本就是它；计划条目只来自回答里的 `<proposed_plan>` 块、计划文件和 ExitPlanMode 交来的计划。模型只把计划说出来就交（没写文件、没用 `<proposed_plan>`）时，交计划时拿刚说完的那段话补一个计划条目，客户端照样能问要不要执行
- Claude Code：模型用 Read 看图时照上游 view_image 另有一个 `imageView` 条目（路径是绝对路径），实时发出、存进回合（全量视图里有），读原生会话的历史也画出来；Read 自己的工具条目照旧
- 适配器：Codex 协议基线从 0.157.1 升到 0.163.0（`codexProtocol`、快照、方法表、`runtime/info` 和 `codex --version` 报的版本），CI 和“一键安装”的验证版 codex 改成 0.163.0；作为 harness 接进来的 codex 下限仍是 0.157.1
- 适配器：`modelProvider/capabilities/read` 不再带 0.163.0 删掉的 `namespaceTools`（六家入口）
- Claude Code：支持 0.163.0 新增的 `thread/items/read`、`thread/attachmentOwner/list`，`thread/items/list` 的游标可以是回合里的一个条目（`{type: "item", itemId}`，Pi、DSH、OpenCode、ACP 的入口同样支持），`thread/list` 支持 `excludedThreadIds`，`mcpServerStatus/list` 支持 `serverName`；`mcpServer/oauth/login` 的应答和完成通知带同一个 `loginId`
- Claude Code：入口夹在它和 Claude Code CLI 之间的守护进程从 node 脚本改成 Go 程序（`cmd/claude-process-guard`），职责不变（按进程组起 CLI、转发输入输出、记下后台命令的进程身份、入口或 CLI 崩溃时不留孤儿），每起一次 CLI 少一个 node 进程。`packages/claude` 的构建（`npm run build --prefix packages/claude`）现在要 Go（>= 1.26.6），会把 linux、darwin、windows 的 amd64 和 arm64 各编一份放进 `dist/claude/src/process-guard/`，暂存和打包只带目标平台那一份
- Claude Code：`thread/inject_items` 收 assistant 消息（`output_text`），和 user 消息一样写进原生会话、进下一回合的模型上下文，一批里角色交替时按原顺序各成一条；照上游不生成回合、不发通知，`thread/read` 和条目分页里看不到。工具调用、推理、developer 消息等别的 Responses 条目仍拒绝（上游都收）
- Claude Code：`item/tool/requestUserInput` 的 `isBlocking` 照上游 0.163.0 只在计划模式下是 `true`（原来一律 `true`），两种都照旧一直等到有人回答；同一条连接再 `thread/resume` 时，挂着没答的提问和审批在恢复应答之后用原来的请求号再发一次（上游恢复时不管这条连接收没收到过都重发），客户端换了逻辑通道、底下还是同一条连接时也能找回来；客户端执行的工具调用（`item/tool/call`）仍不重发
- Claude Code：动态工具（`dynamicTools`）一律直接交给客户端执行，不再走 Claude Code 这边的审批和沙箱，计划模式、只读沙箱、子代理里也直接放行，和原生 codex 一样（用户自己配的 MCP 服务不算动态工具，照旧走审批）；原来只有 `litch_` 开头的命名空间这样，别的命名空间和不带命名空间的工具按会话的审批策略先问、按沙箱拦
- Claude Code：去掉入口给普通回合加的“Codex 桌面展示风格”系统提示（对话风格、Mermaid 等），适配器不再维护呈现类指令；需要的客户端自己经开发者指令给
- Claude Code：新增三个开关，默认都和原来一样：`CHA_CLAUDE_SETTING_SOURCES` 选读哪几层 Claude Code 设置（只给 `user` 时工作区的 `.claude/settings*.json`、`CLAUDE.md`、`.mcp.json` 都不读；入口自己列技能、钩子、模型和认凭据作用域时也只看选中的几层）；`CHA_CLAUDE_PLANS_LOCATION=config` 把计划文件放到 Claude Code 自己的配置目录，工作区里不留 `.claude/plans`，用户、项目设置里配的 `plansDirectory` 被盖掉，计划模式只豁免本会话的那一个计划文件；`CHA_CLAUDE_THREAD_ID_HEADER=1` 让模型请求带 `thread-id` 头，给按线程计费的代理用（设置的 `env` 里配了 `ANTHROPIC_CUSTOM_HEADERS` 也盖不掉它，原有的头保留）。认不出的值启动就报错
- Claude Code：Linux 上不再要求装 `socat`。原来入口启动时会查它，可适配器早就关了 SDK 自带的沙箱，受限命令只经自己的 bwrap 包装器，用不到 socat
- Litch：回答的呈现风格由 Litch 自己给。Litch 建的会话（含子会话、定时任务的会话）告诉模型回答显示在 Litch 里、能渲染 Markdown 和 Mermaid 图，要对话式地回答而不是终端式；用户自己的指令优先。经命名空间 `instructions` 送进系统提示（新的 `litch_presentation`：不带工具、只带 instructions），Claude Code 只在普通回合放、带 `outputSchema` 的回合不放；原生 Codex 不带。官方桌面端直连各 harness 的入口时没有这段
  - 影响：适配器的 Claude Code 入口不再自带原来那段“Codex 桌面展示风格”提示。升级前建的会话（Litch 里的也一样）恢复后没有任何呈现提示，回答可能更像终端里的风格；新建的会话才有 Litch 这段。这段话跟着会话存：Litch 建的会话在官方桌面端打开，模型照样被告知回答显示在 Litch 里
  - OpenCode 上只有在会话还带着别的 Litch 工具时这段话才送得到（桌面端建的会话总带着）；经聚合面转给原生 Codex 的建会话、恢复、分叉请求里如果有不带工具的命名空间，设备进程整个去掉，免得上游拒绝整个请求
- Claude Code：`app-server` 接受 codex 风格的 `-c key=<TOML 值>`，认 `approval_policy`、`sandbox_mode`、`default_permissions`、`developer_instructions`、`permissions.*`、`mcp_servers.*`，其余键记日志后忽略；这一层叠在 `config.json` 上，不写回
- Claude Code：支持配置里自定义的权限档位（`permissions.<名字>`：`extends` 内置档位、`filesystem` 的 read / write / deny 与子路径、`network.enabled`，判定照 codex 取最深的条目），`thread/start`、`turn/start` 等认档位名和 `runtimeWorkspaceRoots`，`default_permissions` 管不带权限的新会话，`permissionProfile/list` 列出它们。禁读同时作用于命令沙箱（macOS 的 sandbox-exec、Linux 的 bwrap 用空 tmpfs 盖住再挂回放开的子目录）和 Read、Glob、Grep、LS 等文件类工具。读文件照 codex 不走审批：读工作目录外的文件按可读范围直接放行或拒绝（原来会变成审批请求，`approval_policy=never` 下连内置 Skill、`/etc/os-release` 都读不了），内置档位整个磁盘可读。可写目录下的 `.git`、`.agents`、`.codex`、`.aws`、`.claude` 默认只读（照 codex，`.claude` 是加的；工作区里的计划文件照常能写），不存在的禁读路径也受管，大小写变体按磁盘上的真实路径判定。子代理线程和在子线程里追问的回合沿用父会话的档位。MCP 工具、动态工具、`Monitor` 等自己带命令的工具和 `command/exec` 不受档位管
- Claude Code：支持 codex 的 `shell_environment_policy`（`inherit`、`set`、`exclude`、`include_only`、`filters`、`ignore_default_excludes`），可放在 `-c`、`config.json` 和 `thread/start` 的 `config` 里，线程的叠在进程级上面，作用于模型的 Bash 命令（含子代理的、后台的），在沙箱里生效，不改 Claude Code 自身的环境；配了它或选了自定义档位的会话，Linux 上文件类工具不许读 `/proc`，Skill 的内联 shell 关掉
- Claude Code：Skill 开关照 codex 存进配置的 `skills.config`（按 SKILL.md 路径或名字，按顺序后面的为准），`config/batchWrite` 写它和 `skills/config/write` 同效；同名 Skill 按路径给不同开关不再报错，额外目录里关掉的不链给 Claude Code。原来 `skills.json` 里的开关不再读，要重新设
- Claude Code：`thread/start`、`thread/resume` 等的 `config.skills` 照 codex 按会话生效（接在 `-c` 后面，换成该会话 CLI 的 `skillOverrides`），`skills.bundled.enabled = false` 关掉 Claude Code 自带的 Skill；线程 `config` 与 `-c` 的叠法改成 codex 的（整张表替换、带点的键只换那一项），`shell_environment_policy` 同样照此
- Claude Code 行为变化：Linux 上 Bash 命令的 bwrap 沙箱另起 PID 命名空间（`--unshare-pid`，照 codex），命令里看不到宿主的其他进程，这一条不选自定义档位也生效。Docker 默认配置下挂不了新的 /proc 时（第一次跑命令探测一次），沙箱里的 /proc 是空的，`ps`、`/dev/stdin`、bash 的进程替换用不了，容器加 `--security-opt systempaths=unconfined` 可恢复；`config.json` 里已经写了 `default_permissions` 的，新会话的沙箱模式从此按它来（原来这个键不认）；`config.json` 里的 `permissions` 形状不对时进程起不来（原来不看这个键）
- Claude Code：回合正在收尾、不再收插话时，`turn/steer` 回错误的同时不再把这句话留在回合记录里，同一个消息号重试也不会被当成已经收下（上游同样拒绝往收尾中的回合里插话）
- Claude Code：适配器自己连的 MCP 服务按会话跨回合复用连接，第二个回合起不再重起 stdio 服务、不再和 HTTP 服务重新握手（先 ping 一次确认还通）。配置或工作目录变了就重建；会话归档、删除、卸载、回退、客户端全都断开、适配器停止时关掉；没人用的连接默认留 10 分钟、整个适配器最多 8 条（`CHA_CLAUDE_MCP_IDLE_MINUTES`、`CHA_CLAUDE_MCP_IDLE_CONNECTIONS`，设成 `0` 回到每回合重连）。有状态的 stdio 服务（浏览器类等）因此在同一个会话里跨回合保留状态；回合被打断、请求被取消或超时过、重新登录过 OAuth 的连接不留
- Claude Code：模型接口出错时回合的错误带上 `codexErrorInfo`，按上游 codex 的种类归：过载（529）是 `serverOverloaded`，429 是 `responseTooManyFailedAttempts`，余额用完是 `usageLimitExceeded`，上下文超长是 `contextWindowExceeded`，鉴权失败是 `unauthorized`，500 是 `internalServerError`，其余带状态码的是 `httpConnectionFailed`；客户端按这个做容量重试不用认错误文字
- Claude Code：回合进行中再发 `turn/start` 时，和上游 codex 一样并进正在跑的回合（相当于 `turn/steer`），回执里是那个回合的号，不再回 `-32009`；带图片的、追问子代理的、审查和手动压缩的、带 `outputSchema` 的回合照旧拒绝，这次请求里的模型、权限等设置不跟着改
- Claude Code：输入里选的 Skill（`{type: "skill"}`）照上游 codex 把 SKILL.md 正文作为 `<skill>` 片段放在这一轮的话前面交给模型，`turn/start`、`turn/steer` 都是；原来拼成跟在话后面的 “/名字”，技能不在开头时 CLI 不展开，正文到不了模型。关掉的技能什么都不给；不在技能清单里的（比如 CLI 插件带的）照旧转成 “/名字”
- Claude Code：提示缓存时长改成开关 `CHA_CLAUDE_PROMPT_CACHE_TTL`（`default` 或 `1h`），取代 `CHA_CLAUDE_EXTENDED_CACHE_TTL`（旧开关删掉，设了也不认）。**行为变化**：入口原来总往 `ANTHROPIC_BETAS` 补 `extended-cache-ttl-2025-04-11`（官方 CLI 不这么做），现在默认什么都不设，CLI 发的请求和直接跑 CLI 时一样：用 API key 时 `cache_control` 不写 `ttl`（5 分钟）、`anthropic-beta` 里没有这个 beta；订阅登录时 CLI 自己写 `ttl: "1h"` 并自己带上这个 beta。设成 `1h` 时照 Claude 桌面端的做法给 CLI 设它自己的 `ENABLE_PROMPT_CACHING_1H=1`、`CLAUDE_CODE_PROMPT_CACHE_TTL=1h`、`CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=5m`（用户设过的同名变量照旧），ttl 和 beta 由 CLI 自己决定：API key 时主对话的请求写 `ttl: "1h"`、带上这个 beta。认不出的值启动就报错
- Litch：设备设置里 Claude Code 一组多了“提示缓存时长”（跟官方一致 / 1 小时），默认跟官方一致，写到设置键 `harness.claude-code.promptCacheTtl`，经 `CHA_CLAUDE_PROMPT_CACHE_TTL` 交给 Claude Code 的运行时，改了重启它。用 API key 的长对话改成 1 小时更省（缓存过得慢、少重新写入），但缓存写入的单价更高
- Claude Code：新增开关 `CHA_CLAUDE_SESSION_TITLE`，默认 `on`，和原来一样自动给会话起名；设成 `off` 时整个会话不再发起标题的小模型请求（CLI 设 `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` 不自己起，入口也不请它起、不读标题），会话名一直是空的，只有客户端 `thread/name/set` 改名时才有、才发 `thread/name/updated`。认不出的值启动就报错
- Claude Code：原生工具执行前不再等 CLI 把这次调用写进会话记录，每次工具调用少等约 80 毫秒（4 核容器里实测一次工具往返的中位数从 124 降到 43 毫秒，codex 0.163.0 是 45 毫秒）。钩子把调用记进入口自己的库就放行；回合开始前逐条到会话记录里核对，调用已经发出、没进会话记录、写它的 CLI 也不在了的（入口崩溃、CLI 被强杀、断电），在这一回合的话前面告诉模型这几次调用结果未知、先核对再依赖或重做，和 CLI 自己给打断的调用补的那条结果同一个意思；子代理里的调用、并行的几次调用都一样。原来的保证不变：发出过的调用不会被模型当成没发生过。只剩一处要等：新会话的会话记录文件还没写出来时（CLI 收到话后约 100 毫秒才写第一批），钩子等文件出现再放行，免得这时崩了下一回合连会话都恢复不了；真实模型想得比这久，一般用不着等。钩子收到的事件找不到对应回合时改为拒绝执行（原来放行）
- Claude Code：交给模型的权限申请工具（`request_permissions`）描述里去掉内部名称；MCP 服务 OAuth 动态注册报的客户端名从内部名称改成 `codex-harness-adapter`，可用 `CHA_CLAUDE_MCP_OAUTH_CLIENT_NAME` 改。已经注册过的客户端不受影响，下次重新注册才用新名字
- 会话树：收尾的顺序照 Claude 桌面端改成先调 `litch_sessions.wrap_up`、再写完整的最终回答（规则、工具说明、返回提示都改，提醒回合仍只要一句）；原来模型先写长回答、再空收尾、最后补一句短话时，对话区把长回答收进“已处理”只露出短话，现在这种回合里长回答和短话都按回答画。新设置“每回合收尾”（`sessions.wrapUp`，默认开）：关掉时之后新建的会话不带 `wrap_up`、规则不要求收尾、也不提醒，建议改用 `start` 的提案；`litch_sessions` 其余照常；设备进程直接起时用 `--wrap-up on|off`
- Claude Code：上下文用量的窗口改取 CLI 自己 `/context` 用的那个（解析后的自动压缩窗口），设了 `CLAUDE_CODE_AUTO_COMPACT_WINDOW` 等时按它算，取不到时退回模型窗口；压缩菜单项去掉说明文字
- 原生 Codex：Litch 新建的会话第一回合后由设备进程用 luna 系的小模型自动起名（账号的模型列表里有才起，不覆盖用户自己改的名字）；Codex 详情设置的“配置”里加“自动起名”开关，默认开，存在设备上，不写进 Codex 的配置文件
- Litch：回合末尾的“正在工作”只在空档里显出来（正在出字、工具在跑、卡片等人回答时不显示），空档持续约 400 毫秒才出，桌面与手机一致
- Litch：侧栏“无项目”那一组的标题行加上新建会话按钮（桌面与手机）

## 0.14.0

- Litch：选中回答里的文字加评论。桌面端在助手的话（含过程里的说明、代码块、表格）里选字，选区上方出“评论”“复制”；手机端长按回答出“评论这条回答”，在只读全文页里选一段。评论加到输入框上面，一条消息最多十条，能改、删、定位原文，只有评论也能发；发出去时写成正文开头的 `<litch-comments>`，对话里画成编号的评论卡片
- Litch：Codex 边干活边问的题画成问题卡片（桌面与手机），在卡片上答，回合在跑时直接插进去
- Litch：输入框加“速度”（标准、快速），模型有速度可选时才出；模型选择只列名字。手机的设置条放不下就折到下一行
- Litch 内置浏览器：能从别的浏览器导入 Cookie 和已保存的密码（Chrome、Edge、Brave、Arc、Chromium、Vivaldi、Firefox，macOS 和 Windows）。设置页“内置浏览器”、浏览器面板的菜单和第一次打开面板时的横幅都能进；选来源和资料、勾类别、可只导某些网站的 Cookie，逐类报导入、已存在、无效、失败的条数。已有的不覆盖，一次性导入不同步。Mac 上读 Chrome 系会弹钥匙串授权；Windows 上新版 Chrome 系的应用绑定数据这一版导不了
- Litch 内置浏览器：加了密码库。密码用系统的安全存储加密，只给用户自己开的标签填（点登录框出候选，选中才填，非 https 不填）；登录后提示保存、更新或这个网站永不；设置页能列、搜、删，看不到明文。代理开的标签不填密码：代理要登录时调 `litch_browser` 的 `request_sign_in`，这个标签对代理冻结，浏览器面板出卡片请人登录，交还前清空密码框，代理只知道登录完了还是取消了；读页工具遮住密码框的值
- 会话树：派 fresh 子会话、提建议任务时“背景”和“任务”分开交：`litch_sessions` 的 `start`、`wrap_up` 的每条建议、`accept`（回答“新会话”时补的简报）多了 `background`，fresh 时必填、显示宽度至少 80（汉字算 2），原来压在 prompt 上的这道门槛挪到背景上，prompt 只要非空；fork 不要背景。子会话收到的第一条消息在任务前面多一段 `Background:`。提案存下背景（库迁移加一列），卡片展开简报时分“背景 / 任务”两段，“改了再开始”和手动派的弹窗里能看能改（全新开始时才有），手机端同样
- Litch：右边的侧面板（文件、差异、浏览器……）开没开按会话记：在 A 会话里打开，切到没打开过的 B 是收着的，切回 A 又开着；新建对话页按设备记。切会话带出来的打开不抢焦点。宽度和看的标签仍是共用的
- Litch：Claude 桌面端派出的子会话（Code 标签页里用 start_session 起的）认得出来了：侧栏默认藏起，侧栏顶上的“更多”里打开“显示 Claude Code 子对话”才出来；打开后挂在桌面端里派出它的那个会话下面、能收起，对话顶上“由…派出”能点回父会话。父会话从 Claude 桌面端自己的数据目录里读（只读），读不到、桌面端没装、父会话没导进来时照常单独列。只是显示上的父子关系：不能从父会话给它发消息，做完也不唤醒父会话。
- Litch：对话右边加了常驻的信息栏，有内容才出来，排在对话和文件、浏览器那些侧面板之间；第一张卡片是会话最近的一份待办（Claude Code 的 TodoWrite，以及 OpenCode、ACP、原生 Codex 发来的待办），全做完后收成一行。窗口窄到放不下时整栏不出，待办回到对话里
- Claude Code：前台跑了几秒以上的命令不再一直显示“正在运行”、也不再在回合结束时变成失败（退出码 -1）。CLI 为跑得久的前台命令也会发任务启动的消息（好让人中途转到后台），入口原先凭这一条就把它当成后台命令去等结束通知；现在以工具结果为准，结果里没说转到后台就是在前台跑完了
- Litch：回合结束时对面漏发了“完成”的回答、思考、文件改动和工具调用按回合的结局收尾（正常结束算完成，打断或失败算失败），不再一直显示在跑；命令（后台命令会跨回合）和派子代理的调用不动
- Litch：建议任务。模型会把值得单独做的后续工作（做事中途发现的、自己回答里建议的下一步、计划里能各自独立做的几步）提成卡片，不再只在回答里问一句“要不要我…”。卡片在对话里提出它的那个位置，写着状态（等你开始、已开始、不要了、模型撤回了、7 天没点过期了）；可以直接开始、改了再开始（harness、模型、强度、项目、目录、全新还是带上下文、标题、简报、权限都能改）或不要。侧面板新增“建议任务”标签，列当前会话的全部卡片，标签上的数字是等着的张数，点一条滚到对话里那张。也可以直接对模型说“开始第二个”；过时的卡片模型会自己撤回。你说了一件和当前会话无关的新任务时，模型先只带标题出一张卡问你“新会话”还是“在这里做”，选新会话它再写好简报开起来；做到一半你插进来一件无关的事，模型把手上的任务连同剩下的计划交给一个分叉会话接着做，这里去回答你，对话里出一张“交给了分叉会话”的卡。提卡的规矩照 Claude 桌面端改写：先判断请求是接着做还是新任务，拿不准算接着做；主动提的一回合最多三张，计划拆分另算。模型一回合最多提四张，简报太短（汉字按两个字宽算）、同名重复的不收。模型每回合最后都要“收尾”一次，建议任务在收尾时提，一次能提几张；忘了收尾时 Litch 替你提醒它一次（对话里一行轻字，设备设置“会话”里能关）。子会话停下后唤不唤醒主会话由 Litch 定，不交给模型；“改了再开始”里能改“完成后唤醒主会话”。已开始的卡片写实际起出来的子会话的 harness 和目录。输入框上方原来的提案条去掉了
- 手机端：建议任务。对话里的卡片能开始、改了再开始、不要；“新会话 / 在这里做”的卡能直接选，交给分叉会话的卡点了进分叉会话；会话详情顶上有“N 个建议任务等你开始”，点进去是这个会话的全部建议任务；提醒、唤醒、子会话回报画成轻的提示条，不再出空的消息气泡
- Litch：Gemini CLI、Qwen Code 和自填命令的 ACP agent 的会话也有 Litch 的工具了：内置浏览器、Computer Use、操作这台电脑、子会话与建议任务、定时任务（经按会话挂给 agent 的 MCP 服务 `litch`）
- 手动派子会话的弹窗多了强度、目录、权限三项
- DSH：派到 DSH 上的子会话不再在第一回合后被改成简报开头的那句话，保留派出时起的名字
- 适配器：命名空间可带 `instructions`（挂上时进系统提示的规矩），六家入口都送到模型面前；`litch_sessions` 新增 `accept`、`withdraw`、`hand_off`（把手上的任务交给分叉会话）、收尾工具 `wrap_up`，`start` 可带 `initiation: "offer"`（只带标题，等用户经 `litch/sessionProposal/answer` 选新会话还是在这里做，提案多出 `offered`、`chosen`、`here` 三种状态）（用户发起的回合没调时设备进程开一个 `remind` 回合，设置键 `sessions.wrapUpReminder`），`start` 去掉 `wake_parent`，提案记下提出它的回合和调用、了结时间，`litch/sessionProposal/list` 可带了结的，`accept` 可带 `overrides`，`litch/sessionProposal/changed` 带刚变的那几条
- Claude Code：一条回复里接连派几个子代理（或接连调几个工具，后一个的参数很长、要流好几秒）时，前面那几个不再被“原生工具意图未能确认落盘”拒掉、3 秒就失败。确认落盘的钩子原来只等 3 秒，现在回复还在流就一直等，流完再等 3 秒
- Claude Code：上下文用量有了。用量环原来一直是空的（没报窗口大小），现在窗口取模型的上下文窗口，占用取最近一次模型请求的（原来是整个回合各次请求的累加，一个回合调十次工具就把缓存算了十遍），每次请求结束就更新、不等回合结束；子代理的用量只进累计、不改父会话的占用；自动压缩后马上换成压缩后的数
- Claude Code：会话会自动起名了。读 Claude Code 自己起的标题（会话记录里的 ai-title）当会话名；宿主环境设了 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、CLI 不自己起时请它照第一句话现起一个；用户改过名的不动
- Litch：回答里的 mermaid 代码块画成图（第一次遇到时才装载 mermaid 12.1.0，严格模式），块头能切“图 / 源码”、复制、放大查看（滚轮缩放、拖动平移）；颜色、字体跟皮肤和明暗走；还在往外流时先显示源码，写错了画不出来时退回源码并写出错误的第一行。手机端照旧显示源码，块前多一行“mermaid · 图在桌面端看”
- Claude Code：别处开的回合（Litch 替主会话开的唤醒、提醒收尾回合，手机上发的话，回合中插的话）里那条用户消息，正开着这个会话的桌面端、手机端实时就能看到，不用重新打开会话；和上游 Codex 一样，回合里的用户消息作为条目发给会话的全部订阅者，带着发起方给的标识，发起方自己不会多出一条

- Litch：harness 详情设置补了模型与上下文。Claude Code 多了“模型”（可选的模型、opus/sonnet/haiku/fable 别名对应的型号、子代理用的模型、按模型的设置）、“上下文窗口”（关闭 1M 上下文、自动压缩窗口、提前压缩的百分比、单次输出上限）、“遥测与上报”（关掉使用统计、错误报告、非必要的网络请求、问卷和 /feedback）、“OpenTelemetry 上报”（开关、导出方式、协议、地址、请求头当密钥只写不读回、导出间隔、是否记下提示词和工具详情）几组，写在 `settings.json` 和它的 `env` 里，本来就配了的照样读得出来。Codex 多了“上下文”一组（全局的上下文窗口、自动压缩门槛和算法，盖过每个模型自己的），以及“模型”标签页：自定义模型清单代替 Codex 自带的模型目录，每一项原样用一个自带模型，或者以它为底稿改模型名、显示名、上下文窗口（其余照底稿），能排序、删减、恢复自带目录，重启 Codex 生效；清单写在 `~/.codex/litch-models.json`，`config.toml` 的 `model_catalog_json` 指向它
- 原生 Codex：在详情设置里先存了配置、再存 provider、MCP 或模型清单时不再报“在别处被改过”（这几块共用 `config.toml` 的版本）
- 适配器：harnessConfig 扩展加 `litch/harness/models/read`、`write`（`config/read` 的 `modelCatalog` 标明有没有），`config/changed` 的 `part` 多一种 `models`；控制命令 `codex.models` 用起 app-server 的那个 codex 导出它自带的模型目录

## 0.13.0

- Windows：npm 装的 OpenCode 现在认得出来（原来只找 `bin/opencode`，包里是 `bin/opencode.exe`，设备页一直显示不可用）
- Windows：DSH 跑命令的工具叫 `pwsh`，原来审批卡片和对话里只写工具名，现在和 `bash` 一样显示要跑的命令
- Windows 桌面端不再提供“操作这台电脑”（`litch_machine`）：它的脚本只有 macOS、Linux 的写法，原来开关照出、每次调用都失败
- Windows：Claude Code 的“只读”“项目内”两档照实写明跑不了命令（Windows 上没有沙箱），要跑命令选完全访问或用 WSL2
- Windows：管理员账号不能扫码绑定手机时，设备页说明原因和手动加钥匙的办法（原来说“服务版本太旧，请升级”）
- Windows：安装向导有简体中文了，照系统的界面语言选（原来只有英文）
- Windows：终端、文件、差异和 `@` 找文件能用了（原来在 Windows 设备上整块关着）。终端开的是 Windows PowerShell，进项目目录，Ctrl+C 能打断命令；路径认盘符和反斜杠、不分大小写；没装 rg 的机器上找文件改用 `git ls-files`，不在仓库里时自己遍历（原来落到系统的 `find.exe`，一个都找不到）。网络共享上的目录还看不了
- Litch：给设备一键装 harness。设备页每个 harness 一行版本（已装、Litch 验证过的、最新），没装的按官方方式装（Claude Code、OpenCode 用官方脚本，Codex、Pi、DSH、Gemini CLI、Qwen Code 用 `npm install -g`），默认装验证过的版本，也能选最新版，装了的有新版时一键更新；装好自动启用并重启它。装不上时说明原因，给出官方命令和安装说明的链接。远程设备一样能装（要那台机器上的适配器是这一版或更新）。Litch 不提权、不用 sudo，也不主动降级
- Litch：首次启动的引导。本机一个能用的 harness 都没有时先引导装一个；有了之后建议试试配置助手。只出一次，设置页“配置助手”里能重新打开
- Litch：配置助手。新建对话页标题下的“✦ 配置助手”打开一个本机的新对话，填好 `/litch-manual` 和“使用 Litch 产品手册帮我配置：”，用平常的话说要改什么，harness 里的模型照手册用 `litch config` 帮你改：设备与远程设备、工具开关、远程设备操作本机、设备设置与 harness 开关、手机绑定、项目、定时任务、外观与语言、内置浏览器、Computer Use、通知、诊断。放宽权限的改动（打开 Computer Use、远程设备操作本机、放宽审批、浏览器一直允许网站）在桌面端弹确认，人点允许才生效；撤不回的（移除设备、撤掉手机、删定时任务、清内置浏览器数据、清操作记录）模型要先在对话里问过你，桌面端也再弹一次确认；扫码、系统权限、harness 的登录和安装、Litch 自身的更新不经它
- Litch：产品手册技能 `litch-manual`。每次启动装进本机的 `~/.agents/skills/litch-manual`，并链到 Claude Code、Qwen Code 的技能目录（别人的同名目录不碰，配置目录不在就跳过）；设置页“配置助手”里能关掉、能看装到了哪里
- Litch：harness 详情设置。设备页每个 harness 一个“详情设置”，读写的是 harness 自己的配置文件（和设备上的命令行共用）：配置项照官方桌面端（Codex 的审批、沙箱、网页搜索、实验特性、技能插件 hooks、记忆；Claude Code 的 `settings.json`；OpenCode、Pi、DSH 各自的设置），账号（浏览器授权、设备码、粘贴授权码、API key，多个 provider 可切换；Codex 登着 ChatGPT 也能用 API key 的 provider），MCP 服务，用户级指令文件（AGENTS.md、Claude Code 的 CLAUDE.md），以及“统一模式”：一份正文，其余 harness 的指令文件改成指向它的软链（原文件先备份）。远程设备上回调到设备本机的登录经 ssh 转发
- 手机端：设备详情里每个 harness 也有“详情设置”，能改配置、看登录状态、切换 provider、用设备码或粘贴授权码登录、填 API key；MCP 和指令文件只读，要回调到设备本机的登录和统一模式在桌面端做
- DSH：改用用户自己的 `~/.dsh`（设了 `DSH_HOME` 用它），登录、密钥、模型、MCP 和用户自己开 dsh 共用；会话日志上传仍由 Litch 关掉
- Claude Code、OpenCode、DSH：新建会话的默认模型改存在 harness 自己的配置里（原来存在适配器自己的文件）
- 适配器：设备进程新增扩展 `harnessInstall`（`litch/device/harness/versions`、`install`、`install/read` 和进度通知），验证过的版本编进了命令行；命令行多了 `config`（`litch config` 的薄壳，把参数交给连着的 Litch 桌面端执行）
- Claude Code 用官方脚本装在 `~/.local/bin`、这个目录又不在 PATH 上时（官方脚本会提示这一点），设备页原来报“没装”，现在适配器会在那里找到它（Windows 上是 `%USERPROFILE%\.local\bin`）

## 0.12.0

- Litch：扫码把远程设备绑到手机上。桌面端设备详情的“手机”一栏点“在手机上使用…”出二维码，安卓客户端在“添加设备”里扫码（或粘贴配对文本）就能加上，不用在手机上配 SSH 钥匙。过程：那台机器的设备服务在 `~/.ssh/authorized_keys` 末尾临时放行一把一次性钥匙（只能用来登记，10 分钟过期，用一次作废），手机用它登录后登记自己新生成的钥匙；电脑上显示手机名和 6 位确认码，和手机上的一样再点允许。二维码里带着主机指纹，手机直接钉住，不再弹“首次连接请确认指纹”。电脑的钥匙不离开电脑；每部手机一行钥匙，在设备详情的“已绑定的手机”里能单独撤销，手机上删设备时也可以顺带撤掉
- 出码前能改给手机用的地址（别名、主机名或 IP、端口、用户）：预填桌面端的原配置，改的只是给手机的那一份，不动这台设备在电脑上的配置，下次出码预填上次改过的。手机要能直连这个地址，不支持经跳板机
- 本机也能出码，前提是这台电脑开着系统的 SSH 服务（macOS 的“远程登录”）
- 适配器：命令行多了 `pair`（在那台机器的终端里画二维码、`y/N` 确认，`--host`、`--port`、`--name` 指定手机连的地址，没有桌面端的服务器也能用）和 `pair-enroll`（一次性钥匙的强制命令，不用手动调）；设备进程新增扩展 `devicePairing`（`litch/pair/*`）。要扫码绑定，那台机器上的适配器要 0.12.0 或更新
- 安卓客户端：连这台 Mac 时，启动脚本也会去 Litch 应用包里找自带的适配器（原来只在 PATH 里找）

## 0.11.0

- Litch：会话树。一个会话可以派出子会话（同一台设备上任意 harness，可以从当前会话分叉），子会话的权限不宽于父会话；侧栏里子会话挂在父会话下面、能收起。子会话结束时把结果回报给父会话，父会话没在跑时会被唤醒接着处理（每条用户消息之后最多 10 次，没有客户端连着时不唤醒）。模型经 `litch_sessions` 这组工具派子会话、列出、读、发话、等待、打断；写类操作只作用于自己派出的子会话。模型自己提出、或者目标 harness 收不到父会话那么严的权限时（比如 Pi），派出变成提案，由你点“开始”或“不要”。会话行菜单里能手动派子会话，子会话能“脱离”成独立会话；引擎自己的子代理（Claude Code、Codex、Pi、dsh、OpenCode）在父会话里显示成子代理卡片，点进去看。设备设置里的“会话编排”可以整个关掉，默认开
- Litch：定时任务。任务存在设备上，由那台设备的服务按时执行，桌面端关着、断开了也照跑。日程有每天、工作日、每周、每月、每隔几小时、每隔几分钟、只跑一次，按设备的时区算；到点之后每次新建一个会话，或者在已有的会话里接着发。侧栏有“定时任务”一页（按设备分组、未读的运行、详情里的运行记录、立即运行、暂停继续），会话上有小钟，会话行菜单里能为这个会话建任务；模型也能经 `litch_tasks` 这组工具查看、新建、修改、删除任务和立即运行。可以开系统通知。安卓客户端也有定时任务的列表、新建编辑和详情
- 定时任务在子会话里跑出来的回合只回报给父会话，不唤醒它
- dsh、OpenCode 入口支持客户端工具：内置浏览器、Computer Use、操作这台电脑、`litch_sessions`、`litch_tasks` 在这两家的会话里也能用。ACP 入口还没有
- Claude Code 入口：关掉 CLI 自带的本机跨会话收件箱（`CLAUDE_CODE_HARBOR_KITE=0`），别处的 Claude 会话不再能往 Litch 托管的会话里投消息、开出没有用户消息的回合
- 会话树和定时任务都由设备服务提供，远程机器上的适配器要 0.11.0 或更新才有；更早的适配器照常能连，只是没有这两样

## 0.10.0

- Litch：Computer Use 有了 Windows 版（x64）。代理经 `litch_computer` 这组工具看 Windows 上应用的窗口（截图加 UI Automation 的界面树）、点击、打字、按键、滚动、设值、拖拽、选字。操作由随应用带的助手程序（`litch-computer-use.exe`）来做，不需要系统授权。每个会话第一次操作某个应用前要你批准，远程设备的会话没有“一直允许”；任务管理器、设置、控制面板、密码管理器、安全软件、登录与 UAC 提示、Litch 自己一律不许碰；浏览器、终端、资源管理器标成高风险。操作时目标窗口四周有橙色边框，上沿有“Litch 正在操作…… · 按 Esc 停止”的提示；按 Esc 本回合就停（经 Moonlight、远程桌面一类工具按的也算）；你在动鼠标或键盘时动作先等一等，桌面锁着时不动。设置 → Computer Use 里能看助手的状态、重启助手、管理始终允许的应用；Litch 以管理员身份运行或这台电脑关了 UAC 时会提醒你。打字走剪贴板粘贴（终端类窗口照旧逐字发），粘贴期间剪贴板临时被占用，粘完就恢复。
- 新增“操作这台电脑”（`litch_machine`，桌面端目前只支持 macOS）：远程设备上的会话经你点头后在桌面这台电脑上跑命令、读写文件、在两台机器之间复制文件，卡片上写明来自哪台设备、哪个 harness、哪个会话。每台远程设备各有一个开关，默认关；确认方式三档（默认“每个会话确认一次”，执行写入和读取两类各记一次；另有“逐条确认”“不确认”），没有“一直允许”；访问范围三档（默认“禁止常用敏感位置”，如 SSH 钥匙、钥匙串、浏览器资料、邮件和信息；另有“全放开”“自定义”）。Codex、Claude Code、Pi 的会话直接用这组工具；其余 harness（DSH、OpenCode、ACP agent）用那台机器上的命令 `litch-machine`，等你点头可能要几分钟，命令工具的超时要调长。Codex 默认的沙箱、Claude Code 的“项目内”“只读”挡得住 `litch-machine`，这两家用工具就行，命令行被挡时改成完全访问。
- 适配器：命令行多了 `machine` 子命令（短名 `litch-machine`，安装包的 `bin/` 下带着），经设备服务请连着的 Litch 执行；设备进程新增转交这类调用的扩展方法（`litch/clientTool/invoke`、`litch/clientTool/desktops`）。要用“操作这台电脑”的命令行，远程机器上的适配器要 0.10.0 或更新。
- Claude Code、Pi 入口：动态工具命名空间的说明接在它第一个工具的说明前面。这两家没有命名空间这一层，以前浏览器、Computer Use 的总说明（包括安全规则）模型看不到。
- Litch（Windows）：0.9.0 在 Windows 上连不上本机设备（设备进程不认命名管道，界面上一直是“本机的设备服务没能起来”），修好了。
- Litch（Windows）：内置适配器的后台服务起 Pi 运行时、设备进程时不再弹出终端窗口（默认终端是 Windows Terminal 时以前会留下两个空的终端窗口），调命令行时也不再闪窗口。

## 0.9.0

- 新增 OpenCode 入口（实验性）：经你自己装的 OpenCode（>= 1.18.0）的 `opencode serve` 接入，会话和 OpenCode 自己共用。支持逐字输出、思考过程、插话、中断、命令与改文件的审批（拒绝可附说明）、提问题卡、待办当计划、回合差异、用量、技能与斜杠命令、计划模式、按消息分叉、回退（会连文件一起恢复）、压缩、图片。装了就启用，SSH 端口 7334（`--opencode-port`），`CHA_OPENCODE_CLI` 可指定路径。
- 新增通用 ACP 入口（实验性）：说 ACP（Agent Client Protocol）的 agent 都能接进来，内置 Gemini CLI（`gemini --acp`）和 Qwen Code（`qwen --acp`）两个预设，另有一个自己填命令的 `acp` 入口（`CHA_ACP_CLI`、`CHA_ACP_ARGS`）。三个默认停用，在设备设置里打开；SSH 端口 7335 到 7337。
- 适配器：命令行多了 `--opencode-port`、`--gemini-port`、`--qwen-port`、`--acp-port` 四个参数，后台服务的启动参数记录里也会带上它们；换回更早版本的命令行时它不认这些参数。
- Litch：本机设备下会出现 OpenCode 和三个 ACP 入口；新建会话时带不带桌面的工具（浏览器、Computer Use）改成看引擎是否声明支持。
- Litch：回退的确认框照引擎的声明说清会不会恢复文件（OpenCode 会连那之后改过的文件一起恢复，其余只截掉对话）。
- Litch：引擎一个模型都没报时不再把空清单记到下次重连：ACP 入口要建过会话才知道有哪些模型，以前第一次新建会话之后输入区一直没有模型和计划模式的选择。

- 新增 Litch 安卓客户端（arm64，Android 7.0 起），早期版本，发布页上的 `Litch-<版本>-android-arm64.apk`：经 SSH 连装了适配器的远程机器（应用自己生成钥匙，公钥加到那台机器上），看会话、发消息、审批与提问、打断，开终端；断线自己重连，回到前台很快接上，离线时先显示上次的内容。
- Litch：应用自己的更新，三个端都有。启动后和之后每 6 小时查一次发布页“最新一版”上的更新清单（`litch-update.json`）；macOS 在后台下好，点“重启以更新”或下次退出时换上（新版本要是同一个开发者身份签的才装）；Windows 下好安装程序、对过校验和，退出时静默安装（内置适配器的后台服务正忙时等下次退出）；安卓提示有新版本，点了才下，对过校验和交给系统安装器。设置 →“关于”里能手动检查、关掉自动检查。
- 发布页多了 macOS 的 zip（自动更新用）、安卓的 apk 和更新清单；`Litch-SHA256SUMS.txt` 里也有它们。

## 0.8.1

- Litch：Codex 上新建会话失败（“dynamic tool namespace description must be at most 1024 characters”）。原生 codex 从 0.150 起要求每个工具命名空间的说明不超过 1024 个字，0.8.0 里浏览器和 Computer Use 的说明都超了，codex 整个拒绝建会话；Claude Code、Pi 不查这一条，不受影响。两段说明压到 1000 字以内，用法的细节挪进各个工具自己的说明，安全规则都留着。

## 0.8.0

- Litch：内置浏览器。侧面板里多了“浏览器”标签，你和代理都能用：地址栏、前进后退、多标签，所有会话共用一份登录状态。代理经 `litch_browser` 这组工具打开网页、读页面（可访问性树带编号）、点击、输入、滚动、截图、等待、看控制台、上传文件，截图在对话里显示缩略图。第一次访问本机以外的网站要你同意（本回合、本会话、一直允许或拒绝），本机地址直接放行；代理只碰自己开的标签，回合结束关掉没让留下的临时标签。网页拿不到 Node，也碰不到界面。
- Litch：Computer Use（只有 macOS）。代理经 `litch_computer` 这组工具看 Mac 上应用的窗口和可访问性树、点击、打字、按键、滚动、拖拽。系统权限授给随应用带的单独签名的助手（Litch Computer Use），不授给 Litch 本身；每个会话第一次操作某个应用前要你批准，密码管理器、钥匙串、系统设置一律不许碰，浏览器、终端标成高风险；操作时屏幕顶上有提示，按 Esc 或“停止”就停。
- 这两项能力远程设备上的会话也能用：代理跑在远程机器上，用的是这台桌面的浏览器和 Mac。设备详情里每台设备各有两个开关，浏览器默认开，Computer Use 默认关；远程设备的会话操作应用时没有“始终允许”，每次都要批准，卡片上标明来自哪台设备。工具在 Litch 新建会话时带上（恢复会话后还在）；别处建的会话、DSH 的会话没有。
- Litch：远程设备上的会话在内置浏览器里打开远端的 localhost、127.0.0.1 时，自动经 ssh 转发到这台电脑（`ssh -N -L`，只监听本机回环），页面里的跳转、重定向和 WebSocket（热更新）都能用；你在地址栏里打也一样。同一个远端端口复用一条转发，本机端口固定不变，闲置 5 分钟撤掉。本机会话不受影响。
- Litch：设置里能管理内置浏览器一直允许的网站、清除浏览数据；macOS 上能看 Computer Use 的两项系统权限、打开系统设置、重启助手、管理始终允许的应用。设备详情里提示这台 Mac 缺 Computer Use 权限。代理要给你看网页时，不再把你从正在看的会话切走，而是在那个会话上留个记号。
- Litch：对话里的链接（回答、请求卡片、终端里的网址）默认在内置浏览器里打开，作为眼前会话的新标签，同一个网址已经开着就切过去；远程会话里的远端 localhost 自动转发。按住 Cmd/Ctrl 点或用中键点仍在系统浏览器里打开；设置 →“内置浏览器”可以关掉。
- Litch：Computer Use 设置里点“打开系统设置”时，助手先向系统申请那一项权限，系统设置的列表里直接出现“Litch Computer Use”，打开开关就行，不用再自己去找应用包。
- 适配器：新的协议扩展 `clientTools`（`protocol/extensions/client-tools.json`）。`litch_` 开头的动态工具调用只交给声明过能执行它的连接，发起回合的那条优先，没有就当场回失败、不让回合干等；原生 codex 会把调用发给所有订阅者，设备进程替它只转给一条。Claude Code 入口里这类工具不经 CLI 自己的审批和沙箱；Pi 入口的工具调用参数不再多带 `itemId`。

## 0.7.2

- Claude Code 入口列出这台机器上别处（命令行、Claude 桌面端）开的 Claude Code 会话：`~/.claude/projects` 里的、不是程序化调用起的（SDK、`claude -p`，适配器自己跑的也在里面）都在会话列表里，能打开看历史、接着聊（接着同一个原生会话）。历史在第一次打开时照原生记录画进适配器的库，原生记录里又多了内容（命令行里接着说过）再接着画后面的。别处新开的会话半分钟内出现。在这里删掉只是不再列出，原生记录不动。`CHA_CLAUDE_NATIVE_SESSIONS=0` 关掉。此前这个入口只列经它建的会话，Litch 里看不到本机用 Claude Code 聊过的那些。
- Litch：同一个目录同时是几个项目的根时（从 Codex 导入的项目常这样），会话照官方桌面端的规则归：只有这一个目录的项目优先，其次是把它当主目录的，再其次按排的先后。此前归给排在最前面的那个，比如 home 目录下的会话全落进一个把 home 当作第三个目录的项目里，home 项目自己是空的。
- Litch：“工作区”改叫“项目”，和官方桌面端一样；DeepSeek Harness 在界面上简称 DSH。
- Litch：侧栏按 harness 筛选可以多选。
- Litch：添加项目时，本机的设备可以点“选择…”用系统的选文件夹对话框挑目录。
- Litch：模型多的选择器（8 个起）顶上有筛选框，按名字、标识筛，回车选第一个。

## 0.7.1

- Litch 有了安装包，随发布页一起出：macOS（Apple Silicon）的 dmg，用 Developer ID 签名并经苹果公证；Windows（x64）的安装程序，只装给当前用户、不要管理员权限，没有签名，**还没有经过完整的测试**。发布流程改名为 `release.yml`，适配器的包和两种安装包都出好才一起挂到草稿发布页；手动跑时不填标签就是试跑。
- 自带的适配器能给 Windows 暂存了：命令行和 Node 带 `.exe`，Node 取官方的 .zip（校验和照官方签过名的清单登记）；按文件头认 Windows 可执行文件的架构。

## 0.7.0

- 原生 Codex：这台机器上装了 codex 时默认就启用，不用再去设置里打开（设置里没写过启用与否时，看设置里的命令行路径或 PATH 里有没有 codex；没装照实显示“没装”，不算毛病）；在设置里关掉的照旧关着。
- Pi 入口：只走了插件命令、没写一条消息的回合（比如在官方桌面端发 `/plan`，计划插件弹出菜单后跳过）也算会话有了动静，最后更新时间是这个回合结束的时候，和上游一样。此前列会话、读会话（包括 Litch 重启后重新拉列表）拿到的还是上一条消息的时间：Litch 侧栏上这个会话先排在最上面写“2分”，重启 Litch 之后掉下去写“50分”。压缩上下文的回合同样如此。打开会话看一眼照旧不改时间。
- Claude Code 入口：前面带空白（换行、空格）的斜杠命令（比如 `\n/compact`、`  /自定义命令`）不管在第几个回合发都认了。此前只有 Claude Code 进程起来后的头一条消息认（新会话的第一句、重启或恢复后的第一句），之后前面带空白的就不认，原样当成一句话交给模型。后面带空白的一直认。
- Litch：别处先建好、还没发过消息的会话（官方桌面端的新对话页一打开就建好一个）不再出现在侧栏里写成“没有标题的会话”，十来分钟后才没；它开始第一个回合时才出现，标题就是第一句话。
- Litch：在别处建的会话，第一个回合进行中侧栏上就拿第一句话当标题，此前要等回合结束、那边起好名字才有。
- Litch：没打开的会话在别处（官方桌面端、另一台电脑）跑了新回合，侧栏上的时间和排序跟着回合的开始和结束变，此前一直停在上次刷新列表时的样子。
- Litch：会话上的未读记号重启之后还在，此前只记在内存里，重启就全没了。
- 三个入口（Claude Code、Pi、dsh）归档、取消归档会话时照上游先回应答、再发 `thread/archived`、`thread/unarchived`，和原生 codex 一样。此前通知比应答先到客户端。官方桌面端经 SSH 归档这几个入口的会话时总提示归档没成功，这个先后是对照原生 codex 时查到的归档一来一回里的差别之一，改了之后还提不提示要在桌面端上确认。
- 修复官方桌面端经 Pi 入口改会话名之后，Litch 侧栏和会话列表里多出一个重复会话的问题：桌面端改名时分叉一个临时会话（`thread/fork` 带 `ephemeral: true`）起描述，Pi 入口此前不认这个参数，建的是一个普通会话，写了原生会话文件、进了列表。现在照上游，临时分叉和临时新建的会话都只在内存里（不写 Pi 的会话文件），不进列表，通知只给建它的连接；没人订阅、闲下来就卸载，之后按会话号找答“没有这个会话”。临时会话的回合被打断之后也不再丢掉已有的上下文。
- Pi 入口认得出首尾带空白的斜杠命令：官方桌面端发来的 `/plan` 结尾带一个换行，此前被当成一句普通的话交给了模型，计划插件的菜单不弹。现在照 Pi 自己的界面去掉首尾空白再交给 Pi（只对去掉空白后以 `/` 开头的话这样做，别的话原样）。
- Pi 入口新会话的第一句话在回合开始时就有了：第一个回合进行中读会话、列会话，预览就是这句话，和上游一样。此前要等这个回合结束（模型说得久就是好几秒）预览才出现，这期间 Litch 侧栏上这个会话没有标题。
- Pi 入口的会话列表不再列没说过话的空会话，和上游、dsh 入口一样：官方桌面端在新对话页上会先建一个空会话、没用就删，此前 Litch 重连或刷新时它以“没有标题的会话”出现在侧栏上。列已归档的会话时照列；头一句只发了技能或图片的会话照列。
- Claude Code 入口的 `thread/list` 照上游不再列还没说过话（预览为空）的会话：官方桌面端在新对话页上会先建一个空会话、一阵子没用就删，此前 Litch 重连或刷新时它会以“没有标题的会话”出现在侧栏里。第一句话一发出去（回合还在跑）就列出来；看归档的、按父会话查的、指定了某个分区（含置顶）的照列，按标识读照读。
- Claude Code 入口：还没说过话就设了目标的会话，照上游拿目标当预览（只在预览为空时填，之后说的话、改的目标都不顶掉它）。此前这种会话的预览是空的，目标一续跑就变成续跑回合那句内部提示“继续执行当前持续目标……”，客户端列表里显示的就是这句。
- Claude Code 入口的临时会话（客户端起标题、起描述、侧聊用的）照上游用完就没了：最后一个订阅者退订或断开、回合也结束了，过 60 秒（`CHA_CLAUDE_EPHEMERAL_UNLOAD_MS`）卸载，库里的记录和 Claude Code 写下的会话记录一起删掉，之后读它、恢复它都是找不到会话；入口重启时把上次留下的也删掉（包括以前攒下的）。此前这些会话一直留在库里，Claude Code 的会话记录也一直在，`claude --resume` 里多出一堆，起描述的分叉每次还是整段历史的一份拷贝。
- Claude Code 入口：退订分叉出来的会话不再被挂回去。此前这条连接只要还开着源会话，退订分叉之后紧跟着的关闭通知又把它订阅上了，之后分叉里的通知照收，`thread/loaded/list` 里也一直有它（官方桌面端关侧聊、起完描述都是这样退订的）。
- Claude Code 入口不再拒绝官方桌面端改名后起描述用的临时分叉（此前报“Claude 入口不支持 Codex 模型或跨引擎会话”，桌面端就没有描述）：临时分叉带着 Codex 的模型名时沿用源会话的模型。普通分叉带着 Codex 的模型照旧拒绝。
- Claude Code 入口的分叉照上游只看请求带没带 `ephemeral: true`：官方桌面端开侧聊（“旁支对话”）的分叉是临时会话了，应答和 `thread/started` 里写着 `ephemeral: true`，新建通知只给开侧聊的那条连接，不进会话列表。此前分叉一律跟着源会话，侧聊成了普通会话，广播给了别的连接，Litch 侧栏里一直多一行“出个计划 (2)”这样的会话。修好之前已经留下的这种会话是普通会话，要手动删。
- Pi 入口分叉出来的会话（Litch 里悬停消息点分叉、`thread/fork`，以及在 Pi 自己的界面里 `/fork` 出来的）最后活动时间是分叉那一刻，和上游、Claude Code 入口一样：Litch 侧栏上新会话写“现在”、排在最上面。此前沿用的是源会话最后一条消息的时间，分叉出来的会话写着“10 分钟前”、排在源会话下面，入口重启之后也一样。
- dsh 入口里用户在审批里拒绝的命令，条目照上游不再带输出、退出码和时长（和 Claude Code、Pi 入口一样）：此前带着退出码 1、dsh 交给模型的那句拒绝的话，时长还把等审批的那段算了进去，Litch 里这一条显示成红色的“22 秒 已拒绝”，另两家是灰色的“已拒绝”。回放历史也一样。
- 三个入口的 `config/read` 多报一项 `default_permissions`：不带权限设置新建的会话用哪个权限档（Claude 照配置的审批策略和沙箱凑，Pi 是完全放开，dsh 是它给新会话的默认预设）。Pi 入口报的默认强度改成 Pi 建会话时真用的那一档（这个模型单独记的档优先，钳到模型支持的范围），此前报的是全局默认档；dsh 入口报的默认模型和强度改成和建会话时同一个取法，此前强度取的是模型自己的默认，dsh 记着上回选的强度时对不上。
- 官方桌面端（以及移动端）连 Claude Code、Pi 的入口时，计划模式不再要确认两次：这类客户端在回合结束后自己问“要不要执行”，引擎不再在回合里另问一道。交了计划的回合带着计划条目正常结束，计划模式不退出；选执行发来的新回合照常执行，写意见就是计划模式里的普通消息。Litch 握手时声明新的协议扩展 `planConfirmation`，照旧由引擎在回合里问（Claude Code 的“执行计划 / 继续规划”，Pi 计划插件的菜单）。带 `outputSchema` 的回合照旧问。
- 三个入口（Claude Code、Pi、dsh）把会话的新建、状态变化、改名、归档、取消归档、删除等通知发给所有连接，和上游一样，不再只发给订阅着这个会话的连接（Claude Code 入口此前状态变化只在没人订阅时才发给所有连接，新建只发给建它的那条）：Litch 侧栏上没打开的会话（比如在官方桌面端或另一台电脑上跑着的）的状态记号、名字、归档会跟着变，官方桌面端开着几个窗口时也一样。回合和条目的通知照旧只给订阅者；客户端起标题用的临时会话的通知不发给别的连接。
- Claude Code 入口的 `thread/read`、Pi 入口按会话号找不到会话时，同样改答 `thread not found: <会话号>`（此前是“未知会话”“未知 Pi 会话”，官方桌面端同样认不出），错误码不变。
- Claude Code 的入口：官方桌面端里分叉出来的会话，不再每个回合都把整段开发者指令放在用户消息前面交给模型，只在头一个回合放一次；指令变了、带着它的回合被回退了、上下文压缩过了，再放一次。系统提示仍和父会话一样，提示缓存照旧命中。
- 修复 Claude Code 入口一个回合里工具调用越多越卡的问题：工具调用（命令、文件改动等）每开始、结束一次，连同它前后思考和正文条目的开始、完成，适配器此前都把整个回合从库里读出来、解析、再整个写回去，一次的开销随回合里已有的内容涨，整个回合下来是平方级的。实测一个回合三百次调用、每次输出两万字，入口光是存这些就要 14 秒的 CPU（整个入口 24 秒，越到后面每次越贵，最后每次约 80 毫秒）。现在一次增减只把这一个条目记进库（库里新加的一张表 `turn_item_log`），回合被读、被整个写、结束时才合进回合那一行；存的开销降到 2 秒，不再随调用次数涨。客户端收到的通知、读会话、恢复会话、重连拿到的内容和以前一样；进程被强杀之后，已经开始和完成的条目一个不少（下次启动时合进去）。0.6.0 的库照常打开。
- 修复 Claude Code 入口工具调用越多、会话越长越卡的另一处：每次调用工具之前，入口要确认这次调用已经写进 Claude Code 自己的会话记录（确认不了就不让执行，防止重启、恢复时同一个工具被执行两次），此前每确认一次（没写进去时每隔 25 毫秒再看一次）都把整个会话记录读出来、逐行解析，会话记录跨回合累积，越往后每次越贵。现在每份记录只读新增的部分、只解析带工具调用的行；记录被 Claude Code 截短、重写、换掉时认得出来，从头再读。实测一个回合三百次调用、每次输出两万字，入口的 CPU 从 16.8 秒降到 2.6 秒，每次调用的开销不再随调用次数涨。确认的规矩不变：只认已经写进会话记录的调用，子代理的调用照样到它自己的记录里确认；只差一个换行、还没写完的最后一行不再算数。
- 调试日志（状态目录里的 `debug.jsonl`）不再每记一行就同步写一次文件：同一轮事件循环里记的行攒在一起写一次，进程退出时也写，行的先后不变，轮换照旧。流式输出时入口花在写日志上的 CPU 少了一半多（一万条正文的回答每条增量 116 微秒降到 72 微秒）。进程被强杀时可能少最后一轮里记的几行。
- Pi 和 dsh 入口的 `thread/read` 不再把这条连接挂成会话的订阅者，和上游一样只读：此前一条连接读过一个会话（比如官方桌面端找置顶会话在哪台机器上时向每个入口都读一遍），之后就会一直收到这个会话的全部通知。订阅照旧靠 `thread/start`、`thread/resume` 这些。
- Pi 入口照上游发 `thread/closed`：一个会话最后一个订阅者退订或断开、会话释放之后，发给所有连接。此前从不发。dsh 入口没有卸载会话这一步（打开过的会话一直开到 dsh 退出，订阅关系在 dsh 重启后照旧），所以不发。
- Pi 入口：在 Pi 自己的界面里（比如命令行的 `/fork`）分出来的会话，列会话、读会话、恢复会话时报出分叉来源（`forkedFromId`），客户端能在会话最上面写“分叉自 某某”。此前报的是 null：Pi 记的来源是文件路径，入口没换成会话号。来源会话不在这个入口上时照旧是 null。
- Pi 入口改一次会话名只发一条 `thread/name/updated`（上游也是一条）。此前改名的请求自己发一条，Pi 的会话名变了的事件又发一条，客户端收到两条。
- Pi 入口分叉出来的会话（`thread/fork`）和新建的一样发 `thread/started`，在应答之后、发给所有连接，和上游一样：没打开源会话的客户端（比如 Litch 侧栏、另一台电脑上的官方桌面端）也能马上看到多了一个会话。此前不发，要等下一次刷新列表。
- 修复 Pi 入口里一个回合调用很多次工具、每次结果又大时越往后越慢的问题：以前工具调用的开始和结束、消息的开始和结束，每来一个都把整个回合重新写一遍库，回合里已有的结果越多越贵。现在进行中的回合按条目存，一个事件只写它动过的条目，回合结束时再整个写成一行；读会话、恢复会话拿到的内容不变。实测一个回合三百次调用、每次结果两万字，运行时的 CPU 从 125 秒降到 38 秒。库里多了一张表 `turn_items`，0.6.0 的库照常打开。
- Pi 入口在回合执行期间检查原生会话有没有被别的 Pi 实例写过时，不再每次都把整个会话文件读出来、逐条比一遍，只读新追加的那一截，先核对已经读过的部分还在不在（同一个文件、没变短、末尾一段没变），对不上才整份比；别的实例追加条目、文件被截短、换掉、删掉照样认得出来。会话越长、工具结果越大，这一项省得越多：实测一个回合三百次调用、每次结果两万字，运行时的 CPU 从 39 秒降到 19 秒；每次结果两百字、一千次调用从 24 秒降到 14 秒。
- 修复 dsh 入口重启之后，刚说过话的会话偶尔从会话列表里消失的问题：dsh 只在会话建好、回合结束、会话关掉时把“说没说过话”记进它的缓存，而且不等写完，回合刚结束入口就重启（机器忙时更容易）时缓存还是会话建好时那份“没说过话”，入口照着它把会话当成空的、不列出来，客户端就以为没有这个会话。现在缓存里说“没说过话”的会话另照会话记录核对一次。
- dsh 入口收到它没有的会话号时（多半是别的 harness 的：官方桌面端找一个置顶会话在哪台机器上时，拿会话号向每个连着的入口都问一遍）答上游的说法 `thread not found: <会话号>`，错误码不变，也不再往日志里记成 `thread/read 失败（-32602）`。此前答的是 dsh 的原话，桌面端认不出这是“这台机器上没有”，把 dsh 入口当成出了错的机器；桌面端隔一会儿就问一遍，日志里也就隔一会儿记一行。卸载了的临时线程也这样答。
- Litch：被拒绝的命令一律显示灰色的“已拒绝”，不带耗时，退出码不看。原生 codex 重读旧版本记下的会话时，拒绝的命令带着退出码 -1 和 0 的时长，此前显示成红色的“0 毫秒 已拒绝”。
- Litch：工具调用（MCP、动态工具、函数工具）的参数和结果太长时只留开头和末尾，中间单独一行写明省了多少；图片、音频、资源只显示一行说明（种类、格式、大小），不再把内容整段留着。此前结果原样留在核心和界面里：模拟核心里一次回 20 MB 的 MCP 结果，点开那一刻界面卡 1.6 秒，界面进程从 244 MB 涨到 1 GB 多；现在点开不卡（一帧 17 毫秒），界面进程不涨。
- Litch：命令一口气打出大量输出时，核心发给界面的量有了上限：同一帧里接到一条命令输出上的字并起来太长时只发开头和末尾，界面接出来的和以前一模一样。模拟核心里一条一秒打完 24 MB 的命令，通道上发给界面的从 25.8 MB 降到 4.1 MB，一帧最多从 555 KB 降到 160 KB。
- Litch：核心截下来的命令输出头尾不再拖着整段原文。此前读历史、恢复会话时拿到的几十 MB 输出，截下八万个字之后原文仍整段留在核心进程里。
- Litch：原生 codex 的会话没配强度时，输入区底栏的强度显示这个模型默认的那一档（codex 实际用的就是它）。此前 codex 报的强度是空的，底栏只剩“思考强度”四个字。
- Litch：强度选择器里 `ultra`、`persistent` 两档和 Pi 的 `off` 有了名字（中文“极致”“持续”“不思考”，英文 Ultra、Persistent、No reasoning）。此前 codex 0.160 的模型清单里有 `ultra` 这一档，底栏直接显示标识。
- Litch：MCP 工具调用的错误信息太长时也只留开头和末尾，中间一行写明省了多少，和工具结果同一个规矩。此前错误信息原样留在核心和界面里，几 MB 的错误整段画进框里。
- Litch：文件改动的差异太长时只留开头和末尾，都切在行与行之间，中间一行写明省了几行、多大；行号接得上，增删的行数仍按全部算。此前几十 MB 的差异原样留在核心和界面里。
- Litch：新建对话页上没选的模型、强度、权限，显示的是不带设置新建会话时对面真会用的那一项（照上游的取法从对面的配置里算），建会话时也照显示的发。此前显示的是模型清单里标了默认的那个：原生 codex 配置里写了 gpt-5.5，页上却显示清单默认的 gpt-6.1-sol，建出来的会话用的是 gpt-5.5；强度、权限没选时不显示具体哪一档。
- Litch：分叉出来的会话在对话最上面写着“分叉自 某某”，点名字回到原来的会话；关了再打开、重新读历史也在。原来的会话已经不在侧栏里（归档了、删了）时只写一句，不给点。
- Litch：别的客户端起标题之类用的临时会话不再出现在侧栏里（原生 codex 会把这种会话开始的通知发给每条连接）。对面卸载会话的通知（`thread/closed`）不再记成不认识的通知。
- Litch：差异面板里跳到某个文件（从对话里“在差异面板里看”、点文件树）时文件头贴着差异区的顶，不再多滚出上面标签、工具栏和文件树那一截、把文件开头十几行压在文件头底下；往下滚时“当前文件”在下一个文件头过顶时就换，滚回顶也会换回第一个。

## 0.6.0

- 新增设备进程（`packages/device`）：把一台机器上的多个 harness 收在一个入口（聚合面，`<状态目录>/device/device.sock`）后面，一条连接里合并各 harness 的会话列表、按会话归属路由请求、harness 可用与否有变化时发通知。`start` 会自动拉起并看着它，它起不来不影响各入口。聚合面只给声明了 `harness` 扩展的客户端用（握手时在 `capabilities.litchExtensions` 里列出），官方桌面端仍然连各 harness 自己的入口，行为不变。
- 新增设备配置接口（协议扩展 `deviceSettings`，经聚合面调用）：读写适配器的设置、重启某个 harness、运行诊断并拿到结构化的结果、读日志末尾、取给官方桌面端用的 ssh 配置片段。设置存在 `<状态目录>/device/settings.json`：每个 harness 是否启用、命令行路径、环境变量（密钥只写不读回），每个 SSH 入口是否开启和端口。`--ssh`、`--claude-port` 等启动参数成了“设置里没写过时的默认值”；没有设置文件时行为和以前一样，`env` 文件继续生效（优先级：适配器固定变量 > 设置 > 启动进程的环境 > `env` 文件）。需要重启才生效的设置不打断进行中的回合，有回合在跑时标成待重启。
- 聚合面的 `runtime/info` 列出这台机器上全部已知的 harness，没在跑的说明原因：已停用、没装、版本太低、启动失败、已退出。
- 一个 harness 都起不来时（什么都没装，或者全都没通过环境检查），`start` 不再退出，前提是聚合面给得出来：服务留着并打一行告警，客户端连上之后能看到每个 harness 没起来的原因，在设置里填好命令行路径后重试。`device-start` 这时以 0 返回。聚合面给不出来时照旧以“没有可用的适配器入口”退出。
- 常驻服务里，某个 harness 的运行时跑起来之后自己停了（崩了、被杀了）会自动再起：依次等 1 秒、5 秒、15 秒各试一次，这段时间 `runtime/info` 里它是“正在启动”，原因写明是自动重启、第几次；三次都用完还是停，就停在“已退出”并说明试过几次，等人重启。稳稳跑过两分钟、或者人来重启之后，次数重新算。没起来的（没装、版本太低、启动失败）不自动重试。此前运行时自己停了就一直停着，要人去点重启。
- 各引擎的 `runtime/info` 新增结构化的声明（原有字段不变）：`displayName`、`badge`、`extensions`（支持哪些我们自己的协议扩展）、`features`（能否引导、打断、压缩、分叉、回退，有哪几类审批，是否发待办进度和本回合差异，接受哪些输入等，每一位都有测试守着与实际行为一致）、`permissionPresets`（权限预设的标题、说明、风险等级、能否中途切换）。
- 新增协议扩展 `declineWithNote`：握手时声明了它的客户端，在 Claude Code 的命令与文件改动审批里可以答“拒绝并附一句说明”，说明会交给模型。Pi 和 dsh 不支持。没声明的客户端（官方桌面端）收到的审批请求和以前逐字段一致。
- 新增设备级的工作区（协议扩展 `deviceWorkspaces`，经聚合面使用）：聚合面上的 `project/*`、`threadSection/*`、`thread/section/move` 由设备进程处理，工作区、会话归属、自定义分区和置顶存在 `<状态目录>/device/device.sqlite` 里，同一个目录下各 harness 的会话归在同一个工作区。第一次启用时从各引擎现有的项目导入一次（根目录相同的合成一个），只读不改引擎自己的数据；删掉设备库会重新导入出同样的结果。各 harness 自己的入口（官方桌面端连的那些）仍用各引擎自己的项目，两边互不影响。
- 聚合面的 `runtime/info` 把各引擎自报的 `extensions`、`features`、`permissionPresets` 带在每个 harness 上；同一种引擎配了多份时徽标按标识区分；不可用的说明里不再带套接字路径。
- 新增协议扩展 `deviceProcesses`（经聚合面使用）：终端可以属于设备而不是属于连接，连接断开后继续运行，重连后按句柄挂回去并回放末尾的输出；可以列出、挂接、解除、结束、清除。不带扩展参数时 `process/*` 的行为不变。设备进程为此新增四个选项：`--process-buffer-bytes`（每个进程保留多少输出，默认 2 MiB）、`--process-limit`（同时最多几个，默认 32）、`--process-idle-ms`（没人挂接留多久，默认不过期）、`--process-exited-ms`（退出后的记录留多久，默认 10 分钟），设置里对应 `processes.bufferBytes`、`processes.limit`、`processes.idleMs`、`processes.exitedMs`，改了立刻生效，不重启任何东西，也不结束正在运行的终端。
- 聚合面上进程的输出加了按连接的流量控制：连接不读时设备进程不再无限占内存（此前伪终端里一条不停输出的命令 5 秒能涨到 1 GB），进程会被暂停，连接恢复后接着出。伪终端的碎输出在发给属于设备的终端之前先合并。
- 这台机器上装的 Codex 命令行可以作为一个 harness 接进聚合面（设置 `harness.codex.enabled`，默认关；要求 codex >= 0.157.1）：它的会话和别的 harness 的并排列出，能新建、跑回合，审批和提问照常来回。适配器起的是 `codex app-server --listen unix://<状态目录>/codex/runtime.sock`，用的是你自己的 Codex 数据目录，不碰它自己的常驻服务；同一个会话同一时间只能有一个 codex 进程在写，别处正用着的会话在这边恢复会被它拒绝。它没有 SSH 入口。
- 新增 `--ssh=on|off`（默认 `on`）：`off` 时不监听内置的 SSH 入口，也不生成 SSH 用的密钥和入口脚本。
- SSH 入口监听失败（例如端口被占）不再连带停掉引擎：只告警，端口空出来之后入口自己接上。
- 新增子命令 `version`、`device-start`（幂等地拉起常驻服务并等聚合面就绪；退出码 0 是可以连了，3 是这个状态目录上有一份不带聚合面的旧版服务在运行，1 是没起来）、`device-proxy`（把标准输入输出接到聚合面，给经 ssh 连过来的客户端用）。
- 仓库迁到 [slovx2/litch](https://github.com/slovx2/litch)，与桌面客户端 Litch 同仓；命令名、npm 包名、Homebrew 配方名都不变，旧仓库 `slovx2/codex-harness-adapter` 归档。Go 模块路径随之改为 `github.com/slovx2/litch`。
- 命令行输出支持中文和英文，默认跟随系统语言，用 `CHA_LANG=zh-CN` 或 `CHA_LANG=en` 指定，可以写在环境文件里。引擎经协议发到界面里的提示仍只有中文。
- 升级 `ws` 到 8.22.0。
- Pi 入口在等用户回答提问时，会话状态带上“在等用户输入”的标记（`thread/status/changed` 的 `waitingOnUserInput`），答完或取消后改回进行中；`thread/list`、`thread/read` 给出的状态同样带着。此前这段时间一直报普通的进行中，侧栏上看不出它停下来在等人。
- 修复 Pi 入口里“点开看一眼，会话就排到最前面”的问题：会话的最后更新时间改成按最后一条消息算。此前按会话文件的最后一条记录算，而计划模式扩展在会话每次打开、关闭时都会往文件里记一条自己的状态，于是只是在客户端里打开过的会话，更新时间也变成了“刚刚”。
- 修复 Pi 入口流式回答开头那段字在客户端上多出一遍的问题：`item/started` 里的回答条目不再带内容，字只由随后的 `item/agentMessage/delta` 给出，和推理条目、原生 codex 的做法一致。此前条目第一次出现时已经带着头一段字，而这段字紧接着又作为增量再发一遍，按“开始时的内容加上增量”显示的客户端会把开头显示两遍，到 `item/completed` 才改回来。
- 修复 Claude Code 入口提问里与“其他”有关的三个问题：模型自己写的 `Other` 选项选不上；用户自己填的字正好是 `Other` 时模型看到的是“没有回答”；计划确认时自己写的话被丢掉。提问请求改用标准的 `isOther` 表示“选项之外可以自己写”（和原生 codex 一致），不再在每道题末尾补一个 `Other` 选项，选项和答案原样往返；计划确认时只写了话、没选“执行计划”的不算确认，但话会原样交给模型；选了“执行计划”同时又带了话的算确认，话作为执行时的补充并进计划交给模型。
- 写设置（`litch/device/settings/write`）的应答现在等事情定下来才回：要顺手重启的 harness 等到它有了结果，SSH 入口等到它听上或者说明了原因。应答里就是最后的状态；这次写入只发一条 `litch/device/settings/changed`，在应答之前。此前应答和通知里带的是途中的样子（先标成待重启又摘掉、SSH 入口没了又回来）。
- 聚合面 `thread/list` 的 `skippedHarnesses` 现在也列出停用的、没装的 harness，并带原因分类 `kind`（和 `runtime/info` 的 `unavailable.kind` 同值）。
- 设置结构里启用项带显式标记 `role: "enable"`，界面按它认标题行上的开关。
- 带工作区的新建会话迟迟没有应答时，被扣着的 `thread/started` 最多扣 30 秒就放出，不再一直扣着。
- harness 没装时的提示只提它自己的环境变量，并说明可以在设置里填命令行路径；各 harness 的显示名只有一个出处，dsh 那一个统一为 “DeepSeek Harness”（此前引擎自报的是 `dsh`，设置里的标题是 DeepSeek Harness）。
- “没有可用的 harness”的提示改为 `codex-harness-adapter doctor`（从源码运行时是 `npm run doctor`）。
- 新增子命令 `device-stop`：平稳停掉常驻服务并等它退出。带 `--if-idle` 时，有回合在跑、有属于设备的终端在跑、有客户端连着都不停，并说明是哪一种。这之前的服务不认识这条命令，那一次要手工结束。
- 常驻服务报自己是哪一份（版本、根目录、启动时间）：在 `device/service.json`、`device-start` 的就绪行里，以及握手时声明了 `deviceService` 扩展的客户端的 `runtime/info` 里。
- Litch 连本机时，后台在跑的服务比应用自带的旧而且闲着，就换成自带的那一份；忙着的、前台运行的、更新的都不动。
- 不带 `--node` 时默认用适配器旁边随包带的那份 Node（有的话）。
- `install.sh` 升级之后提示用 `device-stop --if-idle` 再 `device-start` 换上新版。
- 修复状态目录的路径里有空格或非 ASCII 字符时（主目录是带空格的全名、中文用户名的机器上默认就是这样）聚合面连不上各引擎的运行时、Litch 连不上聚合面的问题：套接字的路径此前被写进 `ws+unix://` 地址里，空格和中文会被转义成 `%xx`，按转义后的路径去连就是“没有这个文件”。
- 一个会话可以同时被多个客户端（或同一客户端的多个窗口）订阅：每条订阅连接都收到会话的通知；审批、提问、MCP 征询发给全部订阅连接，先答的生效，其余连接收到 `serverRequest/resolved`。此前 Claude Code 入口上后来的连接会顶掉先来的，Pi 和 dsh 的审批与提问只发给一条连接。只有一个客户端连着时行为不变。
- 修复 Claude Code 入口上，回合刚开始的那一小段时间里切换权限档，这一回合的写文件全被当成越界拒掉、也不询问的问题：回合用的沙箱策略此前比审批策略、权限模式读得晚，中间隔着一次取 diff 基线的等待（在真的 git 仓库里更长），切换正好落在里面时两边对不上。
- 修复 `fs/watch` 监视一个还不存在的路径时，路径上的几层目录被一口气建出来，之后目标出现却没有通知的问题：把监视往下挪的当口路径又往前长了，监视就一直停在上一层。
- 新增独立发布包与安装脚本（Linux x64、arm64 和 macOS Apple Silicon）：发布包自带 Node，机器上不用另装 Node 和 Go；`install.sh` 装到用户目录（不要 root），支持升级、退回旧版本和卸载，当前的之外保留最近 4 个版本，不动状态目录，也不替用户重启正在运行的服务。需要 glibc；musl 的系统在安装前给出说明。Homebrew 的安装方式不变。
- 新增：Pi 可以在动手之前先问你。设备设置里 Pi 那一组多了“动手之前先问”（`harness.pi.approvals`，默认关，改了要重启 Pi 的运行时）。打开后，主会话里运行命令、写文件、改文件、调用没有标成只读的 MCP 工具和扩展工具、启动子代理之前先发标准的审批请求；可以允许这一次、这个会话里同类的都允许、拒绝（可以附一句说明）、取消并停下回合。两条限制：子代理里的操作不问；这不是安全边界，Pi 没有沙箱。
- 终端不再需要 python3：macOS 和 Linux 上带终端的命令和进程改由命令行自带的 `pty-bridge` 子命令来起（Windows 上本来就是），`scripts/pty-bridge.py` 已删除。运行时制品里多了 `bin/codex-harness-adapter`，打制品的机器要有 Go。行为上的差别：起不来时的报错文案变成“<命令>: <原因>”；命令不再继承到“忽略 SIGPIPE”；输入堵住时也能立刻结束。
- DeepSeek Harness 入口：和 dsh 之间的连接出问题时（连不上、连接被对面关掉），报错里带上连接层的原因（如 `ECONNREFUSED`、`other side closed`），不再只有一句 `fetch failed`。
- 修复 Claude Code 入口：后台命令结束后 CLI 自行续跑的回合，如果开始那一刻订阅着线程的连接随后退订了，回合内容和确认请求还会接着发给它（它已经不看这个线程，请求等于没人答）。现在这类回合的通知和请求只按线程当时的订阅连接送；一条都没有时请求留着，等有连接订阅再送。
- 修复 Pi 入口上选了技能又写了话发出去时技能没有展开的问题：排在开头的技能和后面的话之间改成隔一个空格（`/skill:名字 后面的话`）。此前用换行连，而 Pi 认技能的名字只认到第一个空格，换行连同后面的字都被算进了名字里，找不到这项技能，整句原样当成一句话发给了模型。只发技能、不带话的和以前一样。
- Pi 入口：回合里计划模式自己变了（计划写好之后，用户在计划插件的那一问里选了就地实施，插件退出了计划模式），回合结束时发一条 `thread/settings/updated` 告诉订阅着的客户端，和 Claude Code 入口在模型退出计划模式时的做法一样。此前只把新状态记在会话上，客户端的计划模式开关还开着，要重新载入会话才对得上。
- 修复 Claude Code 入口上选了技能（或者自己打了斜杠命令）又带图片发出去时技能没有展开的问题：带图片的消息是按内容块发给 CLI 的，CLI 这时只拿最后一块文本去认斜杠命令，而适配器把文本排在了图片前面，整句原样当成一句话发给了模型。现在斜杠命令开头的文本排到图片后面，别的话照旧排在图片前面。不带图片的不受影响：技能和后面的话用换行连，CLI 认得。
- DeepSeek Harness 入口：`skills/list` 列得出技能了。此前这个方法写死返回空清单，桌面端在 dsh 的会话里打 `/` 一项技能也没有。清单问的是 dsh 自己，列出来的就是能用 `/名字` 点名的那些：项目里的 `.dsh/skills/`、`.agents/skills/`（项目根是往上第一个带 `.git` 的目录），用户的 `~/.agents/skills/`，同名时项目的优先；元数据里写了 `user-invocable: false` 的不列。每项带名字、说明、文件位置和来源范围；dsh 没有逐项的开关，`enabled` 恒为真。技能文件增、删或改了说明，问过清单的连接会收到 `skills/changed`（适配器每两秒向 dsh 问一遍比出来的）。选了技能的消息照旧化成单独一行的 `/名字` 交给 dsh，带图片、回合中插话时也展开。两点要知道：适配器给 dsh 用的是自己的状态目录，`~/.dsh/skills/` 里的技能读不到；dsh 的技能清单只能按会话问，适配器为每个问过技能的工作目录在 dsh 里留一个从不发消息的会话（会话号以 `session-skills-` 开头，不出现在线程列表里，dsh 没有删除会话的接口）。
- 三个引擎的入口（Claude Code、Pi、DeepSeek Harness）现在照握手里的 `capabilities.optOutNotificationMethods` 办：客户端列出的通知，这条连接上之后不再发，和原生 codex 一样按方法名精确匹配、按连接各记各的；应答和服务端发起的请求（审批、提问）不受影响。此前只有聚合面处理这份名单，官方桌面端握手时退订的通知里各入口会发的那几种（`warning`、`thread/closed`、`thread/reverted`、`thread/compacted`、`project/changed`、`thread/project/updated`、`command/exec/outputDelta`、`turn/diff/updated`）照发不误。握手时不带这份名单的客户端收到的内容不变。
- 修复 DeepSeek Harness 入口上项目用不了的问题：`project/list`、`project/create` 等一调就回内部错误（`no such table: threads`），带着项目新建会话则是 dsh 那边的会话已经建好了才失败。共用的项目存储此前直接查适配器库里的会话表，而 dsh 的会话在 dsh 自己手里、库里没有这张表；现在由各入口告诉它会话在不在、最近什么时候动过。项目的建、列、读、改、排序、删、导入都能用，项目的最近活动时间按 dsh 现有的会话算（不算归档了的）；`thread/metadata/update` 的 `projectId` 现在真的改会话的归属（空串是拿出来），此前只把会话原样回一遍。Claude Code、Pi 入口和聚合面的项目行为不变。
- 修复 DeepSeek Harness 入口上回合刚开始就打断不生效的问题：`turn/start` 的应答一到就发 `turn/interrupt`（消息刚发出去马上点停止）时，回合照常说完、以 `completed` 结束。回合是适配器先建的，提示词随后才交给 dsh，而 dsh 的取消只停正在跑的回合，取消先到了就什么都没停。现在打断会等提示词交到 dsh 再取消，回合以 `interrupted` 结束；停得够早时这一回合不会向模型发请求，dsh 的会话里也不留下这句话（它在回合的第一步开始时才记用户的话）。
- Claude Code 入口：MCP 工具调用的条目（`mcpToolCall`）现在报的是那个 MCP 服务的名字和不带前缀的工具名（比如 `server: "forms"`、`tool: "ask_form"`），实时的和重读历史的一样。此前服务一律是 `claude-code`，工具是带前缀的全名（`mcp__forms__ask_form`）。Claude Code 自带的工具照旧记在 `claude-code` 名下；这之前存下的历史条目不改。
- Claude Code 入口：用户级配置（`.claude.json`）里的 MCP 服务每个回合只连一份。此前适配器桥接一份，Claude Code 又照自己的配置连一份：stdio 的服务就是多起一个进程，活到回合结束，工具调用从不落到它身上。
- Claude Code 入口：MCP 工具调用的审批改成原生 codex 的形状。请求从 `item/fileChange/requestApproval` 换成 `mcpServer/elicitation/request`：表单为空，`serverName` 是那个 MCP 服务，`_meta` 里带 `codex_approval_kind: "mcp_tool_call"`、`persist: "session"` 和调用的参数（`tool_params`、`tool_params_display`）。客户端答 `accept` 放行这一次，带上 `_meta.persist: "session"` 则这个会话里这个工具不再问（按服务和工具记，不分参数）；`decline` 拒绝这一次；`cancel` 停掉回合。此前这类审批看上去是一次“文件改动”，没有服务名、工具名和参数，“这个会话里都允许”选了也不起作用。Claude Code 自带的工具的审批不变。不认识 `codex_approval_kind` 的客户端会把它当成一张没有栏目的 MCP 表单：提交是放行，拒绝是拒绝。这类审批里没有“拒绝并附说明”。
- Claude Code 入口：握手时退订了 `mcpServer/startupStatus/updated` 的连接（`capabilities.optOutNotificationMethods`），握手之后不再为它把配置里的每个 MCP 服务连一遍。那一遍的产出只有这一种通知，不看它的客户端退订之后，每次连接少起一份。
- 修复 Claude Code 入口：在客户端这边停用的用户级 MCP 服务（`mcp_servers.<名字>.enabled = false`）仍会被 Claude Code 自己连上、工具照样交给模型的问题。
- 修复 DeepSeek Harness 入口上停服务时可能丢掉刚完成的回合的问题：回合刚结束就停适配器（`device-stop`、停后台服务、前台运行时按 Ctrl+C），重新打开会话，那一回合有时是“被打断”，结尾的内容没了。dsh 只认头一个结束信号，收场途中再收到一个就丢下收尾立刻退出，还没落盘的内容就丢了；而主进程停运行时是给整个进程组发信号（dsh 已经收到），适配器收场时又给它发了一个。现在适配器对一个 dsh 至多发一次：先看它是不是已经在收场（它收场的头一件事是断开和适配器的连接），是就只等；dsh 自己先被结束时也不再补发。等它收尾的时限从 3 秒改成 6 秒（适配器自己被要求退出时 4 秒，主进程给运行时的时限是 5 秒），到点才强杀：dsh 平时不到 0.1 秒就收完，系统忙时要几秒，此前会在它还没收完时把它强杀。回合刚完成时照主进程的做法停 30 次，此前每次 dsh 都收到两个信号、有 3 次丢了那一回合，现在每次只收到一个、没有丢的。
- 修复 DeepSeek Harness 入口上回合刚开始就插话时两句话先后颠倒的问题：`turn/start` 的应答一到就发 `turn/steer`（消息刚发出去紧接着又补一句）时，后补的那句成了这个回合的开头，原来那句排到后面另起了一个回合。原因和上一条“回合刚开始就打断不生效”一样：插话先于提示词到了 dsh。现在插话等提示词交到 dsh 再发，并进同一个回合、排在原来那句后面；提示词没交成的回合上插话回“指定回合与活动回合不一致”。
- 修复 DeepSeek Harness 入口上带着不存在的项目新建会话（`thread/start` 的 `projectId`）时，请求被拒绝了、dsh 里却留下一个空会话的问题：现在先核对项目再建会话。
- 修复 DeepSeek Harness 入口上没说过话的会话在适配器重启后出现在线程列表里的问题：会话建好之后很快（一百毫秒之内）就停了适配器时，重启后这个空会话会进 `thread/list`。dsh 给的“空白”标记出自它的缓存，缓存里没有这个会话时它一律报成不空白；现在这种会话另问一次 dsh 再定，没说过话的不列（和原生 codex 一样），说过话的照列。
- DeepSeek Harness 入口：dsh 自己没办成的事不再说成“接口不兼容，请换用验证过的版本或升级适配器”。比如新建会话时工作目录那个位置是个文件、会话建不出来，此前报的是版本不兼容，现在报 dsh 的原话（`session/create: failed to create session …`）。只有方法、参数、返回结构和 dsh 的接口对不上时才提版本。
- 修复 DeepSeek Harness 入口上 dsh 起来了却连不上时（接口对不上的 dsh）每次请求都另起一个 dsh、前面的没人收的问题：没连上的那个现在当场结束，下一个等它退出再起。
- 修复 Pi 入口回答越长越卡的问题：流式输出每来一小段，适配器此前都把整个回合重新写一遍库，一小段的开销随回答已有的长度涨，整个回答下来是平方级的。实测一个一万段、四十万字的回答，运行时光处理这些增量就要 17 秒的 CPU，客户端从发出消息到收完要 18 秒；三万段、一百二十万字的是将近三分钟。运行时只有一个线程，这期间同一个运行时上别的会话也得等。现在增量只记一笔，等有人读这个会话或者回合有了别的动静才写，一小段的开销不再随长度变（上面两种分别降到 0.3 秒和 0.9 秒），思考内容同样。客户端收到的通知、流到一半时读会话或者重连拿到的内容、回合结束后存下的内容都和以前一样；只有进程被强杀时，最后一次写库之后流出来的那一截不在适配器的库里。模型用工具写很长的文件时仍然会越写越慢：那一部分花在 Pi 自己每来一段就把累计的参数重新解析一遍上，适配器这头绕不开。
- 修复 Claude Code 入口回答越长越卡的问题，和上一条是同一类，而且更重：流式输出每来一小段，适配器此前都把整个回合从库里读出来两遍、再整个写回去一遍（思考是读三遍），一小段的开销随回答已有的长度涨，整个回答下来是平方级的。实测一个一万段、四十万字的回答，入口进程光处理这些增量就要 63 秒的 CPU，客户端从发出消息到收完要 68 秒，而模型那头不到半秒就说完了；同样长的一段思考是 92 秒的 CPU、130 秒收完。入口只有一个线程，这期间同一个入口上别的会话也得等。现在增量只记一笔，等这个回合下一次被读或被写（模型开始说下一条消息、来了工具调用、回合结束或被打断、有人读这个会话）才写进去，一小段的开销不再随长度变：上面两种都降到不到 1 秒的 CPU，一秒多收完；三万段、一百二十万字的回答是 2 秒的 CPU。客户端收到的通知、流到一半时读会话或者重连拿到的内容、回合被打断或服务正常停下之后存下的内容都和以前一样；只有进程被强杀时，最后一次写库之后流出来的那一截不在适配器的库里。模型用工具写很长的文件时本来就不受影响（Claude Code 处理流式参数的开销不随长度涨）。
- 修复 Pi 入口上输出很长的命令还在跑的时候，客户端里同一段输出一遍遍重复的问题。命令的输出超过 Pi 保留的量（末尾 2000 行或 50KB）之后，Pi 给适配器的是末尾的一个往后滑的窗口，适配器此前把整个窗口当成“新增的一段”（`item/commandExecution/outputDelta`）发出去，把增量接起来显示的客户端看到的就是窗口一遍遍叠上去，到命令结束才改回来；实测一条慢慢出一万二千行的命令，增量加起来是实际输出的三倍多。现在每条增量只是真正新增的那一段，接起来就是命令的输出；命令一开始的那条空增量也不再发。两份快照之间输出得比窗口还多时（100 毫秒里超过 2000 行或 50KB），中间那些 Pi 没有给，客户端接起来的内容在那里另起一行、直接跳到新的窗口。命令结束时条目里的输出没有变，仍然是 Pi 给的末尾窗口加一句说明（全文在它说的那个文件里）。
- 修复 Pi 入口上回答流到一半时打开或恢复会话，可能有一段字出现两遍的问题。Pi 事件里带的消息会比事件本身超前（平时超前一小段；装了在 `message_update` 里做异步事情的 Pi 扩展时可以超前一大段），适配器此前把超前的内容也记进了回合，这时读会话（`thread/read`、`thread/resume`）拿到的比已经发出去的增量多，客户端接着收增量就把多出来的那一截又显示一遍，到条目完成才改回来。现在回合里的内容总是正好等于已经发出的增量。正文条目的 `item/started` 也不再抢在思考的最后几条增量前面。
- 修复 DeepSeek Harness 入口上新建的会话没有模型的问题：`thread/start`、`thread/resume` 的应答里 `model` 是空串、`reasoningEffort` 是空，客户端的模型和强度选择器在会话里没有选中项。dsh 只在会话发过请求或者选过模型之后才记它用的是哪个，新会话到发请求时用的是 dsh 当时的默认。现在应答和 `thread/settings/updated` 里报的是这个会话实际会用的模型和强度：没选过的是 dsh 的默认（和 `model/list` 里 `isDefault` 的那一项一致，强度是那个模型自己的默认强度），选了、用了之后跟着变，会话对象上的 `modelProvider` 也和它一致。要知道的一点：dsh 的默认不是固定的，在任何会话里选一次模型它都跟着变成那一个，之后没指定模型的新会话用的就是它。只改强度、不带模型的回合（`turn/start` 只带 `effort`）在没选过模型的会话上此前会失败（“模型格式必须为 provider/model”），现在按会话本来会用的模型改强度。
- 修复 DeepSeek Harness 入口上带图的用户消息回显里没有图的问题：`item/completed` 和 `thread/read` 里那条 `userMessage` 的内容只有文字，客户端的气泡里没有缩略图（模型是收到图的）。dsh 的会话记录里图片只有它另存的附件号；现在适配器把客户端发来的输入原样记一份（在适配器自己的库里，按会话和提交标识），实时的回显和重读历史时用户消息的内容就是它：带地址的图片（`image`）还是那个地址，本地文件（`localImage`）还是那个路径，回合中插话带的图也一样。这一份没有的时候（适配器的库丢了，或者升级之前发的消息）照 dsh 的记录来：图片按附件号从 dsh 取回，一律是带地址的图片（dsh 收图时可能缩小、转码过，不一定是原件；本地文件的路径没有了）。
- 修复 DeepSeek Harness 入口上点了技能的那句话成了字的问题：回显和重读历史里是一段“/名字”打头的字，线程列表的预览也是，标题还没生成或者没生成成的会话名字是“/名字 ……”（dsh 的兜底标题，头一句开头的几个词）。现在回显和重读历史里是一项技能加那句话（同上一条，按记下的原样）；预览是用户自己写的字（只点了技能、一个字没写的才是“/名字”）；dsh 的兜底标题不当会话的名字，也不发 `thread/name/updated`，没有名字的会话客户端显示的是预览，dsh 的模型起了标题、用户改了名照旧是名字。交给 dsh 的照旧是“/名字”。适配器的库丢了时技能认不回来，是交给 dsh 的那一句、名字是 dsh 的兜底标题：不照字去猜，那会把用户自己写的“/名字”也当成技能。
- DeepSeek Harness 入口接上向用户提问：模型调 dsh 的提问工具时，此前适配器不应答，模型拿到“没有人应答”的报错，客户端什么也看不到（入口声明的也是不支持）。现在转成 `item/tool/requestUserInput` 问客户端，选的、自己写的、跳过的都交回 dsh 给模型；工具调用是一个动态工具条目，结束时每道题一行答案，重读历史一样。`runtime/info` 里 dsh 的 `userInput` 改为支持。协议的题上没有多选的标记，dsh 的多选题到客户端和单选题一个样子（和 Claude 入口一样）。没有连着的客户端、拿着请求的连接都断了时，模型照旧拿到“没有人应答”、接着往下做；等回答时打断回合，提问随回合收场，不替用户作答。计划模式仍然没有接。
- 修复 DeepSeek Harness 入口的提问在官方桌面端上丢答案的问题：一次提问里既有带选项的题、又有没有选项（自己写）的题时，在官方桌面端选的那一项到不了模型手里，模型看到的是那道题没有回答；后面那道跳过时整批都是空的。原因在桌面端的提问卡片：同一张卡片里从带选项的题翻到没有选项的题，它会清掉前一题的选择。现在这种提问按先后拆成几张卡片（连着的带选项的题一张、连着的没有选项的题一张），挨个问完再一起交给模型；题都带选项、或都没有选项的，照旧一张卡片。另外，模型给的题号重复、为空或者是 `__proto__` 时，此前几道题的答案会串到一起或者丢掉；现在适配器给这几道另起题号，交回模型的还是它自己的题号，逐题对上。
- 修复 Pi 入口带技能的消息回给客户端的是展开后的技能正文的问题：回显的用户消息、读历史（`thread/read`、`thread/resume`）里都是一大段 `<skill name=… location=…>…</skill>` 加上那句话，会话头一句就带技能时预览（侧栏的标题）也是这串。现在三处都是客户端发来的样子（技能是一项 `skill`，话是话，带着客户端给的 `clientId`），预览只算话里的字（和上游一样）；发给 Pi 的仍是 `/skill:名字 话`，模型照样收到技能的正文。依据是适配器自己记下的那一份：带技能的消息，客户端发来的样子记在原生会话里这个回合（或这条插话）的标记条目上，分叉、回退时跟着走；不从 Pi 存下的正文里认，用户自己在话里写一段同样格式的 `<skill …>` 照原样显示。这之前的会话、在 Pi 自己的命令行里用技能说的话没有这份记录，照旧显示展开后的正文。
- 修复 Pi 入口提问（`item/tool/requestUserInput`）的小标题是题目前 12 个字的问题：计划插件那一问的小标题是 `Proposed pla`，题目短时小标题和题目一字不差。`header` 在上游是界面上的短标签，Pi 的扩展提问时只给一个题目、没有单独的标签，现在留空（协议里它是必填的字符串；上游的界面这时用题目，Litch 显示一句通用的话）。
- 修复 Pi 入口上会话太小时手动压缩（`thread/compact/start`）留下一个“出错”回合的问题：Pi 判断没什么可压（`Nothing to compact (session too small)`）、刚压过（`Already compacted`）时不压，此前入口照样开了回合、再把它记成失败，历史里多一个出错的回合。现在 Pi 定了要压才开回合；它不压时不开回合，它的原话作为这个请求的错误（-32600）回给客户端，历史里什么都不留。真的压缩出错（模型请求失败之类）照旧是这个回合失败。
- Pi 入口：计划插件交了计划之后问的那一句不再列“Start fresh and implement”（新开一个会话去实施）。这一项要插件自己开新会话，入口不支持，此前选了只弹一句 `Unable to start a fresh implementation session: 请通过客户端会话入口操作`，计划原样留着；发 `/plan` 打开的菜单里同样拿掉，题目里讲这一项的那行说明（`Start fresh transfers only the approved plan to a new session.`）也一起拿掉。其余五项（就地实施、导出、留着以后用、留在计划模式、丢掉退出）逐项走过，都走得到头。
- 修复 Pi 入口上计划插件不肯进计划模式时回合照默认模式跑下去的问题：在菜单里选了“Save for later”之后，插件在这份计划处理掉之前不让再进计划模式（`A plan is saved for later. Implement or clear it before starting another Plan-mode workflow.`），此前入口只转发这句提示，回合照默认模式跑，模型能改文件。现在要的模式没切过去时这个回合不跑、不请求模型，插件的原话作为回合的错误。存着的计划要发 `/plan` 打开插件的菜单处理（实施或清掉）。
- 修复 Claude Code 入口上用户拒绝的命令显示成执行失败的问题：审批里答了“拒绝”（带不带说明都一样）或“拒绝并停下”之后，命令条目此前是 `status: "failed"`、`exitCode: 1`、输出是给模型看的 `denied by user`，界面上像一条退出码为 1 的失败命令。现在照上游 app-server 记成 `status: "declined"`，没有退出码、输出和时长，在答复的当时就收尾；文件改动同样是 `declined`。实时的 `item/completed` 和 `thread/read` 读回的一样。模型那头不变：照旧收到拒绝，带的说明照旧交给它。协议里没有“已拒绝”状态的条目（MCP 工具调用、Claude Code 自带的其余工具）照旧是失败，原因在 `error` 里，上游也是这样。
- 修复 Claude Code 入口上模型交计划（ExitPlanMode）时出两条工具条目的问题：同一次调用此前既有一条 `mcpToolCall`（`claude-code` 的 `ExitPlanMode`），又有问用户“执行还是继续规划”的那条 `dynamicToolCall`，界面上是两行“调用 ExitPlanMode”，选“继续规划”时前一条还是“失败”。现在和 AskUserQuestion 一样只有提问的那一条，选“继续规划”不是失败。
- 修复 Claude Code 入口上选“继续规划”之后模型接着说的话并进了计划条目的问题：此前计划模式里模型说的一切都进 `plan` 条目，交计划后用户没放行、还在计划模式里，模型的回话就接在计划正文后面，回合里没有单独的回答，`thread/read` 读回来也一样；计划写进计划文件之后再说的话同样会接到文件内容后面。现在计划交出来（写进计划文件，或者调 ExitPlanMode 请用户确认）之后这一回合里说的话是单独的 `agentMessage`，计划条目在问用户之前就收尾，里面只有计划。
- 修复 Claude Code 入口上手动压缩（`thread/compact/start`）的回合里多一条空回答的问题：回合里此前除了 `contextCompaction` 还有一条 `agentMessage`，`item/started`、`item/completed`、`thread/read` 里都是空串，界面上多出一块空的回答。现在回答条目等 CLI 真的说了话才建，手动压缩的回合里只有压缩条目（上游也是）。子代理最后什么也没说（只有空白）时，子线程里同样不再留一条空的回答。
- 修复 Claude Code 入口的命令审批没带目录的问题：`item/commandExecution/requestApproval` 的 `cwd` 此前是空串（Claude Code 的 Bash 工具参数里没有目录），审批卡片上没有“在哪个目录里跑”。现在是这条命令要跑的目录，和同一条 `commandExecution` 条目上的 `cwd` 一样。
- 修复 Claude Code 入口上会话的模型在 `model/list` 里找不到的问题：`CHA_CLAUDE_DEFAULT_MODEL` 写的是 Claude Code 认、但不在它自己模型清单里的写法时（比如完整型号 `claude-sonnet-4-6`，或者文档里举例的 `opus`——2.1.282 的清单里只有 `opus[1m]`），新会话报的是这个模型，`model/list` 里却只有原生清单的那几行，客户端的模型选择器没有选中项，强度选择也没了；`thread/start` 显式带了清单之外的模型也一样。现在 `model/list` 在原生清单之后给配置的默认模型补一行（标成默认），没归档的会话用着的清单之外的模型也各补一行；只是大小写不同的按清单里的写法记。交给 CLI 的模型不变。
- Claude Code 入口的测试不再往本机共用的 `/tmp/claude-<uid>/` 里留东西。Claude Code 的这个临时根不看 `TMPDIR`，后台命令的输出、贴进来的图、文件监视的探针都写在下面，此前跑一遍子代理、后台命令、带图的用例就多出一批目录，测试的临时目录删了它们还在。现在起 CLI 的测试夹具都带 `CLAUDE_CODE_TMPDIR`，指进用例自己的临时目录。适配器平时起的 CLI 不变，仍用 Claude Code 自己的默认位置。
- Litch：命令的输出很长时只留开头和末尾。此前一条狂打日志的命令有多少输出，客户端的核心进程和界面就各留多少，切走再切回来还要把整份重发一遍；实测 24 MB 的输出，核心进程涨到 380 MB 上下，展开着看的界面进程涨到 4 GB 多、每一帧要 1 秒上下。现在每条命令最多留 8 万字上下（开头 1.6 万字，末尾 4.8 万到 6.4 万字），中间省掉的地方单独一行写明省了多少（按字节算），切的地方尽量落在行与行之间；边跑边看、打开历史会话、断线重连之后看到的是同一个样子。同样 24 MB 的输出，展开着看时帧间隔在 10 毫秒上下，核心进程最高 110 MB 上下、界面进程 250 MB 上下（开始前分别是 70 MB 和 210 MB）。只是客户端里省掉，引擎和模型那边的输出不受影响。
- 修复 DeepSeek Harness 入口上等审批、等回答时，客户端侧栏偶尔没有“等你”记号的问题：只在开始等的那一刻发一条带标记的线程状态，别处报的状态（`thread/read`、`thread/list`、`thread/resume` 给的会话对象，回合开始时的通知）都是“在跑、没在等”，客户端等着的时候重读或者重列一次会话，标记就被盖掉了；同时等着两件事时，先等完的那件会把标记整个去掉。现在按正在等的审批和提问现算，各处报的一致，最后一件等完才去掉，和 Pi 入口、上游一样。
- 修复 Litch 里 Claude Code 写的文件点“在差异里看”说“这个文件现在没有没提交的改动”的问题（macOS，工作目录在 `$TMPDIR` 或 `/tmp` 下时）：macOS 上 `/var`、`/tmp`、`/etc` 是指向 `/private/…` 的系统链接，Claude Code 给的是解开链接之后的路径（`/private/var/…`），工作区的根是用户给的写法（`/var/…`），客户端此前只按字面比，就当成了工作区外面的文件。现在设备是 macOS 时这三处的两种写法算同一个目录（设备是 Linux 等别的系统时照旧只比字面），认出来的路径一律换成工作区根的写法：差异里定位文件、本回合差异的路径、对话里能点开的文件路径、文件面板读文件和找文件、文件面板“加入对话”的相对路径、侧栏的工作目录记号、会话归到哪个工作区都按这个规矩。别的符号链接不猜。
- 修复 Claude Code 入口给用户打断的回合带了一句 `interrupted` 当错误的问题：`turn/completed` 和读历史（`thread/read`、`thread/resume` 等）里被打断的回合 `error` 现在是 null，和上游一样（用户打断不是出错）；Pi、DeepSeek Harness 入口本来就是 null。此前 Litch 照着这句画了一个红色的出错框。Litch 也改成照官方桌面端只给失败的回合画回合级的出错框：被打断的回合对面就算带了错误也只在结尾写“已中断”，此前存下来的那些回合重新打开时也不再出框。

## 0.5.1

- 修复 Claude 与 Pi 入口“从旧位置分叉”得到的对话与原对话完全相同的问题：`thread/fork` 现在按 `lastTurnId` / `beforeTurnId`
  截断，分叉里只保留该位置之前的回合，之后发给模型的历史也只含这些回合，源会话不变。此前这两个参数被忽略，总是整份复制，
  而桌面端在这种情况下不会再补发回退。分叉到第一条消息之前得到空会话；两个参数同时给、或所指回合不在会话当前历史里时拒绝。

## 0.5.0

- Claude 的后台命令（`run_in_background` 的 Bash）跨回合存活：回合结束时还有后台命令在跑，Claude 进程就留下，
  后面的回合接着用同一个进程；桌面的后台终端列表、单个停止和全部清理在没有回合进行时也可用，
  命令条目在命令真正结束时才收尾。
- 后台命令自己结束后，Claude 会自行续跑一轮处理结果，界面上显示为一个没有用户消息的新回合；
  这期间发来的消息并入该回合。没有客户端在看这个会话时回合照常执行并保存；遇到需要用户确认的调用，
  回合停在那里一直等，客户端连上并打开这个会话后收到确认请求，答复后继续。
- Claude 入口需要用户确认或回答的请求（命令与文件审批、权限请求、提问、回合里的 MCP 征询）不再因为客户端断开而失效：
  此前回合进行中客户端掉线，已经送达的请求会被当作拒绝，掉线之后才产生的请求则没有人收得到、回合一直卡住；
  现在请求一直留着（不设超时），会话显示为等待批准，客户端重新连上并打开会话后原样送达。
  打断回合、归档会话或适配器退出才会取消；等待期间不受“全部客户端断开后保留多久”的限制。
- 打断回合不再连带停掉后台命令（还在排队的追加指令一并取消）。改工作目录、MCP、工具或指令配置，以及回退、归档、删除会话会结束 Claude 进程并停掉后台命令
  （有提示说明）；改模型、推理强度、计划模式不会。
- 新增 `CHA_CLAUDE_KEEP_ALIVE_SESSIONS`（同时保留后台命令的会话数上限，默认 8，设为 0 则回合结束即停止后台命令）
  与 `CHA_CLAUDE_KEEP_ALIVE_DETACHED_MINUTES`（全部客户端断开后保留多久，默认 30，0 表示一直保留）。
- 修复 Claude 后台命令变成孤儿进程的问题：此前回合结束、适配器退出或崩溃时，后台命令会脱离管理继续运行。
  现在 Claude 进程无论怎样结束，它名下的后台命令都会被清理。
- Claude 回合结束更快：此前被强制结束的 Claude 进程会留下配置文件锁，之后每个回合收尾要多等一秒左右。
- Pi 入口不再自带 Pi 本体，改为加载用户安装的 Pi（`PATH` 中的 `pi` 或 `PI_CLI`），只要求版本不低于 0.99.1；
  升级 Pi 后重启适配器即可生效。Pi 需用 npm 安装，独立二进制不含可加载的运行时。
- 计划模式、子代理和界面组件插件继续随适配器分发；Homebrew 安装中 Pi 部分的依赖从约 295 MB 降到约 14 MB。
- 找不到 Pi、Pi 不是 npm 安装、版本过低或接口与适配器不兼容时，`doctor` 和启动检测给出对应的处理提示，其他入口不受影响。
- 新增实验性的 DeepSeek Harness 入口（`--harness dsh`，默认端口 7333）：使用用户安装的 `dsh`（`PATH` 或 `CHA_DSH_CLI`，
  不低于 0.2.0-rc.2），支持线程列表、发消息、逐字流式输出、提权审批、中断和历史回放；密钥只读取 `DEEPSEEK_API_KEY`，
  会话日志上传默认关闭。本机装有 dsh 时随默认启动一并带起，没装时不提示；其余能力与限制见配置文档。
- DeepSeek Harness 入口在桌面端的表现：新线程的标题由 dsh 生成后推给桌面，不再停在首条消息原文；边栏不再出现以项目路径
  为标题的空条目，dsh 的会话存储里也不再留下空会话（桌面端生成标题用的临时线程只存在于适配器内存里）。命令条目带执行时长，
  `thread/resume` 支持 `excludeTurns`；桌面端会调用而 dsh 没有对应能力的方法明确答复"不适用"，不再报方法不存在。
- Claude 子代理在后台运行时，主回合等到子代理真正结束再收尾，子代理的结果不再丢失；等待期间主回合的输出照常显示。
- Claude 子代理的正文、思考和工具调用显示在它自己的子线程里；结果不再带 CLI 的内部说明文字。
- 可以在已结束的 Claude 子代理子线程里继续追问：消息经主会话原样转给该子代理，子代理带着此前的上下文作答。
  主任务运行中、工作流子代理不支持；追问进行中主线程不能开始新回合。
- Claude 子代理的子线程不再标成临时线程：在桌面端于子代理运行中打开它的子线程，之后的内容、追问的回答和结束状态
  都能显示出来；此前画面停在打开那一刻，线程摘要里一直显示运行中。
- `thread/list` 对子代理线程的处理与 Codex 一致：普通列表不返回，按来源或按父线程、祖先线程查询才返回；
  同时给出 `parentThreadId` 与 `ancestorThreadId` 时报错。子代理线程的昵称创建后不再变化，各处显示同一个名字。
- 声明 2019-09 或 2020-12 草案的 `outputSchema` 不再让 Claude CLI 启动失败，桌面端给新线程起标题的回合因此恢复正常
  （此前一律以“Claude Code process exited with code 1”失败，标题只能取首条消息）。交给 CLI 前换成 draft-07 的等价写法；
  CLI 无法表达的约束（如 `unevaluatedProperties`）和自定义关键字不会被丢掉，回合直接报出原因。
- 恢复 Claude 的任务清单：固定让 CLI 使用 TodoWrite，`turn/plan/updated` 在新模型下重新出现。
- Claude 入口的 MCP 状态：一个服务启动失败不再让排在它后面的服务没有状态；声明了资源能力但没有实现资源模板目录的服务
  不再被判为失败（此前会让整个 MCP 状态列表报错）。
- 删除从未生效的 `CHA_CLAUDE_ENABLE_FILE_CHECKPOINTING`。
- Claude 包的 Node 要求与其余部分一致，放宽为 24（>= 24.0.0）；此前子包仍写着 24.14.0，低于它的 24.x 安装依赖时会有引擎版本警告。
- Pi 入口 `model/list` 的默认推理强度改为该模型实际生效的值；此前对不支持 medium 的模型也报 medium，
  例如 DeepSeek 模型实际按 high 运行。

## 0.4.4

- `thread/resume` 与回退响应返回真实的 `turnsBackwardsCursor` / `itemsBackwardsCursor` 头部游标（Claude 与 Pi）。
  桌面对 `historyMode: paginated` 的线程要求这两个字段，Pi 此前不返回，恢复对话报
  `itemsBackwardsCursor` / `turnsBackwardsCursor` 缺失；Claude 此前返回 null，桌面会把历史当作空。
- `thread/items/list` 的游标改为线程级：桌面用同一个头部游标逐回合带 `turnId` 取条目，此前会被判为无效游标。

## 0.4.3

- Pi 被打断或失败的模型请求不再上报全零用量，桌面的上下文占用不会被清零；
  `thread/resume` 回放最近一次请求的用量，重连或重新打开线程后上下文占用保持可见。

## 0.4.2

- Pi 支持 `thread/archive` / `thread/unarchive`：归档只改变适配器侧列表状态，不改动 Pi 原生会话文件；
  `thread/list` 按 `archived` 过滤，归档活动会话会先中断当前回合。

## 0.4.1

- CLI 启动时读取 `~/.codex-harness-adapter/env`（每行 `KEY=VALUE`），后台服务也可配置
  `CHA_CLAUDE_*`、`PI_CLI`、代理等；启动进程已有的同名变量优先。
- 文档补充 Homebrew 用法、环境文件与 Claude 登录前提，标注仅适用于远程 shim 部署的内容，删除过时的 `TYRS_HAND.md`。

## 0.4.0

- macOS 可通过 `brew install slovx2/tap/codex-harness-adapter` 安装，并用
  `brew services` 在后台常驻；依赖 Homebrew 的 `node@24`。
- Node 要求放宽为 24（>= 24.0.0）；CLI 检查不满足时直接报错。
- Linux 运行包不再附带 Node，改用宿主 PATH 中的 Node 24。
- CLI 通过符号链接启动时按真实安装位置推导根目录。

## Unreleased

### App-server and protocol compatibility

- Updated the adapter to advertise Codex app-server protocol v2 compatibility at
  the current pinned Codex CLI compatibility version, while keeping a
  `codex-harness-adapter` suffix so hosts can distinguish the adapter from upstream
  Codex.
- Expanded Codex App Remote coverage across thread lifecycle, turn envelopes,
  item streaming, approvals, MCP status, fuzzy file search sessions, Claude
  skills/hooks, and `thread/turns/list` item views.
- Added protocol fixture coverage for `config/read`, including the sanitized
  `config.provider_loop_config` shape, so the Rust fixture drift gate covers
  provider-loop config projection behavior.
- Kept compatibility-only account, plugin, marketplace, realtime, and other
  OpenAI-specific surfaces inert or schema-shaped where Claude Code has no
  equivalent.
- Aligned `process/spawn` and `command/exec` with Codex 0.157.1: 10s default
  timeout with exit code 124, immediate process-group SIGKILL on
  kill/terminate/disconnect/timeout, 1 MiB per-stream output cap with
  `capReached` on the truncating chunk, 2s post-exit output drain, native error
  codes and messages, and the native non-inheritable environment filtering.
  PTY sessions keep running through `scripts/pty-bridge.py` (handshake reports
  spawn success or failure), which the packaged runtime now ships alongside a
  `--pty-self-check` build gate.
- Ported `gitDiffToRemote` from Codex 0.157.1 `git-utils`: the base is the
  closest commit that also exists on a remote (current branch, default branch,
  then remote branches containing HEAD), the diff includes unpushed commits and
  untracked files, and a missing base is a -32600 error.
- Aligned `fuzzyFileSearch` sessions with Codex: the tree is indexed once
  (hidden entries, directories, symlinks followed, gitignore only inside git
  repos), `sessionUpdate` responds before `sessionUpdated` + `sessionCompleted`,
  stale queries are dropped, and `sessionStop` sends no completion. Unlike
  Codex, notifications go to the connection that last started or updated the
  session instead of every connection.
- Implemented `thread/backgroundTerminals/list|terminate|clean` over the live
  turn's background Bash tasks (`background_tasks_changed` / `stopTask`).
  Background shells end with the per-turn CLI, and `processId` matches the Bash
  item (`claude:<toolUseId>`) rather than a numeric OS pid.

### Provider and multi-agent boundaries

- Added the provider and multi-agent loop boundaries RFC to separate runtime
  backends, provider metadata, agent-loop fidelity, credential ownership, and
  subscription/entitlement boundaries.
- Added static provider/agent-loop descriptors with validation for allowed and
  unsupported credential source labels.
- Added sanitized provider-loop projection helpers and exposed the read-only
  `config.provider_loop_config` field through `config/read`.
- Added explicit provider/agent-loop selection for known descriptor ids and loop
  ids. Selection maps only to existing runtime backends, preserves legacy
  runtime environment overrides and `CHA_CLAUDE_MOCK=1` precedence, filters
  raw saved selection keys from public `config/read`, and exposes sanitized
  selection metadata through `config.provider_loop_config.selection`.
- Added tests proving built-in descriptors validate cleanly, unsupported
  credential labels are not projected as allowed, and secret-like descriptor
  text is redacted from public projection results.

### Rust-first protocol groundwork

- Added the Rust-first runtime boundaries RFC, keeping the TypeScript
  app-server adapter as the shipping runtime path while defining incremental
  Rust protocol, transport, store, and launcher boundaries.
- Added an experimental Rust workspace scaffold and protocol crate with
  representative Codex app-server JSON fixtures.
- Added Rust parse/reserialize tests for the covered fixtures.
- Added a pinned fixture drift check against the configured Codex CLI version
  and made it part of CI alongside `cargo test --workspace`.
- Extended fixture coverage to include config projection data without claiming a
  Rust production runtime, transport, store, or provider execution path.

### Release readiness and compliance docs

- Added open-source compliance documentation and release-readiness reference
  material for maintainers and reviewers.
- Clarified the README and documentation homepage around the TypeScript
  production path, Rust-first experimental boundaries, provider/agent-loop
  descriptor and selection boundaries, supported credential ownership models,
  unsupported subscription/session/private endpoint/bypass behavior, and release
  verification expectations.
- Documented provider selection configuration for `CHA_CLAUDE_PROVIDER`,
  `CHA_CLAUDE_AGENT_LOOP`, saved provider-loop config keys, precedence rules,
  and sanitized `config.provider_loop_config.selection` projection.
- Documented the current shippable baseline: TypeScript remains the production
  path; Rust pieces are opt-in protocol boundary work; provider/loop descriptors
  are read-only metadata, not runtime dispatch.
- Documented supported credential ownership models: local user-provided API
  keys, official cloud-provider credential chains, organization-managed
  gateways, and local CLI auth for same-host user-directed execution.
- Documented unsupported credential models, including personal subscription
  sharing, browser cookie/session-token reuse, private provider endpoints,
  bypass guidance, and credential redistribution.

### Validation and release gates

- Default CI runs Biome checks, TypeScript typechecking, the Node test suite,
  Rust workspace tests, and the pinned Rust protocol fixture drift gate.
- Documentation changes should run `npm run docs:build`.
- Credentialed smoke and acceptance checks remain opt-in and must use
  credentials already owned by the local user or organization on the host.

### Still experimental or not yet included

- No Rust production runtime, transport, store, provider execution path, or
  default-on Rust launcher is included.
- No executable new provider loop is included beyond the existing runtime
  backends.
- No broad runtime dispatch rewrite is included.
- No new credential collection model is included.
- No support is included for personal subscription sharing, credential pooling,
- Terminals no longer need python3: on macOS and Linux, commands and processes that need a terminal are now started by the CLI's own `pty-bridge` subcommand (as they already were on Windows), and `scripts/pty-bridge.py` is gone. Runtime artifacts now carry `bin/codex-harness-adapter`, so the machine that builds them needs Go. Behaviour changes: the spawn error text is now `<command>: <reason>`; commands no longer inherit an ignored SIGPIPE; a blocked input no longer delays termination.
  browser cookie/session-token reuse, private provider endpoints, or provider
  bypass behavior.
