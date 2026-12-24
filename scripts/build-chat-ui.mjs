// 独立暂存包，不把桌面应用的依赖、入口和 public 资源装进宿主。
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const ui = join(repo, 'packages/ui')
const dir = join(ui, '.artifacts/chat-ui')
export const chatPackage = { key: 'chat-ui', name: '@litch/chat-ui', dir }

export function buildChatPackage() {
  const run = (bin, ...args) =>
    execFileSync(process.execPath, [bin, ...args], { cwd: ui, stdio: 'inherit' })
  run('node_modules/vite/bin/vite.js', 'build', '--config', 'vite.chat.mjs')
  run(
    join(repo, 'node_modules/typescript/bin/tsc'),
    '-p',
    'tsconfig.json',
    '--noEmit',
    'false',
    '--declaration',
    '--emitDeclarationOnly',
    '--rootDir',
    repo,
    '--outDir',
    join(ui, '.artifacts/chat-types'),
  )
  copyFileSync(
    join(ui, '.artifacts/chat-types/packages/ui/src/embed/index.d.ts'),
    join(dir, 'dist/index.d.ts'),
  )
  const css = join(dir, 'dist/style.css')
  // 作用域覆盖依赖自带的 CSS、元素选择器和通用类。把原文档的根与 body 映射到挂载点。
  const styles = readFileSync(css, 'utf8')
    .replaceAll(':root', ':scope')
    .replace(/^html,\s*body,\s*#root\s*\{/m, ':scope {')
    .replace(/^body\s*\{/gm, ':scope {')
  writeFileSync(css, `@scope (.litch-chat) {\n${styles}\n}\n`)
  writeFileSync(join(dir, 'dist/style.d.ts'), 'export {}\n')
  const { version, license, dependencies } = JSON.parse(
    readFileSync(join(ui, 'package.json'), 'utf8'),
  )
  const manifest = {
    name: chatPackage.name,
    version,
    license,
    private: true,
    type: 'module',
    types: './dist/index.d.ts',
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './style.css': { types: './dist/style.d.ts', default: './dist/style.css' },
      './package.json': './package.json',
    },
    files: ['dist'],
    peerDependencies: {
      '@litch/core': version,
      react: dependencies.react,
      'react-dom': dependencies['react-dom'],
    },
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}
