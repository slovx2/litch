// 使用应用构建的相对资源路径，宿主再次打包时仍能发现 Worker 和字体。
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  publicDir: false,
  define: { __LITCH_EMBED__: 'true' },
  resolve: {
    // Worker 不经过宿主解析，单独打入所用的搜索投影。
    alias: { '@litch/core': fileURLToPath(new URL('../core/src/index.mts', import.meta.url)) },
  },
  build: {
    target: 'es2023',
    outDir: '.artifacts/chat-ui/dist',
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    cssMinify: false,
    modulePreload: false,
    rolldownOptions: {
      input: 'src/embed/entry.ts',
      preserveEntrySignatures: 'strict',
      external: /^(?:react(?:-dom)?(?:\/.*)?|@litch\/core)$/,
      output: {
        entryFileNames: 'index.js',
        assetFileNames: (asset) =>
          asset.names.includes('style.css') ? 'style.css' : 'assets/[name]-[hash][extname]',
      },
    },
  },
})
