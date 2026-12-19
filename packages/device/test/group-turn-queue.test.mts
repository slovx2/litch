// 群聊串行排队（GroupTurnQueue）单测：
// - A 正在执行回合时，B 的消息进入有序队列，绝不插话、绝不与 A 合并为同一批次；
// - 去重键阻止重复投递；
// - 出队前重新核验发起人策略与目标服务状态，切换为 B 的策略执行，同时 A 的后台派生工作仍锁死 A 身份；
// - 出队复核不通过时明确拒收并触发 onRejected，不静默放行也不影响后续合法条目。

import assert from 'node:assert/strict'
import test from 'node:test'
import { GroupTurnQueue } from '../src/group-turn-queue.mjs'
import {
  createTurnPrincipalPolicy,
  type TurnPrincipalPolicy,
  TurnPrincipalRegistry,
} from '../src/turn-principal-policy.mjs'

test('群聊串行排队：A 执行时 B 排队不插话不攒批，出队切换为 B 策略且 A 后台任务保留 A 身份', async () => {
  const policies = new TurnPrincipalRegistry()
  const threadId = 'restricted-group-thread-1'
  const groupKey = 'dingtalk:bot-1:svc-logistics:group:chat-1'
  const workspaceRoot = '/tmp/svc-logistics'

  const policyByUser: Record<string, TurnPrincipalPolicy> = {
    'user-a': createTurnPrincipalPolicy({
      serviceId: 'svc-logistics',
      principalId: 'user-a',
      role: 'owner',
      workspaceRoot,
      allowedDomains: ['booking.example.com'],
      canUseControllerDevice: false,
    }),
    'user-b': createTurnPrincipalPolicy({
      serviceId: 'svc-logistics',
      principalId: 'user-b',
      role: 'member',
      workspaceRoot,
      allowedDomains: ['tracking.example.com'],
      canUseControllerDevice: false,
    }),
  }

  const timeline: string[] = []
  let releaseA: () => void = () => {}
  const startedA = new Promise<void>((resolve) => {
    releaseA = resolve
  })
  let finishA: () => void = () => {}
  const holdA = new Promise<void>((resolve) => {
    finishA = resolve
  })

  const queue = new GroupTurnQueue({
    reverify: (item) => {
      timeline.push(`reverify:${item.senderId}:${item.messageId}`)
      const policy = policyByUser[item.senderId]
      if (!policy) return { ok: false, code: 'UNAUTHORIZED', reason: 'Principal revoked' }
      return { ok: true, policy }
    },
    execute: async (item, policy) => {
      timeline.push(`start:${item.senderId}:${policy.principalId}:${item.messageId}`)
      policies.beginTurn(threadId, policy, `turn-${item.messageId}`, 'svc-logistics')
      if (item.senderId === 'user-a') {
        // A 派生的后台任务锁定 A 的策略快照
        policies.lockDerivedWork('bg-from-a', 'background', {
          threadId,
          turnId: `turn-${item.messageId}`,
        })
        releaseA()
        await holdA
      } else if (item.senderId === 'user-b') {
        // B 执行回合时：当前回合策略是 B，但 A 派生的后台任务仍持 A 策略
        assert.equal(policies.requireTurnPolicy(threadId).principalId, 'user-b')
        assert.deepEqual(policies.requireTurnPolicy(threadId).allowedDomains, [
          'tracking.example.com',
        ])
        assert.equal(policies.requireDerivedPolicy('bg-from-a').principalId, 'user-a')
        assert.deepEqual(policies.requireDerivedPolicy('bg-from-a').allowedDomains, [
          'booking.example.com',
        ])
      }
      policies.endTurn(threadId, `turn-${item.messageId}`)
      timeline.push(`end:${item.senderId}:${item.messageId}`)
    },
  })

  const targetA = {
    platform: 'dingtalk' as const,
    botId: 'bot-1',
    conversationKind: 'group' as const,
    conversationId: 'chat-1',
    messageId: 'msg-a1',
    senderId: 'user-a',
  }
  const targetB = {
    ...targetA,
    messageId: 'msg-b1',
    senderId: 'user-b',
  }

  const rA = queue.enqueue({
    groupKey,
    dedupeKey: 'dingtalk:bot-1:msg-a1',
    messageId: 'msg-a1',
    senderId: 'user-a',
    replyTarget: targetA,
    text: 'A 预约明天送仓',
  })
  assert.equal(rA.accepted, true)

  // 重复投递 A 的同一消息必须被去重拒绝
  const rADup = queue.enqueue({
    groupKey,
    dedupeKey: 'dingtalk:bot-1:msg-a1',
    messageId: 'msg-a1',
    senderId: 'user-a',
    replyTarget: targetA,
    text: 'A 预约明天送仓',
  })
  assert.deepEqual(rADup, { accepted: false, reason: 'duplicate' })

  await startedA
  assert.equal(queue.isBusy(groupKey), true)
  assert.equal(queue.active(groupKey)?.item.senderId, 'user-a')

  // A 执行期间，B 发来消息：必须入队等待，不能插话、不能与 A 合并
  const rB = queue.enqueue({
    groupKey,
    dedupeKey: 'dingtalk:bot-1:msg-b1',
    messageId: 'msg-b1',
    senderId: 'user-b',
    replyTarget: targetB,
    text: '把刚才那单取消',
  })
  assert.equal(rB.accepted, true)
  assert.equal(queue.queued(groupKey).length, 1)
  assert.equal(queue.queued(groupKey)[0]?.senderId, 'user-b')
  // B 在 A 结束前不得触发 reverify 或 start
  assert.deepEqual(timeline, ['reverify:user-a:msg-a1', 'start:user-a:user-a:msg-a1'])

  // 放行 A 结束，随后 B 才出队重新核验并独立执行
  finishA()
  await queue.drainIdle(groupKey)

  assert.deepEqual(timeline, [
    'reverify:user-a:msg-a1',
    'start:user-a:user-a:msg-a1',
    'end:user-a:msg-a1',
    'reverify:user-b:msg-b1',
    'start:user-b:user-b:msg-b1',
    'end:user-b:msg-b1',
  ])
  assert.equal(queue.isBusy(groupKey), false)
  // 全部回合结束后，A 派生的后台任务仍保留 A 策略
  assert.equal(policies.requireDerivedPolicy('bg-from-a').principalId, 'user-a')
})

