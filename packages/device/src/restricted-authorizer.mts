import { randomUUID } from 'node:crypto'
import {
  isTurnAuthorization,
  RESTRICTED_AUTHORIZER_METHOD,
  type TurnAuthorization,
} from '../../protocol/src/restricted-authorizer.mjs'
import type { Relay } from './relay.mjs'
import type { AuthorizeTurn } from './restricted-authorization.mjs'
import type { RpcId } from './wire.mjs'

// 每次注册都有独立的生命周期。仅在原连接的 Relay 上等答复，注销后晚到的成功也不能放行。
export class RestrictedAuthorizer {
  private active?: { relay: Relay; lifetime: AbortController; authorize: AuthorizeTurn }

  get current(): AuthorizeTurn | undefined {
    return this.active?.authorize
  }

  register(relay: Relay): void {
    if (this.active?.relay === relay) return
    this.active?.lifetime.abort()
    const lifetime = new AbortController()
    const authorize: AuthorizeTurn = async (params, timeout) => {
      const signal = AbortSignal.any([lifetime.signal, timeout])
      signal.throwIfAborted()
      let id: RpcId = randomUUID()
      let cancel: (() => void) | undefined
      const response = new Promise<TurnAuthorization>((resolve, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener('abort', cancel, { once: true })
        id = relay.deliver(
          'restricted',
          { id, method: RESTRICTED_AUTHORIZER_METHOD.authorizeTurn, params },
          (frame) => {
            if (
              frame.id !== id ||
              Object.keys(frame).some((key) => key !== 'id' && key !== 'result') ||
              !isTurnAuthorization(frame.result)
            )
              reject(new Error('Invalid authorization response'))
            else resolve(frame.result)
          },
        )
      })
      try {
        const result = await response
        signal.throwIfAborted()
        return result
      } finally {
        if (cancel) signal.removeEventListener('abort', cancel)
        relay.withdraw(id, null)
      }
    }
    this.active = { relay, lifetime, authorize }
  }

  unregister(relay: Relay): void {
    if (this.active?.relay !== relay) return
    this.active.lifetime.abort()
    delete this.active
  }
}
