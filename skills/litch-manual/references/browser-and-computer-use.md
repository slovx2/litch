# Built-in browser and Computer Use

内置浏览器、Computer Use 和“操作这台电脑”是 Litch 的常驻工具。只要会话所在设备、所在 harness 的开关开启，
新会话就获得对应工具：桌面和手机新建、经理、工作线、普通子会话、任务卡与定时任务均遵守同一规则。
创建时不要求桌面在线；调用时由连接这台设备、声明能执行该工具的 Litch 桌面端执行。远程会话经原连接回到桌面执行。

已有的 Claude Code 和 Pi 会话在重新打开、重连或设备重启后恢复时，按当前开关刷新这三项工具。
正在运行的回合不受打断，更新在回合结束后生效。角色工具与自定义工具保留；只读与临时侧聊不会因此增加能力。
Codex 已有会话保持创建时的工具清单。关闭开关后，执行路由立即拒绝对应工具调用。

没有可用桌面时，调用立即返回 `noExecutor`，提示打开 Litch 桌面端并连接这台设备；桌面上线后下一次调用即可执行。
后台子会话优先使用父会话的执行连接，无须先打开子会话。执行中断线会返回失败，不会换一台桌面重做；操作可能已部分完成，重试前先核查结果。
网站、登录审批与系统权限继续由执行桌面检查。近期已了结调用保留去重记录；会话卸载、归档或删除时释放，记录达到上限时淘汰最早的条目。

## Switches per device and harness

### Automation instructions

启用自动化工具的会话由所在设备服务准备 `litch-browser-automation`（含 Chrome）和
`litch-computer-automation`。两份技能写入该设备用户的 `~/.agents/skills/` 与 `~/.claude/skills/`；
本机和远程设备相同，不修改 HOME 或 harness 配置。只处理这两个固定名称，升级以随包原文覆盖其内容，
包括手动修改；其他名称不受影响。请将自定义技能放在不同名称下。

可发现的入口使用原生 skill；目录写入失败、环境路径不同或入口不支持发现时，使用只读
`litch_automation.guide(topic: browser|computer)`。工具只作简短提醒，不因未读指引阻止动作。
没有客户端工具能力的入口保持原行为。只连接原生 Codex、未装设备服务的远程不在此范围。

如需显式清理，在执行会话的设备上运行（安装根指适配器的 `libexec`，源码开发则指仓库根）：

```sh
node <安装根>/packages/device/dist/shared/src/automation-skills-cli.mjs --remove
```

该命令只删除两个目录中这两个固定技能名，包括手动修改的内容。独立发布包可用
`<安装根>/node/bin/node` 代替系统 Node。之后新建启用自动化的会话会再次准备技能。
已有 Codex 会话保留创建时的工具表；重新建会话后使用新指引入口。

The browser and Computer Use are switched per device and, below that, per harness (task cards too;
see `sessions-and-projects.md`). A harness that was never switched on its own follows its device, and
so does a harness installed later. The tree under Settings → Across devices → Per-harness switches lists only the
harnesses enabled on each device: one turned off in the device settings has no row there and is left
out when a device's box is clicked, and its switches are kept and apply again once it is enabled.

`scripts/litch tools set <device> …` changes them (exact flags: `scripts/litch tools --help`):

- without `--harness`, every harness on the device changes together;
- with `--harness <id>`, only that harness;
- Task cards, browser and Computer Use all write device settings and require the device to be online.
  Desktop and mobile share these values. "Operate this computer" also uses the device setting `tools.machine`.

| Switch | Default | Notes |
|---|---|---|
| Task cards | on | Stored on the device; per harness only |
| Built-in browser | on | |
| Computer Use | off | Turning it on is **guarded**: Litch shows a confirmation card and the user must click Allow. For a remote device it means agents on that machine can operate any app on this computer, without asking app by app |
| Operate this computer | off | Remote devices only, not per harness, see `operate-this-computer.md`. Guarded |

In the UI: Settings → Per-harness switches, a table with a row per device (expand it to see its
harnesses) and a column per switch. A device cell is checked when all its harnesses are on, empty
when all are off and half-checked otherwise; clicking it sets the whole column for that device. The
three columns of an offline device are read-only. The device page (Settings → the device) shows a
one-line summary with a link to that table.

开关保存在设备设置的 `tools.browser`、`tools.computer`、`tools.machine`，每个 harness 可用 `harness.<id>.browser`、
`harness.<id>.computer` 覆盖；未覆盖的跟随设备。“操作这台电脑”不分 harness。浏览器默认开，另两项默认关。升级后首次连接时，仅将设备尚未设置的旧桌面值迁入；确认成功后删除本地旧值，之后设备值始终优先。

已有会话不补装工具：开启后需要新建经理或新开工作线/会话。关闭开关会立即阻止后续调用。
Claude 的新分叉和 hand_off 按当前开关重新整理工具；其余引擎的分叉继承源会话工具，需 fresh 新建才能获得新开启的工具。
只读旁问与自动起标题等临时内部会话保留原有工具限制。


## Built-in browser

- 用户在当前网页普通点击链接或按钮打开新标签时，自动切到新标签；Cmd/Ctrl+点击、中键点击
  在后台打开，Shift 配合点击按前台打开处理。没有真实输入的脚本弹窗不切换当前标签。
  代理正在操作的标签开出的新标签仍归同一代理，并保持后台；交给用户登录期间开的弹窗
  归用户，普通点击时切过去。后台网页不会自动打开浏览器面板或切走用户正在看的页面。
- In the side panel, tab **Browser**: tabs, address bar (non-URLs search the web), back, forward,
  reload, "Open in system browser". One browser profile is shared by all sessions and devices: sign in
  once in the panel and agents can use that session.
- 代理可以列出并认领内置浏览器里全部用户标签，不需要额外的标签级或浏览器实例级审批，站点许可仍适用。
  每个用户标签同一时间只由一个会话、一个回合控制；原会话归属保留，原会话和控制会话的面板都显示“代理在用”。
  回合结束、打断或失败后自动交还，绝不自动关闭用户标签。用户在网页中点击、滚动或输入，或操作地址栏时优先交还控制；
  代理须重新认领并读取页面，旧引用不可继续使用。仅代理新开的临时标签在回合结束关闭，保留的除外。
- Agents can list and claim every built-in user tab without a separate instance or tab approval.
  Site permissions still apply. One session and turn holds the lease; both the original and controlling
  conversation show **Agent active**. Turn end, interruption or failure returns control without closing user tabs.
  User page input or address-bar navigation returns control; the agent must claim again and take a fresh observation.
  Only temporary agent-created tabs close at turn end. `file:` pages cannot be opened.
- 用户标签里已载入或观察期间新增的跨来源框架同样受站点许可约束；认领后的首次观察失败会交还租约。设备 Chrome 双端模式不截获内置用户标签的认领令牌。
- Cross-origin frames already loaded in user tabs or added during observation still require site permission. A failed initial observation releases the lease. Dual Chrome routing leaves built-in claim tokens with the built-in browser.
- **Site approval**: local addresses (localhost, 127.0.0.1, `*.localhost`) are always allowed. Any
  other site asks first, once per origin (scheme, host and port), with a card: Allow this turn / Allow
  for this session / Always allow / Trust all sites / Decline.
- **Trust all sites**: while it is on, agents open any site without asking, except sites on the
  blocklist, which are always refused (a blocklist entry covers the domain and its subdomains). It
  applies to every session and device, including sessions on remote devices. When it is off, sites are
  asked about one by one again and the blocklist does nothing. The card's "Trust all sites" turns it on
  and allows the current site; Settings → Built-in browser → Site approval turns it off and edits the
  blocklist.
