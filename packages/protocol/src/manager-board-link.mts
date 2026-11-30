// 使用会话所在设备和明确的看板归属，避免两个经理各自的 D-1 被当成同一条。
export function managerBoardTarget(id: string): boolean {
  return /^(?:overview|[DIRPX]-\d+|S-[\w]+(?:-[\w]+)*)$/.test(id)
}

export function managerBoardHref(managerId: string, id: string): string {
  return `litch-board:${managerId}/${id}`
}

export function parseManagerBoardHref(href: string): { managerId: string; id: string } | null {
  const match = /^litch-board:([\w-]+)\/([\w-]+)$/.exec(href)
  const managerId = match?.[1]
  const id = match?.[2]
  return managerId && id && managerBoardTarget(id) ? { managerId, id } : null
}
