import type {
  HarnessProvidersReadResponse,
  HarnessProvidersUpsertParams,
  HarnessProviderTemplate,
} from '../../protocol/src/harness-config.mjs'
import { elicitationUrl } from './elicitation.mjs'
import {
  api,
  invalid,
  official,
  type Snapshot,
  save,
  text,
  WorkBuddyError,
} from './workbuddy-profile.mjs'

const template: HarnessProviderTemplate = {
  id: 'openai',
  title: text('OpenAI 兼容服务', 'OpenAI-compatible service'),
  description: null,
  fields: [
    {
      key: 'url',
      type: 'string',
      title: text('完整接口地址', 'Full endpoint URL'),
      placeholder: 'https://example.com/v1/chat/completions',
    },
    { key: 'model', type: 'string', title: text('模型 ID', 'Model ID') },
    { key: 'apiKey', type: 'secret', title: text('API Key', 'API key') },
  ].map((field) => ({
    ...field,
    type: field.type as 'string' | 'secret',
    group: 'provider',
    description: null,
    default: null,
    effect: 'newSession',
  })),
}

export function providers(s: Snapshot): HarnessProvidersReadResponse {
  return {
    version: s.version,
    switchable: true,
    templates: [template],
    providers: [
      {
        id: official,
        kind: 'builtin',
        title: text('WorkBuddy 账号', 'WorkBuddy account'),
        active: s.active === official,
        auth: s.auth(official),
        canLogout: true,
        methods: [
          {
            id: 'internal',
            kind: 'oauthBrowser',
            title: text('国内版登录', 'Sign in · China'),
            description: text('微信、企业微信或腾讯云', 'WeChat, WeCom or Tencent Cloud'),
          },
          {
            id: 'external',
            kind: 'oauthBrowser',
            title: text('国际版登录', 'Sign in · Global'),
            description: null,
          },
        ],
      },
      {
        id: api,
        kind: 'builtin',
        title: text('WorkBuddy API Key', 'WorkBuddy API key'),
        active: s.active === api,
        auth: s.auth(api),
        canLogout: !!s.profile.key,
        methods: [
          {
            id: 'apiKey',
            kind: 'apiKey',
            title: text('设置 API Key', 'Set API key'),
            description: null,
            fields: [
              { id: 'key', title: text('API Key', 'API key'), secret: true },
              {
                id: 'region',
                title: text('区域', 'Region'),
                secret: false,
                options: [
                  { value: 'internal', title: text('国内版', 'China') },
                  { value: 'external', title: text('国际版', 'Global') },
                ],
              },
            ],
          },
        ],
      },
      ...s.custom.map((m) => {
        const id = m.litchProviderId!
        return {
          id,
          kind: 'custom' as const,
          templateId: template.id,
          title: text(id, id),
          active: id === s.active,
          auth: s.auth(id),
          methods: [],
          canLogout: !!m.apiKey,
          definition: { url: m.url ?? '', model: m.id, apiKey: { set: !!m.apiKey } },
        }
      }),
    ],
  }
}

export function requireVersion(s: Snapshot, version: unknown) {
  if (s.version !== version)
    throw new WorkBuddyError(
      'versionConflict',
      text(
        'WorkBuddy 配置已更改，请刷新后重试',
        'WorkBuddy settings changed. Refresh and try again.',
      ),
    )
}

export function setProvider(s: Snapshot, p: HarnessProvidersUpsertParams) {
  const id = p.providerId,
    d = p.definition
  if (
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9_-]+$/.test(id) ||
    [official, api].includes(id) ||
    p.templateId !== template.id ||
    !d
  )
    invalid()
  const previous = s.custom.find((m) => m.litchProviderId === id)
  const model = d.model ?? previous?.id
  const url = d.url ?? previous?.url
  if (
    typeof model !== 'string' ||
    !model.trim() ||
    typeof url !== 'string' ||
    s.models.some((m) => m !== previous && m.id === model)
  )
    invalid()
  let endpoint: URL
  try {
    endpoint = elicitationUrl(url)
  } catch {
    invalid()
  }
  if (endpoint.search || endpoint.hash || url.includes('${')) invalid()
  // 变更目的地必须重新输入密钥，不能把保存的密钥转交到另一台服务器。
  const keep =
    d.apiKey === undefined ||
    (typeof d.apiKey === 'object' && d.apiKey !== null && 'set' in d.apiKey)
  if (keep && previous?.apiKey && previous.url !== url) invalid()
  const apiKey = keep ? previous?.apiKey : d.apiKey
  if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey.includes('${'))) invalid()
  const entry = {
    ...previous,
    id: model,
    name: model,
    vendor: id,
    litchProviderId: id,
    url,
    apiKey: apiKey || undefined,
    supportsToolCall: true,
  }
  if (previous) s.models[s.models.indexOf(previous)] = entry
  else s.models.push(entry)
  save(s.modelsPath, { ...s.catalog, models: s.models })
}
