# 导出与消费客户端包

`@litch/protocol` 与 `@litch/core` 是纯 TypeScript / ESM 包，无第三方运行依赖，不依赖 Node、DOM 或 Electron，可供外部宿主（桌面端、Web 端或其他前端壳层）直接消费。仓库内 `packages/ui`、`apps/desktop`、`apps/mobile` 仍保留既有源码路径别名，不受导出脚本影响。

## 构建与打包命令

```bash
# 1. 仅编译可消费产物（.mjs + .d.mts/.d.ts）
npm run build:client-packages

# 2. 编译并打包 tarball、SHA-256 清单与发布清单（默认输出到 .artifacts/client-packages）
npm run package:client-packages -- --out /path/to/out

# 3. 完整闭包与仓外消费校验（含 tarball、file: 本地联调、NodeNext/Bundler 类型检查与浏览器打包）
npm run check:client-packages
```

打包产物：

- `litch-protocol-<版本>.tgz`
- `litch-core-<版本>.tgz`
- `litch-client-packages-SHA256SUMS.txt`（标准 `sha256sum -c` 格式）
- `litch-client-packages-manifest.json`（含版本号、提交 SHA、各包文件名、大小、SHA-256、导出入口与仓库相对路径）

## 导出入口

- `@litch/protocol`
  - 主入口：`@litch/protocol`（`dist/packages/protocol/src/index.mjs` + `.d.mts`）
  - 子路径：`@litch/protocol/<模块>`（如 `@litch/protocol/feishu`、`@litch/protocol/harness-identity`）
  - 数据：`@litch/protocol/harness-identity.json`
- `@litch/core`
  - 主入口：`@litch/core`（`dist/pkg/packages/core/src/index.mjs` + `.d.mts`）

## 外部宿主接入方式

### 方式一：正式交付（固定版本 tarball + SHA-256 校验）

```bash
sha256sum -c litch-client-packages-SHA256SUMS.txt
```

在宿主 `package.json` 中固定引用对应 tarball（精确版本，无 `^`/`~`）：

```json
{
  "dependencies": {
    "@litch/protocol": "file:./vendor/litch-protocol-0.61.1.tgz",
    "@litch/core": "file:./vendor/litch-core-0.61.1.tgz"
  }
}
```

### 方式二：改造期本地联调（`file:` 目录依赖）

先在 Litch 仓库执行 `npm run build:client-packages`，然后在宿主 `package.json` 指向本地包目录：

```json
{
  "dependencies": {
    "@litch/protocol": "file:../litch/packages/protocol",
    "@litch/core": "file:../litch/packages/core"
  }
}
```

若外部宿主使用 Vite / esbuild 等打包器需要源码级热更新，也可在开发配置中直接将 `@litch/protocol` 与 `@litch/core` 别名指向 `packages/protocol/src/index.mts` 与 `packages/core/src/index.mts`。

## 嵌入桌面对话：`@litch/chat-ui`

需要 Node 24、仓库根和 `packages/ui` 的锁定依赖。默认的双包流程不要求安装 UI；显式加 `--with-chat` 一次产出三包和同一份校验清单，或加 `--only chat-ui` 只打界面包。

```bash
npm ci
npm ci --prefix packages/ui
npm run package:client-packages -- --with-chat
# 使用隔离的 Chrome for Testing 校验仓外安装、两种类型解析、生产构建与实际交互
LITCH_CHROME_BINARY=/absolute/path/to/chrome npm run check:chat-ui
```

从 `.artifacts/client-packages/` 取同一提交的三个 tarball，核对清单的提交和 SHA-256。宿主以精确的 `file:` 路径安装，将三条依赖一起更新；即使版本名相同也须刷新宿主锁文件中的完整性值。不要混用旧版核心，非重试错误和精简订阅依赖新版投影。运行时 peer 为同版本的 `@litch/core` 及 UI 清单指定的 React、React DOM（本版均为 19.3.0）。界面包仅供浏览器渲染进程使用，包含声明、按需渲染器、Worker 和字体；不依赖 Electron、桌面主进程或终端包。

### 数据路径和生命周期

1. 在宿主受信任进程中用 `createCore({clock, version, devices})` 管理设备，`devices[].open` 提供通往已授权设备的 `TransportOpener`。调用 `core.start()`，每个渲染端用 `serveChannel(port, core, {clock})` 接入。已有 CoreHost 可直接接。宿主继续负责连接、授权、账号、设备选择及会话创建。
2. 渲染端用 `connectChannel(port)` 得到稳定的 `CoreChannel`。两端的 `Port` 要有 `post(message)`、`listen(handler)`、`close()`；只传结构化消息，不把原生对象或带凭证的连接参数交给页面。同进程开发可用 `createPortPair()`。可运行示例见 `packages/ui/test/chat-consumer.tsx`。
3. 挂载已有会话，切换时更新两个标识。组件自行起停 Replica、订退会话，不关宿主共享的 channel。宿主销毁连接时再 `channel.close()` 并执行 `serveChannel` 返回的清理函数。每个页面建议只挂一个活动详情，草稿、查找高亮、通知和快捷键沿用桌面窗口语义。

