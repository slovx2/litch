# scripts/AGENTS.md

Operational scripts. See the [root AGENTS.md](../AGENTS.md) for build/test and
project-wide conventions. These run on Node directly (no build step) and ship as
plain `.mjs` / shell.

## Map

- `check-mermaid-viewer.mjs` — 对话 Mermaid 放大视图的隔离 Chromium 验收，验证三种皮肤、明暗和两档窗口尺寸，以及缩放、拖动、复位和关闭；`LITCH_MERMAID_EVIDENCE` 指定截图目录。

- `systemd-upgrade-sim/run.mjs` — 系统自启（systemd 用户服务）管着的设备换版本模拟：真 systemd 的 Debian 容器里装三版真 Go 程序（设备进程是夹具），喂桌面端的探测与换版本脚本；要 Docker，不进 CI。

- `codex-shim` — the `PATH` shim Codex App invokes. Routes `codex app-server`
  into the adapter (`CHA_CLAUDE_ADAPTER`); forwards everything else to the real
  Codex CLI (`CODEX_REAL`). Keep it dependency-free and POSIX-sh portable.
- `codex-harness-adapter-mode` — host helper to switch runtime backends, restart bridges,
  and read status/logs. Writes `~/.codex-harness-adapter/runtime.env`.
- `hooks/guard.mjs` — Claude Code hook enforcing project conventions (blocks
  build-artifact edits; warns on non-`.mts` src, misplaced runtime code, and
  files > ~1000 lines). Wired in `.claude/settings.json`. Must exit 0 on any
  internal error so it never wedges a session.
- `doctor.mjs` — environment self-check (`npm run doctor`).
- `smoke-real-claude.mjs` — round-trips a real Claude turn (`npm run smoke:real`).
- `acceptance-*.mjs` — end-to-end checks (local-remote, gui-ssh-localhost,
  ssh-runtime-matrix); transcripts land under git-ignored `.codex-harness-adapter/`.
- `probe-*.mjs` — capability / codex-cli-remote probes.
- `dsh-poc-serve.mjs` — isolated DeepSeek Harness entry (workspace CLI, loopback
  mock model, own state dir and port; HTTP(S) to anything but loopback goes to a
  trap proxy that `--verify` requires to stay unused — not `sandbox-exec`, whose
  localhost rule on macOS 14 sporadically refuses allowed loopback connects with
  EPERM, which cost dsh its non-retried title request on CI). `--verify` runs the
  protocol-level check over real SSH (`npm run test:dsh-ssh`); `--gui` keeps it up
  for the desktop app. Needs a user-installed `dsh` (`CHA_DSH_CLI` or `PATH`).
  `dsh-poc-diagnostics.mjs` is a test-only dsh plugin it mounts through the
  instance's `DSH_HOME/cordis.patch.yml`: dsh's own warn/error lines (which the web
  profile otherwise keeps in memory only), the fate of each session-title request
  and every model `fetch` (with the full cause chain when it fails — dsh itself
  reduces it to a message and a code) go to stderr, i.e. the instance's
  `runtime.log`; a missing title quotes them.

- `bench-router.mjs` (+ `bench-router-model.mjs`, its mock model in a worker
  thread) — measures what the device process's routing layer adds in latency and
  CPU: the same isolated Pi entry is driven directly and through the aggregation
  socket (`npm run bench:router`). Manual only, not part of CI; read the load
  averages it prints before trusting latency numbers.
- `bench-delta.mjs` (+ `bench-delta-model.mjs`, its mock model in a worker
  thread) — measures how the Pi entry's cost per streamed delta grows with the
  length of the answer (`npm run bench:delta`): the same kind of delta (answer
  text, thinking, or the arguments of a `write` tool call) at several counts and
  sizes, CPU time of the runtime process per delta. A flat "per delta" column
  means linear; a rising one means something is redoing work proportional to
  what has already streamed. `--cpu-prof <dir>` runs the runtime under Node's
  sampling profiler; `bench-delta-hot.mjs <dir>` turns the result into tables
  (who owns the time, hottest functions, adapter functions with their callees).
  `--engine <file>` points it at another build for a before/after comparison.
  Manual only, not part of CI.
- `bench-delta-claude.mjs` (+ `bench-delta-claude-model.mjs`) — the same
  measurement for the Claude entry (`npm run bench:delta -- --entry claude`;
  `bench-delta.mjs` hands over to it, options are the same). The real Claude
  Code CLI sits between the mock model (Anthropic Messages SSE) and the entry,
  so it needs `CHA_CLAUDE_CLI` pointing at an isolated CLI (it never falls back
  to the `claude` on `PATH`) and reports three processes separately: the entry,
  the process guard that relays the CLI's stdio, and the CLI itself, each from
  the moment the model starts streaming to the end of the turn. Same
  `--cpu-prof` / `bench-delta-hot.mjs` workflow. Manual only, not part of CI.
