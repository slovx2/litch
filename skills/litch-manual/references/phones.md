# Phones (Android and iOS, pairing by QR code)

消息输入框占满添加按钮与右侧操作键之间的空间；空闲、运行中插话与讨论追问都随内容增高，达到上限后在框内滚动，清空后恢复。经理议题的评论、决策补充说明和“请你做”的回复也按此规则显示；重新打开草稿时按已有内容恢复高度。

The message field fills the space between the add button and the actions on the right. Idle messages, mid-turn input, and discussion questions grow with their content, scroll within the field at the height limit, and shrink when cleared. Manager issue comments, decision notes and request replies follow the same rule; reopening a draft restores the height needed for its content.

iOS 手机设置的“关于”提供“隐私政策”和“支持与反馈”，在系统浏览器打开公开页面。
iOS 的更新由 App Store 或 TestFlight 管理。隐私查询、删除请求及内容举报发至 admin@datawake.cc。
设置中的“反馈或举报内容”打开邮件，“第三方许可”打开许可说明；普通问题也可通过公开 GitHub issues 提交，
不要附带私钥、验证码、配对二维码或私人会话。

## 应用诊断 / App Diagnostics

应用意外退出后，下次打开可复制或分享诊断。也可从「设置 → 关于 → 应用诊断」查看最近的记录。经理看板遇到渲染错误会显示重试和复制入口。诊断默认留在本机，不含会话正文、令牌或链接参数。

After an unexpected exit, copy or share diagnostics on the next launch. Recent records are available under Settings → About → App Diagnostics. A manager board that fails to render offers retry and copy actions. Records stay on the device unless you share them and exclude session contents, tokens and link parameters.

## 数据同意 / Data sharing consent

Android 不显示 AI 数据同意框，发送不经过此闸门；隐私政策仍可从设置访问。

Android does not show the AI data consent dialog or gate sending on it. The privacy policy remains available in Settings.

iOS 仅首次启动时告知：消息、附件及远程代理读取的项目和会话上下文会交给选定电脑及其配置的第三方 AI 服务（例如 OpenAI、Anthropic、Google 或自行指定的 API 服务）。实际去向请在设备的工具设置中核实。
同意后一直保存，应用升级、更换设备、工具、供应商或配置均不再询问。0.35.x 已保存的许可沿用。
不同意时仍可阅读；发起 AI 操作会提示“去同意”，本次不发送、草稿保留。查看并同意后需要自己再次发送，不自动重放之前的操作。
系统返回、点击遮罩、切后台或切换弹窗不作拒绝处理，也不会把发送变成“已取消”。
设置可查看告知并“撤回 AI 数据同意”；撤回只影响之后由手机发起的操作，不删除已经传出的内容，也不停止远端运行的任务。手机不控制远程代理自主请求，改变服务前请核实数据去向及隐私政策。

On iOS, disclosure appears only on the first launch: messages, attachments and project and conversation context read by remote agents go to the selected computer and its configured third-party AI services, such as OpenAI, Anthropic, Google or a custom API service. Check the actual recipient in the device’s tool settings.
Consent remains saved until withdrawn. App upgrades and changes to devices, tools, providers or configuration do not ask again. Saved consent from 0.35.x is retained.
If you decline, reading remains available. AI actions show “Review and agree”, do not send, and keep the draft. After agreeing, send again yourself; previous actions are never replayed automatically.
Back, tapping outside the dialog, backgrounding and modal changes do not decline consent or cancel a send.
Settings provides disclosure and withdrawal. Withdrawal affects future phone-initiated actions only; it does not delete data already shared or stop remote work. The phone does not control autonomous remote-agent requests. Verify recipients and their privacy policies before changing services.

Tailscale 登录前说明控制服务器处理的节点/网络元数据，提供隐私政策链接和继续/取消。
取消后仍可使用普通 SSH。自定义控制服务器的数据处理由其运营方负责。
Before Tailscale sign-in, review the node and network metadata disclosure and privacy link, then
continue or cancel. Direct SSH remains available. Custom control servers have their own operators.

正式 iOS/Android 包不提供开发深链、模拟/夹具启动方式或测试更新源。升级时清除旧开发设置，
设备、SSH 密钥和普通偏好保留。开发者的 Release E2E 包使用显式构建开关，不能作为发布包分发。
Android 发布产物还会检查包内构建档位，拒绝误用 E2E 包；深链不能在运行时开启该开关。
Production iOS and Android builds do not expose development links, mock/fixture boot modes or test
update feeds. Upgrades remove old development settings while retaining devices, SSH keys and normal preferences.
Android release validation also rejects E2E artifacts. A link cannot enable the build-time switch.

