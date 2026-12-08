import assert from 'node:assert/strict'
import test from 'node:test'
import { chainGlobalErrorHandler, createDiagnostics } from '../src/diagnostics/record.ts'

const metadata = () => ({
  platform: 'ios',
  version: '0.57.0',
  build: '1.0.23',
  model: 'iPad14,1',
  os: '26.5.2',
})

test('全局处理器先同步记录 fatal，再把经过过滤的异常交给 RN', () => {
  const events = []
  let active = (value, fatal) => events.push(['rn', value, fatal])
  const original = new Error('caller error')
  chainGlobalErrorHandler(
    {
      getGlobalHandler: () => active,
      setGlobalHandler: (handler) => {
        active = handler
      },
    },
    (value) => {
      events.push(['record', value])
      return null
    },
  )
  active(original, true)
  active(original, false)
  assert.deepEqual(events[0], ['record', original])
  assert.equal(events[1][1].message, 'Error details omitted')
  assert.equal(events[1][1].stack, '')
  assert.equal(events[1][2], true)
  assert.deepEqual(events[2], ['rn', original, false])
})

test('只记录受控页面、编号、错误句式和 Hermes 偏移', () => {
  let json = ''
  let nativeReason
  const d = createDiagnostics(
    {
      metadata,
      read: () => json,
      write(next, summary) {
        json = next
        nativeReason = summary
      },
    },
    () => 12,
  )
  d.mark('navigation', 'ManagerConsole')
  d.mark('manager-tab', 'request')
  d.mark('manager-open', 'R-15')
  d.mark('manager-open', 'https://host/path?token=SensitiveValue')
  d.mark('request-failed', 'request-action', 'private-user-id')
  const error = {
    name: 'TypeError',
    message: "Cannot read property 'body' of undefined: text PrivateBody",
    stack:
      'TypeError: PrivateBody\n    at SensitiveToken (address at https://host/path/main.jsbundle:1:123?token=SensitiveValue)',
  }
  const saved = d.capture(
    error,
    'fatal',
    '\n    at Issue (SensitiveValue)\n    in SensitiveComponent',
  )
  assert.equal(saved.message, "Cannot read property 'body' of undefined")
  assert.equal(saved.page, 'ManagerConsole')
  assert.deepEqual(
    saved.breadcrumbs.map(({ value }) => value),
    ['ManagerConsole', 'request', 'R-15', 'request-action'],
  )
  assert.match(saved.stack, /main\.jsbundle:1:123/)
  assert.match(saved.componentStack, /at Issue/)
  assert.doesNotMatch(json + nativeReason, /Sensitive|PrivateBody|https:|private-user-id/)
})

test('闪退标记跨进程保留；确认一次后仍可在历史查看', () => {
  let json = ''
  const storage = {
    metadata,
    read: () => json,
    write: (value) => {
      json = value
    },
  }
  const first = createDiagnostics(storage)
  const fatal = first.capture(new Error('正文、外部回包与令牌不落盘'), 'fatal')
  const second = createDiagnostics(storage)
  assert.equal(second.pending().id, fatal.id)
  second.capture(
    new Error('Text strings must be rendered within a <Text> component. PrivateBody'),
    'render',
  )
  assert.equal(second.pending().id, fatal.id)
  second.acknowledge(fatal.id)
  assert.equal(createDiagnostics(storage).pending(), null)
  assert.equal(second.records().length, 2)
  assert.doesNotMatch(json, /正文|PrivateBody/)
})

test('只保留最近八条异常和三十条操作；存储损坏不会打断致命处理', () => {
  let json = 'bad data'
  let fail = false
  const d = createDiagnostics({
    metadata,
    read: () => json,
    write(value) {
      if (fail) throw new Error('disk full')
      json = value
    },
  })
  for (let n = 1; n <= 40; n++) d.mark('manager-open', `D-${n}`)
  for (let n = 1; n <= 10; n++) d.capture(new Error('temporary'), 'render')
  assert.equal(d.records().length, 8)
  assert.equal(d.records()[0].breadcrumbs.length, 30)
  assert.equal(d.records()[0].breadcrumbs[0].value, 'D-11')
  assert.equal(d.pending(), null)
  fail = true
  assert.equal(d.capture(new Error('unexpected failure'), 'fatal'), null)
})
