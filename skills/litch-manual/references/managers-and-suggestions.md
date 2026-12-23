# Managers and suggested tasks

## Managers

### 经理使用的 harness / Manager harnesses

新建经理可选目标设备上已就绪的 harness。Claude Code、Codex、Pi 和 Antigravity 等均可用于设备本地看板；各 harness 提供的权限、分叉和后台能力不同。

Antigravity 订阅方式使用官方 `agy acp`，可新建经理、读写本地看板、派发同 harness 或跨 harness 的全新工作线（`fresh`）并接收回报。派线须提供独立的背景和任务；经理不能以分叉方式派线。若工具桥未建立，新建或接回经理会明确报错。

新建（或换过一次会话）的 Antigravity 经理会话支持原地热更自定义指令与原地刷新工具清单（不更换会话、保留完整历史），但修改系统指令或原地刷新都会使下一轮前缀缓存失效（Cache Miss），保存或执行前会弹窗确认；仅修改名称、空闲压缩、桌面通知或派线默认参数（harness/模型/强度/工作树/合并方式/并发上限）直接生效，不弹窗也不标过期。此前创建的存量旧 Antigravity 会话仍保留创建时的规则，修改自定义规则后可从「需换会话」提示打开接班预览，更换一次会话后即自动切入原地热更模式。Antigravity 不支持临时议题助手。用 `litch_shell.start` 启动并成功登记的命令完成后可唤醒会话。默认权限需批准实际命令；完全访问免逐次审批。无人值守会话不会停在审批卡片上。

GitHub 和飞书投递试点走设备受控的 `external_*` 和 `litch_feishu` 工具。绑定飞书应用后，若当前会话缺少飞书工具，需先确认接班。官方 ACP 的原生命令不提供设备凭据注入。经理和工作线都可使用 `litch_agy_external` 执行受控的原生 Git、`gh` 命令及结构化飞书操作，身份来自经理绑定。接收和处理已分派的 GitHub 来信仍使用 `external_*`。

New managers can use a ready harness on the selected device. Claude Code, Codex, Pi and Antigravity can use the device-local board. Permissions, forks and background capabilities vary by harness.

Antigravity subscription mode uses the official `agy acp` command. It supports new managers, local board operations, fresh worklines on Antigravity or another harness, and workline reports. Provide a self-contained background and task for each workline. Forking a manager into a workline is unavailable. If the tool bridge fails, creation or reconnection reports an error.

New Antigravity manager sessions (or sessions replaced once) support in-place updates for custom instructions and in-place tool refreshes without replacing the session or history. Because changing system instructions or refreshing tools invalidates the prompt prefix cache on the next turn (cache miss), desktop and mobile prompt for confirmation first. Changing only the name, idle compaction, desktop notifications or workline dispatch defaults saves directly without a confirmation prompt or an outdated badge. Legacy Antigravity sessions created earlier keep their original persisted rules; after saving rule changes, select **Preview handover** to switch sessions once and enter in-place update mode. Temporary issue chats remain unavailable on Antigravity. A command started and registered by `litch_shell.start` can wake the session on completion. Default permissions require approval for the actual command; Full access skips per-command approval. Unattended sessions do not wait for approval.

The GitHub and Feishu delivery pilot uses the device-managed `external_*` and `litch_feishu` tools. After binding a Feishu app, confirm a handover if the current session lacks the Feishu tools. Official ACP shell commands do not receive device credentials. Managers and worklines can use `litch_agy_external` for controlled native Git and `gh` commands and structured Feishu operations under the manager’s identity. Continue to use `external_*` to handle assigned GitHub intake.

### 看板中的 Mermaid / Mermaid on the board

经理看板的报告、决策背景与讨论、issue 正文与评论、请你做和建议正文支持 Mermaid 代码围栏，图表沿用对话区主题，卡头可切换图和源码，复制和放大是图标按钮（悬停或读屏显示名称）。语法或渲染失败时显示源码。桌面和手机相同。

Manager board Markdown supports Mermaid diagrams in reports, decisions, discussions, issues, requests and suggestions. Diagrams use the conversation renderer and theme. The card header switches between diagram and source; copy and enlarge are icon buttons, named in tooltips and for screen readers. Rendering errors fall back to source on desktop and phone.

桌面端的放大视图与对话区相同：整张图等比适配窗口，可缩放、拖动，按 Esc 或点击顶栏关闭。
On desktop, Enlarge opens the same viewer as in conversations: fit the whole diagram to the window, zoom or pan, and close with Esc or the top bar button.

### issue 看板（第二版）/ Issue board (v2)

设备服务支持 issue 第二版时，经理看板改为以 issue 为中心：页签依次为 issue、决策、建议、请你做、报告、工作线，GitHub、飞书、审批照旧跟在后面；不再显示现状卡。issue 页签的数字是需要你处理的条目数。设备服务较旧时，看板仍是下面几节所述的第一版。

- **列表**：按状态分组，依次是等你、卡住、进行中；之后是“不属于任何 issue”（迁移遗留或没有挂 issue 的条目、待办和工作线，可逐条改归属），已结束（已完成、已放弃、已并入）收在最底，展开时才加载。每行显示状态、编号、标题、单一来源与外部关联/“待在原帖回复”等标签、原因和时间，第二行是经理写的现状；现状过时时改为最近一条动态。外部来源进来、尚未整理的 issue 收在顶上的“外部待分拣”里。
- **筛选栏**：一行，滚动时吸在顶上：搜索（编号、标题、现状）、状态（单选）与来源（多选：飞书、GitHub、由我创建、由经理创建、其他）。“由我创建”包含你直接创建与经理代你创建的 issue，“由经理创建”为经理自主创建，“其他”为无法识别或无来源历史记录。来源下拉支持一键“全部来源”与多项勾选（选完多项不关闭菜单），未选或全选五类均视为不限；当设备返回各来源的未结束条目计数时显示数量，旧设备未返回时不显示数字。已移除“需要你”“相关”“待整理”筛选，历史残留的旧筛选进入列表时自动清除；生效的条件显示成可逐个去掉的去重小标签，末尾“清除筛选”。看板窄时收成一个“筛选”按钮。
- **详情**：点一行进入。标题行有状态和 ⋯ 菜单（完成、放弃、并入另一个 issue、编辑；已结束的是重开、编辑）；还有归属条目在等你、有线在跑或欠着原帖回复时，完成和放弃不能点，悬停看原因；放弃必须写原因。标题行下方可查看和编辑当前单一来源（原作者为经理且来源为“由我创建”时同时标“经理代建”）；修改来源会单独记入时间线（不并入小改动折叠），若不再符合当前列表筛选会给出提示并在返回列表时自动移出，且不影响原有外部绑定、回帖义务或原始作者；旧设备不支持修改来源时会明确报错并保留原值。下面依次是现状（过时会标出）、需要你（与条目页同一套卡片，可直接作答）、正文、时间线与评论（全部 / 讨论）、工作线、报告、经理待办、外部来源和相关 issue。
- **决策、建议、请你做、报告、工作线**：原有卡片和操作不变，按归属 issue 分组，“不属于任何 issue”在最前；组头可折叠，右侧箭头进 issue 详情。顶上一行工具栏：issue 选择器（选一个 issue 只看它的条目，平铺不分组）、状态、排序。卡片标题行右端标出“属于 X-n”或“相关于 X-k”。
- **对话归纳**（设备服务支持时）：
  - 条目上的追问、答复和评论都记进归属 issue 的时间线，相关 issue 的时间线里也有并标“属于 X-n”。同一条目连续几条折成一行，如“D-40 上讨论 3 条”；点它在原处展开完整讨论，这一段的几条高亮，更早的收成“更早 N 条”。“打开卡片 ↗”到条目页定位这张卡并打开讨论。已作答、已交付的条目行若有讨论，行尾有“展开讨论”。
  - 经理把你在对话里说的话归纳进 issue 或条目时，时间线里显示为“你”的发言，带“经理归纳”小标，按原消息的时间排；点“原文 ↗”切到经理对话，定位那条消息并闪一下。原消息不在当前对话里（例如经理重置前的旧会话）时，显示设备留的原文；设备只保留 90 天。条目的讨论里同样显示这条发言和小标。
  - 经理对话里被归纳过的消息，气泡下方右侧有“→ X-12 · D-40”这样的小标记，悬停看标题，点了在看板上打开那个 issue 或条目卡。
  - issue 列表在“不属于任何 issue”之后多一组“外部 N”：外部来源进来、你没参与过、也不在等你的 issue，默认收起，展开才加载。等你处理时会移到“等你”，你评论或作答过的永久留在上面。搜索或按来源筛选时不分这一组，命中的直接显示在对应状态分组里。
- **快速记录**：看板顶栏的“新建 issue”或 Cmd+I（Windows/Linux 为 Ctrl+I）打开弹窗，只新建，不挑已有 issue；Enter 或 Cmd+Enter 提交，Shift+Enter 换行，输入法选词时的回车不提交，Esc 关闭。草稿保存在本机，提交成功才清空；失败时弹窗里显示原因，内容保留。新建的 issue 在列表里短暂高亮。
- **发成 issue**：经理对话的输入框里，“发成 issue”（Cmd+Enter，Windows/Linux 为 Ctrl+Enter）把输入的文字建成 issue，不发给经理；带图片或附件时不能用。

桌面和手机都优先刷新列表首页。看板短时间内连续变化时，已加载的后页会稍后补齐。手动刷新不受自动刷新间隔限制。

On desktop and mobile, the first page refreshes first. During a burst of board changes, additional pages you've loaded update shortly afterward. Manual refreshes don't wait for the automatic refresh interval.

旧版看板导出包仍可导入。导入时原事项转成经理待办，原议题状态和条目关系一同迁移。

经理工具 `litch_manager.summary` 是看板首页：保留全部未结束的 issue，待答决策、待处理的请你做、未读报告、待开始的建议等每类最多列 20 条，并给出未列条数。已处理的历史条目只计数。用 `board_list` 按类型、状态和所属 issue 翻页；传 `issue: "none"` 可列出未归类的条目和待办。用 `issue_get`、`get` 或 `post_get` 读详情。

手机上的不同之处：

- 对话排在 issue 前，是直接打开经理时的默认页签。返回已打开的经理时保留选中的页签；通知和 issue 链接仍打开各自的目标。
- 列表顶上是搜索框，下面一行有三个状态按钮“等你 n / 卡住 n / 进行中 n”（单选，再点一次回到全部）与“来源”多选入口（点开底部弹层多选五类来源，勾选多项不关弹层，支持一键“全部来源”，已选来源以可逐个移除的标签展示，与桌面共用同一套归类与旧筛选清理规则）；两行滚动时吸在顶上。
- 快速记录：顶栏右侧强调色的“＋”拉起约占屏高 85% 的底部弹层（可拖到全屏），打开即弹键盘，底部只有“新建 issue”；下拉、点 ✕ 或点外侧关闭。草稿同样按设备和经理存在本机。提交后底部提示“已记为 X-n”，列表里这一条加粗框，点提示进详情。
- 详情整屏显示；完成、放弃、重开、合并到…在右上角 ⋯ 里，不能结束时菜单项写明原因；标题下方可查看与编辑单一来源（含“经理代建”标记、时间线来源变动记录、与当前列表筛选联动提示及旧设备不支持提示）；评论栏固定在页底，弹键盘与多行输入时随键盘上移并保持最新上下文、输入区和发送按钮可见，收起键盘后还原并保留草稿。
- 决策、建议、请你做、报告页顶上一行两个按钮：左边“全部 issue”打开底部弹层选 issue（可搜索，也可选“无 issue”），右边“筛选”打开原有的底部抽屉（状态、排序，另有“按 issue 分组”开关）。
- 工作线页同样按归属 issue 分组，顶上只有“全部 issue”选择器（选一个 issue 时也列出与它相关的线）。各页组头在编号前标出该 issue 的状态。
- 经理对话里点 X-n 拉起半屏卡，只显示状态和现状、需要你、最近 5 条时间线；标题行的图标打开完整详情。
- 对话中点决策、建议、请你做或报告的编号，会在当前对话上打开条目卡，保留列表的筛选条件。查看报告不会自动标记已阅。
- “发成 issue”在对话输入框的更多菜单（＋）里，没有快捷键；输入框为空或带图片、附件时不能点，菜单项写明原因。
- 时间线里条目上的讨论写成一行，如“你 在 D-40 追问”；同一条目上连续几条折成“D-40 上讨论 3 条”。点开在原处展开完整讨论，这一段的几条高亮，更早的收成“更早 n 条”，底部“打开卡片 ↗”进条目页。已作答的条目有讨论时，行尾有“展开”。
- 经理从对话里归纳的你的话显示为“你 · 经理归纳”和引号里的文字。点“原文 ↗”切到对话页签，滚到那条消息并闪一下；对话里找不到（更早的历史、经理重置前的会话）时弹出设备保存的原文，设备保留 90 天。
- 经理对话里被归纳过的消息，气泡下方写“→ X-17”或“→ X-12 · D-40”：点 X-n 进 issue 详情，点条目编号打开条目卡。条目卡讨论里的这类发言写作“你 · 经理归纳”。
- 设备支持对话归纳时，列表在“不属于任何 issue”之后多一组“外部 n”：外部来的、你没参与过、也不在等你的 issue，默认收起，问号点开有说明。搜索或按来源筛选时没有这一组，命中的照常进上面的分组。

When the device service supports issue v2, the manager board centers on issues. Tabs are Issues, Decisions, Suggestions, For you, Reports and Lines, followed by GitHub, Feishu and Reviews as before; the status card is gone. The Issues count is the number of items waiting for you. Older device services keep the v1 board described below. You can import older board exports; their items become manager to-dos, and their issue states and item links carry over.

The manager tool `litch_manager.summary` is the board home page. It lists every open issue and up to 20 entries per attention list (such as unanswered decisions, open requests, unread reports and suggestions awaiting a start), with counts for any remaining entries. History contributes counts only. Use `board_list` to page by type, status or issue; pass `issue: "none"` to list unassigned entries and to-dos. Read details with `issue_get`, `get` or `post_get`.

- **List**: grouped by state — Needs you, Stuck, In progress — then **Not in any issue** (legacy or unassigned items, to-dos and worklines; each can be moved to an issue) and **Closed** (done, dropped, merged) at the bottom, loaded when expanded. Rows show state, number, title, the single source tag alongside external-link and **Reply owed** tags, the reason and time, with the manager's summary underneath (or the latest activity when the summary is stale). Untriaged issues from external sources sit under **External to triage** at the top.
- **Filter bar**: one sticky row with search (number, title, summary), Status (single choice) and Source (multi-select: Feishu, GitHub, Created by me, Created by manager, Other). **Created by me** covers issues created directly by you or by the manager on your behalf; **Created by manager** covers manager-initiated issues; **Other** covers unrecognized or legacy entries without source history. The source menu keeps open while toggling multiple choices, provides a one-click **Any source** reset, treats empty or all-five selections as unfiltered, and shows open-issue counts per source only when returned by the device. The older Needs you, Related and To triage filters are removed and any legacy remembered values are cleared automatically. Active filters become deduplicated removable chips with **Clear filters**, collapsing into a **Filters** button on a narrow board.
- **Details**: open a row. The title row has the state and a ⋯ menu (Done, Drop, Merge into another issue, Edit; Reopen and Edit once closed). Done and Drop are disabled, with the reason in the tooltip, while owned items wait for you, worklines are running or a source reply is owed; dropping requires a reason. Right below the title, you can inspect and change the single source (**By manager** also appears when the manager created an issue on your behalf). Source edits record their own timeline entry (not folded into minor edits), warn when the issue no longer matches the active list filters (moving it out on return), and never alter external bindings, reply obligations or the original author; older devices that do not support source edits report an error and keep the current value. Below are the summary (marked when stale), Needs you (the same cards as the item tabs, answerable in place), the description, the timeline with comments (All / Discussion), worklines, reports, manager to-dos, external sources and related issues.
- **Decisions, Suggestions, For you, Reports, Lines**: cards and actions are unchanged, grouped by owning issue with **Not in any issue** first. Group headers collapse; the arrow opens the issue. A one-row toolbar holds the issue picker (one issue lists its items flat), Status and Sort. Cards show **In X-n** or **Related to X-k** at the right end of the title row.
- **Chat distilling** (when the device service supports it):
  - Questions, replies and comments on items appear in the owning issue's timeline, and in related issues' timelines marked **In X-n**. Consecutive ones on the same item fold into one row such as **3 messages on D-40**. Click it to expand the whole discussion in place, with this stretch highlighted and earlier messages folded into **N earlier**. **Open card ↗** goes to the item tab, finds the card and opens its discussion. Rows for answered or delivered items that have a discussion end with **Show discussion**.
  - When the manager records what you said in the chat into an issue or item, the timeline shows it as your words with a **Distilled** tag, placed at the time of the original message. **Original ↗** switches to the manager chat, scrolls to that message and flashes it. If the message isn't in the current chat (for example, a session from before the manager was reset), the copy kept on the device appears instead; copies are kept for 90 days. The item's discussion shows the same words and tag.
  - In the manager chat, distilled messages carry a small mark such as **→ X-12 · D-40** below the bubble on the right. Hover for the title; click to open that issue or item card on the board.
  - After **Not in any issue**, the issue list has an **External N** group: issues from outside that you haven't taken part in and that aren't waiting for you. It is collapsed and loads when expanded. An issue moves up to **Needs you** while it waits for you, and stays above for good once you comment or answer. Searching or filtering by source shows matches in the state groups instead.
