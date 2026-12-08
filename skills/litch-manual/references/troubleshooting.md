# Troubleshooting

Start every investigation with `scripts/litch status`, then narrow down.

## Tools

- `scripts/litch diagnose run <device>` runs the device's checks (each harness's command, terminals,
  SSH entries) and reports what failed and why. Same as Settings → the device → Diagnostics → Run checks.
- `scripts/litch diagnose logs <device>` reads the tail of a log (`--source`, `--harness <id>`; see
  `scripts/litch diagnose --help`): the device process (`device`), the background service (`service`),
  control-channel requests (`control`), the device's per-request summary (`requests`: method, harness,
  ok, duration, error), or for one harness its runtime log (`runtime`), diagnostics log
  (`diagnostics`), per-request summary (`rpc`) and, for Claude Code, its detailed debug log (`debug`).
  Same as Settings → the device → Logs. Quote the relevant lines to the user, not whole logs, and never
  secrets that may appear in them. The summaries never contain conversation text, file contents or
  command output.
- `scripts/litch diagnose ssh-config <device>` prints the `~/.ssh/config` snippet that lets the
  **official Codex desktop app** reach this device's harnesses through the built-in SSH entries (only
  for entries that are on and running; turn them on with the `ssh.<id>.enabled` settings,
  `device-settings.md`). Litch itself does not need it.

## Common problems

**发版或运行报告提示“读取 jobs 失败”。** 维护脚本已按每页30条读取全部结果；GitHub 5xx或网络故障会有限退避重试，整次查询最多3分钟。最终失败仍会停止当前步骤并在日志保留失败次数与状态。4xx不重试，应按状态检查令牌权限、仓库和run；不要用缺失的job列表或旧成功结果跳过候选校验。

**远程升级提示“远程设备磁盘空间不足”。** 设备详情主区域会列出路径、需要和剩余空间（KiB），释放该路径所在文件系统的空间后再点“重试”。可检查 `df -Pk <路径>`，优先清理已确认不再需要的缓存；不要删除会话或设备状态目录。安装器下载前检查至少 64 MiB，解压前按完整 tar 字节数的 1.5 倍再加 64 MiB 检查安装分区，并检查系统临时目录的 64 MiB 余量。已下载的压缩包已计入占用，同一分区不重复计数；普通用户按 `df` 的 Available 检查；Linux root 按总块数减已用块数计入其可用的保留块，macOS 始终使用 Available（APFS 共享容器不能相减）。失败会清理解压残留，旧版本和运行中的服务保持原样；“详情”保留脚本末尾输出。手机端目前没有一键升级按钮。

**Remote upgrade reports insufficient disk space.** Device details show the path, required space and available space in KiB. Free space on that filesystem, then click Retry. The installer checks a 64 MiB reserve before downloading and 1.5 times the expanded tar size plus 64 MiB before extraction; the temporary filesystem also needs a 64 MiB reserve. The downloaded archive is already reflected in free space. Linux root may use reserved blocks (total minus used); other users and macOS use df Available. Failed extraction is cleaned up without changing the old version or stopping its service; Details retains the script output tail.

**设备提示“设备库是更新的版本建的，拒绝降级打开”。** 使用创建该设备库时的版本或更新的设备服务；不要删除设备库，其中保存了项目、会话归属、分组、置顶以及项目访问权限和确认记录。受支持的旧版设备库升级时保留这些数据；没有可用迁移的结构会保留原库并拒绝打开。

**从 0.27.x 升到 0.28.0 或 0.28.1 后项目消失。** 这两版设备服务会错误删除 v2 设备库。尚未升级设备服务时，先在线备份状态目录中的数据库，再使用包含修复的版本；不要为排查而重启或降级服务。若已丢失，修复版本只能防止再次删除，不能自动找回原项目；应先备份现场，再从升级前的备份恢复。会话内容仍由各引擎保存，仅按工作目录重建不能还原原项目名、多目录关系、分组和排序。

