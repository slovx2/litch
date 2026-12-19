# 导出与消费 `@litch/protocol` 和 `@litch/core`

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