- **Quick capture**: **New issue** in the board header or Cmd+I (Ctrl+I on Windows/Linux) opens a dialog that only creates new issues. Enter or Cmd+Enter submits, Shift+Enter adds a line, Enter while an input method is composing does not submit, and Esc closes. The draft is kept locally and cleared only after success; on failure the dialog shows the reason and keeps the text. The new issue is briefly highlighted in the list.
- **Send as issue**: in the manager composer, **Send as issue** (Cmd+Enter, Ctrl+Enter on Windows/Linux) turns the text into an issue instead of sending it to the manager. It is unavailable with images or attachments.

On the phone:

- Chat comes first, before Issues, and is the default when opening a manager directly. Returning to an open manager keeps the selected tab. Notifications and issue links still open their destinations.
- The list has a search box with three state buttons — Waiting on you n, Stuck n, In progress n (tap one to filter, tap again for all) — plus a **Source** multi-select trigger that opens a bottom sheet with the same five sources, **Any source**, keep-open multi-select, removable chips and legacy-filter cleanup as desktop. Both rows stay pinned while scrolling.
- **Quick capture**: the accent **+** in the header opens a bottom sheet about 85% of the screen tall (drag up for full screen) with the keyboard up and a single **New issue** button. Swipe down, tap ✕ or tap outside to close. The draft is kept per device and manager. After submitting, a "Saved as X-n" banner appears at the bottom and the new row is outlined; tap the banner to open the issue.
- Issue details open full screen. Done, Drop, Reopen and Merge into… are in the ⋯ menu, which states why ending is unavailable; below the header you can inspect and edit the single source (with the **By manager** badge, source-change timeline entry, list-filter mismatch notice and unsupported-device error handling); the comment bar stays fixed at the bottom, rises above the keyboard as it opens or grows across lines while keeping recent context, the input and the send button visible, and restores with the draft preserved when the keyboard closes.
- Decisions, Suggestions, For you and Reports have two buttons on top: **All issues** opens a searchable bottom sheet to pick an issue (or **No issue**), and **Filters** opens the existing drawer with Status, Sort and a **Group by issue** switch.
- Lines are grouped by owning issue too, with only the **All issues** picker on top (picking an issue also lists lines related to it). Group headers on every tab show the issue's state before its number.
- Tapping X-n in the manager chat opens a half-height card with the state and summary, Needs you and the last 5 timeline entries; the icon in its title row opens the full issue.
- Tap a decision, suggestion, request or report number in chat to open its card over the conversation. The list keeps its filters. A report stays unread until you mark it as read.
- **Send as issue** is in the composer's more menu (+) with no shortcut. It is disabled, with the reason shown, when the box is empty or has images or attachments.
- Discussion on an item appears in the timeline as one line, such as "You asked on D-40"; consecutive entries on the same item fold into "3 messages on D-40". Tap to expand the full discussion in place: entries from that stretch are highlighted, older ones fold into "n earlier", and **Open card ↗** at the bottom opens the item. Answered items with a discussion get **Expand** at the end of the row.
- Your words that the manager recorded from the chat show as "You · Distilled" with the quoted text. **Original ↗** switches to Chat, scrolls to that message and flashes it; if the chat no longer has it (older history, or a session from before a manager reset), the copy saved on the device opens instead. The device keeps it for 90 days.
- In the manager chat, messages the manager recorded show "→ X-17" or "→ X-12 · D-40" under the bubble. Tap an X-n to open the issue, or an item number to open its card. In the card's discussion these entries read "You · Distilled".
- When the device supports chat recording, the list gains an **External n** group after **Not in any issue**: issues from outside that you haven't taken part in and that aren't waiting on you. It starts collapsed; the question mark explains it. Searching or filtering by source hides the group and its matches appear in the groups above.

### issue 与评论 / Issues and comments

概览中的决策、建议、请你做和报告计数分别打开对应类别；普通 issue 列表默认仍只显示普通 issue。
Decision, suggestion, request and report counts in Overview open their corresponding categories. The ordinary issue list still defaults to ordinary issues only.

issue 使用经理内独立递增的 `X-n`，用于双方共同维护的长期讨论。决策 `D-n`、请你做 `R-n`、
报告 `P-n` 和建议 `S-…` 保持原编号；`I-n` 仍是经理内部事项。用户和经理各自只能编辑自己的评论，旧正文保留审计。issue 支持开放、进行中、受阻、
已解决、已关闭五种状态。状态与跟进开关独立，评论不会自动回答决策、交付请求或标记报告已阅。

用户新建或评论会自动通知经理：运行时插话，空闲时唤醒。暂停跟进时评论照存但不唤醒，恢复后
不回放暂停期间的评论。已结束经理可留存评论和事件，但不会重新启动。经理回复形成持久未读，
客户端重连后仍可查看；报告的已阅状态独立保留。设备须支持 `litchManagerIssues`，旧设备不提供
issue 写入。已有经理需要重置会话才能取得新增 `issue_create/get/comment/update/follow` 工具。

Issues use independent per-manager `X-n` numbers for shared, ongoing discussions. Decisions,
requests, reports and suggestions retain their D/R/P/S identifiers; I-n remains the manager's notebook.
X-n states are open, in progress, blocked, resolved and closed. Follow-up is independent of status.
Comments do not answer decisions, deliver requests or mark reports read. User creation and comments
automatically reach a running manager or wake an idle one. Pausing follow-up saves comments without
waking the manager; resuming does not replay them. Ended managers retain comments without restarting.
Manager replies remain unread across reconnects until seen. Reset an existing manager session to load
the new issue tools; devices must advertise `litchManagerIssues` to support these actions.

#### 控制台里的 issue 列表 / Issues in Console

支持 issue 的设备上，控制台页签为决策、建议、请你做、报告、issue，默认打开决策。
issue 页签默认只勾类型“issue”（X-n）；类型是多选，带勾的方框，旁边显示已选几种和“全选”。决策、建议、请求和报告只有
开启过讨论或已经有评论、问答时，才会出现在这个页签；关闭讨论抽屉后仍保留。其他四个页签列出各自类别的条目。
设备服务尚不支持讨论过滤时，issue 页签只列 X-n，其他页签和讨论仍可照常使用。
每个页签分别记住自己的筛选和排序。筛选栏左列是标签、右列是控件：类型（只在 issue 页签）、状态、只看（我建的、经理建的、未读、跟进已暂停，只在 issue 页签），清除筛选和排序在最后一行右端；“新建 issue”在类别分段右端。
状态是单选分段，所有类型共用一套分组：待处理（开放、待开始、未读）、进行中（进行中、受阻、建议待审核）、未完成（前两组合起来）、已完成（已解决、已关闭、已答复、已交付、已回复、建议已开始、已读）、已撤销（已过期、已撤回、已忽略、已驳回、已取消）、全部。所选类型里没有的分组不出现，选项不随类型增多。只勾一种类型时可点“细分”选该类型的单个状态，默认收起。
每个页签首次进入都是“待处理”：决策、请你做和 issue 即开放，建议即待开始（待审核归进行中），报告即未读。用户选过的条件不重置，概览数字带入的条件优先；记住的旧状态组合对不上分组时回到“待处理”。
普通 issue（X-n）的“待处理”“进行中”不按手动设的状态分，而按下一步在谁自动判断：待处理是等你，进行中是经理或工作线在跟。依次看：关联的工作线在跑，或经理正在本回合里处理它，算进行中；跟进已暂停，算待处理；经理显式标过的按标记（你之后一有动作，标记就失效）；受阻算进行中，经理会按写明的时间复查；最后发言的是你（新建、评论、改标题或正文）且跟进开着，算进行中，经理会被叫醒；其余，比如经理已经回复，算待处理。进行中超过 24 小时没有任何动静（没有新评论、关联的线也没跑），标“可能卡住”并算到待处理。已解决、已关闭的没有这一项。列表行卡头右端和全屏阅读页顶栏显示“待处理”“进行中”或“可能卡住”，悬停看原因（手机完整页直接写在后面）。issue 页签的数字只算待处理，进行中不计入。决策、请你做、建议、报告仍按各自状态分组。你改标题或正文、跟进开着时，和评论一样会送给经理。设备服务较旧时，仍按状态分组，不显示这个标记。
看板较窄时筛选栏收成“筛选”按钮，按钮上显示生效的筛选数，点开是同样的几项，旁边有“清除筛选”。清除筛选回到页签默认条件，保留排序。
点击对话中的 D-n、R-n、P-n 或 S- 链接，会切到目标实际所属的类别和状态，保留排序，清除作者、未读和跟进等可能隐藏目标的过滤。目标置于当前列表顶部并展开，收起后仍保留；手动改过滤或打开其他条目时结束定位。
普通 issue（X-n）不在列表里展开：点卡片、点对话里的 X-n 链接、从 GitHub 分段跳转或新建之后，都进入全屏阅读页。桌面上阅读页占满筛选栏和列表这块区域，上面的类别分段不变；顶栏是“返回”、标题、状态和跟进开关，滚动时吸在顶上；正文按文章宽度居中，下面是关联、评论和输入框。打开即标为已读。“返回”回到列表，筛选和滚动位置不变；从链接进来时不改列表的筛选。手机上点 X-n 直接进入完整讨论页，返回后列表原样。
其他类型保留快速处理按钮，可打开底部讨论或完整讨论页。
报告默认开启跟进，与是否已阅无关。报告下的用户评论会送达经理：
经理正在运行时插入当前回合，空闲时沿用现有唤醒规则。只有用户或经理显式暂停跟进后，
才显示暂停提示并停止自动投递；评论仍保存。恢复跟进不回放暂停期间的评论。
经理自己的评论不会唤醒自己。
桌面讨论抽屉只显示标题、讨论消息、问题和回复框，不重复上方已显示的正文与选项。标题行的“查看正文”会在上方列表定位并展开议题；当前列表没有该议题时，正文与对应操作在抽屉内按需展开，默认收起。完整讨论页保留原帖和处理入口。手机切到讨论后正文默认收起，可用“查看正文”展开；完整讨论页也先折叠正文。手机讨论抽屉与完整讨论页的评论栏固定在底部，弹键盘与多行输入时随键盘上移并保持最新回复、输入区和发送按钮可见，收起键盘后还原并保留草稿。
决策提交答复（可只选选项）、请你做交付或回复、建议开始或编辑后开始、报告标为已阅仍在正文区域，评论不会代替这些操作。
经理把详细内容写进看板，对话里给出看板链接和简短要点。桌面和手机都可点击链接直接打开对应的决策、请你做、报告、建议或 issue。链接属于其他经理，或条目已不存在时，会显示提示。
Managers keep the full write-up on the board and share a link and a short summary in chat. On desktop and mobile, the link opens the decision, For you request, report, suggestion, or issue. You’ll see a message if the link belongs to another manager or the entry no longer exists.
依据与关联默认只显示标题和数量，点击展开；重新进入页面时恢复收起。活动只显示经理对正文、选项、推荐等内容和状态的实质更新，不重复显示用户答复、关联或依据变更、讨论开关；没有有效时间的活动不显示，历史数据仍保留。
概览的 issue 摘要仍统计 X-n 的未完成、等我看、跟进已暂停；点击数字会回到 issue 页签，恢复只选 issue 类型并套用相应过滤。
手机的类别胶囊和底部筛选抽屉采用相同规则：胶囊行右侧的筛选按钮显示生效数，抽屉里依次是类型、状态（含细分）、只看和排序，底部有“清除筛选”。设备不支持 issue 时仍显示原来的四类控制台，并提示升级设备服务。
手机控制台在胶囊行下方始终显示状态分组的分段，可直接切换。列表读取中、无匹配条目或读取失败时显示对应提示，失败可重试。切换类别或从对话返回时，按各自条件恢复阅读位置。

手机点开建议会读取完整简报和操作，包括工作线提出、经理已推荐的建议。较长的背景和任务各自折叠，点“展开全文”可查看。详情按界面语言显示创建时间：七天以内显示距今多久，停留时会自动更新；更早显示日期和时刻。分页加载期间显示加载状态，读取失败时显示原因；开始和忽略沿用建议卡的入口。

Opening a suggestion on the phone loads its full brief and actions, including workline suggestions endorsed by the manager. Long background and task sections are folded separately; tap **Show all** to read a section in full. The detail shows how long ago the suggestion was created if it is less than seven days old and updates that time while open. Older suggestions show the date and time. Loading and errors are shown while fetching the detail; Start and Dismiss use the existing suggestion actions.

The Console tabs are Decisions, Suggestions, For you, Reports and Issues. Decisions remains the default.
The Issues tab initially checks only the Issue type (X-n). Types are checkboxes, with a selected count and **Select all**.
Decisions, suggestions, requests and reports appear here only after a discussion has been opened or has comments or questions;
closing the discussion does not remove them. Their dedicated tabs list entries of that type.
If the device service does not support discussion filtering yet, Issues lists only X-n; other tabs and discussions still work.
Each tab remembers its own filters and sorting. The filter bar aligns labels on the left with controls on the right: Type (Issues only), Status, and Only (Created by me, Created by manager, Unread, Follow-up paused; Issues only). **Clear filters** and Sort sit at the end of the last row; **New issue** sits at the right end of the category tabs.
Status is a single-choice segmented control with groups shared by every type: To do (Open, Ready to start, Unread), In progress (In progress, Blocked, suggestions Awaiting review), Not done (both), Done (Resolved, Closed, Answered, Delivered, Replied, suggestion Started, Read), Dropped (Expired, Withdrawn, Ignored, Dismissed, Cancelled) and All. Groups with no status in the selected types are hidden, so options do not grow with more types. With a single type, **Refine** picks one of its statuses; it starts collapsed.
Every tab starts on To do: Open for Decisions, For you and Issues, Ready to start for Suggestions (Awaiting review counts as In progress), and Unread for Reports. Saved choices remain unchanged; filters from Overview counts take precedence. Saved status combinations that match no group fall back to To do.
On a narrow board the bar collapses into a **Filter** button showing how many filters apply; it opens the same controls, with **Clear filters** beside it. Clearing returns to the tab's defaults and keeps the sort order.
Conversation links to D-n, R-n, P-n, S- or X-n select the target's actual category and status, preserve sorting, and clear author, unread and follow-up filters that could hide it. The target opens at the top of the list and remains after collapsing. Changing filters or opening another entry ends this placement.
X-n opens its description, status, follow-up, links and comments; other types keep their quick actions and can open a discussion drawer or full page.
Follow-up is enabled by default for reports, regardless of read status.
Comments on reports reach the manager in its current turn when running, or use the existing wake rules
when idle. Only an explicit pause by the user or manager shows a paused notice and stops automatic
delivery; comments remain saved. Resuming does not replay comments from the paused period.
Manager comments never wake the manager itself.
Desktop discussion drawers show the title, messages, questions and reply field without repeating the description or options above. **View description** locates and expands the issue in the list; if it is absent from that list, the description and its actions can be expanded inside the drawer and start collapsed. Full discussion pages retain the original content and actions. On phones, descriptions start collapsed in discussion drawers and full discussion pages. In mobile discussion drawers and full discussion pages, the comment bar stays fixed at the bottom, rises above the keyboard as it opens or grows across lines while keeping recent replies, the input and the send button visible, and restores with the draft preserved when the keyboard closes.
The description retains the relevant action: submit a decision answer (an option alone is enough), deliver or reply to a request, start or edit a suggestion, and mark a report as read. Comments do not replace these actions.
Evidence and links initially show only their title and count. Click to expand; reopening the page collapses them again. Activity shows substantive manager edits and status changes, omitting duplicate user responses, link or evidence changes, discussion toggles, and entries without a valid timestamp. The underlying history is retained.
Overview counts still cover X-n issues. Clicking a count selects the Issues tab and the Issue type with the corresponding filter.
The phone uses the same rules in its category pills and bottom filter sheet: the filter button shows how many filters apply, and the sheet lists Type, Status (with Refine), Only and Sort, with **Clear filters** at the bottom. Older devices keep the four-category Console and show an upgrade notice.
The phone keeps the status groups visible as a segmented row above the list. Loading, empty results and failures have explicit messages, with Retry for failures. Switching categories or returning from chat restores the reading position for the selected filters.

用户要求过或已批准的范围内任务，经理直接开工作线；经理自行发现、用户尚未要求或批准的工作
（如回报中顺带发现的问题、审查改进点、可选后续工作），会附完整简报放到「建议」页，由用户决定是否开始。
这些工作不会只留在待排事项中；已有对应事项会标为暂缓并注明建议卡。范围外工作先提看板决策。
关闭任务卡时，自行发现的工作改记看板决策或事项，需要批准的仍先等用户答复。

Managers directly start in-scope work you requested or approved. Self-discovered work you have not
requested or approved, such as incidental findings, review improvements or optional follow-ups,
appears in Suggestions with a full brief for you to start. It is not left only in the backlog;
any corresponding open item is deferred with a reference to the card. Out-of-scope work first
requires a board decision. With task cards disabled, findings go into board decisions or items,
and work requiring approval waits for your answer.

