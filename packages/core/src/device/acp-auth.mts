import type { AcpControlsRequests } from '../../../protocol/src/acp-controls.mjs'
import { AGY_ACCOUNT_BUSY, type AgyAccountSelection } from '../../../protocol/src/agy-accounts.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import { RpcError, type RpcRequestOptions } from '../connection/rpc.mjs'

type Method = keyof Pick<
  AcpControlsRequests,
  | 'litch/acp/accounts/list'
  | 'litch/acp/accounts/add'
  | 'litch/acp/accounts/rename'
  | 'litch/acp/accounts/delete'
  | 'litch/acp/accounts/select'
  | 'litch/acp/auth/read'
  | 'litch/acp/auth/authenticate'
  | 'litch/acp/auth/continue'
  | 'litch/acp/auth/cancel'
  | 'litch/acp/auth/logout'
>

// 等空闲由发起界面分次重试；单次请求覆盖官方授权、候选核验和共享进程复验。
const timeouts: Partial<Record<Method, number>> = {
  'litch/acp/auth/continue': 300_000,
  'litch/acp/auth/authenticate': 180_000,
  'litch/acp/accounts/select': 180_000,
  'litch/acp/accounts/delete': 180_000,
  'litch/acp/auth/logout': 180_000,
}

/** 只转交显式账号操作，参数不接受密钥、令牌或任意附加字段。 */
export function createAcpAuth(host: {
  online(): boolean
  supported(harness: string): boolean
  request<M extends Method>(
    method: M,
    params: AcpControlsRequests[M]['params'],
    options?: RpcRequestOptions,
  ): Promise<AcpControlsRequests[M]['result']>
  fail(error: unknown): ChannelError
}) {
  async function call<M extends Method>(method: M, params: AcpControlsRequests[M]['params']) {
    if (!host.online()) throw new ChannelError('offline', 'Device disconnected')
    if (!host.supported(params.harness ?? ''))
      throw new ChannelError('unsupported', 'ACP authentication unavailable')
    try {
      return await host.request(method, params, {
        timeoutMs: timeouts[method] ?? 30_000,
        sensitive: method === 'litch/acp/auth/continue',
      })
    } catch (error) {
      if (
        params.harness === 'agy' &&
        error instanceof RpcError &&
        error.code === AGY_ACCOUNT_BUSY
      ) {
        if (
          method === 'litch/acp/accounts/select' &&
          (params as { force?: boolean }).force === true
        )
          throw new ChannelError(
            'unsupported',
            '此设备服务版本不支持强制切换 Antigravity 账号，请等待空闲或升级设备服务',
            undefined,
            { key: 'agyAccountForceUnsupported' },
          )
        throw new ChannelError('busy', error.message, undefined, { key: 'agyAccountIdle' })
      }
      throw host.fail(error)
    }
  }
  return {
    accounts: () => call('litch/acp/accounts/list', { harness: 'agy' }),
    add: (label: string) => call('litch/acp/accounts/add', { harness: 'agy', label }),
    rename: (litchAgyAccountId: string, label: string) =>
      call('litch/acp/accounts/rename', { harness: 'agy', litchAgyAccountId, label }),
    delete: (litchAgyAccountId: string, expectedCurrent?: string) =>
      call('litch/acp/accounts/delete', { harness: 'agy', litchAgyAccountId, expectedCurrent }),
    select: (litchAgyAccountId: string, expectedCurrent?: string, force?: boolean) => {
      if (force !== undefined && typeof force !== 'boolean')
        return Promise.reject(new ChannelError('rejected', 'force 必须是布尔值'))
      if (force === true && (typeof expectedCurrent !== 'string' || !expectedCurrent))
        return Promise.reject(
          new ChannelError('rejected', '强制切换 Antigravity 账号必须提供 expectedCurrent'),
        )
      return call('litch/acp/accounts/select', {
        harness: 'agy',
        litchAgyAccountId,
        expectedCurrent,
        ...(force === true ? { force: true } : {}),
      })
    },
    read: (harness: string, account: AgyAccountSelection = {}) =>
      call('litch/acp/auth/read', { harness, ...account }),
    authenticate: (
      harness: string,
      methodId: string,
      account: AgyAccountSelection = {},
      expectedCurrent?: string,
    ) => call('litch/acp/auth/authenticate', { harness, methodId, ...account, expectedCurrent }),
    continue: (
      harness: string,
      attemptId: string,
      authorizationCode: string,
      account: AgyAccountSelection = {},
    ) => call('litch/acp/auth/continue', { harness, attemptId, authorizationCode, ...account }),
    cancel: (harness: string, attemptId: string, account: AgyAccountSelection = {}) =>
      call('litch/acp/auth/cancel', { harness, attemptId, ...account }),
    logout: (harness: string, account: AgyAccountSelection = {}, expectedCurrent?: string) =>
      call('litch/acp/auth/logout', { harness, ...account, expectedCurrent }),
  }
}
