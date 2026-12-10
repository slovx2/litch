import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Terminals } from '../../acp/src/client-side.mjs'
import { threadHook } from '../../acp/src/thread-hook.mjs'
import { encodeThread } from '../../antigravity/src/id-space.mjs'
import { commandContext } from '../../antigravity/src/server.mjs'
import threadPlugin from '../../opencode/src/thread-plugin.mjs'
import { BackgroundShells } from '../../shared/src/background-shell.mjs'
import { deviceGithubEnvironmentSocket } from '../../shared/src/device-github-environment.mjs'
import { agyExternalTool } from '../src/external/agy-external-tools.mjs'
import { githubCommandThread } from '../src/external/device-agent-command.mjs'
import { DeviceAgentLaunch } from '../src/external/device-agent-launch.mjs'
import type {
  GithubAgentActor,
  GithubAgentResolution,
} from '../src/external/secrets-agent-login.mjs'
import type { SessionTree } from '../src/session-tree.mjs'

// 经理的注入随会话树传给它派出的每一层工作线，不论经理和工作线各用哪个 harness。
const harnesses = ['codex', 'claude-code', 'pi', 'dsh', 'opencode', 'gemini']
const threadVariable: Record<string, string> = {
  codex: 'CODEX_THREAD_ID',
  pi: 'PI_SESSION_ID',
  dsh: 'DSH_SESSION_ID',
}

