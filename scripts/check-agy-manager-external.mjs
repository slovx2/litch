// 官方 agy 的外部工具验收：所有令牌、仓库、用户和群均为回环夹具。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { managedGithubCliPath } from '../packages/device/dist/packages/device/src/external/github/gh-version.mjs'
import { FakeFeishu } from '../packages/device/dist/packages/device/test/feishu-fake.mjs'
import { TestClient } from '../packages/device/dist/packages/device/test/helpers.mjs'
import { EXTERNAL_METHOD as E } from '../packages/device/dist/packages/protocol/src/external-sources.mjs'
import { FEISHU_METHOD as F } from '../packages/device/dist/packages/protocol/src/feishu.mjs'
import { REVIEWS_METHOD as R } from '../packages/device/dist/packages/protocol/src/reviews.mjs'
import {
  deviceFeishuEnvironment,
  deviceGithubEnvironment,
} from '../packages/device/dist/packages/shared/src/device-github-environment.mjs'
import { bot, oauth, owner, repo, scenario, web } from './external-github-mock.mjs'

const APP = 'cli_0123456789abcdef'
const TEAM = 'oc_agy_team'
const GATED = 'oc_agy_gated'
const ALICE = 'ou_agy_alice'
const SOURCE = 'agy-github-fixture'
const call = (name, args) => ({ call: name, args })
const eventually = async (read, label) => {
  for (let i = 0; i < 400; ++i) {
    const value = await read()
    if (value) return value
    await sleep(25)
  }
  assert.fail(label)
}