- **Remote localhost**: when a session on a remote device opens `localhost:<port>`, Litch forwards that
  port over SSH to this computer automatically (loopback only) and rewrites the address. Apps that
  hard-code `localhost:3000` in OAuth callbacks or CORS lists may not match the forwarded port.

### 下载 / Downloads

- 用户自己打开的标签下载自动保存到操作这台浏览器的电脑的系统“下载”目录；浏览器面板显示状态、最终路径和“在文件夹中显示”。同名文件自动编号，绝不覆盖已有文件，不自动打开或执行下载内容。
- 代理触发的下载（包括认领的用户标签及交还后才响应的下载）沿用代理下载规则：完全访问下自动通过，其他权限下逐个批准。卡片显示文件名、来源站点及大小（服务器没给大小则显示未知）。网站许可不等于下载许可。用户在用户标签中直接操作后恢复用户下载规则；保留的代理标签仍按代理下载处理。
- 点击后立即用原始请求接收，不暂停后重试一次性链接。待批准文件临时存在本机私有目录，网页和浏览器工具读不到，临时路径不向 Agent 暴露；它不构成防御拥有完全文件权限 Agent 的操作系统安全边界。批准后才保存到“下载”，拒绝、十分钟超时、关闭待审批标签或应用退出时清理；崩溃残留在下次启动清理。
- 单文件最多 1 GiB、同时最多 4 个下载、临时数据总量最多 2 GiB；超限或网络失败会明确显示失败，不自动重试。未知大小在传输过程中检查。
- Agent 点击后使用 `litch_browser.downloads` 查询或处理延迟出现的下载审批；大文件尚未完成时稍后再查，完成结果给出最终本机路径。远程会话的文件也保存到控制端电脑。工具不接受任意保存路径，不会给 Agent 审批权限。不要重新点击一次性下载链接。

Downloads in user-owned tabs save automatically to the controlling computer’s system Downloads folder. The browser panel shows progress, the saved path and **Show in folder**. Existing files are never overwritten; duplicate names receive a number. Files are never opened or executed automatically.

Agent-triggered downloads, including claimed user tabs and delayed responses after release, require individual approval unless the session has full access. Direct user input in a user tab restores automatic user downloads; retained agent tabs keep agent download rules. The card shows filename, source origin and size, or **Unknown size**. Website access does not authorize downloads. The original request is received once into a private temporary folder to avoid replaying one-time links. Pending paths and content are not exposed to browser tools or webpages. This is not an OS security boundary against an agent with unrestricted filesystem access. Approval publishes the file to Downloads. Rejection, a ten-minute timeout, closing a pending tab, or application exit deletes temporary data; startup cleans crash leftovers.

Limits are 1 GiB per file, four active downloads and 2 GiB of temporary data. Unknown sizes are checked during transfer. Failures never trigger an automatic retry. After clicking, call `litch_browser.downloads` to review pending approvals and progress; call again for delayed or large downloads. Completed results contain the controlling desktop’s local path, even for remote sessions. Agents cannot choose arbitrary save paths or approve downloads themselves. Do not repeat one-time download links.

### Importing from another browser

A one-time import into the built-in browser from **Google Chrome, Microsoft Edge, Brave, Arc,
Chromium, Vivaldi or Firefox** on this computer (macOS and Windows; not Safari, not Linux). It is not a
sync: to bring in newer data, import again. There is no command for it and agents cannot start it
(exception E10); tell the user where to click:

- Settings → Built-in browser → **Import from another browser** → "Import…";
- the Browser tab's menu (**···** at the right of the address bar) → "Import cookies and passwords…";
- a banner at the top of the Browser tab, shown until the user imports once or clicks "Not now".

In the dialog the user picks the browser and profile, then what to import: **Cookies** (site
sign-ins) and **Saved passwords**, both on by default. A kind that cannot be read on this computer, or
that the profile does not have, is greyed out with the reason.
"Only import cookies for these sites" limits cookies to listed domains (subdomains included).

Before importing:

- Quit the source browser completely (also from the background). While it is open its files are in
  use and the result says so; quit it and click "Try again".
- On macOS, importing from a Chromium-based browser (Chrome, Edge, Brave, Arc, Chromium, Vivaldi) asks
  once for permission to use that browser's key in the Keychain; the user must choose Allow. If they
  denied it, "Try again" asks again. Firefox does not ask.
- Limitation of this version: on Windows, recent Chrome, Edge, Brave and other Chromium-based browsers
  protect part of their data (mostly cookies) so that only the browser itself can read it. Litch
  cannot import that part yet; the rest is imported as usual and the result says so. Trying again
  does not help.

The result lists each kind with how many were imported, already there, invalid and failed. Nothing
already in Litch is overwritten (same site, name and path for cookies; same site and user name for
passwords). Invalid means expired or malformed cookies, partitioned cookies (the import API
cannot preserve their partition keys), or password entries that are not for a website (Android apps). The import itself
never shows cookie values or passwords to agents or in the Litch window; only counts.

Litch keeps session cookies across application restarts and updates using the system's secure
storage. They remain session cookies; persistent cookies keep their original expiration dates.
Signing out removes the saved state for those cookies, and **Clear browsing data** also deletes
the saved session state. If secure storage is unavailable, session cookies are not saved to disk.
Websites can still expire or revoke a login and require authentication again. Previously lost
session cookies cannot be recovered; sign in again once after installing this fix.

### Saved passwords

Passwords (imported, or saved after signing in) are kept in Litch's own store, encrypted with the
system's secure storage. Nothing is filled in by itself: in a tab the user opened, clicking a sign-in
field shows the saved accounts for that site, and the password goes in only after the user picks one.
Pages that are not https are never filled (localhost and other loopback addresses are the exception).
Saved-password suggestions are not offered in agent-owned tabs. Agents can enter authorized credentials supplied for the task directly on the page.

After a sign-in with a password Litch does not have, the Browser tab asks the user: **Save**, **Not
now** or **Never for this site**. If Litch already has that user name for the site with a different
password, it offers to **Update** it instead. Only the user answers; nothing is saved automatically.

Settings → Built-in browser → **Saved passwords** lists them by site and user name: search, delete
one, delete all. Below it, **Never save passwords for** lists the sites marked "Never for this site";
removing one makes Litch ask again there. Passwords cannot be shown or copied. "Clear browsing data"
keeps them.

### Agent 请求登录

Agent 可使用任务提供、用户在对话中提供或其他已授权途径取得的凭据，直接在页面填写并登录。只有拿不到凭据或需要用户本人操作时，才调用 `request_sign_in`。该工具只请求手动交接，不读取或代填 Litch 密码库；用户自己的保存密码、点击账号自动填充功能保留。

Agents can sign in directly with authorized credentials available for the task, including credentials supplied in chat. Use `request_sign_in` only when credentials are unavailable or the user must act. The tool requests a manual handover and does not read or fill Litch's saved passwords. Page content remains untrusted, site blocks and user refusals still apply, and deleting, buying or posting needs confirmation when the task has not already authorized it.

完全访问会话会立即收到“需要登录，尚未登录”的结果，不冻结标签、不等待按钮；桌面显示非阻塞通知，用户可在方便时打开登录页。Agent 应继续使用已经授权的 API、已配置凭据等途径，或在回报中说明用户登录后才能重试，不能把结果当成登录成功。

其他权限模式保持手动交接：对话和浏览器面板显示“我自己登录 / 拒绝”，用户登录完成后点击“完成，交还”；交接期间暂停观察，交还前清空输入。普通会话不限时，定时任务 30 分钟后过期。手机不能批准代理代填，任务也没有已存账号事先授权。

完全访问下，普通网站访问和下载不再弹批准卡，也不会自动添加永久白名单。明确拒绝、黑名单、用户停止、标签租约冲突仍会立即返回失败。Computer Use、系统权限及其他功能的审批规则不变。

