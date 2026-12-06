// 用正式对话窗口和模拟模型验证 HTML；浏览器只收 React 创建的白名单元素。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'

async function prepare() {
  const until = async <T,>(get: () => T | null | undefined | false): Promise<T> => {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const result = get()
      if (result) return result
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw new Error('等待 Markdown HTML 验收场景超时')
  }
  const input = await until(() => document.querySelector<HTMLTextAreaElement>('textarea.cmp-text'))
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
    input,
    'markdown html fixture',
  )
  input.dispatchEvent(new Event('input', { bubbles: true }))
  const send = await until(() =>
    document.querySelector<HTMLButtonElement>('.dock .send:not(.stop):not(:disabled)'),
  )
  const seen = new Set<string>()
  const observer = new MutationObserver(() => {
    const live = document.querySelector('.md.live')
    if (live) seen.add(live.textContent ?? '')
  })
  observer.observe(document.body, { subtree: true, childList: true, characterData: true })
  send.click()
  const answer = await until(() =>
    Array.from(document.querySelectorAll<HTMLElement>('.md:not(.live)')).find((md) =>
      md.textContent?.includes('禁用的链接'),
    ),
  )
  observer.disconnect()
  const cell = [...answer.querySelectorAll('td')].find((td) => td.textContent?.includes('青羽吊坠'))
  const br = cell?.querySelector('br')
  const lineY = (node: Node | null | undefined) => {
    if (!node) return 0
    const range = document.createRange()
    range.selectNode(node)
    return range.getBoundingClientRect().top
  }
  answer.querySelector('details')?.scrollIntoView({ block: 'center' })
  return {
    rows: !!br && lineY(br.nextSibling) > lineY(br.previousSibling),
    folded: answer.querySelector('details')?.open === false,
    codeLiteral: [...answer.querySelectorAll('code')].some((code) => code.textContent === '<br>'),
    safe:
      !answer.querySelector('script,iframe,form,style,[onclick],[onerror],img') &&
      !answer.textContent?.includes('HTML_SCRIPT_HIDDEN') &&
      ![...answer.querySelectorAll('a')].some((a) => /^javascript:/i.test(a.href)),
    manualImage: !!answer.querySelector('.md-image-load'),
    streamSamples: seen.size,
    hiddenTag: ![...seen].some((text) => /青羽吊坠<\/?b/i.test(text)),
  }
}

export async function markdownHtmlProbe(
  window: BrowserWindow,
): Promise<readonly [object, string[]]> {
  const result: Awaited<ReturnType<typeof prepare>> = await window.webContents.executeJavaScript(
    `(${prepare.toString()})()`,
  )
  const dir = process.env.LITCH_MARKDOWN_HTML_SHOTS
  if (dir) mkdirSync(dir, { recursive: true })
  const shot = async (name: string) => {
    if (!dir) return
    const image = await window.webContents.capturePage()
    if (image.isEmpty()) throw new Error('Markdown HTML 截图为空')
    writeFileSync(join(dir, `desktop-${name}.png`), image.toPNG())
  }
  await shot('closed')
  const opened: boolean = await window.webContents.executeJavaScript(`(async () => {
    const details = [...document.querySelectorAll('.md details')].find((node) => node.textContent.includes('制作说明'))
    details?.querySelector('summary')?.click()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return !!details?.open && details.innerText.includes('两枚')
  })()`)
  await shot('open')
  const failed = Object.entries({ ...result, opened }).flatMap(([key, value]) =>
    (key === 'streamSamples' ? Number(value) > 1 : value) ? [] : [key],
  )
  return [{ ...result, opened }, failed]
}