The Litch phone app connects over SSH to the same machines. Instead of copying keys by hand, a
device the desktop already reaches can be added to the phone by scanning a QR code: the phone creates
its own key, enrolls it on that machine, and the user confirms a matching code on the computer. The
computer's keys never leave it, and each phone can be revoked on its own. Remote adapter 0.12.0 or
later.

## Commands

- `scripts/litch phones list <device>` lists phones paired with that device (name, date).
- `scripts/litch phones pair <device>` opens the pairing dialog in the Litch window. Optional flags
  change the address the phone will use (host, port, user; see `scripts/litch phones --help`); they only
  affect what goes into the QR code, not how the desktop connects.
- `scripts/litch phones revoke <device> <phone>` removes that phone's key from the device.
  **Irreversible: ask first**, then the user confirms in Litch; the phone can no longer connect until paired again.

## What the user does (exception E2)

粘贴配对文本时，提交按钮固定在键盘上方，文本区域可以滚动。

You can only open the dialog. Then the user:

1. In the phone app: Add device → Scan to add, and scan the code (or paste "Copy pairing text"). The pasted-text submit button stays above the keyboard, while the text area scrolls.
2. On the computer, Litch shows "Phone '…' wants to pair" with a 6-digit code; if it matches the phone,
   the user clicks Allow.

The code is valid for 10 minutes and once only (a new one appears when it expires); the confirmation has
to happen within 2 minutes. Do not show the QR code while sharing the screen.

“手机连接地址”须能从手机直接访问。手机不支持桌面的 SSH 跳板（ProxyJump、ProxyCommand），
也不会读取这台电脑的 SSH 别名。看到提示时，可从主机输入框旁选设备报告的 Tailscale IP 或
MagicDNS 名，并让手机通过系统 Tailscale 或 Litch 内置登录加入同一 tailnet。也可输入已转发到
设备 SSH 服务的公网主机和端口；如果手机已经能直连内网，仍可用原地址出码。

The phone must be able to reach the address directly. It cannot use the desktop’s SSH jump hosts,
proxy commands or local SSH aliases. If the dialog shows a hint, choose a reported Tailscale IP or
MagicDNS name beside the host field and join the same tailnet using system Tailscale or Litch
sign-in. You can also enter a public host and port already forwarded to the device’s SSH service.
If the phone can reach the private address directly, you can still use it.

## Requirements and problems

- 会话输入区会持续显示不可用 harness 的具体原因和下一步（安装、启用、升级或重启）；恢复后自动收起。
  设备断线时显示连接提示，目录刷新不会延迟或重放 harness 的旧状态。
  An unavailable harness shows its reason and next step above the composer until it recovers.
  A device disconnection shows a connection notice; refreshing sessions does not replay stale harness status.
- 手机系统日志只记连接阶段、harness 可用性与目录对账的开始和结束。iOS 按
  `subsystem == "dev.litch.connection"` 查看，Android 按 `LitchConnection` 标签查看。
  `d1`、`d2` 是应用本次启动内的设备编号，不包含主机地址、钥匙或会话正文。
  Connection diagnostics use iOS subsystem `dev.litch.connection` and Android tag `LitchConnection`.
  Device labels such as `d1` are local to the current app launch; host addresses, keys and messages are omitted.

- Pairing **this computer** (Local) needs its SSH server on: macOS System Settings → General → Sharing
  → Remote Login; Windows "OpenSSH Server" optional feature; Linux sshd. That is a system setting the user
  turns on.
- Litch refuses to create a code (and says why) when `authorized_keys` is a symlink or read-only, sshd
  does not accept keys, two-factor login is required, or the one-time key cannot be authenticated.
- Windows administrator accounts cannot be paired by QR code yet (their keys live in
  `administrators_authorized_keys`); add the phone's public key there by hand.
- On a machine without the desktop app, `codex-harness-adapter pair` shows the same QR code in a
  terminal.
- Settings of the Litch app on the phone itself are out of reach (exception E9).
  They live in the phone app under Settings: Appearance (language, theme: follow the system, light,
  dark; skin: Retro, Literary, Standard, the same three as on the desktop, default Retro), Conversation
  (sending during a turn), connection, task cards, the sign-in approval key's fingerprint, updates.
  Every pick-one setting is a single row with its current value (for example "Theme  Light ›"); tap it
  to choose in a sheet. 手机设置里每个单选项都是一行“名称　当前值 ›”，点开在底部单里选。
  Task cards are one row per device with how many harnesses have them on ("This Mac  3/4 on ›"); tap
  it to tick harnesses one by one in a sheet that stays open, with Turn all on / Turn all off at the end.
  An offline device or an outdated device service shows the reason on each item and cannot be changed.
  任务卡每台设备一行“名称　N/M 已开 ›”，点开逐个勾，单不收起，末尾是全部开启或全部关闭。