- `bench-mcp-reuse.mjs` — measures what reusing the Claude entry's MCP
  connections across turns saves: the same turns (each calls a tool of one
  stdio and one Streamable HTTP server, both in the thread config) run with
  reuse and with `CHA_CLAUDE_MCP_IDLE_MINUTES=0`, and it reports the per-turn
  MCP preparation time from the entry's debug log (`native.mcp.prepared`),
  the time to the turn's first model request, and how many times each server
  was started or handshaken. `--latency` delays every HTTP request,
  `--stdio-delay` delays the stdio server's first answer. Needs a build and
  `CHA_CLAUDE_CLI`. Manual only, not part of CI.
- `build-cli.mjs` — builds the Go CLI into `bin/`. Fails loudly when `go` is
  missing (it does not skip): engine and device tests need the CLI for the
  pty bridge.
- `adapter-stage.mjs` — stages the adapter tree (Go CLI, official Node, engine
  packages with runtime deps only; there is no `scripts/` directory in the
  staged tree any more). Runs a pty-bridge self-check on the staged CLI. Shared by the desktop app
  (`apps/desktop/scripts/stage-adapter.mjs`) and the standalone release.
  Audits the result: no foreign-platform binaries, no harness CLIs.
- `package-adapter.mjs` — builds the standalone release archives
  (`npm run package:adapter`), the checksum list and a copy of `install.sh`.
  Writes `.tar.gz` (Unix) and `.zip` (`win32-x64`, via `zip-archive.mjs`)
  deterministically across hosts.
- `zip-archive.mjs` — pure-Node deterministic ZIP reader/writer (CRC-32 + deflate),
  shared by `package-adapter.mjs` (`win32-x64`) and `apps/desktop/scripts/node-runtime.mjs`.
- `adapter-launcher.cmd` — Windows `.cmd` entry point inside the `win32-x64` standalone
  release; mirrors `adapter-launcher.sh` for `codex-harness-adapter.cmd` and `litch-machine.cmd`.
- `check-adapter-win32.mjs` — cross-stages/packages `win32-x64` and verifies
  `codex-harness-adapter-SHA256SUMS.txt`, ZIP layout, `.cmd` CRLF launchers, and PE x64 headers.
- `check-adapter-home-isolation.mjs` — runs two real isolated `adapterHome` device services
  concurrently and verifies lock/socket/SQLite/settings/stop isolation.
- `build-client-packages.mjs`, `package-client-packages.mjs`, `check-client-packages.mjs` —
  builds, packs (`.tgz` + SHA-256 + manifest), and verifies external consumption of
  `@litch/protocol` and `@litch/core` (tarball, local `file:`, NodeNext/Bundler types, browser bundle).
- `package-cha.sh` — builds `cha-v<version>.tar.gz` (Claude entry build plus
  `cha-build.json`, for an integrator) and `cha-SHA256SUMS.txt` in
  digest-pinned containers, so a commit always yields the same sha256. Run by
  `release.yml`; `--ref v<version>` backfills a published release.
- `adapter-launcher.sh` — entry point inside the standalone release; resolves
  its real location and passes every argument through unchanged. The CLI picks
  the bundled Node by itself when `--node` is not given. POSIX sh, no PATH
  changes.
- `install.sh` — user-facing installer/upgrader/uninstaller for the standalone
  release. POSIX sh; must pass `sh -n` and shellcheck. Never stops a running
  service. Messages are bilingual (`say 中文 English`).
- `check-adapter-package.mjs` (+ `-guest.mjs`) — container verification of the
  release (`npm run check:adapter-package`, needs Docker; skipped without it).

## Conventions

- Shell scripts: no Bash-only features in `codex-shim` (it runs under the remote
  login shell). Keep it side-effect free except routing.
- `.mjs` scripts read no build output unless they `npm run build` first (the
  acceptance/smoke scripts do via their npm wrappers).
- When adding a hook, branch on `hook_event_name`, read JSON from stdin, and
  fail open (exit 0) on error.
- `.mjs` scripts are Biome-formatted (`npm run format` covers `scripts/`); the
  shell scripts (`codex-shim`, `codex-harness-adapter-mode`) are left untouched.

## 对话媒体菜单验收

先 `npm run client:build`，再 `npm run client:check:transcript-media-menu`。隐藏 Electron 窗口加载正式组件与模拟核心；文件外壳和剪贴板使用隔离替身，外网下载使用已读取的 Blob，不访问公网。覆盖菜单操作、失败提示、键盘和三平台文案。截图默认写 `.artifacts/transcript-media-menu/`，可用 `LITCH_MEDIA_OUTPUT` 指定目录。

## 内置用户标签认领验收

`node third_party/litch-automation/packages/browser/scripts/check-user-tabs.mjs` 用隐藏 Electron 窗口、隔离 HOME 和回环站点验证用户标签认领、租约冲突、输入接管、下载、登录交接失败保留及回合交还。相关定向单测在通用包 `packages/browser/test/user-tabs.test.mts`；产品原浏览器冒烟 `node apps/desktop/scripts/check-browser.mjs` 同时保留。

