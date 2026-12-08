// 复用官方 agy + 回环模型、模拟 GitHub/飞书夹具；不连真实账号。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const repo = 'example/demo'
const input = (text) => [{ type: 'text', text }]
const tool = (name, args) => ({ call: name, args })
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
const results = (remote, marker) =>
  remote.requests
    .filter((row) => row.prompt.includes(marker))
    .flatMap((row) => JSON.parse(row.contents).at(-1)?.parts ?? [])
    .flatMap((part) => part.functionResponse ?? [])

export async function checkAgyControlledTools({
  fixture,
  device,
  client,
  manager,
  remote,
  root,
  wait,
  report,
}) {
  const admin = await fixture.admin(device)
  const { cwd, threadId } = manager
  const bare = join(root, 'bare.git')
  mkdirSync(bare)
  git(bare, 'init', '--bare', '-q')
  git(cwd, 'checkout', '-qb', 'fixture-branch')
  git(
    cwd,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'Fixture',
  )
  git(cwd, 'remote', 'add', 'sandbox', bare)
  const sha = git(cwd, 'rev-parse', 'HEAD')

  const turn = async (id, marker, steps) => {
    remote.script(marker, steps)
    let result
    for (let i = 0; !result; ++i) {
      if (i >= 200) assert.fail(`会话没有空闲：${marker}`)
      if (!device.sessionTree.isActive(id)) {
        try {
          result = await client.call('turn/start', { threadId: id, input: input(marker) })
        } catch (error) {
          if (error?.code !== -32009) throw error
        }
      }
      if (!result) await sleep(25)
    }
    const finished = await client.waitFor(
      (row) => row.method === 'turn/completed' && row.params.turn.id === result.turn.id,
      20_000,
    )
    if (remote.errors.length) throw remote.errors.at(-1)
    return finished.params.turn
  }
  try {
    // 绑定的无人值守经理保持 Default，原生 MCP 审批须被拦下，不应创建 PR 或 issue。
    const declined = await turn(threadId, 'AGY_CONTROLLED_DEFAULT', [
      tool('agy_external_github', {
        operation: 'issue_create',
        repo,
        title: 'Must not send',
        body: 'Fixture',
      }),
    ])
    assert.ok(!fixture.github.controlledWrites?.some(({ title }) => title === 'Must not send'))
    assert.ok(
      declined.items.some((item) => item.type === 'dynamicToolCall' || item.type === 'mcpToolCall'),
    )
    await client.call('thread/settings/update', { threadId, permissions: ':danger-full-access' })

    const lineMarker = 'AGY_CONTROLLED_WORKLINE'
    remote.script(lineMarker, [
      tool('agy_external_git', { operation: 'push', remote: 'sandbox', branch: 'fixture-branch' }),
      tool('agy_external_git', { operation: 'fetch', remote: 'sandbox', branch: 'fixture-branch' }),
      tool('agy_external_git', { operation: 'pull', remote: 'sandbox', branch: 'fixture-branch' }),
      tool('agy_external_github', { operation: 'issue_list', repo }),
      tool('agy_external_feishu', { operation: 'chats' }),
    ])
    await turn(threadId, 'AGY_CONTROLLED_DISPATCH', [
      tool('sessions_start', {
        kind: 'fresh',
        initiation: 'user_asked',
        worktree: false,
        harness: 'agy',
        title: lineMarker,
        prompt: lineMarker,
        issue: 'X-2',
        background:
          'Use the isolated fixture repository. Push its branch to sandbox and query the fake repository.',
      }),
    ])
    await wait(
      () => results(remote, lineMarker).some(({ name }) => name.endsWith('_agy_external_feishu')),
      '真实工作线推送并使用机器人身份查询',
    )
    assert.equal(git(bare, 'rev-parse', 'refs/heads/fixture-branch'), sha)
    const calls = results(remote, lineMarker)
    assert.ok(calls.find(({ name }) => name.endsWith('_agy_external_git'))?.response.output)
    assert.match(
      calls.find(({ name }) => name.endsWith('_agy_external_github'))?.response.output ?? '',
      /AGY_ROBOT_GH/,
    )
    assert.match(calls.at(-1)?.response.output ?? '', /oc_agy_team/)
    assert.equal(
      calls.filter(({ name, response }) => name.endsWith('_agy_external_git') && response.output)
        .length,
      3,
    )
    const line = remote.requests.find(
      (row) => row.prompt.includes(lineMarker) && !row.prompt.includes('AGY_CONTROLLED_DISPATCH'),
    )
    assert.ok(line?.names.some((name) => name.endsWith('_agy_external_feishu')))
    assert.ok(!line?.names.some((name) => name.includes('_manager_summary')))

    const dispatchResult = results(remote, 'AGY_CONTROLLED_DISPATCH').find(({ name }) =>
      name.endsWith('_sessions_start'),
    )
    const child = JSON.parse(dispatchResult.response.output).thread_id
    await wait(
      () =>
        !device.sessionTree.isActive(child) &&
        !device.sessionTree.isActive(threadId) &&
        device.sessionTree.store.notes(threadId).length === 0,
      '工作线回报送完再发下一条',
    )
    const msg = fixture.feishu.postMessage({
      chatId: 'oc_agy_team',
      sender: 'ou_agy_alice',
      text: 'Fixture reply target',
    })
    await fixture.feishu.push(
      fixture.app.appId,
      'im.message.receive_v1',
      fixture.feishu.receiveEvent(msg),
    )
    await wait(
      () => device.feishu.messages.get(fixture.app.appId, msg.message_id),
      '收件已由飞书设备服务记录',
    )
    fixture.github.request(7, 'owner', 'Fixture without a mention')
    fixture.github.states.disconnectWrite = false
    await turn(threadId, 'AGY_CONTROLLED_MANAGER_WRITE', [
      tool('agy_external_github', {
        operation: 'issue_comment',
        repo,
        number: 7,
        body: 'AGY_CONTROLLED_REPLY',
      }),
      tool('agy_external_feishu', {
        operation: 'send',
        chat: 'oc_agy_team',
        text: 'AGY_CONTROLLED_FEISHU_REPLY',
        replyTo: msg.message_id,
        operationId: 'agy-controlled-reply',
      }),
    ])
    assert.ok(
      results(remote, 'AGY_CONTROLLED_MANAGER_WRITE').some(({ response }) =>
        response.output?.includes('AGY_ROBOT_GH'),
      ),
    )
    await wait(
      () => device.feishu.outbox.get('agy-controlled-reply')?.state === 'sent',
      '新工具走飞书回执',
    )
    fixture.github.states.disconnectWrite = true
    assert.ok([...fixture.github.sent.values()].some(({ body }) => body === 'AGY_CONTROLLED_REPLY'))

    await turn(threadId, 'AGY_CONTROLLED_FEISHU_REVIEW', [
      tool('agy_external_feishu', {
        operation: 'send',
        chat: 'oc_agy_gated',
        text: 'Needs review',
        operationId: 'agy-controlled-gated',
      }),
    ])
    assert.equal(device.feishu.outbox.get('agy-controlled-gated').state, 'awaiting_approval')
    await turn(threadId, 'AGY_CONTROLLED_FEISHU_CANCEL', [
      tool('agy_external_feishu', {
        operation: 'send_cancel',
        operationId: 'agy-controlled-gated',
      }),
    ])
    assert.equal(device.feishu.outbox.get('agy-controlled-gated').state, 'canceled')

    await turn(threadId, 'AGY_CONTROLLED_REJECTED', [
      tool('agy_external_git', {
        operation: 'push',
        remote: '--receive-pack=fixture',
        branch: 'fixture-branch',
      }),
      tool('agy_external_github', {
        operation: 'issue_view',
        repo: 'https://example.invalid/team/repo',
        number: 7,
      }),
      tool('agy_external_feishu', {
        operation: 'send',
        chat: 'oc_never_granted',
        text: 'Must not go out',
      }),
      tool('agy_external_github', { operation: 'issue_view', repo, number: 7 }),
    ])
    assert.equal(
      results(remote, 'AGY_CONTROLLED_REJECTED').filter(({ response }) => response.error).length,
      3,
    )
    const corrected = results(remote, 'AGY_CONTROLLED_REJECTED').at(-1)
    assert.match(corrected?.response.output ?? '', /AGY_ROBOT_GH/)

    const tools = join(root, 'host-cli')
    mkdirSync(tools)
    writeFileSync(join(tools, 'gh'), '#!/bin/sh\nprintf AGY_HOST_GH\n', { mode: 0o700 })
    const previous = process.env.PATH
    process.env.PATH = [tools, previous].join(delimiter)
    try {
      const plain = (
        await client.call('thread/start', {
          cwd,
          harness: 'agy',
          permissions: ':danger-full-access',
        })
      ).thread
      assert.match(plain.id, /^agy:acp:/)
      await turn(plain.id, 'AGY_CONTROLLED_UNBOUND', [
        tool('agy_external_github', { operation: 'issue_list', repo }),
        tool('agy_external_git', {
          operation: 'fetch',
          remote: 'sandbox',
          branch: 'fixture-branch',
        }),
        tool('agy_external_feishu', { operation: 'chats' }),
      ])
      assert.ok(
        results(remote, 'AGY_CONTROLLED_UNBOUND').some(
          ({ name, response }) => name.endsWith('_git') && response.output,
        ),
      )
      assert.ok(results(remote, 'AGY_CONTROLLED_UNBOUND').some(({ response }) => response.error))
      assert.match(
        results(remote, 'AGY_CONTROLLED_UNBOUND').find(({ name }) => name.endsWith('_github'))
          ?.response.output ?? '',
        /AGY_HOST_GH/,
      )
    } finally {
      process.env.PATH = previous
    }
    assert.ok(!JSON.stringify(remote.requests).includes(fixture.github.fixtureCredential))
    report('agy-controlled.jsonl', {
      sha,
      workline: calls.length,
      manager: manager.id,
      plain: 'host',
      denied: 3,
    })
    console.log(
      '通过：真实 agy 受控工具、工作线推送与机器人身份、经理回复、未绑定宿主身份、错误参数与未授权群拒绝',
    )
  } finally {
    admin.close()
  }
}
