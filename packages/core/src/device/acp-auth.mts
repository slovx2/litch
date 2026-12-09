import type { AcpControlsRequests } from '../../../protocol/src/acp-controls.mjs'
import type { AgyAccountSelection } from '../../../protocol/src/agy-accounts.mjs'
import { ChannelError } from '../channel/protocol.mjs'
import type { RpcRequestOptions } from '../connection/rpc.mjs'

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
        timeoutMs:
          method === 'litch/acp/auth/authenticate' || method === 'litch/acp/auth/continue'
            ? 150000
            : 30000,
      })
    } catch (error) {
      throw host.fail(error)
    }
  }
  return {
    accounts: () => call('litch/acp/accounts/list', { harness: 'agy' }),
    add: (label: string) => call('litch/acp/accounts/add', { harness: 'agy', label }),
    rename: (litchAgyAccountId: string, label: string) =>
      call('litch/acp/accounts/rename', { harness: 'agy', litchAgyAccountId, label }),
    delete: (litchAgyAccountId: string) =>
      call('litch/acp/accounts/delete', { harness: 'agy', litchAgyAccountId }),
    select: (litchAgyAccountId: string) =>
      call('litch/acp/accounts/select', { harness: 'agy', litchAgyAccountId }),
    read: (harness: string, account: AgyAccountSelection = {}) =>
      call('litch/acp/auth/read', { harness, ...account }),
    authenticate: (harness: string, methodId: string, account: AgyAccountSelection = {}) =>
      call('litch/acp/auth/authenticate', { harness, methodId, ...account }),
    continue: (
      harness: string,
      attemptId: string,
      authorizationCode: string,
      account: AgyAccountSelection = {},
    ) => call('litch/acp/auth/continue', { harness, attemptId, authorizationCode, ...account }),
    cancel: (harness: string, attemptId: string, account: AgyAccountSelection = {}) =>
      call('litch/acp/auth/cancel', { harness, attemptId, ...account }),
    logout: (harness: string, account: AgyAccountSelection = {}) =>
      call('litch/acp/auth/logout', { harness, ...account }),
  }
}
