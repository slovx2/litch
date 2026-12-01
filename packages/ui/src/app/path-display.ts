// 列表里显示长路径：只留开头和结尾，中间用省略号（结尾是用户认得的目录名，开头告诉人在哪个盘、哪个用户下）。
// 完整路径放在悬停提示里，由调用方给 title。

/** 路径的最后一段（目录名）和它上面那一截 */
export function splitPath(path: string): { name: string; parent: string } {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, '') : path
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (at < 0) return { name: trimmed, parent: '' }
  return {
    name: trimmed.slice(at + 1) || trimmed,
    parent: trimmed.slice(0, at) || trimmed.slice(0, 1),
  }
}

/** 超过 max 个字符时中间省略：开头留约四成，结尾（目录名所在）留约六成 */
export function middlePath(path: string, max = 44): string {
  const chars = Array.from(path)
  if (chars.length <= max) return path
  const keep = max - 1
  const head = Math.ceil(keep * 0.4)
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - (keep - head)).join('')}`
}
