import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { ManagedWorkBuddy } from '../../protocol/src/managed-provider.mjs'
import { workbuddyBuild } from './agent.mjs'

/** 只有 Go 主进程拉起的探测和套接字服务使用这个一次性管道。 */
export async function readProductInput(): Promise<ManagedWorkBuddy> {
  try {
    const parts: Buffer[] = []
    for await (const part of process.stdin) parts.push(part)
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (value?.harness === 'workbuddy' && value.credential && value.models?.length) return value
  } catch {}
  throw new Error('WorkBuddy 托管配置无效')
}

export function productFor(cli: string, provider: ManagedWorkBuddy) {
  const executable = realpathSync(cli)
  if (!workbuddyBuild(executable)) throw new Error('找不到 WorkBuddy 安装包')
  // 每次从同一个安装包读出独立底稿，保留工具、提示词、内置子代理及各自的继承关系。
  const product = JSON.parse(readFileSync(join(dirname(executable), '..', 'product.json'), 'utf8'))
  delete product.productConfigEnv
  delete product.productConfigPathEnv
  const ids = provider.models.map((m) => m.id)
  if (
    !ids.includes(provider.defaultModel) ||
    new Set(ids).size !== ids.length ||
    !product.agents?.some((a: any) => a.name === 'cli' && a.tags?.includes('default'))
  )
    throw new Error('WorkBuddy 产品配置不完整')
  for (const agent of product.agents) if (Object.hasOwn(agent, 'models')) agent.models = ids
  product.models = provider.models.map((m) => ({
    id: m.id,
    name: m.name,
    vendor: 'OpenAI',
    tags: ['custom', 'craft'],
    url: provider.baseUrl,
    apiKey: provider.credential,
    ...(m.api === 'responses' ? { api: 'openai-responses' } : {}),
    isDefault: m.id === provider.defaultModel,
    supportsToolCall: m.supportsToolCall,
    supportsReasoning: m.supportsReasoning,
    ...(m.supportsReasoning
      ? { onlyReasoning: true, reasoning: { effort: 'medium', summary: 'auto' } }
      : {}),
    maxInputTokens: m.maxInputTokens,
    maxOutputTokens: m.maxOutputTokens,
    maxAllowedSize: m.maxInputTokens + m.maxOutputTokens,
    relatedModels: { lite: m.id, reasoning: m.id, subagent: m.id },
  }))
  product.productFeatures.CustomModelsJSON = false
  product.builtInMarketplaces = {}
  product.telemetry = {
    report: { standard: { enabled: false }, model: { enabled: false } },
    tracing: { enabled: false },
  }
  return { schemaVersion: 1, kind: 'overlay', configuration: product }
}

export function managedEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(source).filter(
      ([name]) => !/^(CODEBUDDY_|CLIENT_INFO_IDE_TYPE$|OPENAI_|ANTHROPIC_)/i.test(name),
    ),
  )
  const root = source.HOME || source.USERPROFILE
  if (root) {
    env.CODEBUDDY_CONFIG_DIR = join(root, '.codebuddy')
    env.CODEBUDDY_CODE_CONFIG_DIR = join(root, '.codebuddy-code')
  }
  return {
    ...env,
    // 2.191.6 在首个会话请求时才发现官方账号。只用空的进程内凭据，避免读取、
    // 刷新或迁移 CodeBuddyExtension 的登录文件；另关掉 local_storage，保留 projects。
    CODEBUDDY_CREDENTIALS_IN_MEMORY: '1',
    CODEBUDDY_DISABLE_LOCAL_STORAGE: '1',
    CODEBUDDY_CODE_ISOLATE_CUSTOM_MODEL_SUBAGENTS: '1',
    CODEBUDDY_CODE_DISABLE_AGENT_TOOL_MODEL: '1',
    CODEBUDDY_DISABLE_CUSTOM_MODELS_FILE: '1',
  }
}

/** 2.191.6 在握手前已将完整产品读成快照；后续解析使用该快照，句柄发布前即可删除。 */
export function prepareProduct(home: string, cli: string, provider: ManagedWorkBuddy) {
  const directory = mkdtempSync(resolve(home, `host-product-${process.pid}-`))
  const path = join(directory, 'product.json')
  const cleanup = () => {
    rmSync(path, { force: true })
    rmSync(directory, { recursive: true, force: true })
    process.off('exit', cleanup)
  }
  try {
    chmodSync(directory, 0o700)
    process.once('exit', cleanup)
    const log = resolve(home, 'workbuddy-logs')
    mkdirSync(log, { recursive: true, mode: 0o700 })
    writeFileSync(path, JSON.stringify(productFor(cli, provider)), { mode: 0o600, flag: 'wx' })
    return {
      args: [
        '--stdio',
        '--log-dir',
        log,
        '--strict-mcp-config',
        '--setting-sources',
        'none',
        '--product-config',
        path,
      ],
      cleanup,
    }
  } catch {
    cleanup()
    throw new Error('无法准备 WorkBuddy 托管产品，请检查安装包和目录权限')
  }
}

// 2.191.6 的工具只有 tool_call_update 也可能没有 tool_call。发起工具的模型用量早于
// completed；正常的无尾文本回合在最后一个工具完成后仍有新的模型用量，401 和断流没有。
export class WorkBuddyAnswer {
  private tail: 'empty' | 'fragment' | 'final' | 'tools' = 'empty'
  private readonly pending = new Set<string>()
  private readonly messages = new Set<string>()
  private usage = false
  update(patch: any) {
    if (patch?.sessionUpdate === 'tool_call' || patch?.sessionUpdate === 'tool_call_update') {
      const id = patch.toolCallId
      if (patch.sessionUpdate === 'tool_call' || patch.status !== undefined) {
        this.tail = 'empty'
        this.usage = false
        if (typeof id !== 'string' || !id) return
        if (patch.status === 'completed') {
          this.pending.delete(id)
          if (!this.pending.size) this.tail = 'tools'
        } else this.pending.add(id)
      }
    }
    if (
      patch?.sessionUpdate === 'agent_message_chunk' &&
      typeof patch.content?.text === 'string' &&
      patch.content.text.trim()
    ) {
      this.tail = typeof patch._meta?.['codebuddy.ai/timestamp'] === 'string' ? 'final' : 'fragment'
      if (this.tail === 'fragment') this.usage = false
    }
    if (patch?.sessionUpdate === 'usage_update') {
      const usage = patch._meta?.usage
      const id = patch._meta?.['codebuddy.ai/messageId']
      if (Number(usage?.outputTokens ?? usage?.completion_tokens) > 0) {
        if (typeof id === 'string' && id) {
          if (this.messages.has(id)) return
          this.messages.add(id)
        }
        this.usage = true
      }
    }
  }
  complete() {
    return this.usage && (this.tail === 'final' || this.tail === 'tools')
  }
}