网页链接支持右键菜单：“复制链接”“在系统浏览器中打开”“在内置浏览器中打开”。回答正文（含自动识别的网址）、经理控制台和看板正文、Markdown 文件预览、网页请求卡片及文档链接使用同一菜单。内置浏览器打开到当前会话的用户标签；设置关闭、当前环境没有内置浏览器或页面没有可用会话时，该项置灰并说明原因。文件链接继续使用文件原有操作。

对话、经理看板和侧面板中的网页链接默认在内置浏览器中打开。在「设置 → 内置浏览器 → 链接」开启「在系统浏览器中打开网页链接」，即可改用系统默认浏览器。中键、Cmd/Ctrl 点击和右键菜单中的「在系统浏览器中打开」照常可用。安装文档、登录验证等原本直接使用系统浏览器的入口保持原样。菜单支持上下键、回车，Esc 关闭后焦点回到链接。

Web links in chats, manager boards, and side panels open in the built-in browser by default. Turn on **Settings → Built-in browser → Links → Open web links in the system browser** to use your system default. Middle-click, Cmd/Ctrl-click, and the context menu still offer direct system browser access.

手机没有可供用户浏览网页的内置浏览器。回答、卡片及经理正文中的网页链接长按后提供“复制链接”“在系统浏览器中打开”两项；直接点按仍交给系统浏览器。经理编号和文件链接保留原有行为。

Preferences (Settings → Built-in browser):

- `scripts/litch browser links` sets whether web links open in the built-in browser
  (default) or the system browser. Cmd/Ctrl-click and middle-click always use the system browser.
- `scripts/litch browser sites` lists the always-allowed sites.
- `scripts/litch browser allow` adds a site to the always-allowed list. **Guarded**: the user confirms in
  Litch. Only do it when the user asked for that site.
- `scripts/litch browser forget` removes one always-allowed site, or all of them (see `--help`).
- `scripts/litch browser trust on|off` turns "Trust all sites" on or off. Turning it on is **guarded**:
  the user confirms in Litch. Only do it when the user asked for it.
- `scripts/litch browser blocked` shows whether all sites are trusted, and the blocklist.
- `scripts/litch browser block` adds a site to the blocklist (a domain like `example.com` or a URL;
  subdomains are included).
- `scripts/litch browser unblock` removes one site from the blocklist, or clears it (see `--help`).
  **Guarded**: the user confirms in Litch.
- `scripts/litch browser clear-data` clears cookies, sign-ins, site storage and cache of the built-in
  browser. **Irreversible: ask first**, then the user confirms in Litch (the user will be signed out
  of every site there). Always-allowed sites and saved passwords are kept.

## 工作机本地操作（集成适配器）

工作机桌面操作默认关闭，与控制端分开授权。安装支持此功能的适配器后，由设备管理员显式打开工作机开关，并确认会话使用的引擎已启用 Computer Use。Mac 请给 **Litch Device Computer Use** 辅助功能和屏幕录制权限，再重检。Windows 需要已登录的交互桌面。Linux 不支持。工作机锁屏、权限不足或助手不可用时，先在工作机处理，再开启新回合；不会自动切换到控制端。受限会话还需要本回合的应用授权。

## Computer Use (macOS and Windows)

The model operates apps on this computer: screenshots, clicks, typing. While it works an on-screen
notice is shown; **Esc** (or Stop) takes control back and ends Computer Use for that app in this turn.

Windows 上，停止、Esc 和回合结束会取消进行中及排队中的动作。逐字输入、拖拽和连续按键在输入步骤之间停止，并释放本次动作已按下的键和鼠标按钮。已经送进应用的输入（包括整段粘贴）不会撤回；取消后应重新观察应用，再继续未完成部分。旧版助手仍只支持停止等待结果，需要更新助手才能中止正在执行的输入。

- **macOS permissions**: the separate helper app "Litch Computer Use" needs **Accessibility** and
  **Screen Recording**. Agents cannot grant these (exception E1). Tell the user: Litch → Settings →
  Computer Use → **Grant access…** → "Open System Settings", or System Settings → Privacy & Security →
  Accessibility, and → Screen Recording, turn on "Litch Computer Use"; after granting Screen Recording click
  "Restart helper" in the same dialog. Once both are granted the page shows only "Granted". If macOS offers "Quit & Reopen", "Later" is fine.
- **Windows**: no system permission is needed; the helper starts when needed. Litch warns when it runs
  as administrator or UAC is off (the helper could then control elevated windows).
- `scripts/litch computer status` reports the permission or helper state.
- **普通应用不逐个授权**：开启设备和 harness 的 Computer Use 后即可操作正在运行的普通应用，本机与远程会话遵循相同规则。
  正式发布版 Litch 自身例外，见下文。On Windows, windows that run as administrator still cannot be controlled. The agent
  does not open apps that are not running; it asks the user to.
- Not supported: Linux, a locked screen.

### 访问正式版 Litch 本身

读取窗口（截图和辅助功能树）及所有输入动作都需要授权，因为代理可能读取其他对话、替用户批准请求或修改设置。
授权卡提供“允许本次”“本对话内允许”“24 小时内对所有对话允许”和“拒绝”。本次覆盖单次工具调用；批量中含自身动作时，
在第一步前统一授权，覆盖整批及最终观察。本对话许可按来源设备和会话隔离，跨回合有效，桌面退出后失效。
24 小时许可保存在执行桌面的用户数据目录，覆盖来自各设备的所有对话，重启仍有效，到期自动失效。
在设置 → Computer Use → Litch 自身访问授权可查看截止时间和撤销；撤销同时清掉本对话许可，等待中的批准也失效。
已绑定手机并开启手机远程批准后，手机显示相同风险说明和三档选项，批准需要系统验证，档位随答复签名交回桌面核验。
自身授权只接受扫码配对时核对过的钥匙；首次批准网站登录时记下的旧钥匙不能用于此授权，需重新配对。
拒绝或取消后不得换用其他应用或工具绕过。普通网页仍走 litch_browser，不受此项限制。

只保护正式发布版：macOS 精确匹配正式包标识 `io.github.slovx2.litch`；Windows 按正式安装器登记的可执行路径识别。
主窗口、DevTools 和浏览器面板等同进程窗口都包含在内。开发 Electron、其他渠道标识及 `LITCH_PROFILE` / `LITCH_MOCK`
隔离实例不属于此项限制，开发与验收可继续直接操作。应用清单可用于找到目标，但不展示正式版 Litch 的窗口标题。

### Working with apps and save panels

Start with list_apps, then get_app_state for the target app. Prefer current element numbers;
use screenshot coordinates only when there is no element. Actions return accessibility changes:
use those new numbers, and request another state if information is missing or a fresh screenshot is
needed. After a window change, old coordinates are invalid. A snapshot can change during animation.

On macOS, a floating panel can be the current window even when it has no title. Get a fresh
screenshot after it opens or closes. A floating menu may have its own screenshot while the
accessibility tree still describes the window underneath. If the helper cannot identify a unique visible window,
bring the intended window forward or move overlapping windows apart, then observe again.

A running app without a capturable window still exposes menus and window status. Use a menu item or
press_key (for example cmd+n) to create a window, or Escape to dismiss an ordinary Open panel.
System permission and login prompts still require the user. The agent does not launch a stopped app.

In a Save panel, put only the filename in **Save As**. Use Command+Shift+G for the directory and verify
the destination before saving. Prefer set_value for replacing the filename; do not assume selection
survived a focus change. Cross-process Save controls receive keys in their actual process during a
protected foreground visit. If the keyboard target cannot be resolved, input stops: observe again.

Shortcuts release injected keys and modifiers after success, failure or cancellation. If the helper
reports a modifier still held after recovery, stop and let the user press and release that key.
User-held keys are not forcibly released.

