// 归属与相关（issue_members）。每个对象至多一行 owner（或线专用的 none），相关行随意；
// X-n 之间只有相关。线没有自己的行时继承最近的有行的祖先线（读时算，见 manager-issue-facts.mts）。
import type {
  ManagerIssueMemberId,
  ManagerIssueNumber,
} from '../../protocol/src/manager-issue-v2.mjs'
import type { ManagerStore } from './manager-store.mjs'
import { managerNow } from './manager-store.mjs'

export type IssueMemberRole = 'owner' | 'related' | 'none'
export interface IssueMemberRow {
  objectId: ManagerIssueMemberId
  issueId: ManagerIssueNumber | ''
  role: IssueMemberRole
  at: number
  by: string
}
/** 成员表里“这个对象在哪”：X-n、显式不挂（none），或没有行（undefined）。 */
export type IssueOwnerRow = ManagerIssueNumber | 'none' | undefined

const rowOf = (row: Record<string, unknown>): IssueMemberRow => ({
  objectId: String(row.object_id) as ManagerIssueMemberId,
  issueId: String(row.issue_id) as ManagerIssueNumber | '',
  role: String(row.role) as IssueMemberRole,
  at: Number(row.at),
  by: String(row.by),
})

export class IssueMembers {
  readonly store: ManagerStore
  constructor(store: ManagerStore) {
    this.store = store
  }
  private get db() {
    return this.store.db
  }
  owner(managerId: string, objectId: string): IssueOwnerRow {
    const row = this.db
      .prepare(
        "SELECT issue_id, role FROM issue_members WHERE manager_id=? AND object_id=? AND role IN ('owner','none')",
      )
      .get(managerId, objectId)
    if (!row) return undefined
    return row.role === 'none' ? 'none' : (String(row.issue_id) as ManagerIssueNumber)
  }
  /** 一批对象的归属行，一次查完。 */
  owners(managerId: string, objectIds: readonly string[]): Map<string, IssueOwnerRow> {
    const result = new Map<string, IssueOwnerRow>()
    if (!objectIds.length) return result
    for (const row of this.db
      .prepare(
        "SELECT object_id, issue_id, role FROM issue_members WHERE manager_id=? AND role IN ('owner','none') AND object_id IN (SELECT value FROM json_each(?))",
      )
      .all(managerId, JSON.stringify(objectIds)))
      result.set(
        String(row.object_id),
        row.role === 'none' ? 'none' : (String(row.issue_id) as ManagerIssueNumber),
      )
    return result
  }
  related(managerId: string, objectId: string): ManagerIssueNumber[] {
    return this.db
      .prepare(
        "SELECT issue_id FROM issue_members WHERE manager_id=? AND object_id=? AND role='related' ORDER BY at, issue_id",
      )
      .all(managerId, objectId)
      .map((row) => String(row.issue_id) as ManagerIssueNumber)
  }
  /** 一批对象的相关 issue。 */
  relatedMany(managerId: string, objectIds: readonly string[]): Map<string, ManagerIssueNumber[]> {
    const result = new Map<string, ManagerIssueNumber[]>()
    if (!objectIds.length) return result
    for (const row of this.db
      .prepare(
        "SELECT object_id, issue_id FROM issue_members WHERE manager_id=? AND role='related' AND object_id IN (SELECT value FROM json_each(?)) ORDER BY at, issue_id",
      )
      .all(managerId, JSON.stringify(objectIds))) {
      const id = String(row.object_id)
      result.set(id, [...(result.get(id) ?? []), String(row.issue_id) as ManagerIssueNumber])
    }
    return result
  }
  /** 归属或相关到这个 X-n 的对象（不含 X-n 之间的相关）。 */
  membersOf(managerId: string, issueId: string): IssueMemberRow[] {
    return this.db
      .prepare(
        "SELECT * FROM issue_members WHERE manager_id=? AND issue_id=? AND role IN ('owner','related') AND object_id NOT LIKE 'X-%' ORDER BY at, object_id",
      )
      .all(managerId, issueId)
      .map(rowOf)
  }
  /** 与这个 X-n 相关的 X-n（双向）。 */
  relatedIssues(managerId: string, issueId: string): ManagerIssueNumber[] {
    const found = this.db
      .prepare(
        `SELECT issue_id AS other FROM issue_members WHERE manager_id=? AND object_id=? AND role='related'
         UNION SELECT object_id AS other FROM issue_members WHERE manager_id=? AND issue_id=? AND role='related' AND object_id LIKE 'X-%'`,
      )
      .all(managerId, issueId, managerId, issueId)
      .map((row) => String(row.other) as ManagerIssueNumber)
    return [...new Set(found)].sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
  }
  /** 改归属：替换 owner/none 行；新归属若原是相关就去掉那条相关。to=null 删掉行（回到无归属）。 */
  setOwner(
    managerId: string,
    objectId: string,
    to: ManagerIssueNumber | 'none' | null,
    by: string,
    at = managerNow(),
  ): void {
    this.db
      .prepare(
        "DELETE FROM issue_members WHERE manager_id=? AND object_id=? AND role IN ('owner','none')",
      )
      .run(managerId, objectId)
    if (to === null) return
    if (to !== 'none')
      this.db
        .prepare(
          "DELETE FROM issue_members WHERE manager_id=? AND object_id=? AND issue_id=? AND role='related'",
        )
        .run(managerId, objectId, to)
    this.db
      .prepare(
        'INSERT INTO issue_members(manager_id,object_id,issue_id,role,at,by) VALUES(?,?,?,?,?,?)',
      )
      .run(managerId, objectId, to === 'none' ? '' : to, to === 'none' ? 'none' : 'owner', at, by)
  }
  /** 加删相关；相关到自己的归属（或 X-n 自己）时忽略。返回实际增删的。 */
  relate(
    managerId: string,
    objectId: string,
    add: readonly ManagerIssueNumber[],
    remove: readonly ManagerIssueNumber[],
    by: string,
    at = managerNow(),
  ): { added: ManagerIssueNumber[]; removed: ManagerIssueNumber[] } {
    const owner = this.owner(managerId, objectId)
    const isIssue = objectId.startsWith('X-')
    const added: ManagerIssueNumber[] = []
    const removed: ManagerIssueNumber[] = []
    for (const issue of new Set(add)) {
      if (issue === owner || issue === objectId) continue
      // X-n 之间的相关只存一条边：已有反向边视为已相关
      if (isIssue && this.relatedIssues(managerId, objectId).includes(issue)) continue
      const result = this.db
        .prepare(
          "INSERT OR IGNORE INTO issue_members(manager_id,object_id,issue_id,role,at,by) VALUES(?,?,?,'related',?,?)",
        )
        .run(managerId, objectId, issue, at, by)
      if (Number(result.changes)) added.push(issue)
    }
    for (const issue of new Set(remove)) {
      const result = this.db
        .prepare(
          `DELETE FROM issue_members WHERE manager_id=? AND role='related'
           AND ((object_id=? AND issue_id=?)${isIssue ? ' OR (object_id=? AND issue_id=?)' : ''})`,
        )
        .run(managerId, objectId, issue, ...(isIssue ? [issue, objectId] : []))
      if (Number(result.changes)) removed.push(issue)
    }
    return { added, removed }
  }
  /** 合并：from 的归属行改到 into，相关行去重合并；from 与 into 之间的相关删掉。返回受影响的对象。 */
  merge(
    managerId: string,
    from: ManagerIssueNumber,
    into: ManagerIssueNumber,
    by: string,
  ): string[] {
    const at = managerNow()
    const moved: string[] = []
    for (const row of this.db
      .prepare('SELECT * FROM issue_members WHERE manager_id=? AND issue_id=?')
      .all(managerId, from)
      .map(rowOf)) {
      this.db
        .prepare('DELETE FROM issue_members WHERE manager_id=? AND object_id=? AND issue_id=?')
        .run(managerId, row.objectId, from)
      moved.push(row.objectId)
      if (row.objectId === into) continue
      if (row.role === 'owner') this.setOwner(managerId, row.objectId, into, by, at)
      else this.relate(managerId, row.objectId, [into], [], by, at)
    }
    // from 作为对象相关到别的 X-n：改由 into 相关
    for (const row of this.db
      .prepare("SELECT * FROM issue_members WHERE manager_id=? AND object_id=? AND role='related'")
      .all(managerId, from)
      .map(rowOf)) {
      this.db
        .prepare('DELETE FROM issue_members WHERE manager_id=? AND object_id=? AND issue_id=?')
        .run(managerId, from, row.issueId)
      if (row.issueId !== into)
        this.relate(managerId, into, [row.issueId as ManagerIssueNumber], [], by, at)
    }
    return moved
  }
  /** 迁移、导入后核对用：本经理全部行。 */
  all(managerId: string): IssueMemberRow[] {
    return this.db
      .prepare('SELECT * FROM issue_members WHERE manager_id=? ORDER BY object_id, issue_id')
      .all(managerId)
      .map(rowOf)
  }
}
