# Harnesses

## The supported harnesses

| Id | Name | Notes |
|---|---|---|
| `claude-code` | Claude Code | Needs the standalone `claude` CLI, signed in. Also lists Claude Code sessions started elsewhere on the machine |
| `codex` | Codex | The native Codex CLI (`codex app-server`). Uses the user's own Codex data (`~/.codex`, or `CODEX_HOME`); only one codex process should write a given session at a time |
| `pi` | Pi | Installed with npm (`@earendil-works/pi-coding-agent`) |
| `dsh` | DSH (DeepSeek Harness) | Experimental |
| `opencode` | OpenCode | Experimental; uses the user's `opencode` |
| `gemini` | Gemini CLI | Over ACP; off by default |
| `qwen` | Qwen Code | Over ACP; off by default |
| `acp` | Other ACP agent / 其他 ACP Agent | ACP-compatible agents without a dedicated integration, such as Gemini, Qwen, or a custom command; off by default, needs its command in `harness.acp.cliPath` |
| `agy` | Antigravity | Experimental; API key uses the SDK runtime, subscription uses official `agy acp`; off by default |

Litch never bundles a harness. Each device uses what is installed on it. Feature support differs: plan
mode exists only where the harness supports it.

Codex 历史刚写入时若暂报 `list_turns is not supported yet`，设备会短暂重试历史读取和恢复，
保留原生分页与游标。持续失败仍显示原错误；无需因此降级或重装 Codex。

## Seeing what is there

桌面与手机的 harness「设置 → 运行」页用一行显示“实际使用：版本 · 路径”。有多份安装时，
点展开图标查看全部路径和版本，当前使用的那份标为“使用中”。停止的 harness 显示“已选择”，
不表示进程正在运行。修改路径后，正在运行的入口信息仍保留到实际重启。

未指定命令行路径时，Litch 同时检查 PATH 中的全部同名命令、登记的固定位置（例如
`~/.local/bin/claude`、`~/.opencode/bin/opencode`）和当前 npm 的全局目录，自动选择版本最高的一份。
同版本优先保留 PATH 顺序；无法运行或读不出版本的排在最后，全部未知时仍取最先找到的命令。
设置中的路径优先于对应环境变量；指定了路径或命令名就严格使用，不自动替换。
运行中的进程在重启后使用重新选出的版本，原地更新会使版本探测缓存失效。
找不到 CLI 时，只有用户实际配置过命令行路径或对应环境变量，诊断才会提示修正该配置；
自动选择并传给引擎的路径不视为用户配置。

- `scripts/litch harness list <device>` shows every harness on the device: enabled or not, ready or
  unavailable with the reason, and the version when known.

## Installing and updating (a system task, not a Litch command)

Installing or upgrading a harness is done with the harness's own official installer, in a shell, as the
user. Litch has no command for it. Do it yourself with the user's OK, or give the user the command:

| Harness | Official install (pin a version where shown) | Litch verified | Minimum | Docs |
|---|---|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash -s 2.1.316` (Windows PowerShell: `& ([scriptblock]::Create((irm https://claude.ai/install.ps1))) 2.1.316`) | 2.1.316 | 2.1.282 | https://code.claude.com/docs/en/setup |
| Codex | `npm install -g @openai/codex@0.163.0` | 0.163.0 | 0.157.1 | https://github.com/openai/codex |
| Pi | `npm install -g @earendil-works/pi-coding-agent@0.99.1` | 0.99.1 | 0.99.1 | https://github.com/earendil-works/pi |
| DSH | `npm install -g @deepseek-ai/dsh@0.2.0-rc.2` | 0.2.0-rc.2 | 0.2.0-rc.2 | https://www.npmjs.com/package/@deepseek-ai/dsh |
| OpenCode | `curl -fsSL https://opencode.ai/install \| bash -s -- --version 1.18.33` (Windows: `npm install -g opencode-ai@1.18.33`) | 1.18.33 | 1.18.0 | https://opencode.ai/docs |
| Gemini CLI | Official instructions; choose an explicit version before installing | 0.66.0（ACP 冒烟） | none | https://github.com/google-gemini/gemini-cli |
| Qwen Code | Official instructions; choose an explicit version before installing | none | none | https://github.com/QwenLM/qwen-code |

- Prefer the verified version. Newer versions usually work too; Litch only needs the minimum and never
  requires an exact version. To use a newer release, check the official version and pin that exact version in the command.
  Gemini CLI 0.66.0 已通过隔离的 ACP 握手和工具调用冒烟；Qwen Code 尚未验证。
- Gemini 的 Litch 工具调用由执行方决定是否审批，不额外显示一次 Gemini 工具审批。
  普通命令、文件操作和其他 MCP 服务的工具仍按原有审批处理。
- Never use sudo. If npm's global folder is not writable, tell the user (they can set an npm prefix in
  their home, or use a Node version manager); do not change system folders.
- 官方脚本与 npm 安装完成后，Litch 都重新检测实际入口，并在安装日志中显示路径和版本。
  若指定的旧路径仍生效，日志同时列出新安装的位置，提示修改或清空路径设置后重新检测；
  不自动改写用户指定的路径。指定路径无效时安装任务提示修正，不能绕开它启动另一份。
- For a remote device the command has to run on that machine: in a terminal there, or, with the user's
  OK, `ssh <alias> '<command>'` from here.
- Afterwards make Litch pick it up: `scripts/litch harness restart <device> <id>` (it re-detects the
  command; the harness's Runtime page has the same Restart button). If the harness was disabled,
  `scripts/litch harness enable <device> <id>`.

**Signing in, API keys, providers and the harness's own settings** live at Settings → the device →
the harness. Click the whole harness row to open its page. Runtime settings belong to Litch; the other tabs read and write the
harness's own config files on that device (shared with its CLI there):

- **Claude Code 账号与网关并用**：另配 API key 不会隐藏已配置的官方账号模型。
  Claude Code 2.1.312 起不再从项目的 `.claude/settings.json` 或 `settings.local.json` 读取
  claude.ai 登录凭据；请在设备的启动环境、用户级设置或 Litch 的账号设置中配置。
  Litch 按 CLI 实际生效的凭据归属账号额度，不把被忽略的项目令牌当成独立账号。
  旧版 CLI 仍沿用项目凭据覆盖规则；项目 API key、apiKeyHelper 和第三方服务地址不受这项限制。
- **Claude Code 子代理与工具发现**：子代理回答不显示 CLI 附加的工具清单和用量包装。
  计划和只读模式允许加载延迟工具的定义，实际调用仍受原有权限边界限制。计划确认在对应正文处理后显示。

- **Runtime** (opens first on managed devices): CLI path, environment, task cards, browser and computer
  use switches, and harness-specific runtime options such as Claude Code prompt cache duration.
  These settings are available even when the harness has no native Config tab. Unsaved runtime
  changes prompt to save, discard or cancel when leaving. The device page keeps status, enable,
  installation and restart controls.

- **关闭 harness 自动更新**：在桌面或手机上打开设置 → 设备 → Antigravity → 运行，开启「关闭自动更新」。
  默认不开，沿用 agy 原来的行为。重启 Antigravity 运行时后，Litch 启动的订阅会话、登录、模型查询和额度查询都停止触发 agy 自动更新。
  保存时运行时空闲会自动重启；忙时显示待重启，等空闲后可以手动重启。手动运行 `agy update` 仍可更新。
  Claude Code 在配置 → 高级已有「关闭自动更新」；OpenCode 在配置 → 行为的「自动更新」中可选「不更新」，供 OpenCode 自己的界面使用。
- **Disable harness auto-updates**: On desktop or mobile, go to Settings → device → Antigravity → Runtime
  and turn on **Disable auto-updates**. It is off by default. After the Antigravity runtime restarts,
  agy launched by Litch for subscription sessions, sign-in, model lookup, or quota checks no longer
  updates itself. Saving restarts an idle runtime; if it is busy, restart it once it is idle.
  You can still run `agy update` manually. Claude Code already offers **Disable auto-updates** under
  Config → Advanced. For OpenCode’s own interface, choose **Off** under Config → Behavior → Auto update.

- **Claude Code 自动压缩窗口（桌面端）**：设置 → 设备 → Claude Code → 配置 → 上下文窗口，按供应商和实际模型分别设置，包含官方账号。
  范围为 100K–1M token，留空继承 Claude 设置；同一模型的 `[1m]` 变体共用一行。
  设置存在设备的 Litch `context-windows.json`，不会改其他供应商，也不改变模型容量或订阅额度。
  CLI 会预留输出和摘要空间后提前压缩，这不是请求的硬上限；需 Claude Code 2.1.299 或更新版本。
  保存后在没有后台任务的下一回合生效；已有后台任务继续运行，不会为更新窗口被停止。
  若 `settings.json` 的 env 配了全局窗口（例如 500K），每个模型行都会显示覆盖数值和来源。
  “改为默认自动压缩窗口”经确认把它移到顶层 `autoCompactWindow`：单独设置的模型优先，其余模型继续用该默认值；
  “清除全局覆盖”只删用户 env 的这一项。设备启动环境或管理员设置的覆盖仍会显示，不会静默清除。
  “关闭 1M 上下文”独立控制可用容量，自动压缩窗口仍受该容量限制。手机端专门验收另行安排。

- **Config**: default model and effort, permissions, and the rest of what the harness's official app
  offers (Codex: approval, sandbox, web search, features, skills/plugins/hooks, memories; Claude Code:
  `~/.claude/settings.json`, including models, context window, telemetry and OpenTelemetry export;
  OpenCode, Pi, DSH: their own settings). Codex also has a global context window and auto-compact
  limit that apply to every model. Some changes say they need a new session or a restart; the page
  offers the restart. Codex's Config tab also has **Name sessions automatically** (on by default; it is
  Litch's own switch, kept on the device, not in Codex's config file): after the first text message of a
  session started in Litch is accepted, Litch uses GPT Luna from the current Codex provider,
  regardless of the session's model. If that provider cannot run Luna, Litch uses the beginning
  of the first text message. A name set by the user is kept. Naming does not wait for the main turn to finish
  and continues if it is interrupted. Failed sends do not consume the naming opportunity. Turning
  it off affects sessions started afterwards. DSH's Config tab lists its built-in plugins; the
  ones DSH cannot run without are locked on (turning them off broke turns, restarts or this page).
  One that is already off can be turned back on (it says so). Turning off any other removes what
  it provides.
- **Accounts**: sign in (browser, device code, or pasting a code back), set an API key, add custom
  providers, switch the active provider. Codex can stay signed in to ChatGPT while using an API-key
  provider. OAuth credentials stay in the harness's own store; keys the harness only reads from
  environment variables are kept in that harness's environment on the device (secret).
  Claude Code has no active provider: the one account (Claude subscription, Console, or a
  `claude setup-token` long-lived token) and any number of providers the user adds (Anthropic API keys,
  Anthropic-compatible gateways with a hand-written or fetched model list) all appear in the model
  picker as `[Provider] model` once more than one is usable. Each session runs on the provider of its
  model and can switch at the next turn (the composer says so under the input); new sessions start
  with the last model picked. Editing a gateway offers "Fetch models from provider" to tick models
  from its `/v1/models` into the list. Keys and extra headers of added
  providers are stored by Litch on the device (not in `~/.claude`), shown only by their last four
  characters. Moving a provider to another host or changing its key header requires entering the key
  again. A session whose provider was removed fails with an error instead of moving to another
  provider. Credentials or a gateway configured in Claude Code's own `settings.json` or environment
  show as a read-only "Claude Code" provider.
  In an existing Claude Code session with context usage above 50%, selecting another provider
  (including the account) asks whether to **Compact and switch**, **Switch directly**, or cancel.
  Compacting uses the current provider and may reduce the cost of sending history to the new one. Switching waits for successful
  compaction; failure, interruption or disconnection keeps the original selection. Stop an active
  turn before confirming either switch. Changing models within the same provider does not prompt.
  At 50% or less, when usage is unknown, or when it is only the post-compaction estimate, the
  selection changes directly.
  Manual compaction does not accept messages until it finishes. A failed or interrupted compaction
  is shown as unfinished, including when reopening the conversation.
- **Models** (Codex only): a custom model list that replaces Codex's built-in catalog in its model
  picker. Each entry either uses a built-in model as is, or is based on one with a new model name,
  display name or context window (everything else is copied from the base). Models not in the list
  disappear from the picker; "restore" goes back to the built-in catalog. Takes effect after a restart.
  When the list was first taken over from the user's own `model_catalog_json` file, a model there with
  the same name as a built-in one keeps the user's own fields (the user's win where they differ); only
  the fields the user did not set follow Codex's built-in catalog.
- **MCP**: the harness's user-level MCP servers.
- **Instructions**: the user-level `AGENTS.md` (Claude Code: `CLAUDE.md`). **Unified mode** writes one
  copy and turns the other harnesses' files into symlinks to it (old files are backed up beside them).

Unsaved changes on the Config, Models or Instructions tab are not dropped silently: switching tab,
going back, opening another page or device, or closing the window (desktop) first asks Save, Discard or
Cancel (on the phone: switching tab and going back).

These tabs edit the harness’s own files and account state, so litch config does not duplicate their
Config/Models/MCP/Instructions editors or OAuth flow. Litch’s own automatic-naming switch is the
exception described below. Guide the user to Accounts to sign in and complete browser/code steps. If the user hands you an API key, you may
still store it in that harness's environment on that device:
`scripts/litch settings set <device> harness.<id>.env=…` (value syntax: `scripts/litch settings --help`).

## Claude on-demand tools

设置 → 设备 → Claude Code → 运行设置提供 **工具按需加载**（`harness.claude-code.toolLoading`，默认 `auto`）和 **工具加载覆盖**（`harness.claude-code.toolLoadingOverrides`，默认空）。两项修改后需重启 Claude Code；不修改真实 Claude 用户配置。

- `auto`：默认启用分层，不限 CLI 版本，官方 API 和自定义网关（`ANTHROPIC_BASE_URL`）都适用，模型不限名称。未设置 `ENABLE_TOOL_SEARCH` 时 Litch 起 CLI 时补 `true`（与 `on` 相同），这样用户自己 MCP 服务的工具也由 CLI 的工具搜索按需加载；不想要时在 Claude harness 的环境变量表里设 `ENABLE_TOOL_SEARCH=false`（全部常驻）或 `auto:N`（工具定义超过上下文的 N% 才按需）。以下情况未声明的工具全部常驻：`ENABLE_TOOL_SEARCH` 为 `false` 或无效值、关闭实验能力（`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`）、Bedrock/Vertex/Foundry 云路由、Claude 3 系列模型。旧版 CLI（2.1.305 之前）经不支持工具搜索的网关可能直接报 400：升级 CLI，或把工具按需加载设为关。
- `on`：用户明确启用分层。未设置 `ENABLE_TOOL_SEARCH` 时补 `true`；已设置的值不变。CLI 自身限制仍优先。
- `off`：关闭自动分层，未声明工具全部常驻。
- 覆盖格式：逗号分隔 `namespace=always` 或 `namespace.tool=defer`。具体工具优先；重复键取最后一项。`auto` 回退常驻或 `off` 时不应用覆盖。
- 默认按需：`litch_browser`、`litch_computer`、`litch_tasks`、`litch_repository`、`litch_config`、`litch_machine`，以及经理工具里的外部来源、议题和帖子工具（`litch_manager` 中 `external_`、`issue_`、`post_` 开头的）。其余常驻，包括 `litch_sessions`、`litch_manager` 的其他工具、`litch_feishu`、`litch_automation`、后台命令工具、目标工具和权限工具。
- 目标/权限也可覆盖：`goal-tools.get_goal=defer`、`permission-tools.request_permissions=defer`。调用方逐工具的布尔 `deferLoading` / `defer_loading` 优先于模式和覆盖，`false` 常驻；两者都写时以 `deferLoading` 为准。

设置方法：

```sh
scripts/litch settings set local harness.claude-code.toolLoading=on
scripts/litch settings set local 'harness.claude-code.toolLoadingOverrides=litch_browser=always,litch_tasks.list=always'
```

独立 CHA 或 harness 环境变量表可用 `CHA_CLAUDE_TOOL_LOADING=auto|on|off` 和 `CHA_CLAUDE_TOOL_LOADING_OVERRIDES=namespace=always,namespace.tool=defer`。明确的设备设置优先于环境变量。原生 `ENABLE_TOOL_SEARCH` 可在同一环境变量表透传，默认不设置；`false` 会让 CLI 全量加载，`true` 启用搜索，`auto`/`auto:N` 使用 CLI 的阈值模式。需要彻底禁用搜索（包括调用方显式按需工具）时设 `ENABLE_TOOL_SEARCH=false`。自动分层不修改第三方 MCP 的元信息。

Deferred tools are listed by namespace in the system prompt and can be discovered with ToolSearch. Browser/computer skill and guide instructions still apply. Search disabled means tools load upfront, not that tools disappear. Automatic also defers tools behind a custom gateway and with any model name, and sets `ENABLE_TOOL_SEARCH=true` when it is unset, so tools from your own MCP servers also load on demand; to avoid that, set `ENABLE_TOOL_SEARCH=false` (everything upfront) or `auto:N` (on demand only above N% of the context) in the Claude harness environment. Claude Code 2.1.305+ retries without tool search when a gateway rejects it with 400/422; an older CLI may fail with 400 instead: update the CLI, or set on-demand loading to Off.

## Enabling, disabling, restarting

桌面和手机的设备页中，正在启动、启动失败或已停止的引擎会直接显示重启入口（桌面为原因右侧的刷新图标），不必先进入运行设置。
正在启动且长时间没有进展时可重试；启动失败时先查看同处显示的具体原因。设备必须保持连接。
若仍有回合运行，首次点击只显示确认框；确认后才强制重启，取消不会中断工作。本机和远程设备规则相同。

Desktop and mobile device pages show **Restart** directly for starting, failed, or stopped engines.
Retry if startup stops progressing, or resolve the displayed failure first. The device must be connected.
If a turn is still running, Litch asks before forcing a restart; cancelling leaves it running.
This applies to both local and remote devices.

`scripts/litch harness auto-title <device>` reads Litch's automatic naming switch for new Codex
sessions. Append `on` or `off` to change it. In the UI: Settings → the device → Codex → Config →
Name sessions automatically. This does not rename existing sessions or change Codex's native settings.

原生 Codex 0.163.0 及以上支持显式后台任务接续。设置 → 设备 → Codex → 配置中有“后台任务自动继续”（`litch.backgroundWake`），默认开启。新建 Litch 会话获得显式登记有限原生命令的工具，完成后可自动接续；已有会话不会因此补装工具。关闭立即撤销已登记任务的自动继续，不停止原生命令。开启不恢复已取消登记；设备服务或 Codex 重启后不自动续跑。这个设置保存在设备服务中，不修改 Codex 的全局配置。桌面和手机设置页标明版本要求；低版本显示当前版本与设备详情升级入口，开关仍可更改。后台任务页以小字说明当前版本不支持、版本无法确认，或本会话未安装登记工具；升级或启用后请新建会话。

Native Codex background continuation requires **0.163.0 or later**. Desktop and mobile settings show the requirement and an upgrade hint for older versions; the switch remains editable. The Background tasks page explains an unsupported or unverified runtime, or a session without the registration tool. Start a new session after upgrading or enabling the feature. Turning it off cancels continuations without stopping commands; turning it back on does not restore cancelled registrations. Device or Codex restarts do not resume this work. The setting stays in Litch and does not modify Codex configuration.

- `scripts/litch harness enable <device> <id>` / `scripts/litch harness disable <device> <id>` turn a
  harness on or off on that device (the `harness.<id>.enabled` setting). Disabling stops its runtime;
  its sessions stay on disk and come back when re-enabled. Disabled harnesses disappear from the
  new-session page.
- `scripts/litch harness restart <device> <id>` restarts one harness and re-detects its command (use it
  after the user installed or upgraded the CLI by hand, or changed its login).

Enabling, disabling, restarting, and changing a harness's CLI path or environment interrupt turns
running in that harness on that device. Check `scripts/litch status` first and warn the user.

## "Not installed" or "Unavailable"

OpenCode startup and restart establish fresh connections to the current serve process. Failed
requests are reported without automatically repeating operations. If a connection error persists,
check the harness Runtime tab and device logs before restarting.

OpenCode 启动或重启时重新连接当前 serve 进程，不沿用旧进程的连接。请求失败会直接报告，不自动重复操作。
若持续出现连接错误，先检查 harness 的 Runtime 页与设备日志，再重启。

ACP（含 agy 订阅后端）回合慢时，设备日志目录的 `<harness>/rpc.jsonl` 中可按
`threadId`、`turnId` 筛选 `acp.*` 事件，查看 attach/flush、prompt、首次思考/正文和
工具起止。`promptMs` 是从 prompt 发出开始的毫秒数，工具 `durationMs` 包含审批等待；
Antigravity 接回会话发生 MCP 工具清单重试时，还会记录 `acp.attach.attempt.*`、`acp.attach.retry.scheduled` 与 `acp.attach.failed`，区分尝试次数与各阶段耗时。
这些日志只含标识、时间和状态；首次块是 ACP 可见时间，不能当作模型服务端首 token 时间。

1. Is it installed for the user's login shell? Run its version command in a login shell on that device
   (`claude --version`, `codex --version`, …); `scripts/litch harness list <device>` shows Litch's view.
2. Installed somewhere unusual: set its command explicitly,
   `scripts/litch settings set <device> harness.<id>.cliPath=/absolute/path/to/cli`.
3. Too old: install the verified or a newer version as above, then restart it.
4. Starts but fails: read `scripts/litch diagnose logs <device>` for that harness
   (`troubleshooting.md`), most often a sign-in or model problem in the harness itself.
5. Gemini CLI, Qwen Code and ACP are off by default: enable them first.

## ACP 会话能力与 Antigravity 订阅

“其他 ACP Agent”（英文 Other ACP agent）用于接入没有单独适配的、支持 ACP 协议的 Agent，
比如 Gemini、Qwen 或自定义命令。它的内部标识仍为 `acp`，显示名调整不改变已有会话或协议字段。

**按回合分叉**：Antigravity 订阅会话使用支持分叉和历史回放的 agy 1.5.30 或更高版本时，
可从已完成的回合分叉。新会话保留到所选回合为止的对话和步骤清单。若旧记录没有回合结束标识，
或无法核对分叉位置，请改选其他已完成的回合。API key 后端不支持分叉。

**工具摘要语言**：设备服务在内存中记录桌面端当前界面语言（桌面连上或新建会话、经理、工作线时更新，
手机端语言不覆盖）。新创建的非受限 Antigravity 会话在桌面为简体中文时自动注入简短中文工具摘要
（`toolSummary`）指令，英文、未知或未设置时不注入；切换语言后仅影响之后新开的对话，已有老会话保持原样，
受限通道与非 Antigravity 引擎不受影响。

**MCP 工具清单接回重试**：Antigravity 订阅会话在发消息、后台唤醒或定时触发前接回会话时，
若 agy 未在时限内读取 Litch 的 MCP 工具清单，Litch 会在发出消息前撤销旧桥并轮换新服务名，
按有限退避重试（含首次共最多 4 次，重试预算 30 秒，仅限制退避与是否发起下一次尝试，不含已在途的单次原生接回 RPC 自身超时）。
停止回合或进程退出会中止等待中的清单确认与退避并停止后续重试，但无法打断已经发出的原生 RPC。
仍未确认清单时，回合明确报错且不会向 Antigravity 提交该条消息，可稍后直接重发。

**Fork at a turn:** Antigravity subscription sessions can fork at a completed turn with agy 1.5.30
or later when it supports forking and history replay. The new session keeps the conversation and
plans through that turn. If the turn has no saved end marker or the fork point cannot be verified,
choose another completed turn. The API key backend does not support forks.

**Tool summary language:** The device service remembers the desktop UI language in memory (updated
when desktop connects or starts a new session, manager, or workline; mobile language does not
override it). New non-restricted Antigravity sessions inject a short instruction for Simplified
Chinese tool-call summaries (`toolSummary`) when desktop is set to Simplified Chinese, and inject
nothing for English, unknown, or unset languages. Language changes apply only to subsequent new
sessions, leaving existing sessions, restricted channels, and other harnesses untouched.

**MCP tool-list attach retries:** Before sending a message, background wake, or scheduled turn to
an Antigravity subscription session, if agy does not read Litch’s MCP tool list in time, Litch
tears down the old bridge, rotates to a new server name, and retries with bounded backoff (up to
4 attempts total including the initial attempt, within a 30-second retry budget that governs backoff
and whether another attempt starts, not a cap on an already in-flight native resume RPC). Stopping
the turn or process exit cancels pending list confirmation and backoff and stops further retries,
though it cannot interrupt an already in-flight native RPC. If the tool list is still not confirmed,
the turn fails with a clear notice that the message was not sent, and can be retried later without
duplicate submission.

Antigravity 订阅使用你安装的官方 `agy acp`。在桌面或手机打开 **设置 → 设备 → Antigravity → 账号**。
账号列表显示 Google 邮箱或你起的名字；手机上点一行打开操作菜单。

未登录、身份冲突或升级后缺少已保存账号的登录时，仍可启动 Antigravity 并打开账号页。
在当前行用原 Google 邮箱重新登录，或选择其他账号并通过核验。核验前 Litch 不会改用默认账号发送消息。

- **添加账号**：在当前桌面或手机打开授权链接，登录对应的 Google 账号，再把授权码或完整回调地址粘贴回 Litch。执行设备可以是本机或远程设备。成功后保存该账号，当前账号保持不变。
- **凭据续期**：已保存账号的 agy 进程重启时，Litch 会自动核对身份。核对通过后，即使有后台命令在运行，也可以继续原会话。
- **重新登录**：添加账号、重新登录或删除非当前的已保存账号，无需等待回合结束，也不会切换账号。重新登录当前的已保存账号时，可以先完成浏览器授权，登录在 Antigravity 空闲后生效。
- **切换到此账号**：已有有效登录时无需重新授权。普通会话、经理、工作线和定时任务在同一会话中使用新账号，额度与模型列表也一起切换。额度耗尽不会自动换号，也不会重发消息。
- **等待与取消**：切换、更新、退出或删除当前账号时，如果 Antigravity 有回合、后台任务或其他操作正在进行，请保持账号页和登录框打开，空闲后会自动继续。点「取消等待」或离开页面可停止等待。已经提交的操作请刷新状态确认结果。登录失败时按提示处理，再点「重试」获取新链接。
- **停止并切换**：仅当设备支持强制切换、正在切换账号（含默认账号「核验并切换」）且设备明确回报需等待空闲时，等待行才会额外出现「停止并切换」。点选后会暂停自动重试并弹出一次确认，说明将停止当前设备上当前账号正在运行的 Antigravity 回合与看护，已停止的工作无法回滚且不会自动恢复，若切换或核验失败仍保留原账号。取消确认会恢复等待空闲；确认后只发送一次强制切换请求，失败直接报错且不再自动重试；旧版设备服务不支持时会提示等待空闲或升级设备服务。登录、重新登录、退出和删除账号不提供停止并切换。
- **默认账号**：使用设备原有的 agy 登录。列表里的「当前」只影响 Litch 启动的 agy。终端里的 agy 仍使用设备的登录；退出默认账号也会让它退出。
- **macOS 设备升级**：使用官方 ACP 默认目录时，已保存账号的登录与设备默认登录分开续期。若升级时选中的是已保存账号，请在该行选「重新登录」，用原 Google 邮箱授权一次。核验通过前该账号保持选中，不能发送消息。其他已保存账号和原会话仍可使用。
- **切回默认账号时身份冲突**：若设备上的 agy 登录已变成某个已保存账号，Litch 会保留当前账号。无需退出或删除它。在默认账号一行选「重新登录并切换」，授权该行原来的 Google 邮箱；若设备已恢复原登录，直接选「核验并切换」。旧版显示「未登录」时也可这样操作。重新授权会更新设备上的官方登录，Litch 只能在空闲且核验通过后切换，无法撤销官方登录的变化。
- **退出或删除**：清除本设备保存的该账号登录，保留共享会话。账号过期、身份不符或当前 agy 版本不能确认文件凭据模式时，请使用原 Google 账号重新登录，或切回默认账号。
- **从独立账号目录升级**：共享目录里的会话仍可继续；之前独立账号的会话保留原目录和备份。Litch 已记录的旧会话仍显示在列表中，只供查看；这些账号首次使用新版时需要重新登录。

The subscription integration uses your installed copy of official `agy acp`. On desktop or mobile,
go to **Settings → Devices → Antigravity → Accounts**. The list shows each Google email or the name
you gave the account. On mobile, tap a row for its actions.

You can start Antigravity and open **Accounts** even if you’re signed out, the identity doesn’t
match, or a saved sign-in is missing after an upgrade. Sign in again with the original Google
email or switch to another verified account. Litch won’t send messages using the default account
as a fallback.

- **Credential renewal:** When agy restarts for a saved account, Litch verifies its identity automatically.
  Once verified, you can continue the same session while background commands are running.
- **Add account:** Open the authorization link on your desktop or phone, then paste the code or full
  callback URL into Litch. This works on local and remote devices. The sign-in is saved and your current account stays active.
- **Sign in again:** Adding, signing in to, or removing a saved account other than the current one
  doesn’t interrupt a turn or switch accounts. For the current saved account, you can authorize in
  the browser first. The new sign-in takes effect when Antigravity is idle.
- **Switch to account:** A valid saved sign-in needs no new authorization. Conversations, managers,
  worklines, and scheduled tasks continue in the same sessions using the new account. Limits and model
  choices switch too. Reaching a limit never triggers an automatic switch or message replay.
- **Waiting and cancellation:** Antigravity must be idle to switch accounts, sign in again to the
  current account, sign out of it, or remove it. If a turn, background task, or other operation is
  running, stay on the Accounts page and leave any sign-in dialog open to resume automatically. Choose
  **Cancel wait** or leave the page to stop waiting. Refresh the status to check an operation already
  submitted. If sign-in fails, address the reported issue and choose **Retry** for a new link.
- **Stop and switch:** Shown on the wait row only when the device supports force-switching, you are
  switching accounts (including **Verify and switch** on the default account), and the device reports
  that Antigravity must be idle first. Selecting it pauses automatic retries and asks for one confirmation
  stating that running Antigravity turns and watches for the current account on that device will stop,
  stopped work cannot be rolled back or restored automatically, and the current account stays active if
  switching or verification fails. Canceling the confirmation resumes waiting for idle; confirming sends
  one force-switch request and reports any failure directly without retrying automatically. Older device
  services report that you should wait for idle or upgrade the device service. Sign-in, re-authentication,
  sign-out, and account removal do not offer **Stop and switch**.
- **Default account:** Uses agy's existing device sign-in. The **Current** badge applies to agy started
  by Litch. agy in your terminal keeps its device sign-in; signing out of the default account also
  signs it out.
- **Upgrading a Mac:** With the standard ACP directory, saved accounts now renew their sign-in
  separately from the device account. If a saved account was current during the upgrade, choose
  **Sign in again** on that row once with the original Google email. It stays selected but cannot
  send messages until verified. Other saved accounts and existing conversations remain available.
- **Conflict when switching back:** If agy on the device now uses a saved account, Litch keeps your
  current account. On the default row, choose **Sign in again and switch** with its original Google email, or
  **Verify and switch** if you already restored that sign-in. This also works if an earlier version
  showed **Signed out**. Authorization updates agy on the device. Litch can verify the account before
  switching but cannot undo changes to the device sign-in.
- **Sign out or remove:** Clears that account's saved sign-in on this device and keeps shared conversations.
  If a sign-in expires, the identity does not match, or the installed agy cannot confirm file credential
  mode, sign in with the original Google account or switch to the default account.
- **Upgrading from separate account folders:** Sessions in the shared folder continue as before. Old
  account folders and backups stay on the device. Legacy conversations recorded by Litch remain in the
  list as read-only history. Sign in again before using an old account with this version.

agy 只在启动时读取登录状态。在 Litch 中登录、退出，或在终端另行登录后，设备在没有进行中的回合时改用新的 agy 进程，新建会话可选的模型与新建页一致。新建会话时选用的模型或思考强度当前账号不再提供（例如 agy 升级后改了名）时，会话改用 agy 的默认值创建，并在会话里提示一条说明。交出消息后 agy 90 秒内没有任何回应时，设备检查登录状态：未登录或登录已失效时停止该回合并提示到“账号”页登录；登录正常时不停止回合，只在会话里提示 agy 暂无回应（模型可能仍在思考或等待工具），需要时可手动停止，该回合结束后设备改用新的 agy 进程。

agy reads its sign-in state only at startup. After you sign in or out in Litch, or sign in from a
terminal, the device switches to a fresh agy process once no turn is running, so new conversations
accept the same models the new conversation page offers. If the model or reasoning level chosen for a
new conversation is no longer offered (for example after an agy update renamed it), the conversation
starts with agy's default and shows a short notice. If agy does not respond at all within 90 seconds
of a message, the device checks the sign-in state: when signed out or expired it stops the turn and
points you to the Accounts tab; otherwise the turn keeps running with a notice that agy has not
responded yet (the model may still be thinking or waiting on a tool). You can stop it yourself; once the
turn ends the device switches to a fresh agy process.
订阅额度跟随会话所属账号，显示在桌面输入区的用量圆环弹层、手机的“用量与额度”页：按模型组列出 5 小时／每周
已用百分比和重置时间（剩余量为 100% 减去已用量）。数据来自官方 `agy -p /usage --output-format json`，
不会启动模型回合或消耗额度。查看时才查询，30 秒内复用缓存；已查到额度后在回合结束时按相同间隔刷新。
未登录、查询失败或该账号没有提供额度时不显示额度条；API key 模式不查询订阅额度。
自定义 `CHA_AGY_ARGS` 为非标准 `acp` 参数时暂不查询，以免读到另一账号目录的额度。
登录状态用 agy 的只读会话查询验证；未提供查询能力时显示“登录状态未知”，网络错误显示失败原因，不当作未登录。登录和凭据由 agy 自己管理；Litch
不读取、复制或代存 OAuth 令牌。账号、套餐与第三方客户端的适用范围以 Google 当前政策为准，
使用订阅前应确认相关账号风险；官方 ACP 接口存在不等于任意消费订阅包装都已获授权。
Google 要求验证账号时，桌面和手机会话会把该回合标为失败，“账号”页会显示“需要验证”。
两处均会显示 agy 提供的说明和安全链接。若 agy 只提供标题，可在 Antigravity CLI 用同一 Google 账号
按验证提示操作，再回 Litch 重试。包含凭据或一次性参数的地址不会进入会话历史。

If Google requires account verification, the turn fails on desktop and mobile, and Accounts shows
Verification required. Both show the explanation and safe links supplied by agy. If agy only sends a
title, follow the verification prompt in Antigravity CLI with the same account and retry in Litch.
URLs containing credentials or one-time parameters are kept out of conversation history.

同一 Antigravity 下不同会话可能属于不同后端。已打开会话的能力、模型、权限模式以该会话后端
声明为准；改变新建默认后端不会把旧会话迁移过去。没有会话级声明时才使用 harness 默认能力。

ACP agent 声明的模式会出现在权限选项中，显示 agent 提供的名称。它们不代表 Litch 增加了
操作系统沙箱；模式与模型的调整在回合之间应用。只有 agent 声明图片输入时才能附图；官方
agy CLI 的具体能力以当前握手为准，不能套用独立 ACP 包的能力。文件引用在 agent 接受内嵌
资源且文件较小、可读为 UTF-8 时附正文，否则作为文件链接。

Antigravity 的 ACP 入口默认按 agy 配置审批。原生 Auto 是 agy 的自动审查模式，仍可能询问工作区外
写入、命令和 MCP。「完全访问」使用原生 Default，不经过 Auto 的终端沙箱和自动审查。
Litch 仅在该会话中对 agy 发来的工具审批选择「仅允许本次」，不显示审批卡或自动批准提示。Litch 不改 agy
配置或进程参数；没有一次性允许选项时取消该请求。切换权限后，下一条审批立即按新选择处理。
不提供只读或工作区沙箱。文件审批显示绝对路径；选择「本会话允许」后，同一会话中的同类文件
操作不再询问（编辑、移动、删除分别记），直到该会话关闭或服务重启。Litch 不把这项选择写进
agy 的永久规则。命令审批的理由与命令相同时只显示一次。

Antigravity 订阅会话可在用户回合里调用收尾工具。模型没调用时，Litch 不再追加“提醒收尾”回合，
避免模型为了查找收尾工具而额外运行工具、请求审批。

收尾等由 Litch 提供的工具在各权限档位都直接交给 Litch 执行；如果实际操作需要用户许可，仍由执行方询问。第三方 MCP 请求审批时显示工具名；agy 没有明确给出服务名时，不提供服务级限时允许。

agy 支持追加系统提示时（握手声明，agy 1.5.18 起已有），Litch 的会话说明（工具、经理、呈现风格等规则）
在新建会话时追加到 agy 的系统提示末尾，由 agy 随会话保存，之后恢复会话不再重复发送；不支持时仍随
Litch 的 MCP 服务提供，agy 可能读不到。在此之前创建、或创建时 agy 还不支持的会话，每次恢复时临时附上。
会话保存的是创建时的说明；Litch 更新后规则有变，新会话才用新规则。

会话报出 agy 的 `/compact` 命令后，上下文用量弹层的“压缩上下文”和 `/compact` 指令会交给 agy 压缩：
agy 让模型写一份接续摘要替换历史，对话里显示压缩分隔线，不显示摘要内容。压缩期间发的消息等压缩结束后送达。会话里
还没有任何回合时不压缩。agy 的 `/compact` 不再单列为技能；旧版 agy 没有该命令时不提供压缩入口。

ACP 在回合外推来的正文会显示为“后台续跑”，不再等下一条用户消息。agy 1.5.15 起，回合会等
子智能体跑完、结果在回合内显示，Litch 不再回读。更早的 agy 可能在父回合结束后停止推送子智能体
结果；对这些版本，Litch 只在观察到 `invoke_subagent` 且父回合正常结束后，显示“子智能体可能仍在
运行”，并在空闲期间回读历史。回读间隔从
3 秒逐步退避至 30 秒，最长 10 分钟；新内容立即显示，后半句在原条目更新，不重复追加。
已有内容一分钟未变化后，每 60 秒检查一次，不据此推断完成。十分钟最多检查 22 次；
这是结果检查，不是子智能体的精确状态或进度。用户发消息、停止、关闭或归档会话、修改
会话设置、连接断开时取消；回放出现下一条用户消息或超过 8 MiB 时也停止。预算结束时
撤掉检查行，只有一直没收到内容才提示“未收到后台结果，可发消息询问”。

Antigravity ACP uses agy's permission settings by default. Native Auto is agy's own review mode and
can still ask about writes outside the workspace, commands, and MCP calls. Full access uses agy's
Default mode without Auto's terminal sandbox or automatic review. Litch answers agy's tool requests
with **Allow once** in that session only, without showing cards or approval messages.
Litch leaves agy's configuration and process flags alone. A request with no one-time allow option
is cancelled. Switching permission takes effect with the next request, even during a turn. No
read-only or workspace sandbox is provided. File approvals show absolute paths. **Allow for this
session** remembers the same kind of file action in Litch (edit, move, or delete separately) until
the session closes or the service restarts. It does not change saved agy rules. Duplicate command
titles are omitted from approval reasons.

Antigravity subscription sessions can use the wrap-up tool during the user turn. If the model skips
it, Litch does not start a reminder turn that could trigger extra tool approvals.

Litch handles wrap-up and its other tools directly in every permission mode. Actions that need
permission still ask through the tool that performs them. Third-party MCP approvals show the tool
name. Timed approval for a whole server is unavailable when agy does not identify the server.

When agy declares system-prompt appending (present since agy 1.5.18), Litch's session instructions
(tool, manager and presentation rules) are appended to agy's system prompt when the session is created.
agy keeps them with the session, so resuming does not send them again. Otherwise they stay in Litch's
MCP server, which agy may not read. Sessions created earlier, or while agy lacked the feature, get them
attached again on every resume. A session keeps the instructions it was created with; rule changes in a
Litch update apply to new sessions.

Once the session reports agy's `/compact` command, Compact context in the context meter and the `/compact`
command ask agy to compact: agy has the model write a continuation summary that replaces the history. The
conversation shows the compaction divider, not the summary. Messages sent meanwhile are delivered after
compaction finishes, and a session with no turns yet is not compacted. agy's own `/compact` is no longer listed as a skill; older agy
without the command offers no compaction.

ACP output received between turns appears as a background continuation. From agy 1.5.15 the turn
waits for subagents and their results appear inside it, so Litch does not check history. Older agy
may stop forwarding subagent output after the parent turn ends; for those versions, after an
observed `invoke_subagent` and normal completion, Litch shows an uncertainty notice and checks
history while idle. New text
appears immediately; later chunks update the same item. Checks back off from 3 to 30 seconds and
then to 60 seconds after received content stays unchanged for a minute. Unchanged content does
not prove completion. The budget is 10 minutes, at most 22 checks. Sending a message, stopping,
closing, archiving, changing session settings, or disconnecting cancels it. A subsequent user
message in history or a replay exceeding 8 MiB also stops checks. At expiry the monitor disappears;
Litch only suggests asking about the result if no content arrived.

表单提问显示征询卡，数值、布尔和选项保留原始类型；取消或连接断开时不会默认接受。正式
宣告的子代理可以向父会话的订阅者请求审批，未宣告的会话仍拒绝。子代理不能直接发送用户
消息，只有 agent 明确授予取消能力时才能单独中断。

会话删除仅在 agent 声明支持时显示；最后一个订阅关闭且没有回合运行时可释放 ACP 会话，
历史仍保留。回退和主动压缩没有通用 ACP v1 方法，相关入口保持关闭（Antigravity 的压缩走 agy 自己的
`/compact`，见上文）。中途插话只对 Antigravity
开放：agy 在当前步骤之后把插进来的话并入同一回合；其他 ACP agent 收到新消息会排队到回合结束。
`acpControls` 集成接口支持按声明列登录方式、显式 authenticate/logout、通用 select/boolean
配置、MCP 服务和附加目录；不会自动登录、自动执行终端鉴权命令或扩大权限。URL 征询和音频
附件目前未开放。

ACP 的 `allow_always` / `reject_always` 表示让 agent 记住选择，规范没有保证只作用于当前会话。
选到此类选项时，Litch 会再明确说明实际范围并请求确认；未确认不会发送持久决定。
## Antigravity（实验性）

桌面和手机的 Antigravity 设置中，在「配置」选择鉴权方式并保存。「账号」随之显示 Google 订阅账号或
Gemini API key。两种方式都不提供 MCP 和指令文件设置，Antigravity 也不参与统一指令。

On desktop and mobile, choose and save an authentication method under **Antigravity → Config**.
**Accounts** then shows your Google subscription accounts or the Gemini API key setting. Neither mode
offers MCP or instruction file settings, and Antigravity is excluded from unified instructions.

详情设置的“鉴权方式”选择 Gemini API key 或 Google 订阅（官方 ACP）。切换后按提示重启，
只改变新建会话的默认后端；打开已有会话仍使用原后端。两边会话汇总显示，但不能互相恢复上下文。
订阅模式使用用户安装并登录的官方 `agy` CLI，默认参数 `acp`；设备设置的“命令行路径”指定
该 CLI（也可用 `CHA_AGY_CLI`），参数覆盖为 `CHA_AGY_ARGS`。Litch 不提取 OAuth，也不把 SDK API key 注入订阅后端。
会话能力随原后端显示；API key 模式的限制不代表订阅 ACP 的能力限制。

已安装 Antigravity App 或 IDE 不代表已安装订阅所需的 CLI。安装区域单独显示 agy CLI 的版本或
“未检测到 agy CLI”，并显示停用状态。CLI 按 PATH、官方安装目录发现，显式路径优先；macOS/Linux
的官方目录是 `~/.local/bin/agy`，Windows 是 `%LOCALAPPDATA%\agy\bin\agy.exe`。
安装区域提供“安装最新版”，由所选设备的服务执行官方脚本，远程设备同样支持。脚本按官方 manifest
校验下载包 SHA-512，安装过程和失败日志显示在界面；成功后检测实际版本、启用并重启引擎。
官方脚本已有 CLI 时直接退出，不支持指定版本或由此脚本升级；已安装时显示当前版本和“重新检测”。
失败时可复制官方命令，或查看[官方安装说明](https://antigravity.google/docs/getting-started)。
也可以在会话所在设备的终端运行：

```sh
# macOS / Linux
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://antigravity.google/cli/install.ps1 | iex
```

手动安装后开启设备设置中的 Antigravity“启用”，选择 Google 订阅（官方 ACP），在账号页登录，或按
[官方 ACP 说明](https://antigravity.google/docs/ide/extensions/acp/)运行 `agy acp --login`。
若终端未找到命令，使用上述安装目录的绝对路径。重新检测不自动替用户打开停用的 harness。

设备上的 `agy` 对应 Antigravity，默认关闭。当前 API key 后端使用独立 TypeScript 引擎和
SDK 0.1.23 的 localharness。第一次创建会话时从官方 PyPI 按需下载；Litch 不捆绑该程序，
也不要求 Python。程序、wheel 和 schema 均按版本与 SHA-256 固定；损坏或未知版本会明确报错。
已装 App、IDE 或 `agy` CLI 不代表已装 SDK runtime。
API key 模式无需安装 agy CLI；自定义 SDK runtime 仍用 `CHA_ANTIGRAVITY_CLI`，不要填到订阅 CLI 的路径项。

在 设置 → 设备 → Antigravity → 账号 配置 `GEMINI_API_KEY`，保存后重启引擎。
密钥只写不读回。默认模型和 Gemini API 地址在详情设置中修改，新建会话生效；自定义地址会
收到 API key。API key 后端没有订阅登录按钮，不读取桌面或 CLI 的 OAuth 缓存。

API key 后端支持文字流式、文件与同步命令工具、逐次审批、中断，以及自己创建的会话列表和恢复。
没有操作系统沙箱，每个工具执行前都要批准；拒绝或取消不执行。只有“逐次审批（无沙箱）”这一档，不能把它当作
只读或项目沙箱。第一期不支持计划、子代理、分叉、客户端工具或浏览器控制，模型切换需新建会话。
SDK 会话与 App/CLI 会话不可互相恢复。鉴权失效时更新 key；下载校验失败时检查指定路径或重新安装，
不要关闭校验或换未经核验的二进制。

The API key backend offers “Ask each time (no sandbox)”: every tool needs approval. It does not
provide read-only or workspace sandbox profiles, and it does not bypass approval.

Antigravity 默认使用订阅（官方 ACP）。只装 `agy`、未配置 API key 的用户无需下载 SDK runtime。
登录可在账号页通过链接和授权码完成，也可手动运行官方 `agy acp --login`。订阅通过官方 ACP 使用 CLI 登录；第三方客户端在消费套餐下的
适用范围仍需用户确认，存在账号限制风险。Litch 不读取或转存登录令牌。风险说明显示在“鉴权方式”
设置项，不另弹确认。API key 模式为低优先级实验选项，只有用户主动选择后才使用 localharness。
`agy` CLI 自动更新不会改动已保存的 Antigravity 账号凭据，也不会中断运行中的会话；仅在启动或重建 ACP 进程及切换账号时核对文件凭据模式与身份。若账号出现不可用、需登录或身份冲突，会话输入区会明确提示 Antigravity 账号状态并提供直达账号设置的入口。

Antigravity defaults to the official ACP subscription backend. Updating the `agy` CLI does not modify saved Antigravity account credentials or mark active accounts unavailable; file-token mode and account identity are verified when starting or rebuilding an ACP process or switching accounts. When an Antigravity account is unavailable, signed out, or has an identity conflict, the composer shows the specific Antigravity account state with a direct link to account settings.

### 旧版 Claude Code 的自动压缩窗口

Claude Code 低于 2.1.299 时，对话仍正常运行，本次启动不传入 Litch 配置的模型压缩窗口，
其他设置保持生效。对话内提示实际路径、版本和未生效的设置；安装/更新入口位于 设置 → 设备 → 对应 harness → 运行设置。
同一会话、同一路径与版本只提示一次；切换 CLI 或升级后重新判断。更新并重启后，保存的窗口设置生效。
这项降级只针对自动压缩窗口，不改变其他功能各自的最低版本要求。