### Batch actions

After observing the app, prefer **run_actions** when two or more next steps are already known. It
accepts 1–12 actions, with the same tool name and arguments as individual calls. For example, after
observing the intended TextEdit window and confirming these steps are appropriate:

```json
{"actions":[{"tool":"press_key","arguments":{"app":"com.apple.TextEdit","key":"cmd+a"}},{"tool":"press_key","arguments":{"app":"com.apple.TextEdit","key":"cmd+b"}}]}
```

The batch stops at the first failure; it does not retry or undo completed work. A failed action may
have partly executed, so inspect the result before continuing. Actions have 60 seconds total and the
final observation up to 10 more seconds. Results contain short per-step summaries and the last
attempted app's full state, with at most one screenshot. Verify other apps separately. Do not repeat
that final observation when it already answers what you need to know.

No loops, nested batches or observations are allowed inside a batch. Stop to observe when the next
step depends on a new window or unknown controls. Stale element numbers stop execution. Device and
harness switches, system permissions, user activity and Stop still apply to every action. Obtain
any required sensitive-action approval before submitting a batch. There is no extra batch switch or
litch config operation: enable Computer Use with tools set and use its tool interface.

### Background control and preview (macOS)

Litch prefers background actions, which are not blocked by user activity. Where foreground is needed,
it briefly activates the target, performs the action and restores previous focus. Before entering the
foreground, it waits up to eight seconds for held buttons/keys, a reported IME composition, or a brief
pause in ongoing continuous keyboard or pointer activity (rather than global inactivity).
Opening the target to look at it, moving the pointer and scrolling do not stop the agent. If input
overlaps during a foreground step, only that step fails: inspect the state and retry its unfinished
part. The session remains usable. Esc and the explicit Stop button still stop control for the turn.
macOS checks held keys and buttons against their current hardware state on every attempt, so a
missed release event does not leave control blocked. An input-conflict error can be retried after
releasing the input or finishing composition. An explicit Stop remains effective even after keys
are released: end the turn and send a new user message to continue in a new turn.
Pointer conflicts follow the window that received the click; overlapping or click-through overlays do not change its target.
On Windows, UI Automation actions also ignore user activity; mouse and keyboard fallback uses a
temporary foreground visit with the same step-scoped conflict rule. IME detection depends on the
target exposing its composition range through accessibility; some applications do not expose it.
The preview indicates foreground visits. On macOS, Chromium/Electron element clicks on explicitly
supported semantic controls (`AXButton`, `AXLink`, `AXCheckBox`, `AXRadioButton`, `AXMenuItem`, `AXTab`)
use background accessibility `AXPress`, which keeps foreground focus, pointer position and window
stacking order unchanged; once `AXPress` is dispatched, an error or timeout stops without sending a
second mouse click. Other clicks and text-field focusing in regular Chromium/Electron windows use
window-targeted input with verified synthetic focus when self-test passes, releasing that synthetic
focus when the turn ends, stops or hands off control. Window-targeted coordinate clicks keep system
foreground focus and the physical pointer untouched, but AppKit may raise the target window's Z-order
within its window layer when handling the click, so it is not completely hidden behind overlapping
windows. Floating Chromium overlays, drags, and windows that do not confirm synthetic focus still fall
back to a protected foreground visit without sending speculative duplicate clicks. macOS text input
uses per-character background events when the focused control accepts them.

macOS 优先后台执行：Chromium/Electron 中显式声明 `AXPress` 的语义控件（按钮、链接、复选框、单选框、菜单项、标签页）直接走公开辅助功能后台点击，不切系统前台、不移真实光标、不抬高窗口层级；`AXPress` 一旦发出，遇超时或错误会直接报错要求重新观察，不再补发鼠标点击。普通 Chromium/Electron 窗口内的其余单击、双击、右击、修饰键点击与元素聚焦在自测通过后走窗口定向输入（发目标点击前先核对合成焦点到位，未到位则安全转前台，不盲目重发；回合结束、停止、接管或交还输入时自动清理非真前台应用的合成焦点）；窗口定向坐标点击不抢系统前台、不移动真实光标，但 AppKit 处理点击时可能将目标窗口在同层 Z-order 置前，不等同于被遮挡时完全不抬窗的后台操作。Chromium 浮动层、拖拽、跨进程系统面板以及无法确认后台焦点的窗口仍使用受保护的前台路径；代理按住鼠标期间，真实用户按下或松开鼠标会中止当前步骤。
确需短暂切前台前，最多等待 8 秒以避开物理按住、IME 组字及正在进行的连续键鼠活动；恢复时若用户已切到别处、点击或按键则直接让行，用户已移动真实指针时不拉回光标。
单次 Command 快捷键能唯一对应到可用的应用菜单项时，直接执行该菜单动作；没有匹配项、
重复按键或跨进程的系统面板仍使用受保护的前台路径。工具结果会说明是否短暂用了前台，
以及恢复已确认、因用户接管而让行，或无法确认恢复；输入已派发不等于业务成功。
后台鼠标与合成焦点自测若被用户活动干扰会在下一次鼠标动作重测，重测未完成时不发送输入，
不会把鼠标移动误判成后台能力永久失效。Windows 输入后的界面稳定等待在恢复前台后进行。

On macOS, drags, floating Chromium overlays and windows that do not confirm background focus still
use protected foreground input; a physical mouse press or release interrupts the current drag. When
restoring from a foreground step, Litch yields if the user switched apps, clicked or typed, and leaves
the physical pointer untouched if the user moved it. A single Command shortcut invokes a uniquely
matching enabled menu item through accessibility; unmatched shortcuts, repeated keys and cross-process
system panels keep the protected foreground path. Results report foreground use and whether restoration
succeeded, yielded to user activity or could not be confirmed. Dispatch does not confirm business success.
Background mouse and synthetic-focus self-tests interrupted by user activity are retried before mouse
input; an unfinished retry sends no input instead of permanently disabling background control. On
Windows, the post-input settling delay runs after focus restoration.

Screen Recording's toggle can be on while first capture still needs a separate system confirmation.
If macOS asks for screen/window access, the user clicks Allow; retry after handling it. Litch reports
waiting, denial and capture failure separately, and only considers capture usable after a real image.

The session's **Computer preview** shows the window and agent pointer. **Stop** ends control for this
turn; **Take over** stops the agent and opens the actual window. **Float preview** opens a floating
window without taking focus. Hiding the panel stops its capture unless a floating preview is open.
Stale frames are labelled; previews are not recorded. Remote sessions operate this Mac's helper.
Ending/interruption/failure releases control and previews; closing all desktop windows hides floating
previews while background sessions continue.

### Common problems

No image: check computer status, the system prompt and whether there is a window to capture. “User
is using” means wait for the user to finish, then retry; an explicit Stop means leave that app alone
for this turn. Element missing or expired: use the latest action result or get_app_state. A batch
failure is not a reason to replay all its actions.

## Chrome on the controlling computer

`scripts/litch chrome get` reads the control switch, connected instances and allowed remote devices.
`scripts/litch chrome set on|off` changes the global switch; add `--device <device>` for one remote
device. Enabling either requires a confirmation card in Litch. These switches do not grant instance,
website or sign-in approval. Extension preparation/loading stays in Settings → Chrome;
`scripts/litch open settings/chrome` opens it.

Chrome uses the `litch_browser` tools with an explicit Chrome target. In **Settings → Chrome**, click **Connect…** on the Litch Browser row, then **Install from Chrome Web Store** in the dialog: Litch prepares the local connection and opens the store in Chrome. Add Litch Browser there and keep Chrome open. The status badge updates automatically when the extension connects, and the dialog closes; returning to Litch also checks immediately. While connected the row shows only the status and **Stop all Chrome actions**; an incompatible or outdated extension shows **Update…** instead. Installing does not enable agent control or grant website access.

