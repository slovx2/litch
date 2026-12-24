import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync, transformSync } from '../../../node_modules/esbuild/lib/main.js'

const moduleCore = { exports: {} }
const bundled = buildSync({
  stdin: {
    contents: `export {keys, explicitFileRef, pathTwin, sessionFileScope} from './packages/core/src/index.mts'`,
    resolveDir: new URL('../../..', import.meta.url).pathname,
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
})
runInNewContext(bundled.outputFiles[0].text, { module: moduleCore, exports: moduleCore.exports })
const core = moduleCore.exports

function load(path, sources) {
  const module = { exports: {} }
  runInNewContext(
    transformSync(readFileSync(new URL(path, import.meta.url), 'utf8'), {
      loader: 'tsx',
      format: 'cjs',
      jsx: 'automatic',
    }).code,
    {
      module,
      require: (name) => {
        assert.ok(name in sources, name)
        return sources[name]
      },
    },
  )
  return module.exports
}

for (const known of [false, true])
  test(`看板文件固定经理设备和会话，${known ? '使用工作树摘要' : '摘要未到用经理 cwd'}，根外路径仍可打开`, async () => {
    const manager = { deviceId: 'remote', id: 'm', threadId: 'manager-thread', cwd: '/srv/project' }
    const summary = known
      ? {
          id: manager.threadId,
          cwd: '/srv/worktree',
          workspaceId: 'project',
          worktree: { state: 'ready', path: '/srv/worktree' },
        }
      : undefined
    const reads = [],
      commands = [],
      opened = [],
      navigated = [],
      errors = []
    const values = new Map([
      [core.keys.device('remote'), { os: 'linux', connection: 'online' }],
      [core.keys.summary('remote', manager.threadId), summary],
      [core.keys.workspaces('remote'), [{ id: 'project', roots: ['/srv/project'] }]],
    ])
    const useKey = (key) => {
      reads.push(key)
      return values.get(key)
    }
    const channel = {
      command: async (name, args) => {
        commands.push([name, args])
        return {
          status: 'ready',
          candidates: [{ root: '/tmp', path: args.ref.path, kind: 'file' }],
        }
      },
    }
    const react = {
      createContext: () => ({ Provider: {} }),
      useContext: (context) => context.Provider?.value ?? null,
      useMemo: (fn) => fn(),
      useState: (value) => [
        value,
        (next) => {
          if (typeof next === 'string' && next) errors.push(next)
        },
      ],
    }
    const jsx = {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
    }
    const files = load('../src/transcript/FileLinks.tsx', {
      '@litch/core': core,
      react,
      'react/jsx-runtime': jsx,
      '../app/services.tsx': { useKey, useServices: () => ({ channel }) },
      '../embed/context.ts': { useEmbed: () => null },
      '../app/appearance.ts': { useT: () => (key) => key },
      '../files/FileLinkDialog.tsx': {},
      './ExternalLink.tsx': { ExternalLink: 'external' },
      '../files/state.ts': { openInFiles: (value) => opened.push(value) },
    })
    const { BoardRelationsProvider } = load('../src/manager/Relations.tsx', {
      '@litch/core': core,
      react,
      'react/jsx-runtime': jsx,
      '../../../core/src/projection/manager-relations.mts': {},
      '../app/appearance.ts': {},
      '../app/services.tsx': { useKey },
      '../transcript/FileLinks.tsx': files,
      './data.ts': {},
      './RelationLink.tsx': {},
    })
    const provider = BoardRelationsProvider({ manager, board: {} }).props.children
    assert.equal(provider.type, files.FileLinksProvider)
    files.FileLinksProvider.value = provider.props.value
    const { RelationLink } = load('../src/manager/RelationLink.tsx', {
      '@litch/core': core,
      react,
      'react/jsx-runtime': jsx,
      '../app/services.tsx': { useKey, useServices: () => ({ channel, replica: { store: {} } }) },
      '../app/appearance.ts': { useT: () => (key) => key },
      '../app/actions.ts': {},
      '../app/errors.ts': { reasonOf: String },
      '../files/FileLinkDialog.tsx': {},
      '../transcript/ExternalLink.tsx': {},
      '../transcript/FileLinks.tsx': files,
      './BoardMarkdown.tsx': {},
      './BoardReferences.tsx': { BoardReferencesContext: {} },
    })
    const tree = RelationLink({ manager, target: { kind: 'file', target: '/tmp/result.md#L12' } })
    tree.props.children[0].props.onClick()
    await new Promise(setImmediate)
    assert.deepEqual(errors, [])
    assert.equal(commands.length, 1)
    assert.equal(commands[0][0], 'files.resolve')
    assert.equal(commands[0][1].deviceId, 'remote')
    assert.equal(commands[0][1].root, known ? '/srv/worktree' : manager.cwd)
    assert.equal(commands[0][1].ref.path, '/tmp/result.md')
    assert.equal(opened.length, 1)
    assert.equal(opened[0].deviceId, 'remote')
    assert.equal(opened[0].sessionId, manager.threadId)
    assert.equal(opened[0].line, 12)
    assert.equal(opened[0].root, '/tmp')

    // 看板正文中明确指定的相对路径，和关联使用同一台设备、同一个会话。
    const { BoardMarkdown } = load('../src/manager/BoardMarkdown.tsx', {
      'react/jsx-runtime': jsx,
      '../transcript/ExternalLink.tsx': { ExternalLink: 'external' },
      '../transcript/FileLinks.tsx': files,
      '../transcript/highlight.tsx': {},
      '../transcript/Markdown.tsx': {},
      '../transcript/Mermaid.tsx': {},
      '../transcript/markdown-policy.ts': { MarkdownPolicyContext: {} },
      './BoardReferences.tsx': { BoardReferences: 'references' },
    })
    const policy = BoardMarkdown({ text: '' }).props.children.props.value
    const renderLink = (href) => {
      const link = policy.link(href, 'D-15').props.children
      return link.type(link.props)
    }
    const body = renderLink('docs/记录%20甲.md#L3')
    const anchor = body.type(body.props).props.children[0]
    assert.equal(anchor.type, 'a')
    assert.equal(commands.length, 1, '渲染时不读取文件')
    anchor.props.onClick({ preventDefault() {} })
    await new Promise(setImmediate)
    assert.equal(commands[1][0], 'files.resolve')
    assert.equal(commands[1][1].deviceId, 'remote')
    assert.equal(commands[1][1].ref.path, `${known ? summary.cwd : manager.cwd}/docs/记录 甲.md`)
    assert.equal(opened[1].sessionId, manager.threadId)
    assert.equal(opened[1].line, 3)
    assert.equal(renderLink('file:///example.md').type, 'external')
    assert.equal(policy.image('img.png', '图').type, 'external')
    assert.equal(policy.text('docs/path.md').type, 'references')

    const { useBoardFile } = load(
      '../../../apps/mobile/src/screens/managers/use-board-reference.ts',
      {
        '@litch/core': core,
        '@react-navigation/native': {
          useNavigation: () => ({ navigate: (...args) => navigated.push(args) }),
        },
        '../../shell/services': { useReplica: () => ({ store: { get: useKey } }) },
        '../../ui/i18n': { useT: () => (key) => key },
      },
    )
    useBoardFile(manager)('/tmp/result.md#L12')
    assert.equal(navigated[0][0], 'Files')
    assert.equal(navigated[0][1].deviceId, 'remote')
    assert.equal(navigated[0][1].sessionId, manager.threadId)
    assert.equal(navigated[0][1].root, known ? '/srv/worktree' : manager.cwd)
    assert.equal(navigated[0][1].path, '/tmp/result.md')
    assert.equal(navigated[0][1].line, 12)
    assert.ok(
      reads.every((key) => !key.includes('local')),
      '不读取本机副本或本机工作区',
    )
  })