## 内嵌 Tailscale 网络

添加设备和设备详情的“通过 Tailscale 连接”提供自动（默认）、总是、从不。
自动模式在内置节点已登录时，把 Tailscale IP、`.ts.net` 地址和网络图中匹配的节点名称交给内置网络；
其余地址使用系统网络。未登录时仍可利用外部 Tailscale 的系统路由；系统连接失败才提示登录内置网络，
并提供直接进入登录页的按钮。总是模式要求内置节点可用；从不模式只用系统网络。
旧数据中的开启迁移为总是，关闭或未设置迁移为自动。每次连接状态显示实际使用的网络路径。
内置通道不占用系统 VPN。SSH 仍使用原来的私钥与固定主机指纹；不改变服务器 SSH 的认证配置。

添加设备的可选入口可先进入 Tailscale 设置，登录后返回继续填写；自动模式无需再次打开开关。
扫码确认页使用同一套选路规则。内置网络选中后不会因失败回退公网，也不会将 MagicDNS 交给系统 DNS。

扫码后，地址可能属于 Tailscale 时会先弹出“可能是 Tailscale”。判定结合电脑二维码中的提示、`100.64.0.0/10`、`fd7a:115c:a1e0::/48`、`*.ts.net` 和手机内置网络的节点表；共享地址段只能说明可能使用，不能证明。

- 已登录：显示当前 tailnet，点击“确认正确”继续，或“更换 Tailscale 账号”退出旧账号并登录。
- 未登录：选择“登录 Tailscale”，或在已有系统 VPN／外部 Tailscale 时选择“直接连接”。直接连接对该设备使用“从不”选路，避免错误地进入内置网络。
- 登录或换号成功后自动继续绑定；取消、失败、等待管理员批准时不继续。登录期间二维码过期，需要重新生成。
- 电脑收到手机的 SSH 登记请求后才出现确认按钮；在这之前仍显示等待连接，并提醒检查手机的 Tailscale 账号。二维码新增提示是可选项，新旧码仍可读取。

设备名称行优先显示名字，过长时截断；引擎徽标放在已有地址行。主机密钥指纹留在设备详情的核对信息里，不与名称争用空间。

After scanning, a **May use Tailscale** dialog appears when the QR hint, address range, MagicDNS suffix, or embedded node map suggests Tailscale. Signed-in users confirm the displayed tailnet or switch accounts. Signed-out users sign in or choose **Connect directly** for a system VPN or external Tailscale; direct connection sets this device’s route to **Never**. Successful sign-in resumes pairing automatically. Cancellation, failure, pending node approval, or an expired code does not continue pairing. The computer can show its confirmation only after the phone’s SSH enrollment request arrives. Older QR codes and phones remain supported.

设置 → Tailscale 显示节点状态、节点名与 tailnet。点击登录后自动打开系统浏览器，
30 秒未取得地址会提示检查网络后重试；回到 Litch 自动核对状态，不需要再次登录。
已保存的节点在应用重启后自动恢复。管理员批准、节点恢复中和网络拨号失败分别提示。
控制服务器默认折叠，留空使用 Tailscale，也可以填写 Headscale 的 HTTPS 地址；不接受带凭据或查询参数的地址。
切换控制服务器前须清除状态，避免跨服务器复用节点身份。

一个应用安装共享一个节点，每台设备分别选择网络。退出登录断开所有内嵌连接；清除状态还会删除
本机节点身份与加密密钥，再登录将注册新节点，原节点需在控制台另行移除。普通 SSH 不受影响。
Android 的状态由 Keystore 密钥加密并排除系统备份；节点状态不经过 JS，也不自动上传遥测日志。
已有系统 VPN 仍可能影响底层网络可达性；不占 VPN 槽位不代表绕过系统 VPN。
iOS 内置节点遵循系统路由，可通过现有 VPN 访问控制服务器和中继。UDP 无法直连时可使用
DERP 中继；VPN 仍须允许控制服务器和 DERP 的 TCP/HTTPS 连接。
On iOS, the embedded node follows system routing, including an active VPN. DERP can carry
connections when direct UDP is unavailable; the VPN must still allow control and DERP TCP/HTTPS traffic.

后台连接期限到达时内嵌节点也停止；浏览器登录期间为节点保留最长十分钟，SSH 仍按原期限断开。
前台的下一次连接或状态查询恢复同一身份。iOS 可更早被系统挂起，
不能保证长期后台保活。更改此设备的网络模式会按同一个设备 ID 重连，不另建设备记录。

## Android 后台期限

