# Appearance and preferences

These preferences belong to this desktop, take effect immediately and do not sync to the phone.
Read them with `scripts/litch look get` (or the broader `scripts/litch status`). Use `--json` when
parsing the result. After a change, read it back. Exact flags: `scripts/litch look --help`.

## Appearance

Open Settings → Appearance, or the sidebar's Appearance menu. The menu offers skin, theme and
language, with a link to the full settings page.

| Item | Values | Default |
|---|---|---|
| Skin | `retro` (Retro), `human` (Literary, 文艺), `standard` (Standard) | `retro` |
| Theme | `system`, `light`, `dark` | `system` |
| Density | `compact`, `standard`, `roomy` | `standard` |
| Conversation width | `wide` (up to 1280 px), `compact` (up to 760 px) | `wide` |
| Window zoom | 80, 90, 100, 110, 125, 150 percent | 100 |
| Sidebar text size | 90, 100, 110, 120, 135, 150 percent | 100 |
| Conversation text size | 90, 100, 110, 120, 135, 150 percent | 100 |

```sh
scripts/litch look set --skin human --mode dark --density standard --width compact --zoom 100
scripts/litch look set --tree-text 120 --chat-text 135
scripts/litch look get
```

Text sizes scale their reading areas relative to the skin, and the chosen factors survive skin
changes. Conversation text size covers prose, code, diagrams, questions, approvals, the composer and
its menus, selection actions, comments and quotation previews, suggestions, attachments and
conversation confirmations. Side chats, agent details, background tasks and goals also follow it.
Floating cards reposition and wrap or scroll when needed. Sidebar text size covers device, project
and session rows. The top bar, sidebar header/footer/menus, settings, info rail, panel tabs, diffs,
file previews, terminal and browser keep their own sizes.

Text size and window zoom multiply: 150% of each gives 225%. Percent signs are optional in commands;
`1.2` also means 120%. Conversation width changes are visible only in wide windows; when the
conversation area is below about 810 px both choices look alike. Layout sizes, grouping, pins and
order are adjusted directly in the window, not by these commands.

## Language

Settings → Language selects Chinese or English. `scripts/litch look language zh-CN` and
`scripts/litch look language en` also change the app menu. First launch chooses the system language;
there is no ongoing “follow system language” choice on desktop (mobile offers a system language option
that resolves to Chinese or English).

For Antigravity (`agy`) sessions, Litch uses the active UI language (including mobile’s resolved system
language) to control only tool-call summary language (`toolSummary`) via Antigravity’s session overlay:
when set to Simplified Chinese (`zh-CN`), Litch adds a short instruction asking for Simplified Chinese
tool summaries; when set to English (`en`) or an unknown language, nothing is added and switching back
to English removes the previous instruction. It applies when creating a session/manager/workline or
sending a turn (including queued sends), without changing user messages, history, replies, or other
harnesses. Read-only viewing, restricted/IM sessions, and unattended scheduled tasks are not modified.
Changing the language before sending updates that session’s overlay once (which invalidates its prompt
cache on that turn); keeping the same language leaves the prompt cache unchanged.

设置 → 语言可选择简体中文或英文（手机端另支持跟随系统，按系统语言解析为简体中文或英文）。对 Antigravity（`agy`）
会话，Litch 会按当前生效语言经会话覆盖指令仅控制工具调用摘要（`toolSummary`）语言：简体中文下自动附加简短中文摘要要求，
英文或未知语言不注入，切回英文时会移除旧指令。仅在新建会话/经理/工作线或用户实际发送（含排队发送）时对该会话生效，
不改动用户消息、历史、最终回复或其他引擎；只读打开会话、受限/IM 会话及无人值守定时任务不受影响。切换语言后下一轮会刷新该会话覆盖指令并重建一次提示缓存，未切换语言时缓存保持稳定。

## Sending during a turn

Settings → Conversation chooses **Send now** (default) or **Queue**. Send now adds a message to the
running turn; if that harness cannot take mid-turn input, the message queues instead. Queue waits
until the turn ends. This also controls question replies and comments sent directly to the session.
The queued message's own “Send now” action remains available where supported. After reconnecting,
Send now waits for a fresh session snapshot, then inserts into its current turn or starts a new turn
if it has ended. The composer explains that it is syncing. Sending a held message during an active
turn also inserts it where supported; repeated taps are disabled while the request is pending.
Compaction and sessions without mid-turn input keep messages queued with an explanation. A complete
disconnection returns an error and preserves the draft. A message already accepted by Claude's
input queue may still wait for its current model/tool step; acceptance is not consumption.
手机从后台返回重连时，“立即发送”的意图会保留到状态同步完成；不会用旧回合号插话。
上箭头表示发送待发消息，回车箭头表示插入当前回合；同步中的消息和压缩期间的排队会显示原因。

```sh
scripts/litch chat get
scripts/litch chat send-mode queue
scripts/litch chat send-mode now
```

This setting chooses delivery; the “Added to this turn” label and segmented activity are
transcript behavior, described in `sessions-and-projects.md`.