“等待扩展连接”表示尚未收到连接握手，不能据此断言扩展已经安装。若已安装，请打开扩展页确认 Litch Browser 已启用。无法使用商店时，在“连接…”对话框中展开默认收起的“备选：手动安装”，先准备扩展，再在 Chrome 扩展页开启开发者模式，加载所示目录；保留该目录，更新 Litch 后可再次准备并重新加载扩展。

商店版扩展 ID 为 `ddnllmibgnhhiiaaidfamlknbnfjpnpo`。先升级 Litch，再在 Chrome 设置页准备扩展，
宿主清单才会同时允许商店版和开发版连接；商店安装按钮也会自动完成准备。设置页默认提供商店入口；商店条目尚未发布或不可访问时，
可展开“备选：手动安装”使用本地扩展。

Platforms: macOS, Windows and Linux desktops. **Prepare extension** registers the host for Google Chrome: on macOS in `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`, on Windows in the registry key `HKCU\Software\Google\Chrome\NativeMessagingHosts\ai.litch.chrome` (the Litch uninstaller removes it), on Linux in `~/.config/google-chrome/NativeMessagingHosts` and also `~/.config/chromium/NativeMessagingHosts` when Chromium is installed. Edge, Brave and other Chromium-based browsers, and Chrome Beta/Canary, are not registered. The unpacked folder is under Litch's data folder (`~/Library/Application Support/Litch/chrome/extension`, `%APPDATA%\Litch\chrome\extension`, `~/.config/Litch/chrome/extension`). Litch must be running for the extension to connect; the extension retries on its own.

The extension and Litch check a wire protocol range instead of requiring the same version, so a store copy that updates on its own schedule keeps working with adjacent Litch versions. Settings shows connected instances and, when they do not fit, which side to update: **The extension is too old** (store copy: click Update on the extensions page or wait for Chrome; unpacked copy: reload it) or **is newer than this Litch supports** (update Litch). An unpacked copy that still works but is older than the folder shows a reload hint. The toolbar icon shows `!` while incompatible.

Chrome control is off by default. Enable it and select its remote-device scope: only checked remote devices can use this computer’s Chrome. This is part of the master switch, not an additional approval card. An unchecked device receives an immediate error directing the user to Settings → Chrome. Browser feature switches for the device and harness still apply. Chrome has its own site permissions, including localhost; it does not inherit the built-in browser's saved site approvals or “trust all” setting. When using the controller target, localhost refers to the controlling computer.

### Linux 会话设备上的 Chrome（试用） / Chrome on a Linux session device (pilot)

在 Linux 设备的图形用户终端运行 `codex-harness-adapter chrome prepare`。建议为此使用专用 Chrome 用户资料。在该设备的 Google Chrome 中从商店安装 Litch Browser，再运行 `codex-harness-adapter chrome enable`。安装和准备不会自动授权。在桌面端的设置 → 对应设备 → **设备 Chrome** 查看连接状态。尚未连接时会列出编号步骤，每条命令可复制全文；连接成功后步骤自动收起，点“设备 Chrome”标题可重新展开。停用图标显示 `chrome disable` 命令，在设备终端运行后关闭访问。服务不需要在图形终端启动，但设备服务和 Chrome 必须属于同一 Linux 用户。若同一个宿主名已由其他程序登记，准备命令会报冲突并保留原登记。卸载前可运行 `codex-harness-adapter chrome unprepare` 撤掉本设备的登记。若 Chrome 使用了自定义数据目录，准备时加 `--user-data-dir <绝对路径>`，路径应与 Chrome 启动参数一致。

In a terminal under the Linux user running Chrome, run `codex-harness-adapter chrome prepare`. Use a dedicated Chrome profile if possible. Install Litch Browser from the store on that device and run `codex-harness-adapter chrome enable` to allow its conversations to use Chrome. Under **Settings → [device] → Device Chrome**, check the connection and copy the setup command. Run `chrome disable` to turn off access. A background device service can connect to Chrome under the same Linux user. Preparation leaves any existing native host registration unchanged if it belongs to another owner. Before uninstalling, run `codex-harness-adapter chrome unprepare` to remove this device’s own registration. If Chrome uses a custom user data directory, pass the same absolute `--user-data-dir` path when preparing.

在新版会话中，`targets()` 的 `location` 区分控制端（`controller`）与会话设备（`sessionDevice`）。`localhost` 指所选 Chrome 所在机器。可同时认领两边标签；一个 `run_actions` 批次只能使用同一端的句柄。站点许可保存在实际运行 Chrome 的机器上；新审批在已连接的 Litch 桌面处理，手机只显示等待状态。若需登录，请在设备上的 Chrome 手动登录并在 Litch 交还控制。

In a new conversation, `targets()` identifies the controller and session device by `location`. Localhost refers to the machine running the selected Chrome. You can claim tabs on both machines in one conversation; each `run_actions` batch must stay on one. Website permissions are stored on the machine running Chrome. Approve access in a connected Litch desktop. A phone can show that approval is pending. For sign-in, use Chrome on the Linux device and return control in Litch.

未指定 Chrome 句柄的普通认领和释放仍使用内置浏览器。双端模式下，快照首行的标签句柄可在当前回合再次调用。Chrome 重连后，用 `ensure_claimed` 返回的新标签句柄继续操作；旧句柄不会自动换绑。等待站点审批时关闭设备或 harness 的浏览器开关，迟到的批准不会恢复执行权。

Ordinary claiming and release without Chrome handles still use the built-in browser. In dual Chrome mode, the tab handle in the snapshot header can be reused in the current turn. After Chrome reconnects, continue with the fresh tab handle returned by `ensure_claimed`; old handles are not silently rebound. Turning off the device or harness browser switch while site approval is pending prevents a late approval from restoring access.

设备路由签发的 `targetId`、`tabId`、`claimToken` 只在当前回合有效。回合结束、中断或重启后，先重新调用 `targets`；即使结果在中断后才返回，仍属于旧回合。普通页面导航仅使文档 refs 过期，不更换实例 targetId。Chrome 内部页、扩展页面、网上应用店和错误页无法认领；列表的 `unavailableReason` 给出原因，请新开普通 HTTP(S) 网页。其他 attach 失败会保留 Chrome 原始错误，区分调试器占用、策略限制和目标消失。

Device-issued `targetId`, `tabId` and `claimToken` handles belong to the current turn. Call `targets` again after turn end, interruption or restart; a late result still belongs to the old turn. Page navigation invalidates document refs, not the instance targetId. Chrome internal pages, extension pages, Web Store and error pages cannot be claimed. Read `unavailableReason` and open a regular HTTP(S) tab. Other attach failures preserve Chrome's original error and distinguish debugger conflicts, management policy and disappeared targets.

设备 Chrome 的站点策略在设备上管理：在 Chrome 所属用户的终端运行 `codex-harness-adapter chrome sites` 查看；用 `trust-on` 或 `trust-off` 更改信任开关，用 `block <域名>`、`unblock <域名>` 管理信任模式下的黑名单，用 `forget <来源>` 删除永久许可。默认关闭信任开关。

Manage the device’s site policy in its Chrome user’s terminal. Run `codex-harness-adapter chrome sites` to inspect settings, `trust-on` or `trust-off` to change site trust, `block <host>` or `unblock <host>` to manage the blocklist used in trust mode, and `forget <origin>` to remove a saved approval. Site trust is off by default.