Phone Settings → Connection → Disconnect in background defaults to **5 minutes**. Choose 1, 5, 10,
30 or 60 minutes, or Never. Once due, Litch closes the phone's SSH connections and pauses retries;
tasks on the computer keep running. Returning to Litch cancels the deadline, keeps healthy
connections and restores disconnected ones. Never disables Litch's own background timeout.

The deadline includes time spent in deep sleep. Android may delay the non-waking alarm while the
phone sleeps or restricts background work; disconnection is not guaranteed at the exact minute.
Returning to the foreground cancels a pending deadline without disconnecting a healthy connection.

Use Open system settings in the same section to find this app's battery or background controls.
If the page cannot open, Litch shows a manual path. Allow background activity or choose Unrestricted
battery use to keep connections in the background. The Standard battery optimization status reports
only Android's exemption list, not every manufacturer's background permission.
This section is hidden on iOS. These are phone settings; desktop `litch config` cannot change them.

## iOS 后台连接与更新

iOS 的设备网络开关可由 VoiceOver 单独选中，标签与开关状态一起读取，不重复朗读标题。
On iOS, VoiceOver can focus device network switches individually and read their label and state
without repeating the row title.

iOS 的 SSH 私钥保存在系统 Keychain。自建模拟器包应使用构建脚本默认的本地 ad-hoc 签名；
无签名包只用于编译检查，不能验证密钥保存或配对。
SSH private keys on iOS are stored in Keychain. Use the build script's default local ad-hoc
signature for simulator testing; unsigned builds cannot validate key storage or pairing.

iOS 内嵌 Tailscale 不占用系统 VPN，SSH 仍使用 Litch 的私钥与主机指纹校验。
节点登录状态保存在不可迁移、不同步的 Keychain 中；换手机需重新登录。
后台执行期限到期后节点暂停，回到前台恢复；退出或清除状态会断开内嵌网络连接。
On iOS, embedded Tailscale leaves the system VPN available and keeps Litch's SSH key and host
fingerprint checks. Node credentials stay in device-only Keychain storage and require a new login
on another phone. The node pauses when background execution expires and resumes in the foreground.
Signing out or clearing state disconnects embedded network connections.

iOS 在五分钟期限或系统允许的后台执行时间先到期时关闭 SSH 连接，并暂停重连。
返回 Litch 后恢复连接；断开期间电脑上的任务继续运行。Litch 不申请后台常驻。

iOS 不能安装下载的 APK。设置页提示通过安装应用的 App Store 或 TestFlight 更新，开发包需重新构建安装。
iOS 不运行 Android 更新清单检查、下载或安装流程，也不显示自动检查与安装权限开关。

iOS 终端底部的键盘按钮用于显示或收起系统键盘；“粘贴”从系统剪贴板插入文字。
桌面和手机终端在断线、输入发送失败或重新接回已有终端时会暂停输入，提示部分输入可能未送达。未确认的输入不会自动重发，回车也不会继续发送。检查当前命令后点“已知悉，恢复输入”；若 shell 留有残缺命令，可先按 Ctrl+C 取消，再输入完整命令。恢复输入本身不会取消设备上正在运行的程序。
终端尚在启动时点击键盘按钮，会在终端可输入后显示键盘，无需重复点击。
终端可横屏显示；离开终端后恢复竖屏。
首次读取其他应用复制的内容时，iOS 可能要求允许粘贴。多行内容遵守终端程序的括号粘贴模式。

In the iOS terminal, use the keyboard button to show or hide the system keyboard, and **Paste** to
insert text from the system clipboard. iOS may ask for permission to paste from another app.
If you tap the keyboard button while the terminal is starting, the keyboard opens when input is ready.
The terminal supports landscape orientation; other screens return to portrait.
Pasted text respects the terminal program's bracketed paste mode.

## In a session on the phone

手机上的运行记号会缓慢呼吸：会话列表（含首页最近会话、经理与工作线、子会话）、会话中的活动行、
子代理图标和设备的运行状态使用相同节奏。记号的颜色和形状跟随皮肤，不增加行高；活动文字保持稳定。
回合结束即恢复静态；系统开启“减弱动态效果”时保留完整不透明度的状态记号，App 进入后台后停止动画。
经理页的页签不用皮肤记号：“对话”在经理回合进行中显示小转圈，等人时显示等待色圆点，有新回复时显示未读色圆点；
“控制台”“工作线”的数字带框，有工作线等人时工作线页签显示等人的条数并改用等待色。