### Antigravity thoughts as prose

Settings → Conversation also provides **Show Antigravity thoughts as prose** (off by default, stored locally on desktop and phone). When off, Antigravity thoughts fold inside step groups like ordinary thoughts. When on, they appear as full progress notes while a turn runs and fold automatically with the turn's activity when the turn completes; expanding the activity summary reveals the full notes again.

设置 → 对话中还提供“Antigravity 思考按正文显示”开关（默认关闭，桌面与手机各自本地保存）。关闭时按常规思考步骤折叠；开启后回合进行中按过程说明正文显示，回合结束后随过程自动收起，展开过程摘要可再次查看。

## Notifications

Open Settings → Notifications. `scripts/litch notify get` reads all three preferences below.

| Preference | Command | Default |
|---|---|---|
| Session notifications | `scripts/litch notify sessions on|off` | on |
| Session scope | `scripts/litch notify scope all|main` | `all` |
| Successful scheduled-task runs | `scripts/litch notify task-success on|off` | off |

A session notifies when its turn ends or fails, or when it needs an approval or answer, unless you
are viewing that session in the focused window. Sessions started elsewhere stay quiet while the
sidebar hides them. New notifications replace the previous turn/waiting notice; handling a request
withdraws its notice, and opening the session clears its turn notice. On macOS a waiting request can
bounce the Dock icon while Litch is in the background. Clicking a notification opens its session.

回合完成通知显示最后一条助手回答的开头，移除 Markdown 排版标记后最多显示 100 个字符；
没有回答正文时显示回合结束说明。各 harness 使用同一规则，未打开的会话也保留完成事件携带的正文。
失败通知显示错误原因，审批通知显示待批准的操作，提问通知显示问题；无法读取具体内容时使用对应状态说明。

**Main sessions only** means no parent in the session tree. Litch sub-sessions, manager worklines and
known children from another app are filtered even if their parent is not loaded or is archived.
A session without known parent information is treated as a main session. Scope filters completion,
failure, approval and answer notices; it does not change unread dots or Dock counts. The session
notification switch still applies. Manager decisions, scheduled tasks and remote approvals without
a session are outside this scope. Failed scheduled-task runs always notify; success uses the switch.

Unread state is local to each app: a turn ending or failing while unseen creates a dot and contributes
to the Dock count; opening clears it. The count is unread threads across all devices, including managers
and work lines, with each thread counted once. It is not the sidebar's count of root conversations.
Approvals/questions, manager pending items and report-read status do not add to it. Unread rows stay
findable even behind collapsed parents or “Show more”. The phone has no system push notifications
and does not share this desktop notification preference.

桌面图标数字是所有设备的未读线程总数，包含经理和每条工作线，各线程单独计数；侧栏“未读”仍按根会话聚合。经理待处理事项和报告已阅状态不计入图标数字。

### Manager decisions

Each manager's **Desktop notifications for new decisions** switch is independent of ordinary session
notifications. Change it in the manager form or Settings → Assignment and notifications, or with
`scripts/litch managers set <device> <manager> --notify on|off`; read it with
`scripts/litch managers get <device> <manager>`.

While the desktop is connected, a decision becoming open (including reopening) notifies once.
Editing an open decision does not notify again. Initial loading, reconnecting, reloading a board or
turning notifications on does not replay existing decisions. Viewing that manager in the focused
window suppresses the notice. Clicking it opens the manager; the title names the manager and the
body shows the decision title. No notice is sent while the desktop is closed or disconnected.

### If a notification is missing

Check the session switch and scope with `notify get`, whether you are already viewing the session,
and the system's notification permissions/Focus mode. For manager decisions check that manager's
switch and whether the decision is newly open. A missing notice does not mean the task stopped.

## Other preferences

- Conversation links: `scripts/litch browser links in-app|system`; details in
  `browser-and-computer-use.md`.
- Manual installation: `scripts/litch assist get` and `scripts/litch assist manual on|off`;
  details in `concepts-and-ui.md`.
- Open a page: `scripts/litch open settings/<section>`, `device <device>`, `tasks`, `managers`,
  `suggestions` or `new`. Use `scripts/litch open --help` for section names.
- Shortcuts are read-only in Settings → Shortcuts. Litch updates are user-controlled in
  Settings → About → Updates and are outside the configuration command.
  已下载待重启时仍会自动检查，也可在“关于”或应用菜单手动检查。发现更新的版本后在后台下载，
  校验成功才替换待装包并更新提示版本号；下载期间或失败后，原来的安装入口仍可用。

## 设置窗口

桌面设置在应用内模态窗口中打开，主对话保持原位置。外观、字号等更改立即应用到主界面。
按 Esc 或关闭按钮返回；设备列表、设备详情和 harness 详情留在设置窗口中；归档、配置助手和重新打开引导入口会先关闭设置窗口。
主窗口的后退/前进快捷键在设置窗口打开时不生效。

设备与 harness 详情中有未保存的配置时，切换设置分组、关闭设置窗口或跳转主页面，都会询问保存、放弃或取消。