## 设备 Chrome 设置验收

先 `npm run client:build`，再运行 `node scripts/check-device-chrome-settings.mjs [截图目录]`。正式桌面设备详情接模拟核心，不连真实设备；覆盖页面只留一行状态、“连接…”对话框里的编号步骤、连上后自动关闭、复制全文及停用命令，并用隔离浏览器输出三种皮肤的状态截图。

## 手机经理控制台验收

`npm run client:check:manager-mobile` 先生成手机 WebView 资源，再自动分配空闲端口，启动本工作树的隔离 Expo 预览并运行正式页面验收，结束或中断时清理自有进程。需要先安装 `apps/mobile` 依赖和隔离 Chrome for Testing（可用 `LITCH_CHROME_BINARY` 指定）。入口是 `check-manager-mobile-run.mjs`，生命周期实现与单测在 `manager-mobile-runner*`；不设置 `CI=1`，不改现有服务器或工作树配置。

## 归档来源建议开始验收

设备定向回归见 `packages/device/test/archived-proposal-model.test.mts`，与原有 `manager-archived-proposals`、`model-ranking` 用例一起跑。回环 Vite 下跑 `node scripts/check-local-workspace-ui.mjs --archived-suggestion` 验两种设备身份及中英文卡片；Expo 预览 `scene=suggestion-detail&archived=1` 可交给 `scripts/check-mobile-suggestion-detail.mjs` 验手机。界面夹具只替换动作回包，不作为设备策略的证据。

## 引擎启动恢复验收

`node scripts/check-harness-recovery.mjs [Expo 预览 URL] [截图目录]` 使用正式设备列表与隔离核心，验证启动中、启动失败和停止时的直接重启、忙中取消及 force 确认；传 Expo URL 时同时验手机。Claude 大历史启动及按需修复的定向回归在 `packages/claude/test/startup-history.test.mts`，按包内说明编译并预加载隔离环境。

## Windows Codex 启动锁权限

`repair-codex-control-windows.ps1` 显式指定 Codex 数据目录和备份目录，默认只读预览，`-Apply` 才收紧闲置启动锁目录的权限；边界与操作见产品手册 troubleshooting。定向回归 `test-repair-codex-control-windows.ps1 -FixtureDirectory <不存在的隔离绝对路径>`。两份脚本保留 UTF-8 BOM，供 Windows PowerShell 5.1 正确读取中文注释。

## 搜索失败诊断

`client:check:search` 不进 CI（`ci.yml`、`full.yml` 都不跑）：在 GitHub 共享 runner 上不稳定，原因未查清。改动搜索、对话滚动或回合窗口后在本地单独跑 `npm run client:check:search`。前提是 `npm run client:setup` 装好界面依赖，以及一份隔离的 Chrome for Testing：用 `LITCH_CHROME_BINARY` 指定，否则取 `~/Library/Caches/ms-playwright/chromium-*` 里最新的一份。脚本自己起回环 Vite，也可以用 `LITCH_SEARCH_UI` 指向已经起好的夹具。

`client:check:search` 的功能断言不靠重试掩盖失败。`LITCH_SEARCH_FAILURE` 保留当前查询、页面身份、Worker 的创建/终止、请求序号与回包，以及页面异常；轨迹只用于隔离夹具，最多保留 200 条。若显示“正在搜索…”，先区分未投递、投递抛错、Worker 未返回和过期结果，再改对应实现。诊断不能代替根因证据，不能把故障注入复现认作 CI 原因已确认。

2026-11-01：搜索输入到下一帧的计时退出门禁。`client:check:search` 仍预热并按查询记录 11 次样本、p50/p90/max，以及是否达到 100ms 参考值，但不据此失败；命中、高亮、可见性、排除工具与查询完成的断言保持不变。单次改为 p90 后，在低优先级并发压力下仍测到 114.6ms；该墙钟值混入帧调度等待，不能稳定归因到产品计算。`LITCH_SEARCH_CPU` 可供手工诊断，设计目标没有调高。

## 会话参数持久化验收

`CHA_CODEX_CLI=<隔离安装的 Codex> node --import tsx scripts/check-session-settings.mjs` 用正式核心、原生 Codex 和回环假模型核验切换立即写入、无参数回合继承与重启恢复。配置和工作目录全部隔离，不读取个人凭据。Claude 的对应定向用例在 `packages/claude/test/session-settings-persistence.test.mts`，运行前按包内说明编译并预加载隔离环境。

## 无人值守界面权限验收

`node scripts/check-external-access.mjs` 用隔离 CFT 和正式 React 组件，验证缺 access 只读、配置与自启独立授权、打开配置向导与桌面/手机分拣表单后撤权。手机原生控件映射为浏览器表单，只验证组件权限逻辑；设备端权限由 `scripts/check-external-github.mjs` 的管理员/只读连接回归覆盖。