工作线也可以直接为任务外的新发现提建议卡，不必先请经理转提。卡片出现在经理的建议页，经理可推荐，
也可写明理由忽略无用或重复的卡片。任意层级工作线提卡成功后，Litch 设备服务自动通知经理，不依赖模型发送消息或工作线结束回合。短时间连发的卡片合并通知，包含短号、标题、背景首句和来源；经理先对照已合入提交及事项查重，再推荐或附理由撤掉。运行中的经理直接收到插话；空闲经理按唤醒上限、用户停止、后台任务等保护规则唤醒。通知独立持久保存，投递失败或经理重置期间留队，成功后移除；发送前再次检查卡片，已审核、已开始、已撤回或已过期的卡不再提醒，整批失效时不会唤醒经理。已有未审核旧卡不补发。工作线仍须完成已授权任务，不能把未完成部分改成建议。

Worklines can directly propose out-of-assignment findings. Their cards appear in the manager's
Suggestions tab for endorsement or dismissal with a reason; the manager does not recreate them.
After a workline at any depth proposes a card, the device automatically notifies the manager without a model sending a message or ending its turn. Cards created in a short burst are batched with their short IDs, titles, first background sentences and sources. The manager checks landed commits and items for duplicates, then endorses or dismisses with a reason. Running managers receive an in-turn message; idle managers follow the existing wake budget, user-stop and background-task protections. Notifications persist separately through failed delivery and manager resets, and are removed after delivery or when no review is needed. Before sending, Litch rechecks each card: reviewed, starting, started, withdrawn or expired cards no longer trigger a reminder. An empty batch does not wake the manager. Existing unreviewed cards are not backfilled. Assigned work still
belongs to the workline and must not be replaced by a suggestion.

工作线建议在经理“建议”页默认显示，待审核卡带有标记，来源会话保留在卡片上。无论从看板还是工作线对话点“开始”，新会话都是经理的直属工作线，与来源线平级，计入经理并发限制；首条简报包含来源。来源线未归档时，分叉仍使用来源线的上下文和权限。来源线已归档时，“开始”和“编辑后开始”只用卡片背景与任务新建经理直属工作线，默认配置取当前经理，卡片和编辑覆盖值仍优先；不恢复来源，也不继承分叉历史。“在来源会话里做”则先恢复来源，再向原会话发送任务。已开始的旧嵌套会话不迁移，普通会话的建议行为不变。

Workline suggestions appear by default in the manager’s Suggestions page, labeled when awaiting review and retaining their source session. Starting from either the board or the source conversation creates a direct workline of the manager, alongside the source line and subject to the manager’s concurrency limit. Its brief identifies the source; forks retain the context and permissions of an unarchived source. If the source is archived, Start and Edit then start create a fresh direct workline using the card’s background and task, with defaults from the current manager and any card or edited overrides taking priority. They do not restore the source or inherit its fork history. Do in source restores the source before sending the task there. Existing nested sessions and ordinary-session suggestions are unchanged.

来源工作线已归档时，用户可直接开始，无须先到菜单里另选模型。模型依次取卡片或编辑值、对应 harness 的经理派线默认、harness 默认。权限和并发限制不变。桌面和手机的来源信息均标出“来源已归档”。
An archived source does not require selecting a model from a menu before starting. The card or edited model takes priority, followed by the manager’s dispatch default for the target harness and then its harness default. Permission and concurrency limits remain in effect.

经理自己提出的建议卡提供“开始”（创建工作线）、“编辑后开始”（修改简报后创建工作线）和“忽略”，不提供“在这里做”。普通会话和工作线提出的建议保持原有操作。旧客户端请求在经理会话执行建议时，设备会拒绝并提示开始工作线或忽略。

Suggestions proposed by a manager offer **Start** (create a workline), **Edit before starting** (revise the brief and create a workline), and **Dismiss**, without **Do it here**. Suggestions from ordinary sessions and worklines keep their usual actions. Requests from older clients to run a manager’s suggestion in place are rejected with guidance to start a workline or dismiss it.

### 桌面经理行菜单与手动派出工作线 / Desktop manager row menu and manual workline start

桌面端的「经理」树、全部经理列表以及「对话」侧栏中的「最近」「未读」「本地分组」里，经理行共用同一套有效操作菜单（不依赖未读，可通过行尾更多按钮、右键或键盘打开）：按设备连接、harness 可用状态、设备能力及经理是否活跃且未在重置中，显示标为已读、在输入框里引用（经理根与经理工作线仅在当前存在可接收引用的同设备其他对话输入区时出现）、建定时任务、派出子会话、改名（经经理设置同步更新经理名称与会话标题）和设置；没有任何可用操作时隐藏行尾更多按钮；不出普通会话的归档、删除、设备置顶/分组或移到项目。对话视图里仅保留对经理确有效的本地分组与快捷区排序；经理树、全部经理列表以及经理树下的工作线均不显示置顶、分组、移动或排序等对话树专用项。

从任意桌面入口对活跃且未在重置中的经理选择「派出子会话…」，会打开独立的「派出工作线」页面（支持返回或取消）。页面自动继承该经理当前有效的派线引擎、模型、强度、工作树与权限约束，允许仅修改本次派出参数而不写回经理配置；切换引擎或型号时自动清理旧选项，并在全新模式下区分继承默认与本次使用目标引擎默认。仅当经理与目标引擎均为支持替换工具的 Claude Code 时才展示携带上下文分叉选项（分叉模式不提供目标引擎默认清空项）。标题留空时默认取任务首行文字。经理与普通会话的手动派出均隐藏并禁止覆盖项目与工作目录（沿用父会话归属），保留独立工作树开关；提案卡的“编辑后开始”继续保留目录和项目修改。

On desktop, manager rows in the Managers tree, the All managers list, and Recent, Unread or local groups share one menu of valid actions (independent of unread state, available via the row button, right-click or keyboard). Depending on device connectivity, harness readiness, capabilities and whether the manager is active and not resetting, the menu offers Mark as read, Mention in the message box (shown for managers and worklines only when another conversation composer on the same device can receive the mention), Create scheduled task, Start a sub-session, Rename (updating both the manager name and session title) and Settings; when no action is available, the row More button is hidden; ordinary session actions such as Archive, Delete, device pinning/sections and Move to project are omitted. In the Chat sidebar, only working local-group and shortcut-order actions remain; the Managers tree, All managers list and worklines nested in the Managers tree omit all chat-tree organization and ordering items.

Choosing **Start a sub-session…** on an active, non-resetting manager opens a dedicated **Start a work line** page with back/cancel navigation. It inherits the manager’s effective dispatch harness, model, effort, worktree and permission limits for a single run without writing back to manager settings, resets incompatible model/effort choices when switching harness or model, and distinguishes inheriting defaults from explicitly using the target harness default in fresh mode. Context forking appears only when both the manager and target use Claude Code with tool replacement support (and omits target-default clear options). If the title is left blank, the first line of the task is used automatically. Both manager and ordinary manual sub-session forms omit project and working-directory overrides while keeping the separate worktree toggle; editing a suggestion card before starting retains project and directory editing.

经理负责维护「现状」，固定按顺序使用 `### 正在做`、`### 等你`、`### 接下来` 三个 Markdown 小节。
没有内容的小节整节省略，需要时可加 `### 风险`。每条一行，约 40 字以内，开头的关键词加粗；
细节用 `#D-n` / `#I-n` 编号指向看板，不在现状里重复。不写大段落，不用表格、代码块或一级、二级标题。
每次写入最多 1000 个 Unicode 字符（含 Markdown 标记）；超限会提示当前长度和上限。
已有长现状仍可完整读取，更新时须遵守上限。

Managers maintain the situation using these fixed level-3 Markdown headings, in order:
`### 正在做`, `### 等你`, `### 接下来` (In progress, Waiting for you, Next).
Omit empty sections and optionally add `### 风险` (Risks). Keep each item on one line, about 40
characters or fewer, with its opening keyword in bold. Link to details with `#D-n` / `#I-n` board
references instead of repeating them. Avoid long paragraphs, tables, code blocks and level-1 or level-2 headings.
Updates accept at most 1000 Unicode characters including markup; longer updates report their length
and the limit. Existing longer situations remain readable in full.

概览不再显示时间线。时间线没有独立写入工具或数据表；看板审计和工作线报告继续保存，
供问题历史、答复恢复和旧客户端读取。无需再要求经理维护时间线。

The overview no longer shows a timeline. There is no separate timeline tool or store. Board audit
records and workline reports remain available for issue history, answer recovery and older clients.

经理与能确定归属的工作线对话中，正文的 `#D-n`、`#I-n`、`#R-n`、`#P-n` 和 `#S-建议编号`
可直接打开对应看板对象。仅链接该经理看板中确认存在的编号；代码和已有链接不改写，普通会话不受影响。
桌面跳到看板对应分类，手机沿用议题卡和经理工作台的跳转。
跳到分页看板时按对象当前状态选中分栏，滚动到卡片并高亮；详情稍后到达或状态更新后会调整位置。
手动切换分类、状态或排序后停止跟随此次编号。

In manager and associated workline conversations, decision, item, request, report and suggestion
references open their board objects. Only confirmed references become links. Code and explicit
links remain unchanged, and ordinary conversations are unaffected.
Paged boards select the object's current status, scroll to its card and highlight it, including
when details arrive later or its status changes. Selecting another category, filter or sort order
ends following that reference.

「请你做」卡片的响应按钮直接提交该卡：完成按钮提交完成状态与已填写的备注；
「提交给经理」只提交文字回复。提交成功后清除该卡的响应草稿，其他卡片和讨论草稿保留；
失败时保留原文并显示原因。桌面与手机行为一致，底部提交条仍可批量提交尚未提交的草稿。
分页看板上答复决策、选择选项、忽略、重新打开和回复「请你做」点下即显示结果（状态和计数），等设备确认期间按钮不可再点；
设备拒绝或连接失败时恢复原状并显示原因。答复送进经理会话在后台进行，经理正忙时也不影响看板更新。
忽略建议同样点下即显示为已忽略；开始建议时卡片立即显示“正在开始…”，会话起来后改为已开始，失败时显示原因。
追问、旁问发出后立即出现在讨论里并显示等待回答，转交讨论立即显示为已转交；没发出去时撤回，输入框里的文字放回。

For you cards submit their response immediately: the completion button sends completion plus any
note, while Submit to manager sends a written reply. Success clears that response draft only;
failure keeps it and explains the error. Other cards and discussion drafts remain available for
batch submission on desktop and phone.
On paged boards, answering or choosing an option, ignoring, reopening and replying to For you cards
show the result (status and counts) as soon as you click, and the buttons stay disabled until the
device confirms. If the device rejects the change or the connection fails, the card returns to its
previous state with the reason. Delivery to the manager happens in the background, so a busy manager
does not delay the board. Dismissing a suggestion also takes effect on click; starting one shows
**Starting** on the card at once and switches to started when the session is up, or shows the error.
Questions and side questions appear in the discussion immediately as awaiting an answer, and forwarding
a discussion shows as forwarded right away. If sending fails, they are withdrawn and your text returns
to the input.

决策、建议、请你做、报告和 issue 的长卡片操作栏会吸附在当前可视区域底部，下方有批量提交栏时贴在它的上沿；
滑到卡尾时回归原位；操作栏随所属卡片离开，不遮挡正文末行。手机按可用视口避让安全区和键盘。
手机单卡抽屉（包括展开到全屏后）的操作栏固定在面板底部，正文和选项在它上方滚动。
操作栏的排法统一：主操作（交付按钮、标记已阅、提交给经理）在最前，忽略、回复等次要操作是不带边框的小按钮，
唯一的讨论入口是末端的讨论图标和评论数；完整讨论从讨论抽屉的标题行进入。控制台打开议题后，自由文本输入默认显示：决策的补充说明、“请你做”的回复、建议的补充说明都无需另点展开；普通 issue 与各类议题讨论页的评论框也直接显示。已处理议题仍按原规则先进入修改或重新打开。建议卡操作区保留“开始”“在来源会话里做”“新工作树”“⋯”（编辑后开始、忽略）和讨论图标，桌面和手机相同，放不下时换行，讨论图标始终在末尾；会话内提案卡和全局建议页仍平铺全部按钮，次要按钮同为无框；手机控制台抽屉里经理未审核的建议与桌面一致，卡头标“待审核”，正文和操作直接显示。桌面类别分段始终一行，看板过窄时横向滚动，选中的类别自动滚入可见区。

On desktop and phone, long decision, suggestion, For you, report and issue cards keep their actions
at the bottom of the visible area, or just above the batch submit bar when it is shown. Actions remain
within their card and return to their original position at its end, leaving the final content lines
visible. Phone layouts account for the safe area and keyboard. In a single-card drawer on a phone,
the action bar stays at the bottom in both sizes, and content and options scroll above it.
Every card uses the same action layout:
the main action (the delivery button, Mark as read or Submit to manager) comes first, secondary actions
such as Ignore and Reply are borderless, and the only discussion entry is the discussion icon with its
comment count at the end. Open the full discussion from the discussion drawer's title row. Free-text fields are visible by default when an issue is opened, including decision notes,
For you replies and suggestion instructions. Comment fields in ordinary issues and discussion pages
also remain visible. Resolved issues keep their existing Edit or Reopen actions.
A suggestion's action row reads Start, Do in source, New worktree, ⋯ (Edit first and Dismiss)
and the discussion icon, on desktop and phone; when it wraps, the discussion icon stays last. Suggestion
cards in conversations and on the global Suggestions page keep every button visible, with the same
borderless secondary buttons. In the phone console sheet, a suggestion awaiting manager review shows its body and actions
directly, as on desktop, with **Awaiting review** in its header; the discussion icon ends the Start row.
The desktop category tabs stay on one row and scroll sideways when the board is too narrow, keeping the
selected category in view.

### 看板键盘提交 / Board keyboard submission

桌面看板的评论、讨论与追问、决策补充文字、请你做回复、忽略理由用 Enter 提交，Shift+Enter 换行。
决策补充沿用底部“提交给经理”的批量提交语义；请你做回复只提交当前卡。忽略理由为空时 Enter 不提交，仍可点确认忽略。
新建 issue 的标题用 Enter，正文用 Cmd+Enter（Windows/Linux 为 Ctrl+Enter）；多行正文的 Enter 和 Shift+Enter 都换行。
经理设置/创建表单及建议的“编辑后开始”也按单行 Enter、多行 Cmd/Ctrl+Enter；候选控件的 Enter 留给选择。
输入法组字确认不会发送；空内容不发送，提交中不重复发送，失败保留草稿。手机保留发送按钮，不新增外接键盘提交行为。

On desktop, Enter submits comments, discussion questions, decision notes, For you replies and dismissal reasons;
Shift+Enter inserts a newline. Decision notes use the existing batch submission; For you replies submit only that card.
An empty dismissal reason requires the confirmation button. For a new issue, Enter submits the title;
Cmd+Enter (Ctrl+Enter on Windows/Linux) submits its multiline body. Enter and Shift+Enter both add newlines in multiline editors.
Manager forms and Edit before starting use the same single-line/multiline rules; candidate controls keep Enter for selection.
IME confirmation never submits. Empty input and repeated submissions are blocked, and failed submissions keep drafts.
Phone send buttons remain; no external-keyboard submission behavior is added.

### 工作线问题的代答与撤回 / Settling workline questions

经理可通过 `litch_sessions.read` 查看 `pending_questions`，再以稳定的 `id` 调用
`litch_sessions.settle_question`，只处理自己子树里的异步提问或收尾问题。`action=answer`
附 `answer` 代答，`action=withdraw` 附 `reason` 撤回。适用于用户已在别处回答、经理权限内
可以决定或已经过期的问题；需要用户拍板、输入秘密或审批的事项不能代答。阻塞请求仍用 `respond`。
桌面和手机的待答、侧栏记号及计数会立即更新。原问题收成简短记录，展开可见经理、答案或原因，
并可点「重新回答」提交用户答复覆盖代答；经理记录保留。直接在工作线输入区说明修正也可以。
处理记录保存在会话所在设备，重连和重启不丢失；子会话在下一回合或唤醒时收到，操作本身不强制启动回合。
已有经理需要重置会话取得新增工具。普通 `send` 消息不会清除待答问题。

Managers use `read.pending_questions[].id` with `settle_question` to answer or withdraw asynchronous
and wrap-up questions in their own subtree. This is for answers already provided elsewhere, decisions
within delegated authority, or obsolete questions; user-only decisions, secrets and approvals remain
with the user. Pending indicators clear immediately on desktop and phone. Expand the original question
to inspect the manager record or choose **Answer again** to override it. Records survive reconnects and
device restarts; the child receives them on its next turn or wake, without starting a turn immediately.
Reset existing manager sessions to load the new tool. Ordinary `send` messages do not settle questions.

### 会话边界

- 经理输入区选定的模型和强度是当前会话的设置，后续看板事件沿用它们。
- 普通分叉和侧聊不会取得经理身份。Claude Code 分叉会移除经理工具与规则；不能替换工具的引擎拒绝分叉，需新建会话并提供简报。`hand_off` 同样遵守此限制，成功交接的工作线只保留工作线规则。
- 经理进入收尾后，对话和看板只读；手机工作台与普通详情页遵守同一状态。经理结束后，定时任务或其他设备内部调用也不能继续向该线程启动回合。
- 关闭「会话编排」不影响经理及其工作线的派线、回报和自动唤醒。用户停止、失败、单独停报或关闭自动唤醒等限制仍生效。
- 关闭对应 harness 的「任务卡」后，新建或重置的经理不再向模型提供提卡参数与提示；已有会话的提卡调用立即被拒绝，需要重置经理会话来更新已安装的工具。经理始终不使用 `wrap_up`。