```tsx
import { ChatSurface, type ChatSurfaceProps } from '@litch/chat-ui'
import '@litch/chat-ui/style.css'

export function Detail(props: ChatSurfaceProps) {
  return (
    <ChatSurface
      {...props}
      profile="consumer"
      style={{
        '--panel': 'var(--bg-surface)',
        '--raised': 'var(--bg-input)',
        '--ink': 'var(--text-primary)',
        '--ink-2': 'var(--text-secondary)',
        '--ink-3': 'var(--text-muted)',
        '--accent': 'var(--host-accent)',
        '--ui': 'var(--font-sans)',
        '--mono': 'var(--font-mono)',
      }}
    />
  )
}
```

父容器需要确定高度，弹性布局设 `min-height: 0`。在父元素定义 `--host-accent: var(--accent)`，避免同名变量循环。样式用原生 `@scope (.litch-chat)`；主题由 `theme="light" | "dark"` 指定，省略跟随系统。传入 `locale`，中文使用简体中文，其余默认英语；德语、西语等通过 `translate(key, args, fallback, locale)` 接宿主词典，返回 undefined 时保留原译文。原始错误、用户消息和模型回答不由词典改写。

### 宿主回调与显示范围

`sendMode="now"`（默认）在回合进行中优先插话；设备不支持时自动排队。`sendMode="queue"` 先排队，设备支持插话时可在托盘中立即插入。

必填属性只有 `channel`、`deviceId`、`sessionId`。以下函数放在可选的 `host` 对象中：

| 回调 | 行为 |
| --- | --- |
| `onOpenAccountSettings(harnessId)` | 认证、缺凭证、限流错误旁显示账号设置。按会话的 harness 标识路由；单引擎 Claude Code 为 `claude`，聚合设备以其声明为准。 |
| `onOpenExternalUrl(url)` | 接管 HTTP(S) 链接，由宿主决定如何打开。 |
| `onOpenLocalFile(file)` | 接管已解析的文件或目录；参数含设备、根、路径及可选行号、片段。不提供则用内置预览。远端路径属于该设备。 |
| `onSelectDirectory(session)` | 显示添加文件夹按钮；异步返回该设备可读的绝对路径或 null。普通文件和图片可直接选择、粘贴、拖放。 |
| `onBrowserSignIn(ask, choice)` | 宿主执行 self 或 cancel 登录交接，并负责撤下对应请求；异步返回是否受理。无桥接时只允许拒绝。 |
| `onOpenSession(session)`、`onNewSession()`、`onOpenTerminal()` | 由宿主导航到其他会话、处理 /new 或打开终端。/terminal 仅在 developer 且提供回调时显示。 |

默认 consumer 隐藏分叉、工作树选项、来源栏、目录元数据及文件诊断。两种模式均不加载应用侧栏、设置页、Git 分支选择、新会话页或终端面板。按设备能力提供模型、思考强度、权限、计划、技能、上下文与额度；消息区聚焦时用 Ctrl/Cmd+F 查找。显示开关不是权限边界。

### WakeQora Next 接线

- 在 `clients/koala-desktop` 继续沿用 `file:../vendor/litch/`。个人助手保留列表、导航和 Onboarding；`AssistantSection` 的正文、待处理卡片和输入区合并为一个 Detail。用工作机对应的核心设备 ID 和 `activeThread.remoteThreadId`，不能用客户端草稿 ID。新会话先拿到真实线程标识再挂载。
- `AiColleaguesSection` 的试用与正式入口保留业务身份、权限和渠道区分。受限会话必须由宿主在受信任进程内校验订阅和命令、保留逐回合鉴权、技能与附件策略，按业务范围过滤可见摘要；不可把管理员连接原样暴露给受限页面。
- 现有 `createRpc` 或消息数组不等于 CoreChannel。让核心处理原始通知和请求，避免同一会话同时由旧桥及核心消费、答复。若自建 CoreHost，至少承接 app、目标设备 sidebar、session 快照与增量，以及所启用功能的命令和主题（例如 device.composeOptions、projectPermission、accountLimits、files.*、session.send/steer/respond）。登录交接由宿主浏览器服务完成。配置页直接使用当前会话的账号标识，无需在 Onboarding 预发模型请求。
- 生产 Vite 使用相对资源路径、同一份 React。确认宿主应用协议能加载同源模块 Worker 和字体；如文件预览受宿主 CSP 限制，可由 `onOpenLocalFile` 接管。
