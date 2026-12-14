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
  onDone: () => void,
) {
  const { data, busy, error, methods, login, run } = useAcpAuth(channel, deviceId, 'agy', account)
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
    if (submitted.current && !login && busy === null && data?.status === 'signedIn') onDone()
  }, [busy, data, login, onDone])
  const submit = useCallback(() => {
    if (!code.trim() || busy !== null) return
    submitted.current = true
    void run('continue', code)
    setCode('')
  }, [busy, code, run])
  const retry = useCallback(() => {
    if (busy !== null) return
    // 失败后上次读到的登录方式已经清空；重新读取，不能把重读到的旧登录当成提交成功。
    submitted.current = false
    started.current = false
    void run('read')
  }, [busy, run])
  /** 还没拿到链接时的进度：读状态、生成链接、提交授权码 */
  const progress =
    busy === 'continue' ? 'hc.acp.continue' : busy === 'read' ? 'hc.acp.read' : 'hc.acp.login'
  return {
    login,
    issue: data?.issue?.text,
    error,
    busy,
    code,
    setCode,
    submit,
    retry: error && !login ? retry : null,
    progress: progress as 'hc.acp.continue' | 'hc.acp.read' | 'hc.acp.login',
  }
}