test('群聊串行排队：排队期间撤权时出队复核拒绝且不影响后续合法消息', async () => {
  const groupKey = 'feishu:app-1:svc-1:group:oc_1'
  let bAllowed = true
  const executed: string[] = []
  const rejected: { messageId: string; code: string }[] = []

  let finishA: () => void = () => {}
  const holdA = new Promise<void>((resolve) => {
    finishA = resolve
  })
  let aRunning: () => void = () => {}
  const waitARunning = new Promise<void>((resolve) => {
    aRunning = resolve
  })

  const queue = new GroupTurnQueue({
    reverify: (item) => {
      if (item.senderId === 'user-b' && !bAllowed) {
        return { ok: false, code: 'PRINCIPAL_REVOKED', reason: 'User B permission revoked.' }
      }
      return {
        ok: true,
        policy: createTurnPrincipalPolicy({
          serviceId: 'svc-1',
          principalId: item.senderId,
          role: 'member',
          workspaceRoot: '/tmp/svc-1',
          canUseControllerDevice: false,
        }),
      }
    },
    execute: async (item) => {
      executed.push(item.messageId)
      if (item.messageId === 'm-a') {
        aRunning()
        await holdA
      }
    },
    onRejected: (item, failure) => {
      rejected.push({ messageId: item.messageId, code: failure.code })
    },
  })

  const baseTarget = {
    platform: 'feishu' as const,
    botId: 'app-1',
    conversationKind: 'group' as const,
    conversationId: 'oc_1',
  }

  queue.enqueue({
    groupKey,
    dedupeKey: 'k-a',
    messageId: 'm-a',
    senderId: 'user-a',
    replyTarget: { ...baseTarget, messageId: 'm-a', senderId: 'user-a' },
    text: 'A 请求',
  })
  await waitARunning

  queue.enqueue({
    groupKey,
    dedupeKey: 'k-b',
    messageId: 'm-b',
    senderId: 'user-b',
    replyTarget: { ...baseTarget, messageId: 'm-b', senderId: 'user-b' },
    text: 'B 请求',
  })
  queue.enqueue({
    groupKey,
    dedupeKey: 'k-c',
    messageId: 'm-c',
    senderId: 'user-c',
    replyTarget: { ...baseTarget, messageId: 'm-c', senderId: 'user-c' },
    text: 'C 请求',
  })

  // 在 B 还在排队时撤销 B 的权限
  bAllowed = false
  finishA()
  await queue.drainIdle(groupKey)

  assert.deepEqual(executed, ['m-a', 'm-c'])
  assert.deepEqual(rejected, [{ messageId: 'm-b', code: 'PRINCIPAL_REVOKED' }])
})
