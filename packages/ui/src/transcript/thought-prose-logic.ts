// Antigravity（agy）思考是否按过程说明正文显示（设置页“对话”一组）：默认关闭（不当正文，按常规思考步骤折叠）。
// 开启后，回合进行中按 Markdown 正文显示，回合结束后随过程自动收起。全局一份，不分设备和会话。
// 这里只放纯逻辑，记在哪、怎么变在 thought-prose.ts。

export const DEFAULT_AGY_THOUGHT_AS_PROSE = false

/** 手机或本机保存的偏好值：只有显式为 true 时开启，其余一律默认关闭 */
export function agyThoughtAsProseOf(saved: unknown): boolean {
  return saved === true
}

/** 本机存着的那一份（`{"enabled":true}`）：读不懂的、没有的都按默认关闭 */
export function readAgyThoughtAsProse(raw: string | null): boolean {
  if (!raw) return DEFAULT_AGY_THOUGHT_AS_PROSE
  try {
    return agyThoughtAsProseOf((JSON.parse(raw) as { enabled?: unknown } | null)?.enabled)
  } catch {
    return DEFAULT_AGY_THOUGHT_AS_PROSE
  }
}