test('租约缺失时命令入口不跑宿主 Git；明确放行时才解除保护', async (t) => {
  if (process.platform === 'win32') return t.skip('Unix 子进程夹具')
  const dir = mkdtempSync(join(tmpdir(), 'gh-scope-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const leaseHome = join(dir, 'lease')
  mkdirSync(leaseHome)
  writeFileSync(
    join(dir, 'git'),
    '#!/bin/sh\nprintf "%s\\n" "${GIT_ALLOW_PROTOCOL-unused}" "$HOME" "${NETRC-unset}"\n',
    { mode: 0o700 },
  )
  const entry = fileURLToPath(new URL('../src/external/device-agent-command.mjs', import.meta.url))
  const env = {
    PATH: dir,
    HOME: dir,
    NETRC: join(dir, '.personal-netrc'),
    LITCH_DEVICE_GITHUB_GUARD: '1',
    LITCH_DEVICE_SOCKET: join(dir, 'device.sock'),
    LITCH_DEVICE_GITHUB_HARNESS: 'codex',
    CODEX_THREAD_ID: 'line',
    GIT_ALLOW_PROTOCOL: 'file',
  }
  const git = () => promisify(execFile)(process.execPath, [entry, 'git', 'push'], { env })
  await assert.rejects(git, /github_agent_unavailable/)
  const hostEnv = { ...env, LITCH_DEVICE_GITHUB_GUARD: '', GIT_ALLOW_PROTOCOL: 'http:https' }
  const hostGit = await promisify(execFile)(process.execPath, [entry, 'git', 'push'], {
    env: hostEnv,
  })
  assert.equal(hostGit.stdout, `http:https\n${dir}\n${join(dir, '.personal-netrc')}\n`)
  let reply: object = {}
  const server = createServer((socket) =>
    socket.once('data', () => socket.end(JSON.stringify(reply))),
  )
  await new Promise<void>((resolve) =>
    server.listen(deviceGithubEnvironmentSocket(env.LITCH_DEVICE_SOCKET), resolve),
  )
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  await assert.rejects(git, /github_agent_unavailable/)
  reply = { host: true }
  assert.equal((await git()).stdout, `unused\n${dir}\n${join(dir, '.personal-netrc')}\n`)
  reply = {
    lease: 'fixture',
    env: { GIT_ALLOW_PROTOCOL: 'https:file' },
    ghPath: join(leaseHome, 'gh'),
  }
  assert.equal((await git()).stdout, `https:file\n${leaseHome}\n${join(leaseHome, '.netrc')}\n`)
})

function launcher(
  managerHarness: string,
  lines: Record<string, string>,
  root = 'm-thread',
  extra: {
    candidates?: string[]
    childStarts?: { threadId: string; parentId: string }[]
    extraIndex?: Record<string, string>
  } = {},
) {
  let state: GithubAgentResolution['state'] = 'active'
  let assigned = true
  let inject = true
  let status = 'active'
  const logs: string[] = []
  const candidates = new Set(extra.candidates ?? [])
  const childStarts = extra.childStarts ?? []
  const managerRecord = () => ({ id: 'm', status, harness: managerHarness, threadId: root })
  const options = {
    managers: {
      store: {
        manager: (id: string) => (id === 'm' ? managerRecord() : null),
        managers: () => [managerRecord()],
      },
      lines: {
        mark: (threadId: string) =>
          threadId === root
            ? { managerId: 'm', role: 'manager' }
            : threadId in lines
              ? { managerId: 'm', role: 'line' }
              : null,
        managerFor: (threadId: string) =>
          threadId === root || threadId in lines ? managerRecord() : null,
      },
      tree: {
        store: {
          childStarts: () => childStarts,
        },
        host: {
          index: {
            archived: () => false,
            lookup: (threadId: string) =>
              lines[threadId] ??
              extra.extraIndex?.[threadId] ??
              (threadId === 'ordinary' ? 'codex' : threadId === 'agy:acp:ordinary' ? 'agy' : null),
          },
        },
      },
      resets: {
        refusal: () => null,
        held: () => false,
        isCandidate: (threadId: string) => candidates.has(threadId),
      },
    },
    configuration: {
      assignmentForManager: () =>
        assigned ? { identityId: 'bot', repoIds: ['r'], injectCredentials: inject } : null,
    },
    store: {
      hasGithubInboxSubject: (managerId: string, repo: string, number: string) =>
        managerId === 'm' && repo === 'example/repo' && number === '1569',
    },
    log: (line: string) => logs.push(line),
  }
  const launch = new DeviceAgentLaunch(options as never)
  const login = {
    environment: (actor: GithubAgentActor, base: NodeJS.ProcessEnv) => ({
      resolution: { state },
      ghPath: '/device/gh',
      env: { ...base, ACTOR: `${actor.kind}:${actor.threadId}` },
      dispose() {},
    }),
  }
  Object.assign(launch, { login })
  const raw = (message: unknown) =>
    (launch as unknown as { request(raw: unknown): Promise<Record<string, unknown>> }).request(
      message,
    )
  const request = (threadId: string, harness: string) =>
    (launch as unknown as { request(raw: unknown): Promise<Record<string, unknown>> }).request({
      action: 'start',
      threadId,
      harness,
      base: { PATH: '/usr/bin' },
    })
  const probe = async (threadId: string, harness: string) =>
    (
      (await (
        launch as unknown as { request(raw: unknown): Promise<{ injected?: boolean }> }
      ).request({ action: 'probe', threadId, harness })) as { injected?: boolean }
    ).injected === true
  const configured = async () =>
    (
      (await (
        launch as unknown as { request(raw: unknown): Promise<{ injected?: boolean }> }
      ).request({ action: 'configured' })) as { injected?: boolean }
    ).injected === true
  return {
    raw,
    launch,
    logs,
    request,
    probe,
    configured,
    set(next: {
      state?: GithubAgentResolution['state']
      assigned?: boolean
      inject?: boolean
      status?: string
    }) {
      state = next.state ?? state
      assigned = next.assigned ?? assigned
      inject = next.inject ?? inject
      status = next.status ?? status
    },
  }
}

test('agy shell 范围按经理和各级工作线分类，与 GitHub 凭据注入开关无关', async () => {
  const root = 'agy:acp:manager'
  const line = 'agy:acp:line'
  const grandchild = 'agy:acp:@12345678-1234-1234-1234-123456789abc:grandchild'
  const candidate = 'agy:acp:candidate-manager'
  const startingLine = 'agy:acp:starting-line'
  const ordinaryStarting = 'agy:acp:ordinary-starting'
  const { raw, set } = launcher('agy', { [line]: 'agy', [grandchild]: 'agy' }, root, {
    candidates: [candidate],
    childStarts: [
      { threadId: startingLine, parentId: root },
      { threadId: ordinaryStarting, parentId: 'agy:acp:ordinary' },
    ],
    // 模拟 thread/started 已先写 ThreadIndex 的窗口期
    extraIndex: {
      [candidate]: 'agy',
      [startingLine]: 'agy',
      [ordinaryStarting]: 'agy',
    },
  })
  set({ inject: false })
  const scope = (threadId: string) => raw({ action: 'agy-shell-scope', threadId })
  for (const id of [root, line, grandchild, candidate, startingLine])
    assert.deepEqual(await scope(id), { scope: 'managed' })
  assert.deepEqual(await scope('agy:acp:ordinary'), { scope: 'host' })
  assert.deepEqual(await scope(ordinaryStarting), { scope: 'host' })
  assert.deepEqual(await scope('agy:acp:starting'), { scope: 'pending' })
  assert.deepEqual(await scope('agy:sdk:ordinary'), {})
})

test('Claude/Codex 的 gh 经理评论：指定仓库和当前仓库均执行门禁；工作线和只读放行', async (t) => {
  if (process.platform === 'win32') return t.skip('Unix CLI 夹具')
  const dir = mkdtempSync(join(tmpdir(), 'gh-inbox-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['-C', dir, 'init', '-q'])
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/example/repo.git'])
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\nprintf "executed\\n"\n', { mode: 0o700 })
  const entry = fileURLToPath(new URL('../src/external/device-agent-command.mjs', import.meta.url))
  let request: (message: unknown) => Promise<Record<string, unknown>>
  const server = createServer((socket) =>
    socket.once(
      'data',
      (data) =>
        void request(JSON.parse(data.toString())).then((r) => socket.end(JSON.stringify(r))),
    ),
  )
  const device = join(dir, 'device.sock')
  await new Promise<void>((resolve) =>
    server.listen(deviceGithubEnvironmentSocket(device), resolve),
  )
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  for (const harness of ['claude-code', 'codex']) {
    const f = launcher(harness, { line: harness })
    f.set({ inject: false })
    request = f.raw
    const call = (thread: string, ...argv: string[]) =>
      promisify(execFile)(process.execPath, [entry, 'gh', ...argv], {
        cwd: dir,
        env: {
          HOME: dir,
          PATH: `${dir}:${process.env.PATH}`,
          LITCH_DEVICE_SOCKET: device,
          LITCH_DEVICE_GITHUB_HARNESS: harness,
          CODEX_THREAD_ID: thread,
          LITCH_THREAD_ID: thread,
        },
      })
    const body = '测试：不把评论内容放进日志'
    await assert.rejects(
      call('m-thread', 'issue', 'comment', '1569', '--body', body),
      /external_write/,
    )
    await assert.rejects(
      call('m-thread', '-R', 'EXAMPLE/Repo', 'pr', 'comment', '1569', '-b', body),
      /external_write/,
    )
    assert.equal(
      (await call('m-thread', 'issue', 'comment', '1570', '-b', body)).stdout.trim(),
      'executed',
    )
    assert.equal(
      (await call('line', 'pr', 'comment', '1569', '-b', body)).stdout.trim(),
      'executed',
    )
    assert.equal((await call('m-thread', 'issue', 'view', '1569')).stdout.trim(), 'executed')
    assert.equal(f.logs.length, 1)
    assert.match(
      f.logs[0]!,
      /经理直接写 GitHub.*"threadId":"m-thread".*"repo":"example\/repo".*"number":"1570".*"action":"issue_comment"/,
    )
    assert.ok(!f.logs[0]!.includes(body))
  }
})

test('Antigravity 经理评论走同一道门禁，只有放行的调用才会申请执行', async (t) => {
  const root = 'agy:acp:manager'
  const line = 'agy:acp:line'
  const f = launcher('agy', { [line]: 'agy' }, root)
  const tree = {
    isCurrentExternalTurn: () => true,
    host: { index: { lookup: () => 'agy' } },
    read: async () => ({ thread: { cwd: tmpdir() } }),
  } as unknown as SessionTree
  const run = t.mock.method(f.launch, 'withAgyGithub', async () => ({
    success: true,
    contentItems: [],
  }))
  const tool = agyExternalTool(
    tree,
    () => f.launch,
    async () => ({ success: true, contentItems: [] }),
  )
  const call = (threadId: string, argv: string[]) =>
    tool(
      {
        harness: 'agy',
        threadId,
        turnId: 'now',
        callId: 'call',
        namespace: 'litch_agy_external',
        tool: 'github',
        arguments: { argv },
      },
      { signal: new AbortController().signal },
    )
  for (const argv of [
    ['issue', 'comment', '1569', '--repo', 'Example/Repo', '--body', '不出现在日志'],
    ['pr', 'comment', '1569', '--repo', 'Example/Repo', '--body', '不出现在日志'],
    ['pr', 'review', '1569', '--repo', 'Example/Repo', '--comment', '--body', '不出现在日志'],
    ['api', 'repos/Example/Repo/issues/1569/comments', '-f', 'body=不出现在日志'],
    ['api', '-X', 'POST', '/repos/Example/Repo/pulls/1569/reviews', '--field', 'event=COMMENT'],
  ]) {
    const rejected = await call(root, argv)
    assert.equal(rejected.success, false, JSON.stringify(argv))
    assert.match(JSON.stringify(rejected.contentItems), /githubInboxReply.*external_write/)
  }
  assert.equal(run.mock.callCount(), 0)
  assert.equal(
    (await call(root, ['pr', 'comment', '1570', '-R', 'Example/Repo', '-b', '不出现在日志']))
      .success,
    true,
  )
  assert.equal(
    (await call(line, ['issue', 'comment', '1569', '-R', 'Example/Repo', '-b', '不出现在日志']))
      .success,
    true,
  )
  assert.equal((await call(root, ['issue', 'view', '1569', '-R', 'Example/Repo'])).success, true)
  assert.equal((await call(root, ['api', 'repos/Example/Repo/issues/1569/comments'])).success, true)
  assert.equal(run.mock.callCount(), 4)
  assert.equal(f.logs.length, 1)
  assert.match(
    f.logs[0]!,
    /"threadId":"agy:acp:manager".*"repo":"example\/repo".*"number":"1570".*"action":"pr_comment"/,
  )
  assert.ok(!f.logs[0]!.includes('不出现在日志'))
})

test('经理、工作线、子线在各 harness 上都拿到注入；未路由和注入关闭不注入', async () => {
  for (const [index, managerHarness] of harnesses.entries()) {
    const lineHarness = harnesses[(index + 1) % harnesses.length] ?? 'codex'
    const childHarness = harnesses[(index + 2) % harnesses.length] ?? 'codex'
    const f = launcher(managerHarness, { line: lineHarness, 'line-of-line': childHarness })
    const label = `${managerHarness} → ${lineHarness} → ${childHarness}`
    for (const [thread, harness, actor] of [
      ['m-thread', managerHarness, 'manager:m-thread'],
      ['line', lineHarness, 'workline:line'],
      ['line-of-line', childHarness, 'workline:line-of-line'],
    ] as const) {
      const granted = await f.request(thread, harness)
      assert.equal(granted.ghPath, '/device/gh', `${label} ${thread}`)
      assert.equal(typeof granted.lease, 'string')
      assert.deepEqual(granted.env, { PATH: '/usr/bin', ACTOR: actor })
    }
    const missing = { error: 'github_agent_context_missing', protected: true }
    assert.deepEqual(
      await f.request('line', childHarness === lineHarness ? 'x' : childHarness),
      missing,
    )
    assert.deepEqual(await f.request('unknown', 'codex'), { ...missing, protected: false })
    assert.deepEqual(await f.request('ordinary', 'codex'), { host: true }, '已确认的普通会话不注入')
    // 凭据失效仍给租约，由助手报错；注入关闭（host）或没有身份则不注入，用宿主 gh。
    f.set({ state: 'broken' })
    assert.equal((await f.request('line-of-line', childHarness)).ghPath, '/device/gh')
    f.set({ state: 'host' })
    assert.deepEqual(await f.request('line', lineHarness), {
      error: 'github_agent_unavailable',
      protected: true,
    })
    f.set({ inject: false })
    assert.deepEqual(await f.request('line', lineHarness), { host: true })
    f.set({ state: 'active', assigned: false })
    assert.deepEqual(await f.request('m-thread', managerHarness), { host: true })
  }
})

test('命令入口按 harness 取会话号', () => {
  for (const harness of harnesses) {
    const variable = threadVariable[harness] ?? 'LITCH_THREAD_ID'
    const env = { LITCH_DEVICE_GITHUB_HARNESS: harness, [variable]: `t-${harness}` }
    assert.equal(githubCommandThread(env), `t-${harness}`)
    assert.equal(githubCommandThread({ ...env, LITCH_DEVICE_GITHUB_HARNESS: undefined }), undefined)
  }
})

// 各 harness 自己起的命令：环境里的会话号就是它的 Litch 线程号，设备按它发租约。
async function leased(harness: string, env: NodeJS.ProcessEnv, threadId: string, label: string) {
  const thread = githubCommandThread({ ...env, LITCH_DEVICE_GITHUB_HARNESS: harness })
  assert.equal(thread, threadId, label)
  const f = launcher(harness, { [threadId]: harness, 'ordinary-line': 'codex' })
  const granted = await f.request(thread ?? '', harness)
  assert.equal(granted.ghPath, '/device/gh', label)
  assert.equal(typeof granted.lease, 'string', label)
}

test('OpenCode 的 shell.env 插件写上会话号，子代理的命令算在发起它的会话名下', async () => {
  const parents: Record<string, string | undefined> = { ses_child: 'ses_line', ses_line: undefined }
  let asked = 0
  const client = {
    session: {
      get: async ({ path }: { path: { id: string } }) => {
        asked++
        return path.id in parents ? { data: { parentID: parents[path.id] } } : { data: null }
      },
    },
  }
  const hooks = await threadPlugin.server({ client, directory: '/repo' })
  const run = async (sessionID?: string) => {
    const output = { env: {} as Record<string, string> }
    await hooks['shell.env']({ cwd: '/repo', ...(sessionID ? { sessionID } : {}) }, output)
    return output.env
  }
  const own = await run('ses_line')
  assert.equal(own.LITCH_THREAD_ID, 'ses_line')
  await leased('opencode', own, 'ses_line', 'opencode 会话')
  const child = await run('ses_child')
  assert.equal(child.LITCH_THREAD_ID, 'ses_line')
  await leased('opencode', child, 'ses_line', 'opencode 子代理')
  const before = asked
  await run('ses_child')
  assert.equal(asked, before, '上下级查过一次就记住')
  assert.equal((await run('ses_missing')).LITCH_THREAD_ID, 'ses_missing', '查不到上级用自己的')
  assert.deepEqual(await run(), {}, '没有会话的命令（PTY）不写')
})

test('ACP 客户端终端的命令带 ACP 会话号', async () => {
  const terminals = new Terminals(() => {})
  for (const harness of ['gemini', 'qwen', 'acp']) {
    const sessionId = `acp-${harness}`
    const { terminalId } = terminals.create({
      command: 'printf %s "$LITCH_THREAD_ID"',
      sessionId,
    })
    await terminals.waitForExit({ terminalId })
    const printed = terminals.output({ terminalId }).output
    await leased(harness, { LITCH_THREAD_ID: printed }, sessionId, `${harness} 终端`)
  }
  await terminals.closeAll()
})

test('litch_shell 后台命令按 harness 带会话号', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'litch-shell-thread-'))
  const saved = process.env.LITCH_DEVICE_GITHUB_HARNESS
  try {
    for (const [harness, variable] of [
      ['pi', 'PI_SESSION_ID'],
      ['opencode', 'LITCH_THREAD_ID'],
      ['acp', 'LITCH_THREAD_ID'],
    ] as const) {
      process.env.LITCH_DEVICE_GITHUB_HARNESS = harness
      const shells = new BackgroundShells(join(dir, harness), { changed() {}, finished() {} })
      const threadId = `shell-${harness}`
      const task = shells.start(threadId, { command: `printf %s "$${variable}"` }, dir)
      const { output } = await shells.read(threadId, task.id, { waitSeconds: 10 })
      await shells.close()
      await leased(harness, { [variable]: output }, threadId, `${harness} 后台命令`)
    }
  } finally {
    if (saved === undefined) delete process.env.LITCH_DEVICE_GITHUB_HARNESS
    else process.env.LITCH_DEVICE_GITHUB_HARNESS = saved
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Antigravity 的 localharness 拿到路由给出去的会话号和设备入口', async () => {
  const threadId = encodeThread('sdk', 'cascade-1')
  const env = commandContext(
    { LITCH_DEVICE_SOCKET: '/state/device.sock', LITCH_DEVICE_GITHUB_HARNESS: 'agy', HOME: '/x' },
    threadId,
  )
  assert.deepEqual(env, {
    LITCH_THREAD_ID: 'agy:sdk:cascade-1',
    LITCH_DEVICE_SOCKET: '/state/device.sock',
    LITCH_DEVICE_GITHUB_HARNESS: 'agy',
  })
  await leased('agy', env, threadId, 'agy SDK')
})

test('probe 只回答会话是否已注入，不发租约', async () => {
  const f = launcher('gemini', { line: 'qwen' })
  assert.equal(await f.probe('m-thread', 'gemini'), true)
  assert.equal(await f.probe('line', 'qwen'), true)
  assert.equal(await f.probe('line', 'gemini'), false, 'harness 对不上')
  assert.equal(await f.probe('ordinary', 'codex'), false, '普通会话')
  f.set({ inject: false })
  assert.equal(await f.probe('m-thread', 'gemini'), false, '经理关了注入')
  f.set({ inject: true, assigned: false })
  assert.equal(await f.probe('m-thread', 'gemini'), false, '经理没分配身份')
})

test('configured 只回答设备上有没有在用的经理开着注入', async () => {
  const f = launcher('gemini', {})
  assert.equal(await f.configured(), true)
  f.set({ inject: false })
  assert.equal(await f.configured(), false, '注入关了')
  f.set({ inject: true, assigned: false })
  assert.equal(await f.configured(), false, '没分配身份')
  f.set({ assigned: true, status: 'ended' })
  assert.equal(await f.configured(), false, '经理已结束')
})

test('Qwen 的工具前钩子给已注入会话的命令写上会话号，其余不改', {
  skip: process.platform === 'win32',
}, async () => {
  const f = launcher('qwen', { 'acp-session-1': 'qwen', "bad'id": 'qwen' })
  const input = (sessionId: string, tool = 'run_shell_command') => ({
    session_id: sessionId,
    tool_name: tool,
    tool_input: { command: 'printf %s "$LITCH_THREAD_ID"', description: 'x' },
  })
  const hook = (raw: unknown) =>
    threadHook('qwen', '/state/device.sock', raw, (harness, threadId) => f.probe(threadId, harness))
  const result = (await hook(input('acp-session-1'))) as {
    hookSpecificOutput: { updatedInput: { command: string; description: string } }
  }
  const replaced = result.hookSpecificOutput.updatedInput
  assert.equal(replaced.description, 'x', '其余参数原样')
  const printed = execFileSync('bash', ['-c', replaced.command], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  })
  await leased('qwen', { LITCH_THREAD_ID: printed }, 'acp-session-1', 'qwen 钩子')
  assert.deepEqual(await hook(input('ordinary')), {}, '未注入的会话不改')
  assert.deepEqual(await hook(input('acp-session-1', 'read_file')), {}, '只改 shell')
  assert.deepEqual(await hook(input("bad'id")), {}, '会话号带特殊字符不改（即使已注入）')
  assert.deepEqual(await hook(null), {})
})

test('Gemini 会话进程：会话号从 LITCH_THREAD_ID_FILE 读出，拿得到租约', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'litch-thread-file-'))
  try {
    const file = join(dir, 'thread.id')
    const env = { LITCH_THREAD_ID_FILE: file }
    assert.equal(githubCommandThread({ ...env, LITCH_DEVICE_GITHUB_HARNESS: 'gemini' }), undefined)
    writeFileSync(file, 'gemini-session-1\n')
    await leased('gemini', env, 'gemini-session-1', 'gemini 会话进程')
    assert.equal(
      githubCommandThread({ ...env, LITCH_DEVICE_GITHUB_HARNESS: 'gemini', LITCH_THREAD_ID: 'x' }),
      'x',
      'LITCH_THREAD_ID 优先',
    )
    assert.equal(
      githubCommandThread({ ...env, LITCH_DEVICE_GITHUB_HARNESS: 'pi' }),
      undefined,
      '自带会话号变量的 harness 不看文件',
    )
    writeFileSync(file, 'bad id')
    assert.equal(githubCommandThread({ ...env, LITCH_DEVICE_GITHUB_HARNESS: 'gemini' }), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('lark-cli：经理和工作线按经理拿飞书租约，未路由的交回宿主；归还转给飞书代理', async () => {
  const lines = { line: 'pi' }
  const options = {
    managers: {
      store: {
        manager: (id: string) =>
          id === 'm' ? { id: 'm', status: 'active', harness: 'codex', threadId: 'm-thread' } : null,
        managers: () => [],
      },
      lines: {
        mark: (threadId: string) =>
          threadId === 'm-thread'
            ? { managerId: 'm', role: 'manager' }
            : threadId in lines
              ? { managerId: 'm', role: 'line' }
              : null,
      },
      tree: {
        host: {
          index: {
            archived: () => false,
            lookup: (threadId: string) => (lines as Record<string, string>)[threadId] ?? null,
          },
        },
      },
      resets: { refusal: () => null, held: () => false },
    },
    // 飞书租约不看 GitHub 身份分配
    configuration: { assignmentForManager: () => null },
  }
  const launch = new DeviceAgentLaunch(options as never)
  const released: string[] = []
  launch.feishu = {
    lease: async (actor: { kind: string; managerId: string; threadId: string }) =>
      actor.managerId === 'm'
        ? { lease: `L-${actor.threadId}`, larkPath: '/device/lark-cli', env: { WHO: actor.kind } }
        : null,
    release: (id: string) => released.push(id),
  } as never
  const ask = (raw: unknown) =>
    (launch as unknown as { request(raw: unknown): Promise<Record<string, unknown>> }).request(raw)
  assert.deepEqual(await ask({ action: 'feishu', threadId: 'm-thread', harness: 'codex' }), {
    lease: 'L-m-thread',
    larkPath: '/device/lark-cli',
    env: { WHO: 'manager' },
  })
  assert.equal((await ask({ action: 'feishu', threadId: 'line', harness: 'pi' })).lease, 'L-line')
  assert.deepEqual(await ask({ action: 'feishu', threadId: 'ordinary', harness: 'codex' }), {})
  assert.deepEqual(await ask({ action: 'feishu', threadId: 'line', harness: 'codex' }), {})
  await ask({ action: 'release', lease: 'L-line' })
  assert.deepEqual(released, ['L-line'])
  assert.equal(launch.current({ kind: 'workline', managerId: 'm', threadId: 'line' }), true)
  assert.equal(launch.current({ kind: 'manager', managerId: 'm', threadId: 'line' }), false)
  assert.equal(launch.current({ kind: 'workline', managerId: 'x', threadId: 'line' }), false)
})
