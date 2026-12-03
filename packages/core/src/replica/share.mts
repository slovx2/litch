// 新值里和旧值内容相同的部分换回旧对象：整份没变就原样返回旧值，界面不重渲染；
// 变了的只换变了的那一支，其余引用不变，按引用比较的记忆（useMemo 等）照常命中。
// 只处理普通对象和数组（协议视图都是 JSON 形状）。

export function share<T>(before: unknown, next: T): T {
  if (Object.is(before, next)) return next
  if (typeof before !== 'object' || typeof next !== 'object' || before === null || next === null)
    return next
  if (Array.isArray(next)) {
    if (!Array.isArray(before)) return next
    let same = before.length === next.length
    const out = next.map((value, index) => {
      const kept = share(before[index], value)
      if (kept !== before[index]) same = false
      return kept
    })
    return (same ? before : out) as T
  }
  if (Array.isArray(before) || !plain(before) || !plain(next)) return next
  const old = before as Record<string, unknown>
  const fresh = next as Record<string, unknown>
  const names = Object.keys(fresh)
  let same = names.length === Object.keys(old).length
  const out: Record<string, unknown> = {}
  for (const name of names) {
    const kept = share(old[name], fresh[name])
    if (!(name in old) || kept !== old[name]) same = false
    out[name] = kept
  }
  return (same ? before : out) as T
}

function plain(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
