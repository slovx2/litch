// 命名空间规则和工具说明交给模型前的清理（只引用本目录自包含的文件，设备进程、各入口都可直接用）：
// 去掉设备记在规则末尾、给自己重拼规则用的经理设置注释（模型用不上，里面还整份带着用户的经理设定），
// 不是 Codex 的模型再去掉只对 Codex 有用的等待规则。
import { CODEX_WAIT_RULE } from './native-background-wake.mjs'

/** 经理规则末尾记设置的注释的开头（设备 manager-rules.mts 写、读） */
export const MANAGER_SETTINGS_MARK = '\n<!-- litch-manager-settings: '

const SETTINGS_COMMENT = /\n?<!-- litch-manager-settings: [\s\S]*? -->/g

export function promptText(text: string, codex: boolean): string {
  let out = text.replace(SETTINGS_COMMENT, '')
  if (!codex) out = out.split(CODEX_WAIT_RULE).join('')
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/ {2,}/g, ' ')
    .trim()
}