复制收在菜单里，不占消息下方的位置：长按用户消息选“复制消息”，长按回答选“复制回答”（针对按住的那条，
复制该条完整 Markdown），点回合状态行的 ⋯ 也可复制回合最后一条回答；复制后显示“已复制”。
用户消息的发送时刻和交付状态记号（排队是时钟、停止待发是暂停、状态待确认是圆圈里的 i）在气泡左边，点记号显示整句说明。用户消息的评论、附件和会话提及规则见 `sessions-and-projects.md`。

Pending questions are answered above the composer; settled questions leave a combined question/answer
record in the conversation. Mid-turn messages say “Added to this turn” and divide folded activity into
segments; system messages arriving mid-turn stay inside the folded activity instead. The rules are
shared with the desktop and described in `sessions-and-projects.md`.
Manager events can be read as expandable system rows. The manager page has Console, Chat, Lines
and Overview tabs. Chat remembers whether you were at the bottom or reading a message: returning
follows the latest bottom in the first case and restores that message in the second, including when
messages arrived while you were away. Other board tabs retain their own scroll positions.
手机经理的“对话”页签在离开时记住贴底状态或正在阅读的消息；返回时分别定位到最新底部或原消息。
控制台、工作线和概览各自保留滚动位置。从卡片关联打开文件或其他页面再返回时，保留原卡片、关联区的展开状态和阅读位置。建议任务的操作见 `managers-and-suggestions.md`。

- **Conversation settings**: the **+** button next to the input box opens Add images plus the model,
  effort, speed, permission and Plan mode, each showing its current value; tap one to change it. When
  Plan mode is on, the + button carries an accent dot. The same applies on the New session page.
  手机输入框旁的“+”里是添加图片和对话参数（模型、强度、速度、权限、计划模式），每项写着当前值；计划模式开着时“+”上有强调色圆点。

  “添加图片”打开系统照片选择器，只读取选中的图片，不要求开放整个照片库。
  Android 还可点“＋”→“拍照”，确认照片后加入当前草稿。若相机权限被拒绝，可在系统设置中允许 Litch 使用相机。
  每条消息最多 8 张图片，每张不超过 8 MiB。iOS 和支持解码的 Android 设备会将 HEIC/HEIF 照片转为 JPEG，按转换后大小计算。
  Android 也可通过“添加文件”选择 HEIC/HEIF 照片，并会尝试缩小超过上限的 JPEG 照片。
  图片添加完成前不能发送，取消选择会保留原草稿。若无法读取图片，请先下载原图或转为 JPEG 后重试。
  设备未连接时仍可选图、预览图片、移除附件、编辑草稿和选项；只有发送需要连接。图片随消息发往会话设备；普通文件先留在本地草稿，点发送时才上传。发送失败会保留草稿并显示原因。

  **Add images** opens the system photo picker. Only the selected photos are read; full library
  access isn't required. On Android, choose **+ → Take photo** and confirm the shot to add it
  to the current draft. If access was denied, allow Litch to use the camera in system settings.
  Each message can include up to 8 images, each up to 8 MiB. On iOS and Android devices that
  can decode HEIC/HEIF, the limit applies after conversion to JPEG. Android also accepts HEIC/HEIF
  photos through **Add file** and tries to resize oversized JPEG photos.
  Wait for the images to finish loading before sending. Canceling leaves the draft intact.
  If an image can't be read, download the
  original or convert it to JPEG and try again. Images travel with the message, while
  ordinary files selected through **Add file** stay in the local draft and upload on send. Offline drafts still support image picking, image preview, removal and editing. Failed sends
  retain the draft and show the reason.
- **Scheduled task**: a session run by a scheduled task (or targeted by one) shows a ⏱ clock in the
  title bar; tap it to open the task. 定时任务跑出的会话在标题栏显示时钟，点开是任务详情。
- **Background tasks**: while background tasks run, a small pill above the input box shows a breathing
  mark and their count (screen readers say "N background tasks running"); tap it to open the
  Background tasks page. 输入框上方的小胶囊只写记号和个数，点开看后台任务。
- **Suggested task cards**: a waiting card shows **Start** and **Do it here**; **Edit first**,
  **Dismiss** and turning task cards off are under ⋯ at the card's top right. The "New worktree" switch
  sits beside the buttons (it moves below them on narrow screens); its explanation is on the Edit first
  page. 卡上只有“开始”“在这里做”，其余在右上角“⋯”里。
  When the target harness cannot run as strictly as the parent session, Start is dimmed and its
  screen-reader name gives the reason; it becomes available once the parent session's access is raised.
  Do it here and Edit first (to pick another harness) still work.
  目标 harness 收不到父会话那么严时，“开始”置灰，读屏名称写明原因；放宽父会话权限后可点。