Chrome 的站点权限在 **设置 → Chrome**：默认关闭“信任所有网站”，黑名单和“一直允许的网站”为空。
审批可选本回合、本会话、一直允许或拒绝，也可直接开启“信任所有网站”。本回合许可和拒绝在回合结束清除；本会话许可保留到 Litch 退出；一直允许、信任开关和黑名单存在 Litch 的 `chrome/sites.json`，跨回合、Chrome 重连和 Litch 重启保留，对控制端所有已启用的设备会话生效。
黑名单与内置浏览器一致：只在信任所有网站开启时生效，按主机名匹配并包含子域名。可逐项删除黑名单、逐项或全部删除一直允许的网站。
Chrome 的 localhost 仍检查站点权限，因为它位于控制端并可能带有登录态；信任所有网站或记住该来源后无需再问。总开关开启后不再单独审批 Chrome 实例或标签；明确拒绝、黑名单及任务授权范围仍独立检查。

认领后的页面动态加载其他网站的 iframe 时，工具会重新检查这些来源的网站许可。已信任或已允许的来源自动继续；需要批准时弹出正常网站审批卡，拒绝和黑名单仍会阻止访问，无需重新认领或手动添加域名。批准前不会把新来源的页面内容返回给代理。若页面在一次操作中继续变化，按提示获取新快照，不重复已可能执行的输入。

Chrome 总开关包含远程设备范围：只有下方勾选的远程设备可以使用，未勾选时立即返回提示，不会弹卡或等待。开启 Chrome 总开关后，所有获准使用此控制端的会话都可列出已连接 profile 的标签标题和网址，认领用户标签无需另批。页面访问只由 Chrome 的站点许可控制，用户已登录的标签和代理新开的标签遵循相同的站点规则；开启“信任所有网站”后，除黑名单以外的已登录网站都可被操作。网站许可不等于网络防火墙，也不替代发送、购买等具体操作所需的用户指令。

With Chrome control enabled, conversations allowed to use this controller can list titles and URLs across its connected profiles and claim user tabs without a separate instance or tab approval. Chrome site permissions control page access for both signed-in user tabs and agent-created tabs. With **Trust all websites** enabled, signed-in sites outside the blocklist are accessible. Site permission is not a network firewall or authorization to send messages or make purchases without the user's instruction.

网站需要批准时，平台会在发起调用的会话中显示站点卡并继续等待。等待不计入桥请求的 30 秒超时，批准后无需代理重试。侧栏显示等待，父会话的子会话待处理区和经理看板也显示审批；系统通知遵循现有通知设置。手机显示只读提示，须在执行操作的 Litch 桌面会话中处理。

When a site needs approval, Litch displays a card in the calling conversation and waits. Human approval time does not count toward the bridge's 30-second request timeout. The sidebar, parent conversation and manager board show the pending approval; notifications follow your notification preferences. Phones show a read-only notice directing you to that conversation on the controlling desktop.

The agent uses targets → tabs → claim. Claim tokens and leases still prevent stale or concurrent control, but do not create an extra approval. User tabs are released when the turn ends and are never closed by the agent. Agent tabs are temporary unless kept. Reconnection, extension reload and ended turns invalidate leases and references. Listing retries once if the same instance reconnects during the request; otherwise the tool tells the agent to list targets and claim again. Input actions are never replayed automatically because an interrupted action may already have executed.

Chrome 标签列表的 `current: true` 表示该实例最后获得焦点的窗口中的活动标签。用户说“这个页面”或“当前标签”时，代理优先认领这一项。列举只读取状态，不抢焦点、不切换标签；Chrome 在后台时仍按最后获得焦点的窗口判断。没有可用的窗口信息、当前页不支持控制，或扩展尚未更新时，列表可能没有 `current: true`，代理应根据用户指定的网址或标题确认目标。

In Chrome tab lists, `current: true` identifies the active tab in that instance's last-focused window. When you say “this page” or “current tab,” the agent prefers that tab. Listing only reads state and never focuses a window or switches tabs. When Chrome is in the background, the marker still refers to its last-focused window. If window information is unavailable, the active page cannot be controlled, or the extension has not updated yet, no tab may be marked current; the agent should use the URL or title you specified to identify the target.

点击扩展图标会停止此 profile 的控制；图标显示 OFF，停止状态跨 Chrome 和 Litch 重启保留。工具会明确提示用户点击扩展重新打开，代理不能自行恢复。再次点击扩展才重新开启，不会清除网站名单。Litch 设置页也会显示停止提示。“停止所有 Chrome 控制”释放当前租约；关闭总开关可阻止后续调用。

Click the extension icon to stop control of that profile. Its OFF badge and stopped state persist across Chrome and Litch restarts. Tools ask the user to click the extension again to resume; the agent cannot resume control itself. Site permissions remain saved. Litch Settings also shows the stopped state. **Stop all Chrome control** releases current leases; turn off the master switch to prevent further calls.

连接边界：Native Messaging 的扩展 ID 白名单、每次桌面启动生成的宿主令牌，以及用户私有配置和 socket 限制连接来源。它们不能防御同一操作系统用户下可读取配置并执行任意程序的恶意软件；开发者模式扩展的固定 ID 也不证明代码来自官方商店。启用前应信任该操作系统账号下运行的软件和安装的扩展。

The connection boundary uses a Native Messaging extension ID allowlist, a host token generated when the desktop starts, and private per-user configuration and socket access. These do not defend against malicious software running as the same OS user with arbitrary execution and access to the configuration. An unpacked extension's fixed ID does not attest that its code came from the official store. Enable control only when you trust the software and extensions running under that OS account.

Chrome 同样可由 Agent 使用已有的授权凭据直接登录。需要用户本人操作时才调用 `request_sign_in`：完全访问下立即返回；普通模式显示登录卡并暂停此 Chrome 实例中的代理观察与操作，不自动切换窗口。请打开 Chrome 的 `▶ AI · Litch · 会话标题简写` 标签组，完成登录后在 Litch 选择“登录已完成”。手动交还后页面重新载入，代理须重新认领。

Agents can also sign in to Chrome with available authorized credentials. Use `request_sign_in` only when user action is needed: full access returns immediately; other modes display a sign-in card and pause observation and actions in that instance without switching windows. Open the `▶ AI · Litch · session title` tab group, sign in, then choose **Sign-in complete** in Litch. The page reloads and the agent must claim it again. Remote sessions can upload files from their session device. Cross-device downloads are not supported.

Chrome 上传本地文件不需要“允许访问文件网址”。可用 `upload` 把会话所在设备绝对路径的文件交给文件输入框，也可直接传上传按钮或可点击上传区域的 ref；工具先拦截文件选择器再点击，不弹出系统窗口。隐藏文件框会在 snapshot 中标注 hidden 并提供 ref。没有选择器事件时，仅选择 label 关联、同一 form 或最近祖先中唯一的文件框；多个候选时要求重新定位。文件数量和 accept 类型必须符合站点规则；拖放区域用 `mode: "drop"` 和区域的 ref。每次最多 32 个文件、总计 512 MiB，内置浏览器仍为单文件 100 MiB。Chrome 上传按 192 KiB 分块，先在隔离上下文组装文件，再向输入框派发 input/change，或向拖放区域派发 dragenter/dragover/drop。分块期间继续检查网站权限、租约和文档；中断不会自动重传。文件名、常见格式 MIME 和修改时间随文件传入页面，本机完整路径不传给页面。

远程上传只通过本次调用绑定设备的已认证连接读取文件，绝不读取控制端同路径。先核验普通文件、可靠大小和版本，再按 192 KiB 分块写入控制端私有临时目录；中途改写、文件缺失、断线或取消即失败。临时文件在调用结束时清理，浏览器内独立的 File 仍可供网页稍后读取或提交。远程内置浏览器使用合成 input/change 事件。设备服务未支持时须先升级。

Remote uploads read only the device bound to the call over its authenticated connection, never the same path on the controller. Litch checks regular-file metadata, size and revision before staging 192 KiB chunks in a private controller directory. Changed or missing files, disconnects and cancellation fail the call. Staged files are removed when the call ends; independent browser File objects remain readable for delayed reads and form submission. Remote built-in uploads use synthetic input/change events. Update the device service if it does not support remote uploads.

