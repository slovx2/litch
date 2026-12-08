// 经理最近动态的一句话。设备给每条看板变更记一句原因（why）：经理或用户写的原因照原文显示；
// 设备自己补的固定英文（给经理模型和审计看，设备不分语言）换成界面语言。
import type { MessageKey } from '../i18n/index.ts'

export const MANAGER_FIXED_REASONS: Record<string, MessageKey> = {
  'Situation updated': 'manager.activity.situation',
  'Object added': 'manager.activity.objectAdded',
  'Todo added': 'manager.activity.todoAdded',
  'Todo updated': 'manager.activity.todoUpdated',
  'Links added': 'manager.activity.linksAdded',
  'Board answer submitted': 'manager.activity.answered',
  'User answered in conversation': 'manager.activity.answeredInChat',
  'Verified GitHub owner answer': 'manager.activity.answeredGithub',
  'Manager replied to user follow-up questions': 'manager.activity.followUpReplied',
  'Decision ignored': 'manager.activity.decisionIgnored',
  'Decision reopened': 'manager.activity.decisionReopened',
  'Decision background conversation updated': 'manager.activity.discussion',
  'User replied to the request': 'manager.activity.requestReplied',
  'User delivered the request': 'manager.activity.requestDelivered',
  'User ignored the request': 'manager.activity.requestIgnored',
  'User submitted a question to the manager': 'manager.activity.question',
  'Comment added': 'manager.activity.comment',
  'Issue created': 'manager.activity.issueCreated',
  'Issue updated': 'manager.activity.issueUpdated',
  'Issue ended': 'manager.activity.issueEnded',
  'Issue reopened': 'manager.activity.issueReopened',
  'Manager created': 'manager.activity.created',
  'Manager settings updated': 'manager.activity.settings',
  'Manager session reset': 'manager.activity.reset',
  'Manager tools refreshed; applies on the next turn': 'manager.activity.toolsRefreshed',
  'Manager finalization requested': 'manager.activity.ending',
  'Manager finalization turn ended': 'manager.activity.endingDone',
  'Thread renamed': 'manager.activity.renamed',
}

/** 设备固定原因对应的文案键；不是固定原因时为 null（原文照显）。 */
export function managerActivityKey(text: string): MessageKey | null {
  return MANAGER_FIXED_REASONS[text.trim()] ?? null
}

/** 动态的显示文字：设备的固定原因按界面语言，其余照原文。 */
export function managerActivityText(text: string, t: (key: MessageKey) => string): string {
  const key = managerActivityKey(text)
  return key ? t(key) : text
}
