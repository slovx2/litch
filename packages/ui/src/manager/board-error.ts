// 看板读取没成时对人怎么说（桌面与手机的出错条共用）：设备没连上、读取超时、读取失败分开说；
// 设备或核心给了现成说法的（Phrase、两种语言的原因）按当前语言说那一句，原始错误另给，放悬停提示或折叠处。

import { said } from '../app/errors.ts'
import type { Translator } from '../i18n/index.ts'

/** 出错条上的一句话和悬停提示里的原话 */
export function boardErrorText(
  error: unknown,
  t: Translator,
): { text: string; detail: string | null; code: string | null } {
  // 界面自己写好的一句话（例如“标题不能为空”）原样说
  if (typeof error === 'string') return { text: error, detail: null, code: null }
  const { code, message } = (error ?? {}) as { code?: string; message?: string }
  const known = said(error, t)
  const text =
    code === 'offline'
      ? t('manager.loadError.offline')
      : code === 'timeout'
        ? t('manager.loadError.timeout')
        : known
          ? t('manager.loadError.reason', { reason: known })
          : t('manager.loadError.other')
  const raw = message || (error instanceof Error ? error.message : null) || String(error)
  return { text, detail: raw && raw !== known ? raw : null, code: code ?? null }
}