- **New session**: harnesses are a row of pills (swipe sideways when they do not fit). A dimmed pill
  cannot be used on this device; tap it to see why. Long-press a pill to see its version.
  新建对话的 harness 是一排胶囊，置灰的点了写原因，长按看版本。
- **Usage and limits**: open **+ → Usage**, or ⋯ → Usage and limits. The + menu shows a small ring, token usage and percentage before you open the details.
  输入框的“+ → 用量”直接显示小环、已用/总词元数和百分比；点击查看详情，用量不再常驻输入行。
  It shows the
  context in use and, for subscription logins (Claude Code with an Anthropic subscription, Codex with a
  ChatGPT login), each limit window's usage and when it resets; API keys have no limits to show.
- **Compact context**: ⋯ → Compact context, or the button in the usage sheet. Not offered for harnesses
  that cannot compact; while a turn runs it says to wait.
- **Activity and subagents**: as on the desktop, each subagent a harness starts is one line (type,
  description, time, and a status: queued, running, done, failed or stopped); tap it to open the
  subagent's page with its task, the failure reason and its own transcript (read only). Tapping an
  activity group opens its steps below it, with **Collapse** at the end; the tapped line stays in place.
  While the activity line is the last thing in a running turn it is the turn's status; there is no
  separate "… is working" line under it. Between steps, it ends with "Working · N s", with the elapsed
  time updating every second; while a step runs, an existing status icon precedes the command. Screen readers announce the
  same status. Once text follows the activity, the usual turn status line applies.
  After the turn, the folded summary reads "Processed · N steps"
  and the time is written once, on the turn's last line ("Done · 41 s · 15:34").
  回合在跑、活动行在最下面时不再另起状态行；步骤之间在活动行末尾显示“正在工作 · N 秒”，用时每秒更新，
  有步骤在跑时用状态图标加命令显示，读屏仍可读到状态。正文接着出来后沿用原有状态行规则。
  回合结束后摘要写“已处理 · N 步”，用时只写在回合尾。
  Each system turn (reports, messages, board updates, finished background tasks, scheduled tasks)
  folds into its own row with its time and message counts, followed by its own closing text; turns
  are never merged, the same as on desktop.
  每个系统回合（回报、消息、看板动态、后台任务结束、定时任务）和桌面一样各收成一行，摘要写用时和消息条数，下面露它自己的结尾文字；回合之间不合并。
- **Comment on this message**: long-press an assistant reply and choose Comment on this message.
  The comment editor opens immediately for the whole message; Add places the comment above the
  input. Long quotes use the same 2,000-character limit and truncation marker as desktop comments,
  and send in the existing `<litch-comments>` format. **Select text** enables native selection
  in the original message without opening another page or dialog. Native selection's Reply action still
  opens the same editor. Tap a comment chip to edit it.
  手机“评论这条消息”直接打开评论框，引用整条回答；“选择文字”直接在原消息上启用系统选字，不打开新页面或弹窗。
  评论仍作为输入框上方的评论片，随发送一起交给模型，不会立即发送。
  Comment, rename and message-edit dialogs, workspace forms and searchable pickers keep their content
  above the keyboard; long dialogs scroll, and buttons can be tapped while the keyboard is open.
- **Android updates**: the phone checks the GitHub release feed and shows a bar on the device and session lists;
  the user taps Update, then confirms the system installer. If it says the new version is signed
  differently, the installed build was not a release build (for example one installed for testing):
  uninstall it and install the release APK once (this clears the phone app's data; devices must be added
  again), after which updates work. If the download breaks off, the bar offers Retry; any failure bar can
  be closed with ✕ and stays closed for that package until a newer one is released.
  已下载但尚未安装时，定时或手动检查发现更高版本，会在后台下载并校验后替换；旧包在此期间和失败后仍可安装。
  后台替换成功会更新横条的版本号，不会自动打开系统安装器。

## Approving the agent's sign-ins on the phone

Chrome instance and tab access need no separate approval when Chrome control is enabled. Website approval shows the origin; phones show a read-only notice to handle it in the controlling desktop conversation. Sign-in shows the website and reason.
Chrome 总开关开启后不再逐个审批实例或标签。网站审批在手机上显示只读提示，请在控制端桌面的对应会话中处理。

浏览器登录由用户在电脑上完成；手机不再显示“用已存账号登录”或任务登录授权。完全访问会话请求登录时立即返回，不在手机或电脑上等待答复。手机仍可显示非完全访问会话的网站待处理状态和批准 Litch 自身访问；批准钥匙保留用于这些非登录操作。

## Tailscale SSH

