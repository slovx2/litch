// 设备端可选 WSS/TLS 鉴权直连扩展（扩展名 directWs，定义在 protocol/extensions/direct-ws.json）。
// 自包含类型定义，供设备进程与客户端共用，不引用 codex.mts。

export const DIRECT_WS_EXTENSION = 'directWs'
export const DIRECT_WS_PATH = '/litch/v1/ws'
export const DIRECT_WS_PREFIX = 'litch/directWs/'
export const DIRECT_WS_INFO = `${DIRECT_WS_PREFIX}info`
export const DIRECT_WS_AUTH_METHOD = `${DIRECT_WS_PREFIX}auth`

/** 直连 WSS 短令牌最长有效期（秒） */
export const DIRECT_WS_MAX_TTL_SECONDS = 120
/** 首帧鉴权超时（毫秒） */
export const DIRECT_WS_FIRST_FRAME_TIMEOUT_MS = 5000

/** 经 EdDSA JWS 核验后绑定到客户端连接的调用主体（预留给受限会话与回合权限策略消费） */
export interface DirectWsPrincipal {
  readonly iss: string
  readonly sub: string
  readonly tenant_id: string
  readonly role: string
  readonly scopes: readonly string[]
  readonly jti: string
  readonly iat: number
  readonly exp: number
  /** 可选会话模式（例如 'restricted'）；受限会话通道绝不可获得设备管理员权限 */
  readonly session_mode?: string
  /** 可选受限通道标记；为 true 时绝不可获得设备管理员权限 */
  readonly restricted?: boolean
}

/** 只读设备直连端点信息（本地网卡候选 IP，不做局域网扫描） */
export interface DirectWsEndpointInfo {
  readonly enabled: boolean
  readonly device_id: string
  readonly device_public_key: string
  readonly tls_cert_sha256: string
  readonly bind: string
  readonly port: number | null
  readonly path: typeof DIRECT_WS_PATH
  readonly addresses: readonly string[]
}

/** 鉴权失败结构化错误码 */
export type DirectWsAuthErrorCode =
  | 'missing_token'
  | 'invalid_token'
  | 'invalid_signature'
  | 'unknown_key'
  | 'invalid_issuer'
  | 'aud_mismatch'
  | 'token_expired'
  | 'token_not_yet_valid'
  | 'ttl_exceeded'
  | 'token_replayed'
  | 'auth_timeout'
