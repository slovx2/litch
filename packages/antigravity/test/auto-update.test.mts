import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AGY_ACCOUNTS } from '../../protocol/src/agy-accounts.mjs'
import type { RpcPeer, WireMessage } from '../../shared/src/types.mjs'
import { AntigravityRouter } from '../src/router.mjs'

test('订阅会话、目录探测、额度查询和两种账号的登录进程继承自动更新设置', async () => {
  const root = await mkdtemp(join(tmpdir(), 'litch-agy-updater-'))
  const cli = join(root, 'agy.mjs')
  const log = join(root, 'spawns.jsonl')
  const quota = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [{ name: 'models', buckets: [{ id: 'q', window: '5h', remaining_fraction: 0.8 }] }],
      },
    },
  }
  await writeFile(
    cli,
    `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
const dataDir = args[args.indexOf('--app-data-dir') + 1];
const kind = args.includes('/usage') ? 'quota' : args.includes('--login') ? 'login'
  : args.includes('--app-data-dir') ? 'catalog' : 'session';
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  kind, home: process.env.HOME, forced: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? null, disable: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null
}) + '\\n');
if (kind === 'quota') process.stdout.write(${JSON.stringify(JSON.stringify(quota))});
else if (kind === 'login') {
  console.log('https://accounts.google.com/fixture');
  const input = createInterface({ input: process.stdin });
  input.once('line', () => {
    const data = join(process.env.HOME, '.gemini', 'antigravity-cli');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'antigravity-oauth-token'), 'fixture');
    input.close();
    process.stdin.pause();
  });
} else {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line);
    if (id === undefined) continue;
    let result = {};
    if (method === 'initialize') result = {
      protocolVersion: 1, agentCapabilities: { sessionCapabilities: { list: {}, close: {} } },
      authMethods: [{ id: 'oauth-personal', name: 'Google' }],
    };
    if (method === 'session/list') {
      if (kind === 'catalog') writeFileSync(join(process.env.HOME, '.gemini', dataDir, 'conversation_summaries.db'), 'fixture');
      const forced = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true';
      if (forced && kind === 'session') {
        const logs = join(process.env.HOME, '.gemini', 'antigravity-cli', 'log');
        mkdirSync(logs, { recursive: true });
        appendFileSync(join(logs, 'acp-server-' + process.pid + '.log'), 'Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\\n');
      }
      result = { sessions: [], _meta: { antigravity: { account: { id: forced ? 'saved' : 'native' } } } };
    }
    if (method === 'session/new') result = {
      sessionId: 'fake-session',
      models: { currentModelId: 'fake-small', availableModels: [{ modelId: 'fake-small', name: 'Fixture' }] },
    };
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
  }
}
`,
  )
  await chmod(cli, 0o700)
  try {
    for (const disable of [undefined, 'true']) {
      const home = join(root, `home-${disable}`)
      await mkdir(home)
      await writeFile(log, '')
      const router = new AntigravityRouter(join(root, disable ?? 'default'), {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          USERPROFILE: home,
          CHA_AGY_CLI: cli,
          AGY_CLI_DISABLE_AUTO_UPDATE: disable,
        },
      })
      const replies: WireMessage[] = []
      const peer: RpcPeer = {
        id: 'test',
        close() {},
        send: (message) => replies.push(message),
      }
      let sequence = 0
      const call = async (method: string, params: object = {}) => {
        const id = ++sequence
        await router.handle(peer, { id, method, params })
        const reply = replies.find((message) => 'id' in message && message.id === id)
        assert.ok(reply && 'result' in reply, `${method}: ${JSON.stringify(reply)}`)
        return reply.result as any
      }
      const login = async (scope = {}, complete = false) => {
        const result = await call('litch/acp/auth/authenticate', {
          ...scope,
          methodId: 'oauth-personal',
        })
        assert.equal(result.login.url, 'https://accounts.google.com/fixture')
        await call(complete ? 'litch/acp/auth/continue' : 'litch/acp/auth/cancel', {
          ...scope,
          attemptId: result.login.attemptId,
          ...(complete ? { authorizationCode: 'fixture' } : {}),
        })
      }
      try {
        await call('initialize', {
          capabilities: { litchExtensions: ['acpControls', AGY_ACCOUNTS] },
        })
        assert.equal(
          (await call('account/rateLimits/read')).rateLimitsByLimitId['agy:q'].primary.usedPercent,
          20,
        )
        assert.ok(
          (await call('model/list')).data.some(({ id }: { id: string }) => id === 'fake-small'),
        )
        assert.match((await call('thread/start', { cwd: home })).thread.id, /^agy:acp:/)
        await login()
        const { account } = await call('litch/acp/accounts/add', { label: '保存的账号' })
        const scope = { litchAgyAccountId: account.id }
        await login(scope, true)
        await call('litch/acp/accounts/select', scope)
        assert.equal(
          (await call('account/rateLimits/read', scope)).rateLimitsByLimitId['agy:q'].primary
            .usedPercent,
          20,
        )
        assert.ok(
          (await call('model/list', scope)).data.some(
            ({ id }: { id: string }) => id === 'fake-small',
          ),
        )
        assert.match((await call('thread/start', { ...scope, cwd: home })).thread.id, /^agy:acp:/)
        const launches = (await readFile(log, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        const loginHomes = launches.filter((row) => row.kind === 'login').map((row) => row.home)
        assert.equal(loginHomes.length, 2)
        assert.equal(loginHomes[0], home)
        assert.notEqual(loginHomes[1], home)
        await assert.rejects(stat(loginHomes[1]), { code: 'ENOENT' })
        for (const forced of [null, 'true']) {
          assert.deepEqual(
            new Set(launches.filter((row) => row.forced === forced).map((row) => row.kind)),
            new Set(['quota', 'catalog', 'session', 'login']),
          )
        }
        assert.ok(
          launches.every((row) => row.disable === (disable ?? null)),
          JSON.stringify(launches),
        )
      } finally {
        await router.close()
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