When the address in the code is served by Tailscale SSH (the machine runs `tailscale set --ssh` and the
phone comes in over the tailnet), tailscaled lets connections in by the Tailscale ACL and ignores
`authorized_keys`, so the one-time key cannot work. Litch notices this (the SSH banner of that address,
or the device reporting Tailscale SSH for a `*.ts.net` / `100.64.0.0/10` address) and creates the code
the Tailscale way instead: the dialog says so, the phone must have Tailscale on and signed in, and after
logging in with its own key it enrolls itself; the confirmation code and Allow work as usual.

- Whether a phone can log in is decided by the Tailscale ACL. Any tailnet device the ACL allows can log in
  as that user without a key, so **revoking a phone in Litch does not block it**: change the ACL or remove
  the device in the Tailscale admin console. The phone list and the revoke prompt say this.
- If the ACL uses check mode, Litch (and the phone) shows the verification link; open it, finish the
  check, then retry.
- If the one-time key check fails because the address the desktop uses is Tailscale SSH, the dialog says
  so and offers "Use Tailscale instead".
- `codex-harness-adapter pair` asks whether the phone uses the Tailscale address when the machine runs
  Tailscale SSH; the Tailscale way without `--host` puts the machine's tailnet IP in the code.
- When the desktop's own SSH config reaches the device by its Tailscale name (MagicDNS name, short name or
  tailnet IP) and the device runs Tailscale SSH, the dialog fills in the device's tailnet IP: the phone's
  DNS may not resolve MagicDNS names (for example while another VPN app is on). The menu next to the host
  switches between the IP, the full MagicDNS name and the short name.

手机的项目根目录、定时任务工作目录、子会话/建议任务工作目录、设备路径设置、harness 路径设置和新建经理的工作目录均可浏览连接设备的目录或文件，并支持手动输入路径跳转。选择器不使用手机文件系统代替服务器路径；取消不会修改表单。MCP 设置保持只读。

## iPad 与 Android 平板

平板支持横竖屏和系统多窗口，按当前窗口的可用宽度自动布局：

- 小于 840 点：单栏，保留当前页面；返回列表选择其他会话。
- 840 点起：左侧为设备、会话或经理目录，右侧为对话或工作台。侧栏宽 240–300 点，正文至少 600 点。
- 1280 点起：从对话打开终端、文件、差异、后台任务等工具时，右侧增加 380 点的工具栏；关闭工具回到对话。未打开工具时不留空栏。

旋转、分屏收窄或调整窗口尺寸不会重建会话；草稿和阅读位置保留。经理工作台继续用页签切换对话、控制台、工作线和概览。
外接键盘在消息输入框中按 Enter 发送，Shift+Enter 换行；输入法组合文字和软键盘回车仍按原方式输入。
手机继续使用单栏导航和原来的方向规则（终端可横屏），不显示平板侧栏。

## 配对主机密钥确认 / Pairing host-key confirmation

出码前，桌面端用一次性钥匙直连可探测的手机入口，验证它确实执行配对强制命令；此检查在主机密钥确认之前，成功后仍须核对有差异的指纹。
不读取设备的 `~/.ssh/authorized_keys`、使用独立钥匙库或不支持 `command=` 的 SSH 服务不能以一次性钥匙绑定手机，例如 Tyrs Hand Worker 的内置 SSH 入口。
认证策略拒绝一次性钥匙也会阻止绑定；这不是网络错误。请换成系统 OpenSSH 的端口，必要时给 sshd 配置独立端口。
失败后地址表单仍可编辑，修改主机、端口或用户会重新检查，不需要先生成二维码。网络不通／响应超时、钥匙文件无法写入及适配器执行失败分别提示。
Tailscale SSH 保留专用配对方式。仅凭通用的 `SSH-2.0-Go` 横幅无法认定服务就是 Tyrs Hand Worker；不按服务名猜测支持情况。
此检查不要求设备新增协议能力，旧设备仍沿用原有配对方法。桌面端无法直接探测手机入口时保留原有主机密钥确认及自检流程，不能将未检查的入口标为已通过。

Before asking you to confirm a host-key difference, the desktop tests a reachable phone endpoint with only the one-time key and checks that its forced enrollment command runs. A successful test does not replace host-key confirmation.
SSH services with a separate key store or no forced-command support, including the Tyrs Hand Worker SSH server, cannot use this pairing method. Authentication policies can also reject the one-time key.
Use the system OpenSSH port, adding a separate sshd port if necessary. The address form stays editable after a failure, and changing the host, port or user runs the checks again before showing a code.
Network failures, key-file write failures and enrollment-command failures have separate messages. Tailscale SSH keeps its dedicated flow. Older device services require no new protocol method; endpoints the desktop cannot probe retain the existing confirmation and check flow.

