import type { ManagerIdleCompactRecord } from '@litch/core'
import { stampFull } from '../app/format.ts'
import type { Translator } from '../i18n/index.ts'
import { formattingLocale } from '../i18n/locale.ts'

export function idleCompactLabel(record: ManagerIdleCompactRecord, t: Translator) {
  const format = (percent: number) =>
    new Intl.NumberFormat(formattingLocale(t.lang), { maximumFractionDigits: 1 }).format(percent)
  const info = { at: stampFull(record.at, t.lang), before: format(record.before) }
  if (record.after === null) return t('manager.idleCompact.lastUnknown', info)
  // 压缩后的估计只算摘要，下一次请求还会加上工具与系统提示：写成“约”，不当成实际占用
  const key = record.afterEstimated
    ? 'manager.idleCompact.lastEstimated'
    : 'manager.idleCompact.last'
  return t(key, { ...info, after: format(record.after) })
}