### 看板分页

支持分页的设备提供看板摘要、分类列表、单条详情、版本历史和工作线核对接口。
未声明分页能力的设备继续使用原完整看板读取；已有设备数据库无需迁移。
摘要包含全板计数、局势、第一批待定决策、最近十条动态和工作线快照。
工作线核对独立进行；“尚未核对”或上次核对时间说明快照的新鲜度，失败时保留旧快照。
分页客户端只缓存已经打开的列表、详情和历史。答复成功后先根据设备回包更新该条决策及计数，
再在后台对账摘要和已加载的页；未打开的已答复、已关闭和已完成列表不会随答复一起读取。
桌面新决策通知仍覆盖全部待定决策，不受当前页或第一批条数限制。
桌面控制台、经理事项和手机工作台的分类列表每页 30 条，以“加载更多”继续，切换状态和排序时保留各自的滚动位置。
已答复、已关闭、已完成等状态在切换时读取。点击条目查看完整背景、选项、依据和讨论；版本历史独立展开，每次 30 条。
已加载范围在后台对账后保留，读取失败可重试；答复失败保留条目和草稿。正文中的编号可直接打开尚未加载的详情。
控制台卡片默认收起；有草稿的卡在卡头标“草稿”，下面一行写草稿里有什么（如“选了「…」 · 写了追问”）；
决策改过、草稿要先核对的标“草稿待确认”，议题已在别处结束的标“草稿已失效”并划掉摘要。
只要有能提交的草稿，“N 项草稿，尚未提交”提交条就固定在列表底部，不随卡片滚动；点草稿数依次跳到有草稿的卡，
提交成功后短暂显示“已提交 N 项”。没点开过的议题上的草稿同样计数、同样提交。手机相同，手机清除草稿前先确认。
决策页的提交条上另有“下一个”：按当前列表顺序展开当前展开项后面第一个待定、还没写草稿的决策（没有展开项时从头找；草稿待确认的不跳过），原来展开的收起，卡头停在列表顶部；后面没有了就置灰，悬停写明原因。偏好减少动态时直接定位。手机相同。

A manager is a conversation that coordinates worklines (sub-sessions), maintains decisions and items
on a board stored on its device, and reports progress. Repository changes remain the evidence for
what has landed. Managers and their worklines appear in the desktop sidebar's **Managers** view;
ordinary sessions appear in **Chat**. The phone home screen has a **Managers** entry: managers are
grouped by device. Desktop manager pages open **Console** first, followed by **Overview** and read-only **Manager items**.
The phone workbench opens **Console** first, followed by **Chat**, **Worklines** and **Overview** (with a collapsed manager items section at the bottom). Manager rows use the
same mark and status text as the desktop sidebar (see below); managers with items to handle show the
count in an amber pill at the end of the row. Creating managers and editing dispatch settings remain
desktop actions.

### 重置经理会话 / Reset manager session

桌面经理页右上角的重置图标、手机经理页“⋯”菜单里的「重置经理会话」只能由用户主动操作，每次都会确认。
手机能力落后时，“⋯”上显示等待色记号，菜单项也说明有新版本能力。重置过程中菜单项禁用并显示等待原因。
工具或指令比设备当前版本旧时，按钮显示等待色记号。设备支持接班设置时，桌面确认框可展开「接班设置」，手机在重置流程中选择接班设置，更换 harness、模型或推理强度；默认保留当前设置。支持 Claude Code、Codex，以及声明支持持久系统提示和会话恢复的官方 Antigravity ACP。其他运行方式仍列在候选中并说明不可选原因。设备、工作目录和当前权限固定，目标不支持该权限或当前权限无法核实时不能提交。
确认前显示当前经理 → 接班经理、模型、强度、权限及其执行说明，并列出能力和工作线默认设置的变化。工作线默认值继续遵守「跟随经理」语义；显式值保留，冲突时需在表单中调整，已有工作线保持原设置。
Claude Code 以及新建（或换过一次会话）的 Antigravity 经理在账号、模型与强度不变时支持原地刷新：保留同一会话和完整历史，只等待当前回合；Antigravity 原地刷新会同时刷新工具清单与系统指令并使下一轮前缀缓存失效，因此需用户确认后执行，不自动静默触发。更换 harness、账号、模型或强度时，以及存量旧 Antigravity 或其他引擎重置时，先等待经理回合、后台任务和临时追问结束，随后直接创建新会话（不再由旧引擎生成默认摘要，避免旧引擎额度耗尽或不可用时卡死）。看板和工作线保留，工作线继续运行；旧对话只读，可从确认框中的历史入口打开。
涉及 Antigravity 的接班会保留经理 ID、待办和回报队列，并迁移指向旧会话的定时任务。正在运行的定时任务须先完成。旧会话归档后仍可读取。
新经理接班首轮由设备自动附带权威看板索引、旧经理最近 6–8 轮对话原文摘录和完整历史会话列表（若旧历史临时读取失败则优雅降级，仅保留看板索引与历史指针，不阻断换绑）；需要更早上下文时，新经理可调用 `litch_sessions.read` 并传入 `before_turn`（上一次返回的 `next_cursor` 或 `oldest_turn_id`）按需向前翻页查阅只读历史。旧 harness 的私有配置与记忆不会自动迁移。已提交切换但接班首轮失败时显示「新会话已创建，接班失败」，并提供「重试接班」（基于实时看板与交接包在当前新会话重跑接班回合，不新建线程）与「忽略」入口；新经理随后完成任意一轮新的成功回合时，该失败告警也会自动消解。
等待期间显示已确认的源 → 目标，可使用原重置图标取消；发送消息或插话会取消等待并正常提交。开始切换会话后不能取消。重置期间回报先排队，完成或设备重连后客户端重新订阅。设备未提供接班设置时保留原重置流程。
重置时按设备当前开关补齐或移除浏览器、Computer Use、操作本机工具，并在设备提供定时任务时补齐定时任务工具。
已有 Claude 和 Pi 经理重新打开、重连或设备重启后恢复时也会更新这些工具；Codex 普通恢复不更新，重置创建的新会话使用当前开关。

Use the reset icon at the top right on desktop, or **Reset manager session** in the mobile manager page's **⋯** menu.
Both always ask for confirmation. On mobile, an amber marker on **⋯** highlights available updates;
the menu entry is disabled with a waiting explanation while a reset is in progress. An amber
dot means tools or instructions are behind the connected device’s current definitions. When the device supports handover settings, expand **Handover settings** in the desktop confirmation dialog, or choose handover settings in the mobile reset flow, to change harness, model or reasoning effort. Current settings are selected initially. Supported targets are Claude Code, Codex and official Antigravity ACP that declares persistent system instructions and session resume. Other runtimes remain listed with their unavailable reasons. Device, working directory and current permissions are fixed. Unsupported or unverifiable permissions block submission.
The preview shows current → incoming manager, model, effort, permission behavior, capability changes and workline default changes. Defaults keep their follow-manager meaning. Explicit values remain; resolve conflicts in the form. Existing worklines keep their settings.
On mobile, **Review handover** opens the final confirmation after selecting settings. The settings and confirmation dialogs keep their actions visible while the details scroll. Reasoning effort labels follow the selected language.

With unchanged settings, Claude Code and new (or once-replaced) Antigravity managers refresh in place: the same session and full history remain, waiting only for the current turn. Because an Antigravity in-place refresh updates tools and system instructions and causes a prompt prefix cache miss on the next turn, it always asks for user confirmation instead of running silently. Changing harness, account, model or effort, or resetting a legacy Antigravity or other harness session, waits for the manager’s turn, background tasks and temporary questions, then creates the new session directly without running a default summary turn on the old harness. The board and worklines remain; worklines keep running. The previous conversation becomes read-only history, accessible from the reset dialog.
A handover involving Antigravity keeps the manager ID, to-dos and queued reports, and moves scheduled tasks that target the old session. A running scheduled task must finish first. The archived session remains readable.
On the first handover turn, the device attaches a structured handover package containing the authoritative board index, excerpts of the previous manager’s last 6–8 turns (degrading gracefully to the board index and history pointers if the old history is temporarily unavailable, never blocking the switch), and the full history thread list. For earlier context, the incoming manager can page backward through read-only history with `litch_sessions.read` using `before_turn` (`next_cursor` or `oldest_turn_id`). Private config and memory from the previous harness are not transferred. A committed switch whose first handover turn failed shows **New session created; handover failed** with **Retry handover** (re-queues a fresh handover turn on the current session without creating a new thread) and **Dismiss** actions; completing any later turn on the new manager also clears the alert automatically.
While waiting, the confirmed source → target is shown and the reset icon cancels the operation. Sending a message or steering cancels the wait and submits the input normally. Cancellation ends when switching starts. Reports queue meanwhile; completion and reconnection refresh subscriptions. Devices without handover support keep the existing reset flow.
Reset adds or removes browser, Computer Use and local-machine tools according to current device settings,
and adds scheduling tools when the device provides scheduled tasks. Existing Claude and Pi managers also
refresh these tools when reopened, reconnected or resumed after a device restart. Normal Codex resumes
keep their tools; a replacement session created by reset uses the current settings.

### Where and how to create one

Switch the sidebar to Managers → **New manager**. The form has three steps:

1. **Basic information**: optional name, **Manager settings** (custom instructions), and first task.
2. **Environment**: device, project or working folder, manager harness, model and reasoning effort.
   A folder and a ready harness are required.
3. **Assignment and notifications**: workline harness/model/effort, whether code work gets its own
   worktree, who merges it, maximum running worklines and desktop decision notifications.

Previous returns to an earlier step without losing input. Create is on the final step; invalid
values keep the form on the relevant step. A blank name lets the manager name itself. A blank first
task asks it to plan and wait for the user to say to start. Manager settings can contain role,
preferences and project rules, or stay empty. Litch generates its operating rules from the current
dispatch and waiting settings; those generated rules are not a text field to edit.

On a phone, open Managers and tap **+** in the header. One page asks for the name, first task and
Manager settings, then the device (online devices that support managers), manager harness (pick an
Antigravity account when needed), project or folder, and model, reasoning effort and access. Workline
dispatch and notifications start with the defaults below; change them later in the manager’s settings.

手机上在经理目录点页头的“＋”新建。一页里填名称、首个任务和经理设定，再选设备（在线且支持经理的）、
经理使用的 harness（Antigravity 另选账号）、项目或目录，以及模型、强度和访问权限。任务分配与通知
先用下面的默认值，建好后在经理设置里改。经理目录只列已有经理，不再有“新建经理”行。

After a manager is created successfully, this desktop remembers the device and, for each device,
the folder/project, manager harness/model/effort, workline settings, notifications and custom rules.
The next creation form prefills them; name and first task stay blank. An explicitly chosen device
or project takes priority. An entry with no project specified restores the saved project as well as its folder; choosing No project in the form still clears that choice. Missing devices, harnesses, models or effort levels fall back to defaults;
a removed project becomes a custom folder using the saved path. Cancelled or failed creation and
edits to an existing manager do not replace these defaults. Like ordinary new-session choices,
this memory stays on the client and is not shared with the phone.

成功创建经理后，本机记住上次的设备，并按设备保存目录/工作区、经理 harness/模型/强度、派线设置、
通知及自定义规则。下次新建时预填，名称和首个任务留空；入口明确指定的设备或工作区优先。
已移除的设备、harness、模型或强度退回默认值；工作区被删除后保留原目录，改为自定义目录。
取消、创建失败或编辑已有经理不覆盖新建偏好。与普通新建对话一样，记忆只保存在当前客户端；
这份记忆不与手机共享。

Defaults: worklines inherit the manager's harness/model/effort, share its folder, and are reviewed and
merged by the manager; separate worktrees are off, maximum running worklines is **4**, desktop
notifications are on, and unanswered decisions wait indefinitely. Changing workline harness without
choosing a model or effort uses that harness's defaults. Workline concurrency includes the entire
subtree. A workline that is only waiting for a background task frees its slot.

“代码修改使用独立工作树”只设置默认做法，开、关均不限制经理按任务选择。
独立改动或需要单独分支时，经理可为该线指定工作树；需要共享目录时也可单独关闭。
工作线遵守简报中实际分配的目录或工作树，共享目录时仍需保留其他线的修改。

经理或任意层级工作线**提出建议卡**时，卡片上的“新工作树”初值取经理设置，模型显式传参也不会覆盖。用户可在开始前修改开关；非 Git 目录不能勾选后直接开始，应关闭开关共享目录，或先编辑目录。直接派线仍可由经理按任务指定工作树。

For **suggestion cards** from a manager or any descendant workline, “New worktree” initially follows the manager setting, overriding the model’s argument. You can change the switch before starting. Outside a Git repository, turn it off to share the folder or edit the folder first. Direct dispatch can still select a worktree per task.

工作线执行期间仅在出现重大变更、重大发现，或需要经理决策才能继续时发送中途消息；其余结果在每回合结束时集中回报。

### 看板编号

看板的事项和决策标题前显示淡色编号（`I-n`、`D-n`）。说明中引用当前看板已有的编号时，
点击会切到对应页签并定位；已完成或暂缓事项会自动展开分组，决策会切到相应状态。
不存在的编号保留为普通文字。

### 访问权限

创建经理时，访问权限默认采用当前设备上该项目目录记住的权限，可在“运行环境”中修改。权限记录按设备、实际目录和 harness 分开保存，桌面和手机共享；不会自动改变已有经理或工作线的权限。无法保存记录时提示原因，仍按所选档位创建经理。

子会话默认继承直接父会话开始派出时的访问权限，也可显式选择更低档位。设备按“只读 < 项目内 < 完全访问”校验；目标 harness 不支持该档位或请求越权时拒绝创建，用户点击任务卡也不能绕过。可以更换 harness 或先由用户调整父会话权限，再开始任务。各 harness 的同名档位仍采用各自的工具和沙箱语义。

### Editing settings

Open a manager → title-bar **Settings**. The same three sections are tabs. You can change its name,
custom Manager settings, workline dispatch and notifications. Device, folder and the manager's own
harness/model/effort are read-only after creation; there is no first-task field. Saving dispatch or
notifications preserves custom instructions and does not change existing worklines. Invalid
concurrency selects the dispatch tab; a failed save keeps the form. Cancel discards edits. Ending and
ended managers are read-only. On harnesses that apply updated instructions in the current conversation,
these changes leave a “Manager settings updated” event. Creation, board answers and ending have their own event labels as well.

On a phone, tap the gear on the manager page. The settings page has the same editable fields in
sections: Basic information, Environment (read-only, including the manager’s GitHub identity and
repository count; change those on desktop or with `litch config`), Context maintenance, Dispatch and
Notifications. Save stays unavailable until something changes. On new Antigravity sessions, changing custom Manager settings asks for confirmation before saving because refreshing system instructions invalidates the next turn’s prompt prefix cache; changing only the name, idle compaction, notifications or dispatch defaults saves directly without a prompt. On legacy Antigravity sessions, changing Manager settings shows below the field that a new session is needed.

手机上点经理页的齿轮进入设置。可改的项和桌面相同，按分区排列：基本信息、运行环境（只读，含这位经理的
GitHub 身份和所接仓库数，修改在桌面或 `litch config`）、上下文维护、任务分配、通知。没有改动时“保存”不可点。
新建 Antigravity 经理修改经理设定时，保存前会弹窗确认将刷新系统指令并导致下一轮前缀缓存失效；仅修改名称、空闲压缩、通知或派线默认参数时直接保存、不弹窗。存量旧 Antigravity 经理改了经理设定，字段下方仍写明需换会话。

经理目录和桌面经理列表里的最近动态，设备记的固定原因（如更新了当前情况、新增待办）按界面语言显示；
经理或你写的原因照原文。The latest activity in manager lists shows device-generated reasons such as
“Situation updated” in the app language; reasons written by the manager or you appear as written.

### 空闲自动压缩 / Automatic idle compaction

桌面经理设置的“运行环境”页签下方有“上下文维护”一节，和其他设置一起由页面的“保存”提交；
手机在经理设置的“上下文维护”一节，和其他设置一起保存。所有活动经理默认开启空闲压缩；关闭后两个数值保留但不可改。
默认空闲满 50 分钟且占用超过 70% 时运行。空闲时长可设 5–55 分钟，占用阈值可设 1–99%。
空闲时长应短于提示缓存有效期；例如缓存有效期为一小时，可用默认值，让压缩尽量在缓存失效前发起。

普通回合的开始和结束都会重置计时，回合来源不限。引擎忙、被另一个进程占用、状态或用量未知、
有输入或经理事件（如外部提醒）待投递时不压缩。能立即投递的子会话回报先送；要等工作线结束
或等用户操作的回报继续排队，不挡压缩。自动压缩走 harness 原生的压缩；压缩期间到达的回报和
外部提醒仍排队，压完后重新检查是否能送。同一轮空闲最多尝试一次。看板概览显示最近一次成功
的时间和压缩前后占用。Claude Code 报的压缩后占用是估计（只算摘要，不含工具与系统提示），
显示为“约 X%（压缩后估计）”，下一次请求的实际占用通常更高。

经理本身只在 Claude Code、Pi 和 Antigravity 订阅会话上压缩。Codex 等其他 harness 的经理在设置里提示“本经理所用的
harness 不支持自身压缩，仅对子会话生效”。

