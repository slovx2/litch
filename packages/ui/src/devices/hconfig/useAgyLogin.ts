import type { CoreChannel } from '@litch/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAcpAuth } from './useAcpAuth.ts'

/**
 * 两端共用的“给一个 Antigravity 账号槽登录”：打开就向设备要登录链接，提交授权码后读到已登录就调 onDone。
 * 卸载（关掉对话框）时 useAcpAuth 会撤销还在等授权码的登录。
 */
export function useAgyLogin(
  channel: CoreChannel,
  deviceId: string,
  account: string,
  expectedCurrent: string,
  onDone: () => void,
) {
  const { data, busy, error, methods, login, run, waiting } = useAcpAuth(
    channel,
    deviceId,
    'agy',
    account,
    expectedCurrent,
  )
  const [code, setCode] = useState('')
  const started = useRef(false)
  const submitted = useRef(false)
  const method = methods[0]?.id
  useEffect(() => {
    if (started.current || busy !== null || !data || !method) return
    started.current = true
    void run('login', method)
  }, [busy, data, method, run])
  useEffect(() => {
    if (submitted.current && !login && busy === null && data?.status === 'signedIn') {
      submitted.current = false
      onDone()
    }
  }, [busy, data, login, onDone])
  const submit = useCallback(() => {
    if (!login || submitted.current || !code.trim() || busy !== null) return
    submitted.current = true
    void run('continue', code)
    setCode('')
  }, [busy, code, login, run])
  const retry = useCallback(() => {
    if (busy !== null) return
    // 失败后上次读到的登录方式已经清空；重新读取，不能把重读到的旧登录当成提交成功。
    submitted.current = false
    started.current = false
    void run('read')
  }, [busy, run])
  const progress = waiting
    ? 'agy.wait.login'
    : busy === 'continue'
      ? 'hc.acp.continue'
      : busy === 'read'
        ? 'hc.acp.read'
        : busy === 'login'
          ? 'hc.acp.login'
          : null
  const loginProblem = () => {
    if (busy || login || error) return null
    if (submitted.current) return data?.status === 'signedIn' ? null : 'hc.acp.unconfirmed'
    return !method || started.current ? 'hc.acp.noLink' : null
  }
  const problem = loginProblem()
  const retryAction = (error || problem) && !login ? retry : null
  return {
    login: busy ? null : login,
    issue: busy ? undefined : data?.issue?.text,
    error,
    problem,
    busy,
    code,
    setCode,
    submit,
    retry: retryAction,
    closeLabel: waiting
      ? 'agy.cancelWait'
      : busy === 'continue' || retryAction
        ? 'help.close'
        : 'hc.acp.cancel',
    progress,
    waiting,
  } as const
}
