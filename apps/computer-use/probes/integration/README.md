# 后台执行与画中画集成验收

这里编译产品的 Swift 源文件，仅用测试入口替换 `main.swift`。入口只接受
`/tmp/litch-cu-` 开头的状态目录和一次性令牌；正式助手的团队验签没有放宽。
`LITCH_CU_PROBE_NO_PRIVATE=1` 只存在于测试入口，用于验证私有鼠标不可用时的回退。

在仓库根目录、Node 24 环境下构建：

```sh
LITCH_SIGN_IDENTITY=<原有探针签名身份> node apps/computer-use/probes/integration/build.mjs
node_modules/.bin/esbuild apps/computer-use/probes/integration/check.mts \
  --bundle --platform=node --format=esm \
  --outfile=apps/computer-use/.artifacts/integration/check.mjs
```

默认输出到系统账户目录下的
`~/Library/Application Support/Litch Tests/computer-use/Litch Background Input Probe.app`，跨工作树共用。
运行中的探针和构建器使用内核锁互斥，构建不会覆盖正在使用的应用。
签名与系统确认见 [测试签名与系统确认](PERMISSIONS.md)。默认保留原有探针签名；
只有显式设置 `LITCH_CU_SIGN_IDENTITY` 才启用测试专用证书加固，不强制新建证书。
源码、配置、工具链和产物都未变时复用签名产物；
`--rebuild` 强制重建，用于核验两次构建的身份与授权是否保持。
包标识是 `io.github.slovx2.litch.background-input-probe`；由 LaunchServices 独立启动，
不借终端或其他应用的权限。系统设置 → 隐私与安全性中，用户需要为这个探针开启
“辅助功能”和“屏幕与系统音频录制”。真正首次采集还可能弹“直接访问屏幕”的确认；
必须由用户处理。权限预检为 true 不等于实际采集成功，不修改 TCC 绕过授权。

目标窗口来自 `../background/` 的自有 AppKit、Electron 和守卫夹具。先按照该目录说明
构建、启动夹具，再运行：

```sh
node apps/computer-use/.artifacts/integration/check.mjs \
  /tmp/litch-cu-fixtures /tmp/litch-cu-integration-results
```

运行前确认无人使用电脑，并独占 GUI 验收时段。脚本会激活自有夹具，只在这些窗口中
输入测试内容。运行时重新读取权限、责任进程和鼠标能力；正常/私有不可用各一轮，覆盖
中英文逐字符、点击、滚动、前台恢复、固定预览不激活、输入租约互斥、长文本取消。
系统提示出现或前台异常时立即停止，不能代点确认后把失败轮算成通过。

每轮保存 `report.json`、通知摘要和自有窗口截图；图像不含用户页面。临时
`caffeinate -d -i -w <探针 PID>` 在 finally 中退出，并在报告中记录 PID 和退出状态。
探针退出后可撤掉上述两项系统授权。SIP 开启与关闭的证据必须分别记录。

`prepare-fixture.mjs` 用现有假模型夹具生成独立的桌面 UI 验收入口，供真实 Litch
窗口连接；不使用个人模型配置或真实用户状态。UI 验收应另记截图、停止/接管、窗口
移动和缩放、首帧确认、无消费者停流及视觉检查，不能用这里的动作结果代替。

## 回归与远程链路

启动器直接使用第三方通用 `MacLauncher`，显式传入 `identity.mjs` 的探针身份与环境键；
构建产物的包标识、显示名和可执行文件名也来自同一配置。正式 Litch 包装器继续只接受正式助手。

无需系统授权的身份合同回归（也包含在桌面 `test:computer-use` 中）：

```sh
node --test apps/computer-use/probes/integration/identity.test.mjs
node --test apps/computer-use/probes/integration/shared-probe.test.mjs
```

构建独立探针及下方宿主驱动后，可单独验证原生握手与退出；此入口关闭鼠标自测，
不采集屏幕、不发送输入、不请求权限，日志保存在输出的 `/tmp/litch-cu-handshake-*` 目录：

```sh
node apps/computer-use/probes/integration/handshake.mjs
```

`swift test --package-path apps/computer-use` 包含真实 Connection 的控制请求绕过长动作、
大图布局不撑大浮窗、首次输入等待自测/取消、浮窗系统输入穿透及恢复测试。
`node --test packages/ui/test/automation-cue.test.mjs` 执行 SideSlot 的冷加载分支和真实
预览 cue；侧面板尚未加载时仍必须订阅活动并打开预览。

先构建上面的签名探针，再构建无界面的真实宿主驱动：

```sh
node apps/computer-use/probes/integration/build-driver.mjs
# 无标题浮动对话框：截图窗口号、像素点击归属、文本/物理键码、组字和旧坐标失效。
node apps/computer-use/probes/integration/capture-check.mjs /tmp/litch-cu-popup-evidence --popup
# 三次冷启动；可选第二个目录让每次启动后立即点击自有 AppKit 按钮，复验自测竞态。
node apps/computer-use/probes/integration/startup.mjs \
  /tmp/litch-cu-startup /tmp/litch-cu-fixtures
```

远程验收需要事先准备好的独立 SSH 配置、隔离适配器及回环假模型。假模型按提示中的
`LITCH_TOOL_PLAN` JSON 数组依次生成客户端工具调用，最后返回 `LITCH_REMOTE_DONE`。
脚本不安装/升级远端程序、不更改远端环境；调用使用真实 Pi→设备→SSH→core→clientTools→助手。

```sh
LITCH_SSH_CONFIG=<隔离 ssh_config> \
LITCH_REMOTE_ADAPTER=<远端隔离包装脚本> \
LITCH_REMOTE_CODEX=<远端禁用原生 Codex 的路径> \
LITCH_CU_REMOTE_ALIAS=<测试 SSH 别名> \
LITCH_CU_REMOTE_CWD=<远端隔离目录> \
node apps/computer-use/probes/integration/remote.mjs \
  /tmp/litch-cu-fixtures /tmp/litch-cu-remote-results
```

设置 `LITCH_CU_REMOTE_TARGET=electron` 复验 Chromium 前台回退；默认 AppKit。
`LITCH_CU_REMOTE_PIN=0` 是仅测试面板帧、不固定浮窗的对照组。默认固定浮窗应覆盖目标
按钮的位置，以检测系统点击被浮窗截走的问题。覆盖中文、点击、滚动、本机帧/固定窗口，
随后分别在长输入中中断回合、关闭本轮 SSH transport，确认原生文本停止且守卫未收到字符。
`preview-panel.png` 是自有 NSView 位图，不是 WindowServer 合成截图。
`LITCH_CU_SYSTEM_SCREENSHOT=1` 在点击完成后用 `screencapture -l` 只截本助手报告的浮窗。
正式共享策略 `.none` 会让该命令失败；视觉验收可额外显式设置
`LITCH_CU_PROBE_SHARE_PREVIEW=1`，只有测试 main 将自身浮窗临时设为 `.readOnly`。
这种截图只证明合成外观，不能作为产品截图排除策略的测试结果。
远程共享环境的清理由搭建者统一安排；本脚本只退出自己的本机助手与 caffeinate。