export async function externalFixture({ root, work, state }) {
  const clock = { now: Math.floor(Date.now() / 1000) }
  const cleanup = []
  const github = await scenario({ after: (fn) => cleanup.push(fn) }, clock)
  github.fixtureCredential = oauth
  const feishu = new FakeFeishu()
  await feishu.start()
  const app = feishu.addApp({ appId: APP })
  for (const chatId of [TEAM, GATED])
    feishu.addChat({
      chatId,
      name: chatId,
      bots: new Set([APP]),
      members: [{ openId: ALICE, name: 'Fixture sender' }],
    })
  execFileSync('git', ['-C', work, 'init', '-q'])
  execFileSync('git', ['-C', work, 'remote', 'add', 'origin', `${web}.git`])
  mkdirSync(join(state, 'tools', 'github-cli'), { recursive: true, mode: 0o700 })
  const gh = managedGithubCliPath(state)
  const writes = join(root, 'controlled-writes.jsonl')
  Object.defineProperty(github, 'controlledWrites', {
    get: () =>
      existsSync(writes) ? readFileSync(writes, 'utf8').trim().split('\n').map(JSON.parse) : [],
  })
  mkdirSync(dirname(gh), { recursive: true })
  writeFileSync(
    gh,
    `#!${process.execPath}
const argv = process.argv.slice(2)
const fs = require('node:fs')
if (argv[0] === '--version') console.log('gh version 2.102.0 (fixture)')
else if (argv[0] === 'auth' && argv[1] === 'login') {
  console.error('! First copy your one-time code: ABCD-EFGH')
  console.error('Open this URL to continue in your web browser: https://github.com/login/device')
} else if (argv[0] === 'auth' && argv[1] === 'token') console.log(${JSON.stringify(oauth)})
else if (argv[0] === 'api' && argv.at(-2) === '--') {
  const path = argv.at(-1)
  if (!path.startsWith('/repos/example/demo') || process.env.GH_TOKEN !== ${JSON.stringify(oauth)}) process.exit(6)
  fetch(${JSON.stringify(github.origin)} + path, { headers: { authorization: 'Bearer ' + process.env.GH_TOKEN } })
    .then(async (res) => { if (!res.ok) process.exit(9); console.log(await res.text()) })
    .catch(() => process.exit(9))
}
else if (argv[0] === 'api') console.log('{"id":"${bot}","login":"litch-device"}')
else if (argv[0] === 'pr' || argv[0] === 'issue') {
  const cfg = process.env.GH_CONFIG_DIR && fs.readFileSync(process.env.GH_CONFIG_DIR + '/hosts.yml', 'utf8')
  if (!cfg?.includes(${JSON.stringify(oauth)}) || process.env.GH_TOKEN || process.env.GITHUB_TOKEN) process.exit(6)
  const body = argv.find((arg) => arg.startsWith('--body='))?.slice(7)
  const title = argv.find((arg) => arg.startsWith('--title='))?.slice(8)
  if (argv[1] === 'comment' || argv[1] === 'create')
    fs.appendFileSync(${JSON.stringify(writes)}, JSON.stringify({ argv: argv.slice(0, 3), title, body }) + '\\n')
  if (argv[0] === 'issue' && argv[1] === 'comment') {
    fetch(${JSON.stringify(github.origin)} + '/repos/example/demo/issues/' + argv[2] + '/comments', {
      method: 'POST', headers: { authorization: 'Bearer ' + ${JSON.stringify(oauth)}, 'content-type': 'application/json' },
      body: JSON.stringify({ body }),
    }).then(async (res) => {
      if (!res.ok) process.exit(8)
      console.log('AGY_ROBOT_GH', (await res.json()).html_url)
    }).catch(() => process.exit(8))
  } else console.log('AGY_ROBOT_GH', ${JSON.stringify(oauth)})
}
else process.exit(7)
`,
    { mode: 0o700 },
  )
  const deviceSocket = join(root, 'device.sock')
  const options = {
    external: { deviceSocket, fixture: { github: github.origin, now: () => clock.now } },
    feishu: {
      fixture: {
        origin: feishu.origin,
        now: () => clock.now,
        registrationIntervalMs: 10,
        wakeTickMs: 10,
        outboxTickMs: 10,
        sendGapMs: 0,
      },
    },
  }

  const admin = async (device) => {
    await device.external.agent.start()
    const client = new TestClient((wire) => device.attach(wire, true))
    await client.initialize(['harness', 'litchFeishu', 'litchReviews', 'litchExternalSources'])
    return client
  }

  const bind = async (device, manager) => {
    const client = await admin(device)
    try {
      await client.call(F.appConfigure, {
        operationId: 'agy-fake-app',
        appId: APP,
        appSecret: `secret-${APP}`,
      })
      await eventually(() => feishu.connected(APP) === 1, '假飞书长连接')
      const current = (await client.call(F.appGet, { appId: APP })).app
      await client.call(F.appUpdate, {
        appId: APP,
        expectedRevision: current.revision,
        managerId: manager.id,
      })
      await eventually(
        async () => (await client.call(F.chatList, { appId: APP })).chats.length === 2,
        '同步群列表',
      )
      for (const [chatId, speech] of [
        [TEAM, 'free'],
        [GATED, 'approval'],
      ]) {
        const { chat } = await client.call(F.chatGet, { appId: APP, chatId })
        await client.call(F.chatAccess, {
          appId: APP,
          chatId,
          speech,
          expectedRevision: chat.revision,
          wakeBound: true,
          wakers: [ALICE],
          retentionDays: 90,
          reviewTtlHours: 2,
        })
      }
      await client.call(E.ownerSet, {
        expectedRevision: 0,
        operationId: 'agy-fake-owner',
        owner: {
          provider: 'github',
          userId: owner,
          loginCache: 'owner',
          profileUrl: 'https://github.com/owner',
          method: 'userId',
        },
      })
      const login = await client.call(E.identityAdd, {
        operationId: 'agy-fake-identity',
        scopes: ['repo', 'read:org', 'gist'],
      })
      const ready = await eventually(async () => {
        const now = await client.call(E.identityLoginGet, { loginId: login.loginId })
        return now.state !== 'waiting' && now
      }, '模拟 GitHub 身份核验')
      assert.equal(ready.state, 'succeeded', JSON.stringify(ready))
      const {
        repositories: [selected],
      } = await client.call(E.identityRepositories, { repoId: repo.id })
      const source = {
        sourceId: SOURCE,
        provider: 'github',
        enabled: true,
        credentialRef: selected.grants[0].credentialRef,
        botUserId: bot,
        triggers: {
          mention: true,
          assignment: false,
          reviewRequest: false,
          label: false,
          labelIds: [],
        },
        minRole: 'triage',
        interval: 120,
        routes: [],
        writePolicy: { comment: true, draftPr: false, status: false, managedPush: false },
        unattended: { autoNotify: true },
        repos: [
          {
            repoId: repo.id,
            owner: 'example',
            name: 'demo',
            url: web,
            localRoot: work,
            allowedBase: ['main'],
            headNamespace: 'litch/',
            pollIdentity: bot,
            immediateFeedbackLanguage: 'en',
          },
        ],
      }
      await client.call(E.sourceUpsert, {
        source,
        expectedRevision: 0,
        operationId: 'agy-add-source',
      })
      await client.call(E.managerAssignmentSet, {
        managerId: manager.id,
        identityId: bot,
        repoIds: [repo.id],
        expectedRevision: 0,
        operationId: 'agy-repo-assignment',
      })
      await eventually(
        async () =>
          (await client.call(E.sourceGet, { sourceId: SOURCE })).runtime.lastSuccessAt != null,
        'GitHub 初次同步',
      )
      return source
    } finally {
      client.close()
    }
  }
  return {
    options,
    clock,
    github,
    feishu,
    app,
    admin,
    bind,
    async close() {
      await feishu.close()
      for (const fn of cleanup.reverse()) await fn()
    },
  }
}

