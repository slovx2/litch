// 手机新建经理与经理设置：新建参数取默认任务分配、设置页的补丁与能不能保存，接模拟核心走一遍新建和保存。
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  checkIdleCompact,
  idleCompactDraft,
} from '../../../packages/ui/src/manager/idle-compact-draft.ts'
import { managerSettingsSave, newManagerDraft } from '../src/screens/managers/settings-form.ts'
import { mockChannel } from './helpers.mjs'

const saved = {
  name: '移动端',
  rules: '',
  dispatch: {
    harness: null,
    model: null,
    effort: null,
    worktree: false,
    merge: 'manager',
    maxRunningLines: 4,
  },
  contact: { desktopNotification: true, unanswered: 'wait' },
  idleCompact: { enabled: true, idleMinutes: 50, contextPercent: 70 },
}
const draftOf = (patch = {}) => ({
  name: saved.name,
  rules: saved.rules,
  dispatch: saved.dispatch,
  contact: saved.contact,
  max: '4',
  ...patch,
})
const compactOf = (patch = {}) =>
  checkIdleCompact({ ...idleCompactDraft(saved.idleCompact), ...patch }, saved.idleCompact)

test('新建参数：名称和目录去掉首尾空白，任务分配与通知取默认，Antigravity 带账号', () => {
  const draft = newManagerDraft({
    name: '  手机经理 ',
    cwd: ' ~/work/litch ',
    harness: 'agy',
    model: null,
    effort: null,
    permission: ':workspace',
    rules: '',
    firstTask: '',
    account: 'work',
  })
  assert.equal(draft.name, '手机经理')
  assert.equal(draft.cwd, '~/work/litch')
  assert.equal(draft.template, 'blank')
  assert.equal(draft.litchAgyAccountId, 'work')
  assert.equal(draft.dispatch.maxRunningLines, 4)
  assert.equal(draft.contact.desktopNotification, true)
  const plain = newManagerDraft({ ...draft, account: undefined, firstTask: '', name: '' })
  assert.equal('litchAgyAccountId' in plain, false)
})

test('设置页：没改不能保存；只改空闲压缩只发 idleCompact；并行上限和压缩越界拦保存', () => {
  const none = managerSettingsSave(saved, draftOf(), compactOf())
  assert.equal(none.changed, false)
  assert.equal(none.ready, false)

  const idle = managerSettingsSave(saved, draftOf(), compactOf({ minutes: '53' }))
  assert.equal(idle.ready, true)
  assert.deepEqual(idle.patch, {
    idleCompact: { enabled: true, idleMinutes: 53, contextPercent: 70 },
  })

  const outOfRange = managerSettingsSave(saved, draftOf(), compactOf({ minutes: '56' }))
  assert.equal(outOfRange.ready, false)

  const zero = managerSettingsSave(saved, draftOf({ max: '0' }), compactOf())
  assert.equal(zero.maxOk, false)
  assert.equal(zero.ready, false)
  assert.equal(managerSettingsSave(saved, draftOf({ max: '' }), null).maxOk, false)

  const dispatch = managerSettingsSave(
    saved,
    draftOf({ max: '6', dispatch: { ...saved.dispatch, worktree: true, harness: 'pi' } }),
    compactOf(),
  )
  assert.equal(dispatch.ready, true)
  assert.equal(dispatch.patch.dispatch.maxRunningLines, 6)
  assert.equal(dispatch.patch.dispatch.worktree, true)
  assert.equal(dispatch.patch.dispatch.harness, 'pi')
  assert.equal(dispatch.patch.name, saved.name)
  assert.equal('idleCompact' in dispatch.patch, false)
})

test('接模拟核心：手机参数建出经理，设置页补丁保存后读回', async () => {
  const { channel, close } = mockChannel()
  try {
    const { manager } = await channel.command('managers.create', {
      deviceId: 'local',
      manager: newManagerDraft({
        name: '手机新建',
        cwd: '~/work/litch',
        harness: 'claude-code',
        model: null,
        effort: null,
        permission: null,
        rules: '只做手机端',
        firstTask: '',
        account: undefined,
      }),
    })
    assert.equal(manager.name, '手机新建')
    assert.equal(manager.dispatch.maxRunningLines, 4)
    const { patch, ready } = managerSettingsSave(
      manager,
      draftOf({
        name: '手机新建',
        rules: manager.rules,
        dispatch: { ...manager.dispatch, merge: 'user' },
        contact: { ...manager.contact, desktopNotification: false },
        max: '2',
      }),
      null,
    )
    assert.equal(ready, true)
    const updated = await channel.command('managers.update', {
      deviceId: 'local',
      managerId: manager.id,
      patch,
    })
    assert.equal(updated.manager.dispatch.merge, 'user')
    assert.equal(updated.manager.dispatch.maxRunningLines, 2)
    assert.equal(updated.manager.contact.desktopNotification, false)
  } finally {
    close()
  }
})
