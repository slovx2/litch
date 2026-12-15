import { useT } from '../../app/appearance.ts'
import { whyNot } from '../../app/errors.ts'
import { SetupDialog } from '../../app/SetupDialog.tsx'
import { useServices } from '../../app/services.tsx'
import { DiagnosticText } from '../../transcript/DiagnosticText.tsx'
import { openOutside } from './parts.tsx'
import { useAgyLogin } from './useAgyLogin.ts'

/**
 * 给一个账号槽登录 Google：设备上的 agy 生成链接，在这台客户端的浏览器里完成授权，再把授权码贴回来。
 * 登录成功自动关掉；关掉对话框会停止等待，已提交的请求以设备结果为准。
 */
export function AgyLoginDialog({
  deviceId,
  account,
  expectedCurrent,
  name,
  onClose,
  onDone,
}: {
  deviceId: string
  account: string
  expectedCurrent: string
  name: string
  onClose(): void
  onDone(): void
}) {
  const t = useT()
  const { channel } = useServices()
  const {
    login,
    issue,
    error,
    problem,
    busy,
    code,
    setCode,
    submit,
    retry,
    progress,
    waiting,
    closeLabel,
  } = useAgyLogin(channel, deviceId, account, expectedCurrent, onDone)
  return (
    <SetupDialog title={`${t('hc.acp.title')} · ${name}`} wide onClose={onClose}>
      <div
        className="hc-auth-form"
        data-acp-login-step={login ? 'code' : retry ? 'error' : waiting ? 'wait' : 'progress'}
      >
        {login ? (
          <>
            <p className="form-note">{t('hc.acp.linkInstruction')}</p>
            {account === 'default' ? <p className="form-note">{t('agy.defaultLogin')}</p> : null}
            <div className="hc-auth-url">
              <code className="mono ell" title={login.url}>
                {login.url}
              </code>
              <button
                type="button"
                className="btn"
                data-acp-copy
                onClick={() => void navigator.clipboard?.writeText(login.url)}
              >
                {t('hc.acp.copy')}
              </button>
              <button
                type="button"
                className="btn primary"
                data-acp-open
                onClick={() => openOutside(login.url)}
              >
                {t('hc.acp.open')}
              </button>
            </div>
            <input
              className="req-input"
              data-acp-code
              value={code}
              placeholder={t('hc.acp.code')}
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit()
              }}
            />
          </>
        ) : progress ? (
          <p className="form-note" role="status">
            {t(progress)}
          </p>
        ) : null}
        {issue ? (
          <p className="form-note">
            <DiagnosticText text={issue} openInSystem />
          </p>
        ) : null}
        {error || problem ? (
          <p className="form-note err" role="alert">
            {problem ? t(problem) : whyNot(error, t)}
          </p>
        ) : null}
        <div className="hc-actions">
          {login ? (
            <button
              type="button"
              className="btn primary"
              data-acp-submit
              disabled={busy !== null || !code.trim()}
              onClick={submit}
            >
              {t('hc.acp.submit')}
            </button>
          ) : retry ? (
            <button type="button" className="btn primary" data-acp-retry onClick={retry}>
              {t('sidebar.retry')}
            </button>
          ) : null}
          <button type="button" className="btn" data-acp-cancel onClick={onClose}>
            {t(closeLabel)}
          </button>
        </div>
      </div>
    </SetupDialog>
  )
}