没有升级前备份时，维护者可使用仓库的 `scripts/recover-device-projects.mjs` 按工作目录重建。用 Node 24 运行，默认只读输出候选项目、会话归属和计划摘要：

```sh
node scripts/recover-device-projects.mjs --home ~/.codex-harness-adapter
node scripts/recover-device-projects.mjs --home ~/.codex-harness-adapter --only /work/app --only /work/notes
```

`--only` 可重复，只匹配完整目录，不包含子目录。脚本读取设备索引及 Claude、Pi、Codex 的现存库；DSH 会话头需要系统安装了 `zstd`。自定义路径可传 `--codex-db`、`--dsh-home`。已取证的元数据可用 `--inventory <JSON>` 离线预览，该模式禁止写入。

审阅并确认范围后，先断开会自动重连的客户端、停止设备服务，再用同样参数加 `--apply --expect <计划中的 digest>` 执行；源数据或筛选条件改变后需重新预览。脚本不负责停止或重启服务，写入前在线备份状态目录顶层和设备、引擎目录下的库及配置，存到 `<状态目录>-backups/project-recovery-<时间戳>-<随机后缀>/`，校验成功才写。只轮换本工具生成的完整备份并保留四份，不删除其他备份。恢复后再启动包含迁移修复的设备服务。

重建仅补未归属且能找到唯一工作目录的已索引会话，保留已有项目和归属，遇到多个项目都包含该目录则跳过。目录名用作新项目名，原分组、置顶、排序和权限确认不作推断；原有这些数据也不会被改动。

**`scripts/litch` says the Litch desktop app is not running.** Ask the user to open Litch; retry. The
command never starts Litch.

**The command says this Litch version has no such operation.** The manual and the app differ in
version; run `scripts/litch help` and use what exists.

**A Claude Code session says another process has taken over and it is read-only.** The Claude desktop
app or a terminal `claude` still has it open; see `sessions-and-projects.md` → "Claude Code sessions
started elsewhere" for how to make it let go. Litch picks up the change by itself within seconds.

**A harness is "Unavailable" or "Not installed".** See `harnesses.md` → "Not installed or Unavailable".
After fixing, `scripts/litch harness restart <device> <id>`.

**停止设备服务或重启引擎时卡住。** 关闭监听端会同时断开已建立的 WebSocket 和尚未完成 HTTP 升级的连接，
不等待客户端继续发送请求或回应关闭握手。若仍无法结束，请保留设备日志和对应引擎日志中的首个错误。

**Stopping a device service or restarting a harness stalls.** Shutdown closes both established
WebSockets and connections that have not completed the HTTP upgrade, without waiting for the client
to send more data or finish the closing handshake. If shutdown still stalls, retain the first error
in the device and harness logs.

**A Claude Code turn shows "Retrying 2/10 · Connection lost" (or "Retrying (attempt 2)").** The model
request failed (dropped connection, overload, server error) and Claude Code is retrying it by itself, up
to 10 times by default; the turn keeps going and the line disappears once the request goes through. Text
the failed attempt had already shown is withdrawn. To change the number of retries, set
`CLAUDE_CODE_MAX_RETRIES` in the harness's environment (`0` turns retrying off). If every retry fails, the
turn fails with the last error.

**Pi completes after retrying.** A failed model request does not necessarily fail the whole turn.
If retries recover, the turn completes; if they fail, the final error is shown. Other turn errors,
such as another instance modifying the session, are not cleared by a successful retry.

**Still working after sleep or a network drop.** After prolonged silence (normally 5 minutes, or
about 30 seconds after the executing device wakes), Litch can show a stalled-turn notice. Waiting
for approval, an answer or a tool is not treated as silent model output. Remote turns are observed
on the remote device; local wake does not interrupt them. This notice suggests missing progress,
not proof of a network failure. Windows uses the general silence threshold.

The notice gives the last progress time. **Keep waiting** hides it. **Interrupt and continue** asks
for confirmation, waits for interruption and sends a message to check completed steps and continue;
it does not replay your original prompt. If interruption cannot be confirmed, the turn changed or
there is another pending request/queued message, it does not start a continuation. Litch does not
automatically interrupt or change harness network timeouts. Native retry messages disappear on new
progress or completion. The continuation appears as a system card on desktop and phone.

