import type { TurnView } from '@litch/core'
import { useT } from '../app/appearance.ts'
import { useEmbed } from './context.ts'

// 有些入口（尤其是转发服务）只有上游原文，没有结构化错误码。只用它决定是否给跳转按钮。
const accountError =
  /\b(?:401|403|429|unauthori[sz]ed|unauthenticated|authentication[_ -](?:failed|error|required)|invalid[_ -]?(?:token|credentials)|api[_ -]?key|missing credentials|rate[_ -]?limit(?:ed| exceeded)?|insufficient[_ -]quota|not logged in|login required|please (?:log|sign) in)\b|认证失败|未登录|登录已过期|凭证|密钥|请求受限|限流|额度不足/i

export function AccountAction({
  harness,
  message,
  issue,
}: {
  harness: string | undefined
  message: string | null | undefined
  issue?: TurnView['accountIssue']
}) {
  const open = useEmbed()?.host.onOpenAccountSettings
  const t = useT()
  if (!open || !harness || (!issue && !accountError.test(message?.replaceAll('_', ' ') ?? '')))
    return null
  return (
    <button type="button" className="mini" data-act="open-account" onClick={() => open(harness)}>
      {t('turn.accountSettings')}
    </button>
  )
}
