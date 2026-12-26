// 复制到仓外临时目录。只从 tarball 引入产品代码，原始通知经正式 Core / Channel / Replica。
import { type ChatHost, ChatSurface, type ChatSurfaceProps } from '@litch/chat-ui'
import '@litch/chat-ui/style.css'
import {
  type CoreHost,
  connectChannel,
  createCore,
  createPortPair,
  serveChannel,
} from '@litch/core'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { fakeOpener } from './fake-server.mts'
import { agentText, thread, turn, userText } from './fixtures.mts'

const live = thread({
  id: 'a',
  status: { type: 'active', activeFlags: [] },
  turns: [
    turn('previous', [
      userText('u', 'FindMe'),
      agentText(
        'r',
        '[Help](https://example.org/) [Report](/work/app/report.txt)\n\n|A|B|\n|---|---|\n|1|2|\n\n```mermaid\nflowchart LR\nA-->B\n```',
      ),
    ]),
    turn('t', [userText('u2', 'Test')], {
      status: 'inProgress',
      completedAt: null,
      durationMs: null,
    }),
  ],
})
const peer = fakeOpener({
  'runtime/info': () => ({
    engine: 'claude-code',
    protocolVersion: '0.163.0',
    cliBuild: '2.1.282',
    capabilities: [],
    extensions: ['fileBrowser', 'fileRealpath', 'filePreview'],
    releaseReady: true,
  }),
  'project/list': () => ({ data: [], nextCursor: null }),
  'fs/getMetadata': () => ({
    isFile: true,
    isDirectory: false,
    isSymlink: false,
    createdAtMs: 0,
    modifiedAtMs: 0,
  }),
  'fs/readFile': () => ({ dataBase64: btoa('PreviewBody') }),
  'thread/list': () => ({
    data: [{ ...live, turns: [] }],
    nextCursor: null,
    backwardsCursor: null,
  }),
  'thread/resume': () => ({
    thread: live,
    model: 'opus',
    reasoningEffort: 'high',
    sandbox: { type: 'dangerFullAccess' },
  }),
  'model/list': () => ({
    data: [
      {
        id: 'opus',
        model: 'opus',
        displayName: 'Opus',
        description: '',
        hidden: false,
        isDefault: true,
        supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '' }],
        defaultReasoningEffort: 'high',
        serviceTiers: [{ id: 'priority', name: 'Fast', description: '' }],
        defaultServiceTier: 'priority',
      },
    ],
    nextCursor: null,
  }),
  'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
})
const clock = {
  now: Date.now,
  setTimer(fn: () => void, ms: number) {
    const timer = setTimeout(fn, ms)
    return () => clearTimeout(timer)
  },
}
const core = createCore({
  clock,
  version: '1.0.0',
  log: () => {},
  devices: [
    {
      id: 'local',
      kind: 'local',
      name: 'Test',
      wire: 'green',
      target: null,
      host: 'test',
      open: peer.open,
    },
  ],
})
core.start()
const [client, server] = createPortPair()
const subscriptions = new Set<string>()
const observed: CoreHost = {
  command: (name, args, signal) => core.command(name, args, signal),
  subscribe(topic, sink) {
    subscriptions.add(topic.kind)
    const stop = core.subscribe(topic, sink)
    return () => {
      subscriptions.delete(topic.kind)
      stop()
    }
  },
}
serveChannel(server, observed, { clock })
const channel = connectChannel(client)
const events: unknown[] = []
const host: ChatHost = {
  onOpenAccountSettings: (id) => events.push(id),
  onOpenExternalUrl: (url) => events.push(url),
  onOpenTerminal: () => events.push('terminal'),
  onNewSession: () => events.push('new'),
  onSelectDirectory: async () => '/work/app/reports',
}
const mount = document.getElementById('mount')
if (!mount) throw new Error('缺少挂载点')
const root = createRoot(mount)
const render = (profile: ChatSurfaceProps['profile'] = 'consumer', showSpeedControl?: boolean) =>
  root.render(
    <StrictMode>
      <ChatSurface
        channel={channel}
        deviceId="local"
        sessionId="a"
        host={host}
        profile={profile}
        {...(showSpeedControl === undefined ? {} : { showSpeedControl })}
        sendMode="queue"
        theme="dark"
        locale="de"
        style={{ '--ink': 'var(--host-ink)' }}
        translate={(key, _args, _fallback, locale) =>
          key === 'turn.accountSettings' && locale === 'de' ? 'Konto' : undefined
        }
      />
    </StrictMode>,
  )
render()
const base = { threadId: 'a', turnId: 't' }
Object.assign(window, {
  probe: {
    events,
    topics: () => [...subscriptions],
    render,
    unmount: () => root.unmount(),
    error: (willRetry: boolean) =>
      peer.last().notify('error', {
        ...base,
        willRetry,
        error: {
          message: willRetry ? 'Reconnecting…' : 'Invalid API key',
          additionalDetails: willRetry ? null : 'Provider detail',
          codexErrorInfo: null,
        },
      }),
    recovery: () =>
      peer.last().notify('litch/turn/recovery/changed', {
        ...base,
        recovery: { reason: 'wake', observedAt: 1000, lastProgressAt: 0 },
      }),
    fail: () =>
      peer.last().notify('turn/completed', {
        threadId: 'a',
        turn: turn('t', [], { status: 'failed', error: null }),
      }),
    approval: () => {
      void peer
        .last()
        .ask('item/commandExecution/requestApproval', {
          ...base,
          itemId: 'cmd',
          command: 'npm test',
          cwd: live.cwd,
          reason: 'Check',
          availableDecisions: ['accept', 'decline'],
        })
        .then((reply) => events.push(reply))
    },
    question: () => {
      void peer
        .last()
        .ask('item/tool/requestUserInput', {
          ...base,
          itemId: 'question',
          questions: [
            {
              id: 'q',
              header: 'Test',
              question: 'Pick',
              isOther: false,
              isSecret: false,
              options: [
                { label: 'A', description: 'First' },
                { label: 'B', description: 'Second' },
              ],
            },
          ],
          isBlocking: true,
          autoResolutionMs: null,
        })
        .then((reply) => events.push(reply))
    },
  },
})