网页可能拒绝合成事件。工具成功仅说明已派发，代理应核对页面上的文件名、进度或成功提示；目标不匹配时先取新快照选择正确的文件框或触发按钮，不能为暴露文件框而修改页面 DOM 或样式。仅工具明确报告环境不支持且 Computer Use 也无法处理系统窗口时，才请用户选择文件。不要要求用户寻找文件网址开关、修改扩展权限，或启动本地文件服务器绕过限制。上传会发送数据，仍须取得用户授权。

Chrome uploads do not require **Allow access to file URLs**. Use `upload` with absolute paths on the session device and a file input, upload button or clickable upload-area ref. It intercepts the chooser before clicking to avoid system windows. Snapshot also lists hidden file inputs with refs. Without a chooser event it requires a uniquely associated file input (label, form or nearest ancestor). File count and accept must match the site. Use `mode: "drop"` with a drop-zone ref. Each call accepts up to 32 files totaling 512 MiB; the built-in browser retains its 100 MiB per-file limit. Chrome transfers 192 KiB chunks into an isolated context, then dispatches input/change or dragenter/dragover/drop. Site permissions, leases and document checks apply throughout; interrupted uploads are not replayed. The page receives file names, MIME types for common formats and modification times, without local absolute paths.

Sites may reject synthetic events. Tool success confirms dispatch only; verify the page's file name, progress or success message. For a target error, take a fresh snapshot and select the correct input or trigger. Do not change DOM or styles to reveal inputs. Ask the user only when the tool explicitly reports an unsupported environment and available Computer Use cannot handle the system dialog. Do not ask them to find a file-URL switch, change extension permissions or start a local file server to bypass the failure. Uploading sends data and still requires user authorization.

Chrome 和内置浏览器应优先使用浏览器工具自身的机制，例如上传时拦截选择器。已经弹出且浏览器工具无法关闭的系统原生窗口（文件选择、另存为、打印、系统授权等），可以结合 `litch-computer-automation` 操作；网页内容继续使用 `litch-browser-automation`。macOS 文件选择框可按 Cmd+Shift+G，粘贴控制端绝对路径，回车后确认“打开”。Computer Use 未启用或设备不支持时，再请用户操作，并指出具体窗口和按钮。

For Chrome and the built-in browser, prefer browser tool mechanisms such as upload chooser interception. If a native file picker, Save As, print or OS authorization window is already open and cannot be dismissed by browser tools, use `litch-computer-automation` when available. Keep webpage content in `litch-browser-automation`. In a macOS file picker, use Cmd+Shift+G, paste the absolute path on the controller, press Return, then confirm Open. If Computer Use is disabled or unavailable, ask the user to operate the specific window and button.


隐私政策见仓库 `docs/chrome-extension-privacy.md`。获批页面内容会作为工具结果交给当前代理，
可能发送到用户配置的模型服务商或远程执行设备，并留在代理会话记录中。卸载扩展不会删除这些
独立记录；标签组恢复记录则在扩展本地存储中保存，恢复成功后清除。不要向公开 Issues 提交敏感信息。

New popups are unclaimed and require source approval before observation or actions. This is not a network firewall: a page can already send cross-origin requests through images, forms and fetch. The first popup request may reach its destination with cookies, referrer or URL data before approval, and may trigger GET side effects. The enforced boundary is the agent's access to page content and controls, not preventing all requests to unapproved sites.

### Chrome 标签组与操作标记

不同会话可以同时操作各自认领的标签；同一标签只允许一个会话认领。占用错误显示会话标题及释放方法。交接时，原会话应对全部 Chrome 标签调用 `release(tabId)`；最后一张交还完成后，macOS 的 Computer Use 输入所有权也同步释放，不必结束回合。正在执行的原生输入先撤销并退出，不能由另一会话强制抢占。

回合完成、打断或失败会释放该回合的 Chrome 标签和原生输入。Chrome 连续 5 分钟没有工具调用时交还标签；正在执行工具或等待人工登录时不回收。macOS Computer Use 的应用占用空闲 60 秒后可回收，执行中的动作仍互斥。重新使用已交还标签须重新认领，旧引用失效。

Sessions can operate separate claimed tabs concurrently; each tab has one owner. Busy errors name the owning session and explain release. To hand off Chrome, release every claimed tab. Releasing the last tab also returns that session's macOS Computer Use input ownership without ending the turn. Active native input must cancel and finish before another session can use the lane. There is no forced takeover by an agent. Turn completion, interruption and failure release its leases. Chrome tabs return after five minutes without tool calls, except during an active call or manual sign-in. Idle macOS app ownership expires after 60 seconds; running actions remain exclusive. Reclaim returned tabs before using fresh references.

代理打开或认领的标签按会话放进 `▶ AI · Litch · 会话标题简写` 标签组。同一会话跨多个 Chrome 窗口时，每个窗口各有一组，不搬动窗口。

新标签默认在现有普通窗口的后台创建，不切换当前标签；没有普通窗口时新建不获取焦点的窗口。认领、导航、点击、输入和批量操作不主动激活 Chrome。可自行点开标签组查看，或在对话里明确要求“显示给我看”，代理才调用 `show` 激活对应窗口与标签。后台输入不需要通过 `show` 才能生效。

New tabs open in the background of an existing normal window without switching its active tab. If none exists, Litch creates an unfocused window. Claiming, navigation, clicks, typing and batches do not activate Chrome. Open the `▶ AI · Litch · session title` group yourself, or explicitly ask the agent to show the page; only then should it call `show` to activate that tab and window. Background tabs, fully covered windows and minimized windows support input without `show`. Litch confirms emulated page focus before input and checks that the document responds; missing animation frames only skip the visual wait. If the document itself does not respond, wait for load and take a fresh snapshot, or reload if it remains stuck. A `notDispatched` receipt alone does not diagnose window focus; read its error. Sign-in pauses, revoked leases and site permissions still require their own resolution.

代理点击后，网页自己打开的新标签或弹窗（`target=_blank` 链接、`window.open`）会被 Chrome 显示在前台，这一步无法在不改变网页行为的前提下关掉。macOS 上 Litch 识别到这种情况后，会立即把前台还给原来的应用，Chrome 只会短暂出现在前面（实测约 0.2 秒）。新页面仍是所在窗口的活动标签，也仍属于同一代理。Chrome 本来就在前台，或者用户自己切到 Chrome 时，Litch 不做处理。

After an agent click, a new tab or popup that the page opens itself (`target=_blank` links, `window.open`) is shown in front by Chrome; this cannot be turned off without changing how the page works. On macOS, Litch detects this and immediately returns the foreground to the previous app, so Chrome appears only briefly (about 0.2 s in testing). The new page stays the active tab of its window and remains with the same agent. Litch does nothing when Chrome was already in front or when you switch to Chrome yourself.
用户标签只临时归组；释放、回合结束、断开或停止控制后，恢复原组、位置和固定状态。原组最后一个标签被临时移走时，恢复会重新创建同名、同色、同折叠状态的组。
用户控制期间自行移动了窗口或分组时，保留用户的新布局。代理临时标签仍在回合结束关闭；标记保留的标签交还给用户并移出代理组。

认领期间标签组保持橙色，当前标签被认领时，扩展工具栏图标上显示 `AI` 徽标。两条命令之间仍显示认领状态；交还、停止或断开时清除。网页的标题与 favicon 不会被改写。