**A model is unavailable or every turn fails at once.** Usually the harness's own sign-in or model
configuration. Check Settings → the device → the harness → Accounts/Config, or its own CLI; the user completes login steps. the harness's runtime log
(`diagnose logs`) shows the error.

**A remote device does not connect.** `scripts/litch devices check <target>` and the table in
`devices.md`. Authentication and host-key problems are fixed by the user in a terminal; then
`scripts/litch devices reconnect <device>`.

**"The adapter is too old" or "an older service is running" on a remote device.** The user can click
**Upgrade** in the device's "Device service" section (see `devices.md`), or upgrade the adapter there by
hand (rerun the install script, or `brew upgrade codex-harness-adapter`). An older service keeps running
until it is idle; Litch stops it only after the user confirmed. If the upgrade fails at the download
step, the device probably can't reach GitHub: install from a copied archive with `install.sh --from`.

**Built-in browser or Computer Use calls fail.** Check the device's switches
(`scripts/litch tools set`, `browser-and-computer-use.md`) and, for Computer Use,
`scripts/litch computer status` for missing macOS permissions. Calls from sessions not started in Litch,
or while no Litch desktop is connected, fail by design.

**Sub-sessions or scheduled tasks are missing.** The device may have them switched off
(`sessions.enabled`, `tasks.enabled`) or the remote adapter is older than 0.11.0.

**Windows.** "Operate this computer" supports Windows desktops (PowerShell commands and Windows paths;
see `operate-this-computer.md`). Claude Code's "Read only" and "In project" modes cannot run commands there (use Full access or WSL2);
network-share folders are not supported in the files panel.

## Where things live (read-only facts for explaining, do not edit by hand)

- The adapter's state on each device: `~/.codex-harness-adapter` (device settings in
  `device/settings.json`). All its logs are under `~/.codex-harness-adapter/logs/` (one subfolder per
  harness). Each log is rotated at 10 MB, keeps at most 5 files and drops files not written for 7 days
  (`LITCH_LOG_MAX_BYTES`, `LITCH_LOG_KEEP`, `LITCH_LOG_MAX_AGE_DAYS` in the service's environment change
  this). Claude Code's `debug.jsonl` rotates at 50 MB and keeps 3 older files instead
  (`CHA_CLAUDE_DEBUG_LOG_MAX_BYTES`, `CHA_CLAUDE_DEBUG_LOG_KEEP`); the 7-day rule applies to it too. Logs left in the old places (`device/*.log`, `<harness>/*.log`, `claude-code/debug.jsonl`) by
  versions before this layout are no longer written.
- Antigravity 订阅会话报模型鉴权错误时，请检查该设备的 Antigravity「账号」页。账号仍显示已登录时，模型服务也可能拒绝该请求。额度用尽或限流时，等额度恢复后重试原会话。
- If a model request fails authentication in an Antigravity subscription session, check **Account** in the device’s Antigravity settings. The model service can reject a request even while the account shows as signed in. If you reach a quota or rate limit, retry in the same session once capacity returns.
- For Antigravity subscription sessions, find the session ID in `logs/agy/rpc.jsonl`. The `acp.prompt.*`,
  `acp.turn.ended` and `acp.request.*` entries show when a prompt and permission request started,
  when they were answered, and how long they waited. These entries omit prompts, tool arguments and results.
- The desktop app's own logs (`main.jsonl`, `core.jsonl`: requests to devices, connection changes, UI
  commands): `~/Library/Logs/Litch` on macOS, the app's logs folder elsewhere, same limits. On the
  local device, Settings → the device → Logs has buttons that open this folder and the device's log
  folder; for a remote device the Logs section shows the folder and a `tail` command to copy.
- The desktop app's own data: the app's user-data folder (devices, sidebar snapshots, preferences).
- This manual: `~/.agents/skills/litch-manual`, linked into other harnesses' skill folders. Litch
  rewrites it every time it starts; the switch "Install the manual into local harnesses" is in Litch's
  settings.

