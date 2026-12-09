import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mobile = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const katex = join(mobile, 'node_modules/katex/dist')
// 原生 WebView 不读设备文件，也不联网；只保留当前系统 WebView 都支持的 WOFF2。
const css = readFileSync(join(katex, 'katex.min.css'), 'utf8').replace(
  /src:url\(fonts\/([^)]*\.woff2)\) format\("woff2"\)[^;}]*/g,
  (_match, font) =>
    `src:url(data:font/woff2;base64,${readFileSync(join(katex, 'fonts', font)).toString('base64')}) format("woff2")`,
)
if (css.includes('url(fonts/')) throw new Error('存在未内联的 KaTeX 字体')
const page = readFileSync(join(mobile, 'src/web/math-page.html'), 'utf8').replace(
  '/* KATEX_CSS */',
  () => css,
)
writeFileSync(
  join(mobile, 'src/web/math-html.generated.ts'),
  `// 生成文件：npm run web:build\nexport const MATH_HTML = ${JSON.stringify(page)}\n`,
)