桌面端通过本次已认证 SSH 连接取得服务端地址，设备优先探测该地址实际监听的 SSH 密钥，支持另一个 sshd 使用独立 HostKey、容器及端口转发。
入口密钥与设备自报、本机 known_hosts 不一致，或没有记录、无法直接核实时，会先显示地址、双方及入口的 SHA256 指纹与手机可能连到其他机器的风险。
用户点击“确认并生成二维码”才继续，取消不出码。确认仅用于这一张码，不修改 known_hosts 或保存全局信任；到期换码、地址或密钥变化后重新确认。
二维码和一次性钥匙登录检查使用同一把入口密钥。手机仍须能直接访问码中的地址；桌面端的 ProxyJump 不会复制到手机。

The desktop obtains the server address through the current authenticated SSH connection. The device probes that listener’s public keys, including custom sshd HostKey files, containers, and forwarded ports.
If the entry key differs, is unknown, or cannot be checked directly, Litch shows the address, fingerprints, and risk before creating a code. The user must explicitly confirm this code; cancelling creates no code.
Confirmation is not saved, does not change known_hosts, and must be repeated for a new code or changed address or keys. The QR code and login check pin the same entry key. The phone must still reach that address directly; desktop ProxyJump settings are not transferred.
## 回复中的图片 / Images in replies

滚动到图片附近时，手机从会话设备读取图片并生成缩略图。点缩略图查看原图，双击或双指缩放，单击关闭。图片上方的路径链接可单独打开文件。

每条回复自动预览最多 16 张图片，合计不超过 16 MiB、1000 万像素。达到任一上限后，可点「加载此图」单独预览一张。单张位图仍限 8 MiB、2000 万像素，静态 SVG 限 1 MiB、400 万像素，单边最多 16384 像素。超过单图上限时，请在桌面查看。

As you scroll, the phone reads nearby images from the conversation device and creates thumbnails.
Tap a thumbnail to view the original, double-tap or pinch to zoom, and tap once to close. The path link above an image opens the file separately.

Each reply automatically previews up to 16 images totaling at most 16 MiB and 10 million pixels.
Tap **Load this image** to preview an individual image beyond these totals. Each bitmap is still limited to 8 MiB and 20 million pixels, and each static SVG to 1 MiB and 4 million pixels. Neither dimension can exceed 16,384 pixels. Open larger images on desktop.

## 工具图片 / Tool images

手机在工具摘要右侧显示 AI 读取的图片；窄屏保留最后一张，“+N”打开同组图库。点击后全屏查看，
可前后切换、双指缩放、双击放大或还原；单击图片直接关闭（放大后也一样），拖动或缩放松手不会误关。关闭返回原位置。原图只在查看时从会话设备读取；单图解码上限为 400 万像素。
设备隐私开关“在对话里显示 AI 读取的图片”同时适用于手机；关闭会隐藏小图并关闭查看器。

The phone shows images read by AI beside tool summaries. Narrow screens keep the last thumbnail;
“+N” opens the group gallery. Tap for full-screen viewing, previous/next navigation and pinch zoom.
Double-tap to zoom or reset; a single tap closes even while zoomed. Releasing a drag or pinch does not close it.
Originals load from the session device only when opened, with a four-million-pixel limit per image.
The device’s **Show images read by AI in conversations** privacy setting also applies to the phone;
turning it off hides the thumbnails and closes the viewer.

## 文件浏览与短音视频 / Files and short media

文件页可逐层向上、输入任意会话设备目录或回项目。图标与路径同排；点路径查看完整设备位置。浏览不改变会话工作目录，冷启动回项目；远程路径始终由会话设备读取。每层最多 2,000 项，临时根仅筛选当前层。显式软链显示原路径与实际路径。

MP3、WAV 和可解码 MP4 支持播放／暂停，上限 16 MiB、5 分钟、2000 万像素。离页或后台暂停；不提供进度拖动或流式。格式不支持、损坏或超限时显示原因，可另存到手机。另存逐块读取设备文件并写入应用缓存，完成后打开系统分享菜单；可取消，文件变化会停止。Office、HTML 不提供手机预览。

Browse parent folders, enter any directory on the session device, or return to the project. Tap the compact path row for the full device location. Browsing does not change the session working directory. Remote paths always use the session device. Each folder lists at most 2,000 entries; temporary roots filter only the current folder. Explicitly opened symlinks show both paths.

MP3, WAV and decodable MP4 support play/pause up to 16 MiB, five minutes and 20 million pixels. Leaving the page or backgrounding pauses playback. Seeking and streaming are unavailable. Unsupported, invalid or oversized files show a reason and can be saved through the phone’s share menu. Exports transfer device files in bounded chunks, support cancellation and stop if the source changes. Office and HTML previews are unavailable on phones.