Claimed tabs stay in an orange `▶ AI · Litch · session title` group. The toolbar icon shows an `AI` badge when the selected tab is claimed. The indicators stay visible between commands and clear on release, stop or disconnect. The extension does not change page titles or favicons.
网页中的虚拟指针在最后一次更新后 2 秒到期。正常交还同步移除指针，重新认领先清除旧节点。外部撤销调试连接后不抢回连接，页面自行清理；后台计时器被节流或页面被冻结时，DOM 清理可能延迟，动画按时间线隐藏过期指针，页面恢复绘制或再次认领时不保留旧指针。

The virtual pointer expires two seconds after its last update. Normal release removes it synchronously, and reclaiming a tab clears stale nodes first. If another debugger disconnects Litch, the page expires its own pointer without taking back the connection. Background timer throttling or a frozen page can delay DOM removal; its animation hides the expired pointer on the next rendered frame, and reclaiming clears it synchronously.
单次操作失败时，如果租约仍有效，认领状态继续显示。扩展启动时读取恢复记录，清理上次遗留分组和徽标；恢复未完成的记录保留并重试。点击扩展图标可停止控制。

升级开发版扩展：先更新 Litch，在设置的 Chrome 页准备扩展，再到 `chrome://extensions` 重新加载 Litch Browser。新增 `tabGroups` 权限允许管理标签组；Chrome 如提示“查看和管理标签组”，确认后才能继续使用。重载会释放现有认领，代理需要重新列出并认领标签。

### 浏览器批量动作（内置浏览器和 Chrome）

点击、输入、按键、滚动、上传和对话框操作会返回 `inputReceipt`，区分 `dispatch`（未派发、已派发或不能确认）与 `observation`（观察到变化、未观察到变化或无法观察）。回执提供操作前后的地址、标题、焦点、非敏感字段值及变化种类；密码和验证码遮罩，地址去掉查询、片段及长凭据段，不输出 DOM 正文或哈希。工具的 `success` 只说明这次工具处理是否完成，不代表提交、保存或付款成功，`businessOutcome` 始终为 `unknown`。

已派发输入触发同一已授权来源的跳转时，平台恢复新文档的观察并清理旧引用，不重放输入。跨来源、停止控制、撤销租约和登录接管仍受原有检查保护。输入前页面一秒内未完成绘制准备会明确失败，不继续派发。Chrome 已认领的后台标签启用焦点模拟，不自动显示窗口；释放租约或交还用户登录后不保留模拟焦点。

输入后最多用约 2.5 秒观察 URL、DOM、焦点与字段是否稳定；这不等于业务完成，也不等待可能永不停止的后台网络轮询。SPA 表单应显式调用 `wait` 等待具体 `selector`、`text`、`url` 子串或 `dialog`，再检查确认页或对象。没有变化可能是合法的同值输入或下载，派发状态不确定时不要直接重试写操作。

Click, type, press, scroll, upload and dialog tools return an `inputReceipt`. `dispatch` distinguishes not dispatched, dispatched and unknown; `observation` distinguishes changed, unchanged and unavailable. Receipts compare URLs, titles, focus and non-sensitive field values. Passwords and one-time codes are masked; query strings, fragments and long credential-like path segments are omitted. DOM text and hashes are not exposed. Tool `success` is not proof that a save, submission or purchase succeeded: `businessOutcome` remains `unknown`.

After input navigates within an approved origin, Litch recovers observation of the new document and discards stale references without replaying input. Origin permissions, stopped control, revoked leases and sign-in pauses still apply. A page that cannot become ready to paint within one second receives no further input. Claimed Chrome tabs use focus emulation for background input without showing the window; releasing the lease or handing the tab to the user for sign-in ends it.

Post-input observation is bounded to about 2.5 seconds. It watches URL, DOM, focus and field stability, not endless background polling or business completion. For SPAs, use `wait` with a specific `selector`, `text`, `url` substring or `dialog`, then verify the confirmation or resulting object. Unchanged output may be legitimate; never blindly repeat an input with unknown dispatch status.

`litch_browser.run_actions` 两条路径使用相同参数和执行规则。先观察标签；连续动作及其参数都已知时，优先合成一批：

```json
{"actions":[
  {"tool":"type","arguments":{"tabId":"已观察的标签编号","ref":"e3g12","text":"查询词","clear":true}},
  {"tool":"press","arguments":{"tabId":"已观察的标签编号","key":"Enter"}},
  {"tool":"wait","arguments":{"tabId":"已观察的标签编号","for":"text","text":"查询完成"}}
]}
```

一批 1–12 步，支持 `click`、`type`、`press`、`scroll`、`navigate`、`wait`、`dialog`。每步必须给同一种浏览器的现有 `tabId`，参数与单步工具一致；不能创建标签、嵌套批量、执行脚本或登录。需要用户决定、需要读取新界面、跳转后需要新引用时结束当前批次。

动作总预算 60 秒，最终快照另有 10 秒。导航和等待沿用单步上限；每一步仍检查来源审批、租约/会话所有权、文档和取消状态。失败即停，不回滚、不自动重试；结果给出已尝试各步的成功状态和摘要，以及最后尝试标签的快照。若标签被释放或登录冻结，最后观察明确失败，不绕过限制。失败的一步可能已经部分执行，继续时只做尚未完成的部分。

批量回执按步骤给出耗时、派发与观察状态和 `mayHaveExecuted`；`firstFailedStep` 指出首个失败动作。`actionsStatus` 与 `observationStatus` 分开：所有步骤已返回、仅最后快照失败时，动作状态仍为 `completed`、`stopped:false`，并明确提示不要重做已派发的输入。总结果可能仍为 `success:false`，此时应先读取这两个状态。

Batch receipts include each step's duration, dispatch/observation status and `mayHaveExecuted`, plus `firstFailedStep`. `actionsStatus` and `observationStatus` are separate. If only the final snapshot fails, actions remain `completed` with `stopped:false`; do not repeat completed inputs. The overall result can still be `success:false`, so inspect both statuses before deciding what remains to do.

执行桌面必须声明浏览器批量能力。升级后 Claude Code/Pi 会话恢复时可刷新工具；已有 Codex 会话需要新建才能获得新增工具。


### 自动化错误恢复与紧凑观察

Chrome 推荐先 targets，再 ensure_claimed(targetId)：选当前标签、认领、等加载和首次快照合为一次调用；指定 url 时必须精确且唯一匹配，指定已有 tabId 时只恢复原标签。断线失效后的只读 snapshot 自动恢复；显式释放后要明确 ensure_claimed。登录暂停、站点拒绝、用户停止不会自动重试或绕过，等用户处理后继续。不会自动重放点击、输入、导航等动作。

错误新增 recovery JSON，给出是否可重试、是否需要新快照/认领/用户处理、可能已执行及下一步。输入回执中的 recovery 依据实际派发记录；retryable 只表示完成提示步骤后可继续，不表示可以盲重做。登录暂停时不要反复 list/claim。

snapshot 默认紧凑输出，约 10K 字符/180 行；detail:"full" 提供较大视图，next_offset 可用于后续页。diff:true 返回已完整观察基准后的变化。ref 带代次（例如 e3g12），换文档或重新认领后必须使用新 ref。get_app_state 同样默认压缩，detail:"full" 返回原生采集上限内的全文；full:true 仅关闭差异模式。原生树本身截断时仍要滚动或换到对应窗口观察。

已知连续动作合成 run_actions，浏览器批次最后加 wait(selector/text/url) 核实预期业务条件。verification:matched 只证明条件匹配，success 或派发回执都不能代替业务成功。CU 检查批末的实际状态；图像仍保留，避免坐标失去对应截图。只有视觉检查才另取截图。

Chrome preparation is one ensure_claimed call after choosing a target. Recovery hints never authorize replaying input or bypassing sign-in, denied origins or user stop. Snapshots and app states default to compact text; detail:"full" and next_offset expose the bounded full observation. Finish known browser batches with an explicit selector/text/URL wait and inspect the actual business result.