### Windows 本机已连接，但 Codex 启动失败

设备页和 Codex 详情会显示设备给出的具体失败原因。Windows 设备识别到这条固定错误时，桌面和手机会提供「修复权限」。确认后，设备先备份 ACL，再仅将闲置的 `app-server-control` 目录设为当前用户属主、受保护的单用户 FullControl DACL，并重启 Codex。备份位于设备状态目录的 `backups/codex-control-acl/`，保留四份。遇到链接、其他文件、占用锁或不可信属主时拒绝，具体原因保留在页面；先关闭占用它的 Codex daemon 或处理所示原因，再重试。旧设备没有按钮时升级设备服务。

设备页和 Codex 详情会显示设备给出的具体失败原因。`socket directory is not private to the current user` 是 Codex 的私有目录检查失败；即使 Litch 的 `codex/app-server` 目录正确，Codex 仍会先校验其数据目录中的 `app-server-control` 启动锁目录。Administrator 或关闭 UAC 不会免除此检查。不要递归修改整个 `.codex` 的权限，也不要关闭校验。

维护者可使用源码中的 `scripts/repair-codex-control-windows.ps1`，显式传入 `-CodexHome` 和 `-BackupDirectory`。默认只预览；确认后加 `-Apply`。脚本只接受当前用户（或其已提升的 Administrators 组）拥有、仅含闲置 `app-server-startup.lock` 的普通目录；拒绝链接、其他文件和被占用的锁。应用时先保留四份 ACL 备份，再将这一个目录的属主和受保护 DACL 收紧为当前用户专属，不修改会话、配置或凭据。随后在设备页重启 Codex。存在官方 daemon 或其他文件时，先确认并关闭对应进程，不要直接删除目录。

On Windows, the device page and Codex details offer **Repair permissions** for the recognized private-directory startup failure. After confirmation, the device backs up the ACL under its state directory's `backups/codex-control-acl/` (four versions), repairs only the idle startup-lock directory and restarts Codex. Failure details remain on the page.

Windows can reject Codex's `app-server-control` startup-lock directory before it binds Litch's separate socket. Administrator access does not bypass this check. The maintenance script previews by default, requires explicit paths and `-Apply`, backs up four ACL versions, and restricts only an idle startup-lock directory to its current user. It refuses active locks, links, foreign owners and unexpected contents; it never changes the whole Codex home recursively.

### Windows 设备已连接，但 GitHub 外部来源或飞书不可用

如果返回 `external_private_acl_unavailable`，在该设备的 `logs/device.log` 查看无法保护的目录及原因。设备仍可处理会话；受影响的功能会在私有目录可用前拒绝读写凭据。修复日志中指出的路径或权限后重启设备服务。不要放宽凭据目录的访问权限。

If GitHub external sources or Feishu returns `external_private_acl_unavailable` on a connected Windows device, check its `logs/device.log` for the directory and reason. Sessions remain available; the affected feature refuses credential access until its private directory can be protected. Resolve the reported path or permission problem, then restart the device service. Keep the credential directory private.

### 记住的访问权限读取失败

旧设备服务不支持权限记忆时，桌面和手机静默使用当前选择，不显示错误或重试入口。支持记忆的设备暂时读取失败时，重连或重新打开页面会自动重读；读取成功前，新建对话保留手动选择，未选择则使用 harness 默认权限，不把默认值写回记忆。新建时保存失败可显示一次轻提示，不阻断创建。已有对话继续使用当前权限；需要确认的完全访问仍须确认。输入框底栏保持单行，不展示权限记忆状态。

Older device services without saved permissions silently use the current choice. Temporary read failures retry after reconnecting or reopening the page. New conversations keep manual selections or use the harness default without overwriting saved permissions; a save failure may show a one-time notice without blocking creation. Existing conversations keep their current permissions, and full-access confirmation still applies. The composer bar stays on one line and does not show saved-permission status.