同一设置也作用于这个经理派出的各层 Claude Code、Pi 和 Antigravity 订阅子会话（工作线、工作线再派出的子会话），
不论经理本身用哪种 harness，没有单独的开关；关闭经理的开关，子会话也一起停。子会话按同样的
计时、阈值和回报投递规则判断；正在跑回合、有后台任务、有待处理的审批或没答的提问时不压缩。
同一设备上最多同时压两条子会话。Codex、DSH、OpenCode 等其他 harness 的子会话不自动压缩。
Pi 自己判断有没有可压的内容，会话太小或刚压过时这次不压，同一段空闲不再重试。
Antigravity 只在会话报告了 `/compact` 且普通回合报告了新的上下文用量时自动压缩。后台命令还在跑或结果待送时跳过；压缩期间发来的消息等压缩回合结束再送。压完没有报告新用量时，不显示压缩后占用。
工作线页签的卡片上显示该子会话最近一次成功的压缩，会话里也有这次压缩的记录。
自动压缩属于维护；设备重启时它也不会改写工作线最近一次交付或因此叫醒经理。

On desktop, open a manager’s Settings → Environment; the Context maintenance section is saved with
the page’s Save button. On a phone, it is the Context maintenance section of the manager’s settings, saved with the rest. Idle compaction is
enabled by default for all active managers. Turning it off keeps both values visible but read-only.
The default is 50 idle minutes and usage above 70%. Set 5–55 minutes and a 1–99% threshold. Set the
delay below your prompt cache lifetime; with a one-hour cache, the default aims to compact before
the cache expires.

Each ordinary turn resets the clock when it starts and when it ends, regardless of its source.
Automatic compaction never replaces a workline’s last report or wakes its manager, including after a device restart.
Compaction waits if the engine is busy or owned elsewhere, an input or manager event such as an
external notice is queued, or status or context usage is unavailable. Reports that can be delivered
immediately go first. Reports waiting for a work line or for the user stay queued while the harness
compacts. Litch checks reports and external notices again after compaction. Each idle period gets
at most one attempt. The board overview shows the most recent successful compaction and context
usage before and after it. Claude Code reports post-compaction usage as an estimate (summary only,
without tools and the system prompt), shown as “about X% (post-compaction estimate)”; the next
request usually uses more.

A manager compacts itself only on Claude Code, Pi and Antigravity subscription sessions. For managers on Codex and other harnesses, the
settings note that the setting applies only to sub-sessions.

The same setting applies to Claude Code, Pi and Antigravity subscription sessions the manager starts, at any depth: work
lines and the sessions they start, whatever harness the manager itself uses. There is no separate
switch; turning the manager’s setting off stops them too. Sub-sessions use the same clock and
thresholds and report delivery rules. They are skipped while a turn or background task is running
or an approval or question is unanswered. A device
compacts at most two sub-sessions at a time. Sub-sessions on Codex, DSH, OpenCode and other harnesses
are not compacted automatically. Pi decides whether there is anything to compact; if the session is
too small or was just compacted, it is skipped for the rest of that idle period. Each work line card
shows its most recent successful compaction, which also appears in the session.

Antigravity compacts only when that session advertises `/compact` and the last ordinary turn reports fresh context usage. Litch skips a session while a background command is running or its result is waiting for delivery. Messages sent during compaction wait for the compaction turn to finish. If Antigravity supplies no new usage after compaction, Litch leaves the after value blank.

### 无人值守时不等人 / No waiting while unattended

经理分配了 GitHub 仓库，且对应来源的采集和“自动提醒经理”都开着时，Litch 把这位经理和它的整棵子树（工作线、工作线再派的子会话）当作无人值守。单独分配仓库不会开启无人值守。经理启用了飞书应用并接入至少一个群，也算无人值守；经理结束后不再适用。

飞书消息和 GitHub 真人发来的评论、评审等提醒会在经理空闲时开启新回合。仅有后台命令在等待时可以照常接收。前台回合、待答请求、用户停止、重置或待接续的后台结果会让提醒继续排队。工作线回报和 GitHub CI 状态等自动提醒仍按原有规则唤醒经理。

无人值守时，凡是要人当场回答的都不再挂起等人，而是立即返回：

- Agent 自己的提问（Claude 的 AskUserQuestion、Codex 的 request_user_input、其他 harness 的提问和计划确认）每道题都收到无人值守的说明作为答复；计划确认按“未确认”处理。
- 命令、文件改动和权限申请的审批按拒绝处理。Claude Code、Pi、OpenCode 会把说明一起交给模型；Codex、dsh 和 ACP 类 harness 的协议带不了说明，只收到普通的拒绝。MCP 表单征询按拒绝处理。
- Mac 上符合条件的命令、文件读写和复制会在发起会话里显示不阻塞的卡片；批准后转为后台任务。异步复制支持两向，限一个不超过 100 MiB 的文件，目标目录须存在。原会话会收到结果。
- 桌面浏览器和 Chrome 的站点等访问需要批准时，卡片只给本会话授权访问所示目标；批准后会话收到消息，可以重试。受信站点和已有本机操作授权照常通过。Computer Use 操作普通应用仍按原规则；操作 Litch 自身需要用户在场。已配对手机可签名批准；其他桌面可查看。
- 开关关闭、访问受保护位置和需要本人登录时，按提示由用户处理。配置确认和 `litch_sessions` 的 offer 仍返回 `[litch:unattended]`。

说明会告诉 Agent 当前没人可等：经理应在看板上提决策（`litch_manager` 的 `add`，`kind=decision`），工作线应提决策或写进给经理的回报，或换一种不需要提问和审批的做法。工作线的这类请求也不会再挂到经理的待答列表里。有人值守的会话行为不变。旧版桌面端收不到无人值守标记，客户端工具的审批卡仍会照常弹出。

When a manager has GitHub repositories assigned and the matching source has collection and **Notify manager automatically** turned on, Litch treats that manager and its whole subtree (worklines and the sessions they start) as unattended. Assigning repositories alone does not enable unattended mode. An enabled Feishu app with at least one connected group also qualifies. Unattended mode stops when the manager ends.

Feishu messages and GitHub comments or reviews from people start a new turn when the manager is idle, even if a background command is still running. They stay queued during an active turn, a pending request, a user stop, a reset, or a background result waiting to resume the manager. Workline reports and GitHub CI updates still follow their existing wake rules.

While unattended, nothing waits for a person:

- Agent questions (Claude AskUserQuestion, Codex request_user_input, other harnesses' questions and plan confirmation) receive the unattended notice as the answer to every question; plan confirmation counts as not confirmed.
- Command, file-change and permission approvals are declined. Claude Code, Pi and OpenCode pass the notice to the model; the Codex, dsh and ACP-based protocols cannot carry it, so they get a plain decline. MCP form elicitations are declined.
- Approved Mac commands and file operations run in the background. Deferred copy works in both directions for a single file up to 100 MiB, with an existing destination folder. Litch delivers the result to the conversation.
- The desktop browser and Chrome can request access to a specific target. Approving grants access to this conversation and lets it retry. Computer Use keeps its existing rules for regular apps; accessing Litch itself requires the user to be present. A paired phone can sign approvals; other desktops can view them.
- Disabled features, blocked locations and manual sign-in require the user's intervention. Configuration confirmations and `litch_sessions` offers still fail with `[litch:unattended]`.

The notice tells the agent that nobody can answer: managers should add a board decision (`litch_manager` `add`, `kind=decision`); worklines should raise a decision or put it in their report to the manager, or use an approach that needs no question or approval. These requests from worklines no longer appear in the manager's pending list. Attended sessions behave as before. Older desktop versions do not receive the unattended marker and still show client-tool approval cards.

### Commands

Run `scripts/litch status` first; use real device and manager ids returned by these reads:

```sh
scripts/litch managers list local
scripts/litch managers get local <manager-id>
scripts/litch managers set local <manager-id> --rules 'Review changes and report unverified work.'
scripts/litch managers set local <manager-id> --notify on --max-running 4 --worktree on --merge manager
scripts/litch managers set local <manager-id> --idle-compact on --idle-compact-minutes 50 --idle-compact-percent 70
scripts/litch managers create local --cwd /path/to/project --harness pi --first-task 'Prepare a plan.'
scripts/litch open managers
```

`get` and `set` also accept a unique manager name. Use `scripts/litch managers --help` for all flags.
`--line-harness`, `--line-model` and `--line-effort` set workline defaults; an empty string resets an
override. Changing one field preserves others. Verify with `managers get` after saving. These are
configuration commands; answering a decision and ending a manager remain explicit board actions.

#### Move a manager board to another device

Run each command on the device that owns its manager. Use the local administrator account and real
manager IDs. No desktop connection is required:

```sh
litch config managers board-export <source-manager-id> --file ./board.json
litch config managers board-import <target-manager-id> --file ./board.json --dry-run --json
litch config managers board-import <target-manager-id> --file ./board.json --json
```

Copy the private archive to the destination through a channel you trust. The archive can contain
private board text. It contains decisions, items, issues, requests, reports, suggestions, discussion,
history, relations and the current situation. It does not copy credentials, worklines, session
contents or current runs. Links to paths and sessions are shown as text with their source device,
and imported suggestions are kept as records rather than live task cards. If an older source device
does not offer the export RPC, use a newer CLI there and append
`--from-state <device-state-directory>` to the export command to read its board files without starting
or modifying the source service.

Preview reports counts and number conflicts without writing. Check GitHub comments and other
external references for any conflicting target IDs. By default the target keeps its existing
numbers; add `--renumber-unreferenced <id>` once per collision only after verifying that the target
number has no external references. Known external bindings always protect a target ID. Wait for the
target manager and its input queue to be idle before applying. A successful import reports its
database backup, counts and migration report ID. The report records both number maps and any
previous target situation; the device retains the four newest import backups. Applying the same
archive again returns the original receipt without inserting duplicate records.

Creating a manager authorizes it to dispatch work autonomously, including during event-driven turns.
The command therefore always shows a desktop confirmation card before creating anything. It names
the manager, summarizes custom instructions, and shows the device, folder, manager/workline harness,
concurrency limit, worktree/merge choices and whether a first task was supplied. Declining creates
nothing. Even with a blank first task, creation still requires confirmation.

Reads and ordinary edits (name, custom instructions, notifications or lower concurrency) execute
directly. Increasing concurrency, changing the effective workline harness, moving merge responsibility
from the user to the manager, or disabling separate worktrees requires the same confirmation.
Harness permissions cannot be reliably ranked, so any effective workline-harness change asks.
Declining leaves settings unchanged. If settings changed while the card was open, the command fails
instead of overwriting them; read again and retry the intended change.

### Board and decisions

The manager page has the conversation beside **Overview**, **Manager items** and **Console**.
Console contains four kinds of issue: **Decisions**, **Suggestions**, **For you** and **Reports**.
Suggestions shows the reviewed pending count and lets you start, edit or dismiss cards from the
manager and its entire workline subtree. Unreviewed cards remain in their collapsed group.
On desktop, click **Hide board** (›) at the right end of the board tabs to give chat the full area.
Click **Show board** in the manager header to return to the same tab, filters and reading position.
In narrow layouts, the arrow switches to **Chat**. Select **Board** to return without changing
your wide layout. Clicking a board reference in chat opens the corresponding entry.
Drag the divider to resize the board, or focus it and use the arrow keys (Home/End reach its limits).
Board width and visibility are saved on this computer. The board stays between 360 and 900 pixels
while reserving at least 460 pixels for chat; smaller spaces compress the board without changing
the saved preference. Both chat width settings continue to apply inside the available space.
Opening Files covers the board; the info rail is hidden.
Overview starts with one row for the four console kinds (Decisions, For you, Reports, Suggestions),
each showing its open count; open counts are highlighted, and an all-zero row stays muted. Clicking
one switches to that console tab, exactly like choosing the kind inside Console. Below is the
manager's **Current status** card: Markdown written and maintained by the manager, with section
headings, lists and clickable board references, the update time and a small refresh icon. Overview
does not show manager items (they have their own tab) or the activity timeline; on paged boards the
work line list follows the status card. The **Manager settings** card closes the desktop Overview: the full rules with
line breaks and Markdown, long ones folded behind Show all, and an **Edit** button that opens the same
settings form as the header's Settings (only for an active manager on an online device). Work lines are managed from the left conversation tree;
the duplicate board tab is hidden. Opening a work line shows its conversation; **Back to manager** returns. Clicking an item's decision id opens that decision,
including the appropriate answered or closed group.

Items are the manager’s own progress records, owned by the manager or a work line. New add/update
operations reject an explicit user owner; existing user-owned items remain unchanged. For work that
needs the user to initiate it, the manager creates a suggestion with `litch_sessions.start` and
`initiation: "propose"`, including the complete brief. Clicking Start creates a line under that manager.
Already-authorized work still starts directly; questions requiring an answer remain decisions.
Only the user can perform some tasks, such as device checks, settings changes or login. These belong
in **For you** (`R-n`), not items or suggestion cards. Each has a Markdown description and a delivery
button defined by the manager (default **Mark as done**). Click the button, write a reply, or add a note with
delivery; all are local drafts until **Submit to manager**. Responses can be submitted in the same
batch as decision answers and questions. Text alone means Replied, not Delivered. Use **Edit reply**
after submission to correct it. A cancelled request cannot be submitted. The overview lists open
requests and replies that have not been delivered. R-n references navigate like I-n/D-n.
The manager creates requests with add (kind=request, revision=0, why), reads them with get, and uses
update or close with the current revision and a reason. It can maintain content or cancel requests,
but cannot submit a delivery on the user’s behalf; previous responses remain in history.

Items separate their title, status and owner from the explanation and supporting metadata.
Unverified points have a distinct label and accent stripe; waiting decisions, evidence and related
links appear below the explanation. Item explanations and unverified points, decision backgrounds
and option descriptions support Markdown: lists, emphasis, inline code and links. Existing I-n/D-n
references in prose and inline code still navigate to the matching board object. Explicit Markdown
links keep their stated targets; HTML is displayed as text and images are not loaded automatically.

Choose an option or write an answer. Answers are local drafts until **Submit to manager**; they do
not sync before submission. Submitting saves them to the device and asks the manager to handle them.
Successful drafts clear; failed ones remain. If a decision changed, review its new version before
confirming. **Clear drafts** clears local unsent answers, questions and For you responses. Closed decisions can be reopened.
Collapsed cards mark drafts in the header (**Draft**, **Review draft** after the decision changed, or
**Draft no longer applies** after it ended elsewhere) with a one-line summary of what was written.
While submittable drafts exist, the submit bar stays pinned to the bottom of the list; select the
draft count to jump between drafted cards. Drafts on issues that were never opened still count and submit.
On the Decisions tab the bar also has **Next**: it opens the first open decision after the expanded
one in the current list order (from the top when none is expanded), skipping decisions that already
have a draft but not ones whose draft needs review, collapses the previous card and scrolls the new
card's header to the top of the list. It is disabled, with a tooltip, when no open decision follows.
With reduced motion it jumps without animation. The phone works the same way.
Submitting answers keeps the current decision filter. In **Open**, answered cards leave the list;
focus continues to the next open decision in the displayed order, or the list header if none follows.
Answered decisions offer **Edit answer**. Closed decisions offer **Reopen** and, when a previous
answer exists, **Edit answer**. Submit the revised answer to notify the manager; the previous answer and closure remain in the change history. A revised closed decision
moves to Answered. Decisions under an ending or ended manager remain read-only.
You may also answer explicitly in the manager conversation. Recorded links and evidence do not
automatically become stale or verified; there is no automatic deadline/default-answer execution.

Issue cards keep their original content and actions. Discussion drawers focus on the chronological discussion, with a separate description entry as described above.
The former Answer/Ask tabs are replaced by this single post. **Ask manager** is the default: save a
local question draft, combine it with answers, request deliveries and questions on other issues,
and use **Submit to manager**. Failed drafts remain. The manager uses `post_get` and `post_reply`
with the current revision to append a reply, edit the original post, or both. **Edited** opens prior
versions and the edit reason. A question does not grant permission to act or answer a decision.

Reports contain longer progress summaries, limitations or release notes. The manager publishes them
with `litch_manager.report` and edits them with `post_reply`. **Mark as read** clears the unread state;
opening the report does not. Editing its original content makes it unread again. Pending decisions,
open For you requests and reviewed pending suggestions count towards **N to handle**. Unread reports
are excluded from this total and its tooltip; only the Reports category shows their unread badge.
Desktop and phone use the same rule.

**Temporary chat** is an alternative on Claude Code, Codex, Pi and OpenCode. Each issue has its own
device-stored thread shared between clients. It may read files and the board, and update only that
issue's original content. For a decision it may also withdraw or expire it. Apart from Git commands
described below, it cannot modify files. It cannot change other objects, start lines or send messages.
Changes are recorded as coming from the temporary
conversation and reach the manager on its next turn. Questions use the manager's latest finished
turn; newer progress or an edited post rebuilds the context with earlier Q&A quoted. OpenCode uses
a light conversation with board context and the manager's thread ID for retrieving recent history.
`litch_sessions.list/read` can query that manager and its currently owned worklines, including valid
descendants across harnesses. Other managers, detached lines and unrelated sessions are denied even
when they share a folder or their IDs appear in references. List filters only narrow this scope;
`scope: mine` excludes the manager itself. Reads are bounded recent snapshots, not full tool logs.
Retired helpers cannot regain tool access after refresh or restart. Apart from Git commands below,
helpers must not use network tools or run tests. ACP and DSH offer only Ask manager.

Temporary helpers also have `litch_repository.run`: provide an absolute `directory` and an `argv`
array including the Git subcommand, for example `["log", "-5"]` or `["add", "--", "file.txt"]`.
The starting repository must belong to the manager or a currently owned workline; for an outer
non-Git folder, specify its repository subdirectory. Git runs from the device PATH through execFile,
without a shell. All Git subcommands and options are accepted, including writes and network access;
device environment, repository configuration, hooks and helpers apply normally. The directory check
controls the starting repository, not subsequent paths selected by Git arguments or helpers.
New Codex managers register these tools before forking; older parents retain their existing shell
and may lack newly added tools. Availability is determined by the current tool list. The existing
`log/show/diff/blame/status` methods remain shortcuts. Results include the exit code and combined
stdout/stderr, with a timestamp. Commands can change the repository.
Output is capped at 512 KiB, returned in 12,000-character pages. Supply only `cursor` for the next
page of the same snapshot; cursors are session-bound and expire after two minutes (eight retained
snapshots maximum); paging does not execute the command again. Large output is truncated and binary
output is marked. Commands allow two concurrent jobs, support cancellation and time out after
15 seconds. Select a repository with a working tree, not a bare repository.

This is a scoped session-tool boundary, not complete filesystem isolation. Claude Code and Pi also
block known raw session-storage paths and direct symbolic links to them; Pi temporary helpers do
not load user extensions. Unknown copies, hard links, recursive search links and path replacement
are not fully isolated. Codex retains its existing read-only, no-network shell, which can still read
raw session files or run commands that do not write; OpenCode's native file tools have no equivalent
per-path guard. Never use raw storage to bypass the session scope.

The **Links** area groups Sources, Derived and Related targets. It sits on the right of wide cards,
and collapses above the post in narrow layouts. Issue links open the corresponding post; manager
item links locate the item; worklines open their conversation. Files use the file viewer, while
branches and commits open a read-only repository preview. Manager items and worklines provide
reverse links to related issues. Existing blocking links, evidence and repository links are included.
The manager supplies source/related when creating objects, or uses `relate` later. References such
as #D-30, #I-12 and #P-3 become links; desktop hover and phone long press show title and status.

The phone supports all four issue kinds, questions, edit history and links. Each card can submit on
its own, and a submit bar pinned below the console submits all drafts together, as on desktop; clearing
asks for confirmation first. Phone drafts stay on the phone. User-created
issues, derived-event cards in the timeline and embedded quick decisions are not part of this version.

Submitting an answer includes the saved Q&A; long temporary conversations include a summary followed
by the full text. Wait for a running temporary reply before submitting. **Forward to manager** sends
the Q&A without answering the decision. Questions remain available on answered and closed decisions
while the manager is active. Restarting the device retains submitted questions and replies; temporary
helpers are recreated, while pending manager questions remain pending. Unsubmitted drafts stay local.

**End manager** asks for confirmation, makes chat and board read-only during final tasks, then moves
the manager into Ended when its final turn stops. Unfinished items remain recorded. The manager may
archive its own completed, landed or abandoned worklines without asking again; running or pinned
sessions remain. This does not authorize archiving unrelated sessions. There is no takeover action.

### Common questions

- **Where are the rules?** Put custom instructions in Settings → Basic information → Manager settings. Automatic
  operating rules come from Assignment and notifications. There is no separate editable Scope field.
- **Why no notification?** See the manager-notification rules in `appearance-and-preferences.md`.
- **Does opening a manager switch the sidebar?** No. Chat and Managers only choose the navigation tree.
  The last opened session determines the content; managers always include their full board. Switching trees also preserves an opening request that is still waiting for session identity. See
  `sessions-and-projects.md` for revealing its row.
  从侧栏“未读”“最近”等任何会话入口打开经理都进入经理工作台；工作线仍保留普通对话页面。
- **Cannot edit or create?** Connect the device and use a version supporting managers. The runtime
  must be ready, the working directory must exist, and concurrency must be a positive integer.

## Suggested tasks

A suggestion is a proposed task, not work already started and not a manager board item. Its card
offers **Start**, **Edit first**, **Do it here**, and **Dismiss** (on the phone and on the manager board the card shows Start and
Do it here, the other two are under ⋯). The brief shows the background and task; expand it before starting. Missing choices inherit from the parent at the time you start it
(a different harness uses its own model/effort defaults). Worktree behavior and session authorization
are in `sessions-and-projects.md`.

### Where and how to use them

Before starting, use **Additional instructions (optional)** on the card or edit form to append
instructions to the new session’s task. The original card’s brief stays unchanged. Leave it blank
to start the original task. Enter starts from this field; Shift+Enter inserts a line break on desktop
and phone web previews. The phone’s software keyboard provides a Send action.

Starting closes the edit form immediately. The card shows **Starting…** while the device prepares
the session, including remote worktrees. You can keep using the app. A successful start shows the
child session link; a failed start stays on the card with **Retry start**, which resends the same
edited task and additional instructions, even after leaving and returning to the page.

The desktop sidebar's **Suggestions** entry shows pending suggestions across devices with
a count, alongside Tasks, Appearance and Settings in the bottom row. Cards automatically form a
multi-column grid when space allows and return to one column in narrow windows. They show the
title, brief, source conversation, project/device and creation time, with the
same actions as the original card. Suggestions belonging to a manager, including its entire
workline subtree, are grouped into one summary card per manager with its name, pending count and
the latest suggestion's title and excerpt. Select it to open that manager's **Console → Suggestions**. Cards created by the manager are already reviewed. Cards from its workline subtree start in a
collapsed **Not reviewed by manager** group, with a matching label on every card. Expanding the group
still allows Start, edit-and-start or dismiss without manager approval. The manager is notified of
new line cards and uses `litch_manager.endorse` for useful work, or `dismiss` with a reason. Both
operations are limited to its own subtree and recorded on the device. A reviewed card moves into
the default list. Global manager summaries show the reviewed count and latest reviewed excerpt,
with a separate muted unreviewed count; sidebar counts exclude unreviewed cards. Ordinary suggestions
remain individual cards and are unaffected.
Instant “New session / Do it here” offers are not included. The side panel also lists suggestions
for the current session; the phone also exposes manager issues through Console.

Handled, withdrawn and expired suggestions leave the pending list; history stays in the source conversation.
Manager issues with discussions also remain under **Handled suggestions** in Console.
Offline devices keep the last snapshot, but actions need a connection. An archived source is marked
and opens as a read-only preview. Click the source conversation's name and arrow to open it;
The back arrow at the start of the read-only bar, or Escape, returns from an archived preview to the originating global list or
manager board tab.
**Do it here** first restores it and its worktree; a failed restore
leaves the suggestion pending. Deleting the source withdraws its pending cards.

### Configuration and common questions

`scripts/litch open suggestions` opens the global list. Retention is per device, in Settings → the
device → Session orchestration → Suggestion retention. Its values, commands and expiration behavior
are in `device-settings.md`. Task cards can be switched per harness with
`scripts/litch tools set <device> --harness <id> --task-cards on|off`.

No suggestions visible: check the manager's Suggestions tab, source device's connection and task-card switch,
and whether the cards were handled or expired. Increasing retention does not restore expired cards.

### 看板答复与待办提示

经理自己的最近一份待办显示在桌面对话上方，沿用普通会话信息栏的待办卡片：可折叠、实时更新，全部完成且回合结束后默认收起。手机经理的“对话”页沿用普通会话输入框上方的“待办 N/N”按钮，点开查看清单；已完成的清单也可展开查看。

Claude Code 的系统附件和元数据提醒不作为对话正文展示。助手原样复述的已知 TodoWrite / Task 提醒前缀也会隐藏，后续回答保留；重新打开历史时同样处理，不修改原始会话记录。引用和解释提醒的正常回答保留。

桌面侧栏和手机经理目录里，经理行前面的记号只表示经理会话自己：回合在跑是“运行中”的记号，回合结束但它的后台命令还在跑是后台任务的呼吸记号（写“N 个后台任务正在运行”），与普通会话行相同；只有工作线在跑时不画记号，文字写“N 条工作线运行中”，各条工作线的记号在其子行上（手机不嵌套工作线）。文字依次为运行中、N 条工作线运行中、N 个后台任务正在运行、空闲。经理页和工作线页的输入框上方都有“N 个后台任务正在运行”（手机上是只写记号和个数的小胶囊），点开可看命令、用时并停止。
桌面侧栏经理一节和普通对话的父子树同一种画法：经理行与普通对话的顶层行左边对齐，行尾是 harness 标签和待处理或状态文字（设备看左边竖线的颜色，名字在标签的悬停提示里）；工作线默认收起，经理行下面一行“› N 个子会话”（与“最近 / 未读”里经理行的写法相同），点它或行首左边的小箭头展开，工作线比经理行缩进一级；展开与否记在这台电脑上，切换对话和经理不变。选中的是某条工作线时，所在经理自动展开。经理行的记号列有一个细框（人文外观是圆圈），与“未读 / 最近”里的经理主项相同。
“进行中”“已结束”两组的标题和对话一侧的“未读 / 最近”同一种画法：左边折叠记号，都能收起；“已结束”默认收起，定位到某位经理时自动展开所在的组。

The dot on a manager's row, in the desktop sidebar and in the phone's manager list, describes the
manager session itself, as on ordinary rows: a running turn, or the breathing background mark with "N background tasks running" when its turn has ended but a
background command continues. When only worklines are running, the row shows no dot and says "N work
lines running"; on desktop each workline shows its own mark underneath. The text reads Running, then
N work lines running, then N background tasks running, then Idle. When there is something to handle,
the desktop row shows "N to handle" instead; hovering it adds the status text ("4 to handle · 1 work
line running") and the breakdown by kind. In the Human skin the background mark is a double ring,
the running mark a single ring.

桌面端点击看板页签行最右侧的“收起看板”（›），对话会占满主区。点击经理标题栏的“展开看板”，可回到原来的页签、筛选条件和阅读位置。空间较窄时，箭头切回“对话”，点“看板”即可返回，不改变宽屏下的开合状态。点击对话中的看板编号会打开对应条目。

侧栏、窄窗口的“看板”和收起后的“展开看板”数字，合计待定决策、待做的“请你做”和经理已审核待开始建议；报告未读不计入。
已回复、已交付或已取消的请求不重复计入；已回复但尚未交付的请求仍计入“请你做”的未完成数。
“请你做”的默认交付按钮是“标记完成 / Mark as done”，经理可以指定其他文案。
提交后的回复按 Markdown 展示，并标明回复时间。

修改已提交的答案或请求回复时，可以点“取消修改”放弃当前修改，其他草稿不受影响；
取消答案修改也保留同一决策的追问草稿。追问入口旁的草稿标记表示有尚未提交的追问。
写了草稿还没提交，议题却在别处结束了（决策被经理记下答复、关闭、忽略或撤回，请你做在别处交付、回复或被取消，建议已处理），草稿不删，但不再计入底部“N 项草稿，尚未提交”和侧栏的草稿数，也不会随“提交给经理”发出。卡片上先是答复、关闭或忽略的记录，再写明草稿还在，可“查看草稿”或“丢弃”；丢弃要再点一次“确认丢弃”，丢了不能恢复。决策重新打开（含撤销忽略）且问题本身没改时，草稿自动恢复、可直接提交；问题改过的仍要先确认。手机相同。
原帖操作留在议题卡中，追问时间线通过卡片标题行的讨论入口打开，追问方式可切换，记录标明发言人。
追问输入框随内容自动增高，达到上限后在框内滚动；发送或清空后收回，不需手动拖拽。桌面上限与主输入框一致，手机沿用手机主输入框的增高方式。
Follow-up inputs grow with their content up to a limit, then scroll internally. Sending or clearing the text shrinks them again; no manual resizing is needed. Desktop uses the main composer’s height limit, and mobile uses its main composer’s growth behavior.
动态时间沿用消息时间格式，非当天显示星期或日期，悬停查看完整日期与时刻。

看板挤压对话时，输入框底栏保持单行，模型、权限等选项文字按可用宽度省略，完整当前值可通过悬停或读屏查看。
矮窗口中长草稿在输入框内滚动，为请求卡片按钮和终端保留空间。
全局建议汇总卡的已审核数量与未审核数量并列在标题行；未审核卡的标签只占文字所需宽度。

侧栏、收起入口及窄窗口中的合计统一标为“N 待处理 / N to handle”，悬停可查看三类待处理议题的数量明细，数量为零的部分省略。收起入口的按钮与数量标签提供相同明细。侧栏同时保留待处理数与草稿数；看板内“待定”仍只表示决策。
已答复决策先展示答案，再提供“修改答案”；答复与核对时间沿用消息时间格式。
提交一条或多条答复后保留当前决策分栏。在“待定”栏，答复成功的卡片立即移出，无需等待看板重新加载；焦点接续当前显示顺序中的下一条待定决策，没有下一条时回到列表头，不自动切到“已答复”。提交失败时保留待定状态和草稿，并显示失败原因。手机同样在提交成功后立即显示已答状态。
临时追问的回复标为“助手（临时对话）”；请求卡的回复行仅显示“你的回复”和时间，状态保留在卡片头部。

### 控制台与议题（0.28）

桌面看板页签依次为“控制台 · 概览 · 经理事项”，首次打开默认进入控制台；经理设定不再常驻在看板顶上，完整显示在概览末尾的“经理设定”卡里（保留换行和 Markdown，长的点“展开全文”），卡上的“编辑”与顶栏“设置”打开同一份表单；切换会话后返回仍保留原页签，指定议题的入口仍定位到对应类别。

经理看板的“事项”改名为“经理事项 / Manager items”，仍只记录经理与工作线进展。
需要用户关注的内容统一进入“控制台 / Console”，每一条称为“议题 / issue”，分为决策、建议、请你做和报告。
建议仍可开始、编辑后开始或忽略；工作线建议仍先归入默认收起的未审核组。请你做仍支持交付与文字回复。
报告承载较长的阶段说明、范围限制或版本小结，阅读后可点“标记已阅”。未阅报告不计入待处理，只在报告分类显示未读徽标；原帖编辑后重新未阅。

每类议题都可追问。原帖和操作区始终在上方，问答记录在下方按时间排列；不再切换“回答/追问”两套视图。
默认交给经理主对话，也可选受限的临时对话（支持该能力的 harness）；临时助手可更新当前原帖，但不能改其他议题或开工作线。除下述 Git 命令外，不能修改文件。

临时助手可通过 `litch_sessions.list/read` 读取当前经理主会话及归属仍有效的工作线，含跨引擎后代。其他经理、脱离归属的工作线和无关会话均拒绝，同目录、已知编号或引用不会授权；筛选参数只能缩小范围，`scope: mine` 不含经理自身。结果是有限的最近回合快照，不含完整工具过程。OpenCode 轻会话收到经理会话编号后可补读背景。已退役的助手不能在刷新或重启后重新取得权限。除下述 Git 命令外，不得使用联网工具；不得运行测试。ACP、DSH 本轮不支持。

临时助手另有 `litch_repository.run`：传仓库绝对路径 `directory` 和含子命令的 `argv` 数组，例如 `["log", "-5"]` 或 `["add", "--", "file.txt"]`。起始仓库必须在经理或有效工作线目录内；外层不是 Git 目录时指定其仓库子目录。设备通过 execFile 直接执行 PATH 上的 Git，不经 shell，接受全部 Git 子命令和参数，包括写入和联网；设备环境、仓库配置、钩子和辅助程序照常生效。目录检查限定起始仓库，不隔离 Git 参数或辅助程序随后选择的其他路径。新建 Codex 经理预登记工具，临时分叉继承；旧父会话保留现有 shell，可能没有新增工具，以当前工具表为准。原 `log/show/diff/blame/status` 保留为快捷入口。结果含退出码、合并的标准输出／错误输出及时间，命令可以改变仓库。

输出最多 512 KiB，每页 12000 字符；续页只传 `cursor`，不重新执行命令。游标绑定调用会话、两分钟过期，最多保留八份快照。过长输出截断，二进制输出标记；并发上限 2、支持取消、超时 15 秒。选择有工作目录的仓库，不支持裸库。

上述范围由会话工具强制执行，不代表文件系统完全隔离。Claude Code、Pi 另拦截已知原始会话存储路径及直接指向它们的符号链接；Pi 临时助手不加载用户扩展。未知副本、硬链接、递归搜索中的链接和检查后的路径替换仍未完整隔离。Codex 保留现有只读禁网 shell，仍可能读取原始记录或运行不写文件的命令；OpenCode 原生文件工具没有同等的逐路径闸。不得用直接翻原始存储绕过会话范围。
经理可只编辑原帖、只回复或两者同时做；“已编辑”可展开旧版本、编辑时间与原因。
控制台合计待定决策、待做请你做和经理已审核待开始建议；悬停也只显示这三类数量。手机采用相同口径。

手机首页有“经理”入口（第二行是待处理合计），进行中的经理按设备分组，已结束的经理汇总在默认收起的一组，标题显示数量；一组只有一台设备时省略设备名；首页「最近」里经理那一行带“经理”小标签，工作线缩进显示在经理下面，行尾小箭头可收起，开合记在手机上；点击经理或工作线均打开对话详情。经理列表的记号和文字与桌面侧栏相同（见“看板答复与待办提示”）；有待处理时行尾是等待色的计数胶囊，读屏念整行时带上“N 待处理”。

进入经理是一个工作台：标题是经理名，副标题是状态（运行中、N 条工作线运行中、空闲等），下面一排页签“对话 · 控制台 · 工作线 · 概览”，直接进入时默认打开对话；显式链接仍打开目标页签，从其他页面返回时保留已选页签。对话就是经理会话本身，和普通会话页一样能发消息、处理审批和工作线的审批；切到别的页签再回来，滚动位置和没发的草稿都在，只有对话页签显示着才把经理的回复标为已读。页签上的记号：对话在经理回合在跑或等人时有运行记号，有新回复时有未读点；控制台是等待色的待处理数（口径同桌面）；工作线是在跑的条数，有工作线等人或出错时换成等待记号。经理在对话里写到的看板编号（D-n、R-n、P-n、I-n）可以点：经理事项到概览并展开那一项，其他议题从底部拉起议题卡，就在里面作答、忽略或交付，交上去后议题卡自动关上、回到对话原处；卡上的 ↗ 或标题是“在控制台打开”，点讨论记号也会到控制台并打开那条讨论。右上角“⋯”里是经理会话的建议任务、后台任务、用量和压缩上下文。

On phones, the Managers list groups ended managers under a collapsed heading with a count. Device names appear only in groups that span multiple devices. Opening a manager takes you to Chat, the first tab. Links still open their target tab.

“工作线”页签列出经理开的每条线：记号和标题、最近动静的时间，第二行是状态和分支（领先几个提交、是否已合并），没有分支时写最近回报的第一句，行尾等待色的“没验 N”是回报里没验证的项数。等人、出错的排最前，然后是运行中、只剩后台任务、空闲；已合并的收在最下面“已结束 N”，默认收起。点一行进这条线的会话页；工作线会话页的副标题前半段是“↰ 经理名”，点了回到经理的工作线页签（从经理页进来时直接退回去，从链接或通知直达时新开经理页），“⋯”里也有“回到经理”和这条线的相关议题。

“概览”与桌面一致：上面一行是控制台四类（决策、请你做、报告、建议）的未完成数，点哪一类就到控制台的那一类；下面是经理维护的现状卡（Markdown，小标题、列表和看板编号可点，卡头有更新时间和刷新图标）；不显示受阻事项和最近动态。手机没有单独的经理事项页签，最下面“经理事项”一节默认收起，展开后每项一行，点开看理由和关联。控制台在窄屏上把排序收成一个图标，与类别同一行。手机作答决策时先点选一项（单选），再点“提交给经理”（没选也没写时按钮下方写明“先选一项或写补充说明”，决策没有选项时写“先写补充说明”）；选中项和补充文字都存为本机草稿，离开再回来还在，卡片状态标“草稿”。修改答案时上方照样显示原来的答复，原来选的那一项已选中。控制台可阅读和操作四类议题，并提交经理或临时追问。
手机沿用建议的开始/编辑/忽略，支持请求交付/文字回复、决策答复、报告已阅和讨论历史；创建经理、派活设置及完整经理事项看板仍在桌面。
用户主动新建议题尚未开放。手机也提供只读经理事项供关联定位；每张卡可单独提交，也可用控制台底部的提交条跨卡一起提交（同桌面）。

议题关联栏按来源、派生、相关分组（只有一组时不写组名），桌面和手机上都紧凑地排在正文后面，默认折叠。编号链接可跳到议题或经理事项，桌面悬停显示标题与状态；手机长按可查看。工作线打开会话，文件进入文件查看器，分支与提交打开只读仓库内容。经理事项和工作线也能回到相关议题。经理创建对象时可填写 source/related，之后可用 relate 补充。已有的阻塞关系、依据和链接也显示在关联栏。
桌面经理模式的追问存为本地草稿，可与答案和交付同批提交；临时对话立即发起。问答、旧版本与关联存储在设备上，跨客户端可读；已处理建议的讨论保留在“已处理建议”分组。


### 议题显示与操作

决策状态使用文字筛选（○ 待定、✓ 已答复、⊘ 已关闭），与控制台分类分开。追问从讨论图标打开，输入框位于桌面底部分屏或手机底部抽屉；已有临时问答的帖子默认继续临时会话，可切回经理。桌面追问按 Enter 发送、Shift+Enter 换行，输入法组词时不发送；决策的答复文字框仍按 Enter 换行。经理追问可单独发送，未发送的追问仍随答复批量提交。编号统一显示 #X-n；桌面鼠标悬停或键盘聚焦会显示标题、状态卡片，手机长按预览。

关联按卡片宽度切换：达到 520px 放在右侧，否则顶部折叠。每项显示类型和标题，工作线不显示内部编号。手机的经理事项在控制台之外；已答复和已关闭默认不显示输入区；有旧答案的可点“修改答案”，从未答复的关闭决策先“重新打开”。请你做的交付按钮为唯一主操作，只有输入文字才出现次要提交按钮；已交付或已回复后通过“修改回复”再编辑。

Decision status filters are lightweight text links beneath the issue categories. The discussion icon opens questions in the desktop bottom pane or phone drawer. Existing temporary discussions default to that conversation, with a control to ask the manager instead. On desktop, Enter sends a question and Shift+Enter adds a newline; IME composition does not submit. Decision answer text still uses Enter for newlines. Questions to the manager can be sent separately; unsent drafts can still be submitted with answers.
Hover or keyboard-focus an object reference for its title and status. Links show their type and title
on separate rows; wide cards put them on the right. On phone, Manager items is separate from Console.
Answered and closed decisions show their result. Edit answer is available
when an answer exists; closed decisions can be reopened. For you cards use the delivery action as their only primary button; a secondary submit action
appears only when a text reply exists. Submitted replies can be edited explicitly.


手机与桌面的关闭决策规则一致：从未答复的关闭决策只显示“重新打开”；有旧答案的保留“修改答案”和“重新打开”。已答复决策只提供修改答案。手机追问框的读屏名称与当前模式的占位相同，关联标题使用链接色和下划线提示可点。
Closed decisions without an answer offer Reopen on both desktop and phone. Those with a previous
answer retain Edit answer as well; answered decisions only offer editing. Phone question inputs
use the same accessible name and placeholder. Related targets use link color and underlining.

### 排序与已答复决策

控制台所有列表默认最新优先（按议题发起时间），可切换为“最早优先”或“待处理优先”（待定决策、待做请你做、待审核及待开始建议、未阅报告排在前面，同组内仍按最新）。桌面的排序在列表头右端：决策在“待定 / 已答复 / 已关闭”那一行，因为已按状态分开，只有最新、最早两项；其他三类在列表上方一行。手机在类别那一行的末尾，点开是单选列表。选择保存在本机，所有经理、所有类别共用；桌面和手机各记各的。

已答复的决策中，问题和答案分开：答案单独一块，写“你的答复”（经理从对话里记下的写“你在对话中的答复”）和时间，内容是选中的选项和答复文字。没选中的选项收在“其他选项 N”里，点开可看。已关闭的决策另有一块“已关闭 · 关闭者”写原因；重新打开的决策照常展开所有选项供作答，上方保留“上次的答复”，再下面是收起的“上次关闭 · 关闭者”，点开可看当初关闭的原因。桌面和手机相同。

### 忽略决策

不想答的待定决策可以点“忽略”（桌面为卡尾右侧的禁止图标），理由选填。忽略后它不计入待处理，不再提醒，也不唤醒经理；经理在下一个回合会得知你忽略了哪一项（经理正在运行时直接插入）。桌面把忽略的决策放在“已忽略”一栏，手机在列表里标“已忽略”并默认收起，点“展开详情”可看理由。手机上点“忽略”后作答区先收起，只留确认忽略那一块。点“撤销忽略”回到待定。

“忽略”是你不处理这个问题；“已关闭”是经理认为问题不在了（失效或撤回）。经理不能直接把忽略的决策记成已答复，只能在情况有变、确实需要你再看时写明理由重新打开；这时卡片上多一块默认展开的“经理重新打开”写着理由（可收起）；“上次关闭”仍默认收起。

### 设备服务比应用旧

经理所在设备的设备服务比应用旧时（常见于没升级的远程设备），控制台顶上写明哪些功能不可用，并提示在设备详情里升级设备服务。不可用的入口直接禁用，旁边写“设备服务版本较旧，升级后可用”：决策追问、请你做的交付与回复、议题追问、报告已阅、引用预览、忽略决策。决策答复照常可以提交；已写好的追问和回复草稿留着，升级后再提交。别的操作遇到设备不认识的请求时，同样提示去设备详情升级设备服务。手机相同。

Console lists default to **Newest first** by issue creation time. Switch to **Oldest first** or
**To handle first** (open decisions, open For you requests, reviewed suggestions and unread reports
first, newest within each group). On desktop the sort control sits at the right of the list header:
for decisions it is on the Open / Answered / Closed row and offers only Newest and Oldest, since the
states are already separated; the other kinds have a thin header row above the list. On phone it is
at the end of the category row and opens a single-choice list. The choice is stored per client and
shared by all managers and categories.

Answered decisions keep the question and the answer apart: **Your answer** is a separate block with
the time, the chosen option and the text (**Your answer in the conversation** when the manager
recorded it from chat). Unchosen options are collapsed under **Other options**. Closed decisions add
a **Closed** block with who closed it and why; a reopened decision shows all options for answering,
with the **Previous answer** above them and a collapsed **Previously closed** block that keeps the
reason it was closed. Desktop and phone behave the same. On phone, answering a decision means
choosing one option and then tapping **Submit** (until you choose or write something, a
note below the button says so); the chosen option and the text are kept as local drafts if you
leave, and the card is marked **Draft**. When editing an answer, the previous answer stays visible and its
option is preselected.

If an issue ends elsewhere while you still have an unsent draft (the decision is answered, closed,
ignored or withdrawn; the request is delivered, replied to or cancelled elsewhere; the suggestion is
handled), the draft is kept but no longer counts toward the unsent bar or the sidebar draft count and
is not sent with **Submit to manager**. After the answer, closure or ignore record, the card says the draft is still
there, with **View draft** and **Discard**; discarding asks once more (**Discard draft**) because it
cannot be undone. If the decision is reopened (including undoing an ignore) and the question itself did not
change, the draft comes back and can be submitted directly. Phone behaves the same.

**Ignore** an open decision you do not want to answer (on desktop, the ban icon at the right of the card footer); a reason is optional. Ignored decisions no
longer count as pending, send no reminders and do not wake the manager; the manager learns about it
in its next turn (or immediately if it is running). Desktop lists them under **Ignored**; on phone
they are labeled **Ignored** and collapsed until you tap **Show details**; tapping **Ignore** on
phone hides the answer area until you confirm or cancel. **Undo ignore** makes the decision open
again. Ignoring means you are not handling the question; **Closed** means the manager decided the
question no longer applies. The manager cannot record an answer for an ignored decision; it can only
reopen it with a reason when things have changed, which then shows as a **Reopened by the manager**
block, expanded by default; **Previously closed** stays collapsed.

When the device service on the manager's device is older than the app (typically a remote device
that has not been upgraded), the console says which features are unavailable and asks you to upgrade
the device service in the device details. The affected controls are disabled with the note
**Available after upgrading the device service**: decision follow-ups, delivering or replying to
requests, follow-ups on issues, marking reports as read, reference previews and ignoring decisions.
Decision answers can still be submitted; follow-up and reply drafts are kept for after the upgrade.
Any other request the device does not recognize shows the same upgrade advice. Phone behaves the
same.

### 看板阅读与新版本草稿

从看板的建议来源、决策、事项等会话链接打开对话后，可用后退按钮、快捷键、鼠标侧键或手机返回回到原看板标签和滚动位置；未分页看板也保留阅读位置。

Opening a conversation from a suggestion source, decision, item or other board link adds a navigation entry. Use Back, the navigation shortcut, a mouse back button or the phone’s back action to return to the original board tab and scroll position. Unpaged boards also preserve their reading position.

桌面看板跟随“对话区字号”，包括概览、控制台、正文和追问。帖子标题旁的箭头可收起正文，保留标题、首行摘要和状态；已处理的决策、请你做、已阅报告和历史建议默认收起。开合选择在当前客户端会话中按帖子记住。帖子变更历史在展开时显示正文。

桌面和手机的分页看板按设备、经理、页签、状态筛选和排序分别记住展开的卡片与滚动位置；切换后返回、离开经理再返回均会恢复。每个列表最多展开一张卡，列表和详情加载完成后恢复位置；原卡已处理或不在当前筛选中时保持收起，滚动到原位置附近。阅读位置与对话滚动一样仅保留在当前客户端会话内，重启后不保留；排序偏好仍保存在本机。

切换页签、筛选或在经理之间切换时，先显示上次读到的内容，同时在后台读取最新数据：桌面看板和手机内容区的右上角会亮起一个小呼吸点（桌面悬停显示“正在刷新”），不占位置、不遮挡内容，也不影响阅读和操作；读取很快时不显示，约 0.4 秒后才出现，桌面结束后稍停再淡出。新数据有变化时直接替换，保持滚动位置和展开的卡片，没有变化时保持原样；点下即生效的答复、忽略等操作不会被后台读取改回旧状态。只有第一次打开、没有任何已读内容时才显示“正在读取看板…”。读取失败时，顶部（或条目详情、issue 列表与详情的出错位）显示一条淡红色出错条：分开写“看板读取超时”“设备没连上，看板没读到”“看板读取失败”（设备给了原因时接在后面），右侧是“重试”按钮；原始错误在桌面悬停文字时显示，手机点文字展开。已有内容时内容照常显示。最近打开过的八个经理看板保留在内存中。

控制台卡片标题行的讨论图标显示回复数；当前客户端内新到的回复、等待回复或未发出的追问带小点。点开后，全部问答按时间排在看板底部分屏，卡片列表独立滚动，当前卡片有选中记号。一次只打开一条讨论，换帖子会替换内容。拖动分隔条调整高度并保存在本机；聚焦分隔条后也可用上下方向键调整。点“查看正文”定位卡片，点关闭图标或按 Esc 关闭，未发出的草稿保留。窄窗口仍为卡片列表留出空间。

手机使用约占八成屏高的底部抽屉，背后的页面压暗，点暗处关闭；向上拖把手或点展开图标可到全屏，向下拖可收回默认高度、再拖关闭；点标题关闭并回到卡片。两端的讨论默认展开，也可手动收起并记住。追问默认发到已有临时会话，没有临时问答时发给经理，输入框旁可切换。原来的草稿计数、随答复提交和已结束议题的草稿规则不变。全局建议窗口中的内嵌讨论仍在超过 1200 字符时默认收起。

待定决策更新后，已选的选项和已写的文字都保留，提示“决策已更新”，批量提交前先核对并确认新版本；没有填写的草稿静默清空。讨论输入框保留草稿和编辑位置，经理追问提示原帖已更新，两个页签都可继续编辑或单独发送，单独追问使用当前版本。已结束的议题继续保留草稿查看和丢弃入口。手机采用相同规则。推荐选项保留“推荐”标记，直接点选项选择。

临时对话下方的“转给经理”按钮带发送图标，悬停说明会发送本议题的完整问答记录。转交的消息显示议题编号、标题和各方发言，请经理继续解答，不代表决策答复或执行授权。

The desktop board follows the conversation text size, including overview, console, posts and questions. A chevron beside each post title collapses its body while keeping the title, first-line summary and status. Handled decisions and requests, read reports and historical suggestions start collapsed. Each choice is remembered for the current client session.

On desktop and mobile, paged boards remember the expanded card and scroll position separately for each device, manager, tab, status filter and sort order. Returning to a tab or manager restores its position after the list and card details load. Each list keeps at most one card expanded. If the card is no longer in the list, it stays collapsed and the list returns as close as possible to the previous position. Like conversation scroll positions, this reading state lasts for the current client session; the sort preference remains saved locally.

Switching tabs, filters or managers shows the content you last loaded right away while the board updates in the background. A small pulsing dot appears in the top right of the desktop board and the phone’s content area (hover over it on desktop to see **Refreshing**). It takes up no space, covers no content and does not interrupt reading or actions. The dot stays hidden for quick reads and appears only after about 0.4 seconds. On desktop, it pauses briefly after the read ends, then fades out. Changes replace the content in place, keeping the scroll position and the expanded card; unchanged content stays as it is. Background reads never revert answers, ignores or other actions that took effect immediately. **Loading board…** appears only the first time, when nothing has been loaded yet. If a read fails, a light red error bar appears at the top (or where the item detail, issue list or issue detail would be). It says **Loading the board timed out**, **The device isn’t connected, so the board didn’t load** or **Couldn’t load the board** (followed by the device’s reason when it gives one), with a **Retry** button on the right. The raw error shows when you hover over the text on desktop, or tap it on the phone. Content already shown stays visible. The eight most recently opened manager boards are kept in memory.

The discussion icon in each console card header shows its reply count. A dot indicates a new reply received in this client session, a pending reply or an unsent question. Open it to read all questions and answers chronologically in a pane below the board. The card list scrolls independently and highlights the selected card. Opening another post replaces the single pane. Drag its separator to resize it; the height is saved locally. The focused separator also accepts the Up and Down keys. Select View description to locate the card, or close with the icon or Esc. Drafts survive closing, and narrow windows retain space for the card list.

On phone, discussions open in a bottom drawer about 80% of the screen tall, with the page behind it dimmed; tap the dimmed area to close. Drag the handle up or use the expand icon for full screen; drag down to return to the default height, then again to close. Selecting the title closes the drawer and returns to its card. Discussions start expanded on both platforms and remember manual collapse choices. Follow-ups default to the existing temporary conversation, or to the manager when there is none; switch targets beside the input. Draft counts, submission with answers and ended-issue draft rules are unchanged. Inline discussions in the global suggestions window still start collapsed above 1,200 characters.

When an open decision changes, existing choices and text are kept with a review prompt. Confirm the new version before submitting. Empty drafts clear silently. Ended issues retain their existing draft review/discard flow. The phone follows the same rules. Recommended options retain their marker; select the option directly.

展开未读议题会合并确认已读；同一版内容的确认失败后不随页面刷新反复重试。新回复或重新打开时可再确认；报告仍由“已阅”操作处理。读取失败后同一查询的自动重读冷却 30 秒；手动重试、刷新或加载更多立即重新请求。连接恢复时重新对账。

Opening an unread issue coalesces read confirmations. A failed confirmation is not retried on each refresh of the same content. New replies or reopening allow another attempt; reports still use Mark as read. Automatic rereads of failed queries have a 30-second cooldown; manual retry, refresh and load more request data immediately. Reconnecting reconciles the board.

新建经理入口没有明确指定项目时，项目与目录一起恢复上次保存值；进入表单后仍可手动选择“无项目”。

新建经理每一步在进入下一步前校验。工作目录在目标设备上检查，显示解析后的设备路径；支持绝对路径、`~` 和 `~/项目目录`，远程设备使用远程设备自己的主目录。目录不存在、路径指向文件或无法访问时，提示原始输入、设备路径和修正方法。模型清单加载期间，相关选择器和该步骤的提交按钮暂不可用；清单返回后自动启用。加载失败时可在表单内重试。型号和强度按目标 harness 的列表核对，创建时设备再次核验。名称、经理设定和首个任务可留空，最大并行工作线数必须为正安全整数。

While a model list loads, its model and reasoning effort controls and the current step's submit button are disabled. They become available when the list arrives. If loading fails, use **Retry loading models** in the form.

创建或保存失败时，表单会定位到有问题的字段；前一步的错误会自动返回对应步骤并保留草稿。设备服务不认识操作时明确提示版本较旧；旧设备没有返回具体校验原因时，保留已知字段并提示升级设备服务，不能据此判断设置本身无效。

工作目录保留手动输入，并提供“选择目录”。桌面本机设备打开系统文件夹对话框；远程设备和手机浏览目标设备上的目录，可以返回主目录、逐层进入或输入路径跳转。只有确认“选择此目录”才回填，取消保留原草稿。在经理表单中选择其他目录会取消原项目选择，不修改原项目的根目录。

“决策未答复时持续等待”是固定选项；如果设备指出此项无效，表单定位到该项说明，并提示重新打开表单恢复默认值。

控制台的决策、建议、请你做和报告收起时点卡片任意空白处即可在原位展开，展开后点卡头收起；键盘在卡头上用 Enter、空格。
按钮、回复框、选项与链接单独操作，不折叠卡片；拖选或双击选取卡片文字时也不会开合。
控制台一次展开一张：点开另一张时，原来展开的收起，被点的卡留在原处不跳动；它展开后大半落在可视区外时，才平滑滚到能看见。
展开、收起有短暂的过渡；桌面上，提交、忽略或在别处处理后离开当前列表的卡原处收拢淡出，下面的卡上移补位，新卡淡入。
系统开启“减少动态效果”时不做这些过渡，状态立即切换。

Console decisions, suggestions, requests and reports expand in place when you click anywhere on a collapsed card; click the header of an expanded card to collapse it. From the keyboard, use Enter or Space on the header.
Buttons, reply boxes, options and links work on their own, and selecting card text by dragging or double-clicking does not toggle the card.
The console expands one card at a time: opening another card collapses the previous one while the selected card stays where it was. It scrolls smoothly only when most of the expanded card would be out of view.
Expanding and collapsing use a short transition. On desktop, cards that leave the current list after you submit, ignore or handle them elsewhere fold away in place while the cards below move up, and new cards fade in.
With the system's reduce-motion setting on, these transitions are skipped and changes apply immediately.

请你做与事项的依据、相关链接统一显示在“关联”中，同一目标只显示一次。桌面和手机都可以打开看板上的文件关联：文件查看器从经理会话所属设备读取文件，也支持工作区外的绝对路径。目录在文件树中定位；带 `#L131` 的文件链接直接跳到第 131 行。

On desktop and mobile, board file links open in the file viewer on the manager's device. Directory links open the file tree. A suffix such as `#L131` jumps to that line.

桌面和手机都可以直接点看板正文里的 Markdown 文件链接，在经理所在的设备上只读打开文件，无需先添加关联。相对路径按经理会话的工作目录和项目根目录查找，工作树会话使用对应工作树。路径含空格可写成 `[现场记录](<docs/现场 记录.md#L12>)`。正文里的普通路径文字不会自动变成文件链接。

On desktop and mobile, Markdown file links in board posts open a read-only view of the file on the manager’s device, even if the file isn’t listed under Links. Relative paths use the manager session’s working directory and project roots, including its worktree when applicable. For spaces, use `[Notes](<docs/Field notes.md#L12>)`. Plain paths in the text stay as text.
网址沿用浏览器偏好，分支与提交显示 Git 原文，会话与看板编号跳到对应对象。
桌面悬停显示完整目标，手机长按查看；无法读取时显示原因。

### 工作线并发上限

经理的 `dispatch.maxRunningLines` 是整个经理子树的并发上限，替代普通会话的直接子会话 8 条、整树 24 条默认保护。启动中、运行回合、等待审批或用户输入的工作线各占一个名额，不计经理自身；插话不重复占位，仅加载历史不占位。回合结束后只等后台任务或等待投递后台结果的工作线会腾出名额。后台任务完成时，即使满额也能唤醒原工作线；接续回合开始后计入并发，数量可能暂时超过上限。

满额时仍不能新建工作线、恢复后开新回合或用 `send` 唤起空闲工作线。超限错误会显示当前数量和上限。普通会话仍使用 8/24 默认上限；深度和单回合直接启动次数限制不变。

A manager's `dispatch.maxRunningLines` replaces the ordinary 8-direct-child / 24-session-tree defaults for its entire subtree. Starting worklines, active turns, and worklines waiting for approval or user input each take one slot. The manager, steering an active turn, and loading history take no extra slots. Once a turn ends, a workline waiting only for background work or delivery of its result frees its slot. Background completion can wake that workline at capacity. The resumed turn counts once it starts, so the number of active lines can briefly exceed the limit.

At capacity, starting a new workline, opening a new turn after resuming, and waking an idle workline with `send` are still blocked. The error shows the current count and limit. Ordinary sessions retain the 8/24 defaults, and the limits on depth and direct starts per turn still apply.


“请你做”请求可以选择“忽略”，填写选填理由后确认。忽略会移出待处理并归入“已撤销”下的“已忽略”。经理会收到答复事件，明确知道您不准备做这件事；忽略不代表完成，也不同于经理取消。原有完成按钮和文字回复仍可使用，已处理请求可通过修改回复更新结果。旧设备不支持忽略时，入口禁用并提示升级设备服务。

For you requests have an Ignore action with an optional reason. Confirming removes the request from Pending and puts it under Ignored in the Dropped filter. The manager receives a response event stating that you chose not to do it; ignoring is neither completion nor cancellation by the manager. The existing completion button and text replies remain available. Edit a handled request’s response to update its outcome. On older devices, Ignore is disabled with an upgrade explanation.

### 有效草稿与定位 / Active drafts

侧栏和提交条只统计当前仍有效的草稿。决策已答复、关闭或删除时，遗留草稿保留在本机，但不计数、不提交；用户主动选择“修改答复”后写的当前版本草稿仍可提交。待定决策版本变化时保留选项和文字，提示“决策已更新”，核对确认后才能提交。点击桌面侧栏的草稿数量会打开决策页并定位底部提交条。手机使用相同的草稿状态规则。

Sidebar and submit-bar counts include only active drafts. Drafts for answered, closed or deleted decisions stay locally but are neither counted nor submitted; an explicit edit of the current answer remains available. When an open decision changes, choices and text are kept for review before submission. Click the desktop sidebar draft count to open Decisions and focus the submit bar. Mobile uses the same draft-state rules.


经理事项（item）是经理自己的记录本，不应期待用户查看。需要用户注意、决定或处理的事，经理应提出决策（decision）或“请你做”（request）；新建事项的工具回执也会提醒这一点。

Manager items are the manager’s own notebook; the manager must not rely on the user reading them. Anything requiring the user’s attention, decision or action belongs in a decision or a For you request. The tool repeats this reminder after creating an item.

## 外部收件箱

桌面：设备开启无人值守后，经理控制台多出“GitHub”分段，计数为待分拣数。里面分“待分拣、已处理、被挡下”：待分拣可按原因筛选，已处理可只看已提醒的。每行显示触发人的 GitHub 登录名（同一候选有多人时显示“甲 等 N 人”），核对时的仓库角色在登录名后用淡色小字标出，悬停可看角色和数字 ID。点一行展开证据和处置。投递受阻时，如果恢复对象是当前活动经理，详情只显示原因，使用页头的「刷新经理」。接单、并入、忽略、改派按设备给的权限出现；并入要选已有议题，改派只列同设备的经理。X-n 下方的“GitHub”一行链接原帖，“接单依据”和“回写”展开明细。决策答复来自 GitHub 评论时，答复标题旁出现“来自 GitHub 评论”链接。

手机：经理页多一个“GitHub”页签，分段和筛选与桌面相同；点一项在底部抽屉里看证据，可接单、忽略或改派（按设备权限），并入已有议题只在桌面。X-n 和决策答复的 GitHub 引用与桌面相同。

The desktop manager console gains a **GitHub** segment (to triage, handled, blocked). Each entry shows the triggering user's GitHub login (or the first login and a count when several people are involved), with the repository role at check as secondary text; hover for the role and numeric ID. Expand an entry to see evidence and accept, merge, ignore or reassign it, as the device allows. X-n issues show the GitHub link, intake basis and write-backs; decision answers taken from a GitHub comment link to it. On the phone the inbox is a **GitHub** tab; merging into an existing issue is desktop-only.

外部收件箱保存设备采集并核验的 GitHub 事件。提醒送达经理后，候选仍待分拣。轮询确认未绑定的 issue 或 PR 已关闭或合并时，候选自动移到“已处理”，标明“GitHub 已关闭”或“GitHub 已合并”，取消尚未发送的分拣提醒并保留审计；不会自动接单或回写 GitHub。已绑定主题上的评论、评审、CI 结果、关闭和合并进入归属议题的时间线。重新打开后按现有触发规则重新评估，不恢复旧候选。合规收件项可以接为新的 X-n、并入已有议题、忽略或改派给同设备的经理。新评论和 PR 可能因轮询覆盖缺口或配额而延迟。

After a reminder is delivered, the intake remains pending. When polling confirms that an unbound issue or PR has closed or merged, Litch moves it to **Processed**, labels the reason **Closed on GitHub** or **Merged on GitHub**, cancels unsent triage reminders and records an audit entry. This does not accept the request or write to GitHub. Comments, reviews, CI results, closures and merges on a bound thread appear on its issue timeline. Reopening uses the existing trigger rules to evaluate new requests; it does not restore the old intake.

接单时会复查先前登记的原始提及。如果机器人回复或添加表情反应只是改变了帖子的更新时间，仍可接单。复查时正文不一致，该条提及不能继续作为接单依据。

At acceptance, Litch rechecks the original mention it recorded. A bot reply or reaction that only changes the post's update time does not prevent acceptance. If the body differs from the one originally recorded, that mention can no longer authorize the request.

提醒送达后仍未分拣的候选，又加入新的有效触发（例如新的 @ 或催促）时，再提醒经理一次，提醒只带新加入的事件；正在发送或结果不明时不重复提醒。已解决或已关闭的 X-n 上有人明确提出新请求（@、指派、标签等）时，同样回到待分拣并提醒经理，标明原 X-n 及其状态，原因显示“原事项已结束”；经理先重开原 X-n，再接单到同一议题。这些提醒都受 24 小时时效和限额约束：触发事件超过 24 小时的只留待人工分拣，不提醒。

原触发被编辑、删除或撤销后，同一候选里后来加入的有效触发仍可作为接单依据。接单失败时，报错逐条写明每个触发为什么不再成立以及怎么办。全部触发都已确定失效时，候选移到“已处理”，原因显示“触发已失效”；请求人需要重新发评论或重新触发，作为新候选进来。原文暂时取不到等不确定的情况保留在待分拣，经理可稍后重试或直接忽略；没有有效触发时忽略照常可用，但不能附带回帖。

If an intake is still pending after its reminder was delivered and a new valid trigger joins it (for example another mention or a nudge), Litch reminds the manager once more with only the new events. It does not remind again while a delivery is sending or its outcome is unknown. An explicit request (mention, assignment, label and so on) on a resolved or closed X-n also returns to triage with a reminder that names the original X-n and its status, shown as **Original issue ended**. The manager reopens that X-n before accepting into it. These reminders keep the 24-hour limit and rate limits: triggers older than 24 hours wait for manual triage without a reminder.

When the original trigger is edited, deleted or withdrawn, a later valid trigger in the same intake can still authorize acceptance. If acceptance fails, the error lists why each trigger no longer qualifies and what to do. When every trigger is permanently invalid, Litch moves the intake to **Processed** with the reason **Trigger no longer valid**; the requester needs to post a new comment or trigger, which arrives as a new intake. Uncertain cases, such as GitHub temporarily not returning the original, stay pending so the manager can retry or ignore. Ignoring works without a valid trigger but cannot include a reply.

外部议题保留 GitHub 原帖、接单依据和回写回执；来自 GitHub 评论的决策答复保留原评论引用。回写待对账时，应先核对 GitHub 原帖和设备记录。

经理完成已接单的 GitHub 请求或交回人工评审时，应在原 issue 或 PR 回复处理结果，说明改动、相关 PR 或提交、验证情况和剩余事项。自动状态评论和内部看板记录不能替代结果回复。若权限不允许或回复失败，经理应在看板记录原因并告诉用户；排队中的回复不代表已发送，也不因此获得合并、关闭或部署权限。

When a manager finishes an accepted GitHub request or hands it back for review, it should comment on the original issue or PR with the changes, related PR or commit, verification and remaining work. Automatic acknowledgments and internal board updates do not replace this result. If the reply is forbidden or fails, the manager should record the reason on the board and tell the user. A queued reply is not a sent reply, and this rule does not authorize merging, closing or deploying.

工作线关联了已接单的 X-n 时，回报可能附带原帖和回复提醒。每个接过单的原帖都需用 `external_write`（`intent.purpose: result`）回复结果。回复已排队或已确认后可结束议题；确实无需回复时，用 `issue_close` 的 `noReply` 填写原因。回写失败会记进时间线并提醒经理。关闭或合并 GitHub 主题不会自动结束 Litch 议题。

A report from a workline on an accepted X-n can include the original link and a reply reminder. Send a result to each accepted GitHub thread with `external_write` (`intent.purpose: result`). The issue can close after the reply is queued or confirmed. If no reply is needed, give the reason in `issue_close` with `noReply`. Failed replies appear in the timeline and prompt a reminder. Closing or merging on GitHub does not end the Litch issue automatically.

经理直接评论已经进入自己外部收件箱的 GitHub 议题或 PR 时，Litch 提示改用 `litch_manager.external_write`。待分拣、已接单和已绑定的条目都适用。该限制涵盖 Antigravity 的评论工具和 Claude Code、Codex 经设备入口运行的 `gh issue comment`、`gh pr comment`。其他主题的直接评论照常发起，日志只记目标和动作。

When a manager comments on a GitHub issue or PR already in its external inbox, Litch asks it to reply through `litch_manager.external_write`. This applies before triage as well as after acceptance or linking. It covers Antigravity’s comment tools and `gh issue comment` or `gh pr comment` run by Claude Code and Codex through the device entry point. Direct comments on other topics still work; the device log records the target and action.

设备根据关联的 PR 当前提交观察 CI。等 CI 时无需经理设置等待标记；等待外部人员补充信息时可以用 `issue_update` 写明等什么和复查时间。绑定线程收到同平台的人类回复时，设备会解除该等待标记。

Litch watches CI on the current commit of a linked PR. To wait for an external person to provide more information, use `issue_update` to record what you need and when to check again. Litch clears that wait when a person replies on a bound thread from the same platform.

经理的文字规则可以随时保存，下一回合按新规则执行，GitHub 请求照常投递。旧工具确实需要更新时，收件箱和设备的「无人值守」会显示原因；有候选在等待时，经理看板的页签行也会显示原因，从页头的刷新按钮恢复。Claude Code 会在满足投递条件时尝试原地刷新；若刷新失败，可按提示重试。需要换会话的经理走原有的接班确认。

For managers with in-session rule updates, editing written rules takes effect on the next turn and does not block GitHub delivery. When the GitHub tools need an update, the inbox and Unattended settings show the reason; when a request is waiting, the manager board shows the reason beside its tabs; recover from the refresh button in the manager header. Claude Code tries to refresh the current session when delivery is allowed. If it fails, retry from the recovery action. A change that requires a new session uses the existing handover confirmation.