export async function checkExternal({ fixture, device, manager, remote, wait, report }) {
  const { github, feishu, clock, app } = fixture
  const admin = await fixture.admin(device)
  const threadId = manager.threadId
  const env = { LITCH_DEVICE_SOCKET: fixture.options.external.deviceSocket }
  try {
    const sentBefore = feishu.sent.length
    assert.deepEqual(await deviceGithubEnvironment('agy', threadId, env), {
      state: 'error',
      protected: true,
      code: 'github_agent_unsupported_acp',
    })
    assert.match(
      (await deviceFeishuEnvironment('agy', threadId, env)).message,
      /use litch_agy_external/,
    )
    const turn = async (marker, steps) => {
      remote.script(marker, steps)
      const result = await eventually(async () => {
        if (device.sessionTree.isActive(threadId)) return false
        try {
          return await admin.call('turn/start', {
            threadId,
            input: [{ type: 'text', text: marker }],
          })
        } catch (error) {
          if (error?.code === -32009) return false
          throw error
        }
      }, `经理空闲：${marker}`)
      await admin.waitFor(
        (row) => row.method === 'turn/completed' && row.params.turn.id === result.turn.id,
      )
      if (remote.errors.length) throw remote.errors.at(-1)
    }

    const ask = feishu.postMessage({
      chatId: TEAM,
      sender: ALICE,
      text: '@_user_1 AGY_FEISHU_REQUEST',
      mentions: [{ openId: app.botOpenId, name: 'Fixture bot' }],
    })
    remote.script('AGY_FEISHU_REQUEST', [
      call('feishu_send', {
        chat: TEAM,
        text: 'AGY_FEISHU_REPLY',
        replyTo: ask.message_id,
        operationId: 'agy-feishu-reply',
      }),
    ])
    await feishu.push(APP, 'im.message.receive_v1', feishu.receiveEvent(ask))
    clock.now += 30
    await wait(
      () => device.feishu.outbox.get('agy-feishu-reply')?.state === 'sent',
      '飞书收到 @ 并回复',
    )
    await turn('AGY_FEISHU_REVIEWS', [
      call('feishu_send_get', { operationId: 'agy-feishu-reply' }),
      call('feishu_send', {
        chat: GATED,
        text: 'Must be rejected',
        operationId: 'agy-feishu-reject',
      }),
      call('feishu_send', {
        chat: GATED,
        text: 'Must be canceled',
        operationId: 'agy-feishu-cancel',
      }),
      call('feishu_send_cancel', { operationId: 'agy-feishu-cancel' }),
    ])
    const rejected = device.feishu.outbox.get('agy-feishu-reject')
    const { review } = await admin.call(R.get, { reviewId: rejected.reviewId })
    await admin.call(R.decide, {
      reviewId: review.reviewId,
      decision: 'reject',
      reason: 'Fixture refusal',
      expectedRevision: review.revision,
    })
    assert.equal(device.feishu.outbox.get('agy-feishu-reject').state, 'rejected')
    assert.equal(device.feishu.outbox.get('agy-feishu-cancel').state, 'canceled')
    assert.equal(feishu.sent.length, sentBefore + 1)

    clock.now += 10
    github.request(8)
    github.request(10)
    github.request(9, 'outsider')
    clock.now += 140
    let inbox
    await eventually(
      async () => (await admin.call(E.inboxList, {})).entries.length >= 3,
      'GitHub 收件入箱',
    )
    clock.now += 31
    const deliveries = await eventually(async () => {
      const { entries } = (inbox = await admin.call(E.inboxList, {}))
      const one = entries.find(
        (event) => event.subject.number === '8' && event.delivery?.state === 'confirmed',
      )
      const two = entries.find(
        (event) => event.subject.number === '10' && event.delivery?.state === 'confirmed',
      )
      return (
        one &&
        two &&
        entries.some((event) => event.subject.number === '9' && event.status === 'blocked') && [
          one,
          two,
        ]
      )
    }, 'GitHub 两个可信请求已投递，未授权来信被拦下').catch(async (error) => {
      report('github-poll-failure.jsonl', {
        inbox,
        readiness: (await admin.call(E.sourceGet, { sourceId: SOURCE })).readiness,
        runtime: (await admin.call(E.sourceGet, { sourceId: SOURCE })).runtime,
        managerReady: device.managers.externalReady(manager),
      })
      throw error
    })
    const [one, two] = await Promise.all(
      deliveries.map(({ intakeId }) => admin.call(E.inboxGet, { intakeId })),
    )
    const disposition = ({ intake }, idempotencyKey) => ({
      intakeId: intake.intakeId,
      expectedRevision: intake.revision,
      idempotencyKey,
    })
    await turn('AGY_GITHUB_DISPOSITION', [
      call('external_read', { eventKey: one.events[0].eventKey }),
      call('external_accept', {
        ...disposition(one, 'agy-accept'),
        newIssue: { title: 'Agy GitHub fixture', body: 'Verified external request' },
        reply: 'AGY_GITHUB_REPLY',
      }),
      call('external_ignore', { ...disposition(two, 'agy-ignore'), reason: 'Fixture dismissal' }),
    ])
    const first = await admin.call(E.inboxGet, { intakeId: one.intake.intakeId })
    const second = await admin.call(E.inboxGet, { intakeId: two.intake.intakeId })
    assert.equal(first.intake.status, 'processed')
    assert.ok(first.intake.issueId)
    assert.equal(second.intake.status, 'processed')
    assert.equal(second.intake.reason, 'ignored')
    assert.equal(second.intake.issueId ?? null, null)
    await wait(
      () => [...github.sent.values()].some(({ body }) => body.includes('AGY_GITHUB_REPLY')),
      'GitHub 回复回执',
    )
    const [mandate] = device.external.store.mandates(manager.id, first.intake.issueId)
    assert.ok(mandate)
    const write = {
      sourceId: SOURCE,
      issueId: first.intake.issueId,
      mandateId: mandate.mandateId,
      idempotencyKey: 'agy-result',
      target: { repoId: repo.id, number: '8' },
      intent: { action: 'comment', purpose: 'result', body: 'AGY_GITHUB_RESULT' },
    }
    await turn('AGY_WRITE_GITHUB_RESULT', [call('external_write', write)])
    const toolResponse = (marker, tool) =>
      remote.requests
        .filter((row) => row.prompt.includes(marker))
        .flatMap((row) => JSON.parse(row.contents).at(-1)?.parts ?? [])
        .find((part) => part.functionResponse?.name.endsWith(`_${tool}`))?.functionResponse.response
    const { operationId } = JSON.parse(
      toolResponse('AGY_WRITE_GITHUB_RESULT', 'external_write').output,
    )
    const receipt = await eventually(async () => {
      const row = await admin.call(E.outboxGet, { operationId })
      return row.state === 'confirmed' && row
    }, 'GitHub 结果回写已确认')
    assert.ok([...github.sent.values()].some(({ body }) => body.includes('AGY_GITHUB_RESULT')))
    const { source, readiness } = await admin.call(E.sourceGet, { sourceId: SOURCE })
    assert.ok(
      readiness.dispatch.diagnostics.some((row) => row.code === 'agy_acp_external_tools_only'),
    )
    const { identities } = await admin.call(E.identityList, {})
    const identity = identities.find(({ botUserId }) => botUserId === bot)
    const credential = identity.credentials.find(
      ({ credentialRef }) => credentialRef === source.credentialRef,
    )
    await admin.call(E.identityRevoke, {
      identityId: identity.identityId,
      credentialRef: credential.credentialRef,
      expectedGeneration: credential.generation,
      operationId: 'agy-revoke-github-credential',
    })
    assert.equal(device.external.store.config.credential(credential.credentialRef).state, 'revoked')
    await turn('AGY_GITHUB_ACCESS_REVOKED', [
      call('external_write', {
        ...write,
        idempotencyKey: 'agy-write-after-revocation',
        intent: { ...write.intent, body: 'AGY_GITHUB_FORBIDDEN_WRITE' },
      }),
    ])
    assert.ok(toolResponse('AGY_GITHUB_ACCESS_REVOKED', 'external_write')?.error)
    assert.ok(
      ![...github.sent.values()].some(({ body }) => body.includes('AGY_GITHUB_FORBIDDEN_WRITE')),
    )
    if (process.env.LITCH_AGY_EXTERNAL_TOOLS === '1') {
      await turn('AGY_CONTROLLED_CREDENTIAL_REVOKED', [
        call('agy_external_github', { argv: ['issue', 'list', '--repo', 'example/demo'] }),
      ])
      assert.match(
        toolResponse('AGY_CONTROLLED_CREDENTIAL_REVOKED', 'agy_external_github')?.error ?? '',
        /github_agent_credential_unavailable/,
      )
    }
    report('external.jsonl', {
      feishu: ['sent', 'rejected', 'canceled'],
      github: [first.intake.status, second.intake.status, 'blocked'],
      receipt: receipt.operationId,
      threadId,
    })
    console.log('通过：真实 agy 收发模拟飞书与 GitHub，回执、拒绝、撤销及拒发 ACP shell 租约')
  } finally {
    admin.close()
  }
}
