import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from '../../../node_modules/esbuild/lib/main.js'
import { nodes } from '../../../packages/ui/test/issue-thread-fixture.mjs'
import {
  commentBottomPadding,
  isNearCommentBottom,
  nextCommentScrollOffset,
} from '../src/screens/managers/comment-scroll.ts'

test('评论底部安全区：键盘打开时不叠加系统底栏空白，收起后恢复', () => {
  assert.equal(commentBottomPadding(10, 34, false), 44)
  assert.equal(commentBottomPadding(10, 34, true), 10)
  assert.equal(commentBottomPadding(0, 24, false), 24)
  assert.equal(commentBottomPadding(0, 24, true), 0)
  assert.equal(commentBottomPadding(-5, -10, false), 0)
})

test('评论滚动跟随：在底部附近弹键盘或多行增高时保持最新回复贴底，上翻历史不抢滚', () => {
  // 内容原本不满一屏（1200 <= 1600），弹键盘视口缩为 900 -> 滚到 300 保持最新回复可见
  assert.equal(
    nextCommentScrollOffset({
      offsetY: 0,
      prevViewportHeight: 1600,
      nextViewportHeight: 900,
      prevContentHeight: 1200,
      nextContentHeight: 1200,
      follow: true,
    }),
    300,
  )
  // 输入框多行长高，视口从 900 再缩到 820 -> 滚到 380
  assert.equal(
    nextCommentScrollOffset({
      offsetY: 300,
      prevViewportHeight: 900,
      nextViewportHeight: 820,
      prevContentHeight: 1200,
      nextContentHeight: 1200,
      follow: true,
    }),
    380,
  )
  // 收到新评论使内容从 1200 长到 1400 -> 滚到 580
  assert.equal(
    nextCommentScrollOffset({
      offsetY: 380,
      prevViewportHeight: 820,
      nextViewportHeight: 820,
      prevContentHeight: 1200,
      nextContentHeight: 1400,
      follow: true,
    }),
    580,
  )
  // 用户手动往上翻看历史（offsetY=100，离底 480 > 48）-> 新内容或视口变矮不抢滚
  assert.equal(
    isNearCommentBottom({ offsetY: 100, viewportHeight: 820, contentHeight: 1400 }),
    false,
  )
  assert.equal(
    nextCommentScrollOffset({
      offsetY: 100,
      prevViewportHeight: 820,
      nextViewportHeight: 760,
      prevContentHeight: 1400,
      nextContentHeight: 1400,
      follow: true,
    }),
    null,
  )
  // 但主动提交评论（forceEnd=true）仍会滚到最新回复
  assert.equal(
    nextCommentScrollOffset({
      offsetY: 100,
      prevViewportHeight: 760,
      nextViewportHeight: 760,
      prevContentHeight: 1400,
      nextContentHeight: 1500,
      follow: false,
      forceEnd: true,
    }),
    740,
  )
  // 键盘收起（视口变高）不强行滚动，由原生还原
  assert.equal(
    nextCommentScrollOffset({
      offsetY: 380,
      prevViewportHeight: 820,
      nextViewportHeight: 1600,
      prevContentHeight: 1400,
      nextContentHeight: 1400,
      follow: true,
    }),
    null,
  )
})

function loadModule(relPath, mocks) {
  const source = transformSync(readFileSync(new URL(relPath, import.meta.url), 'utf8'), {
    loader: 'tsx',
    format: 'cjs',
    jsx: 'automatic',
  }).code
  const element = (type, props) => ({ type, props })
  const module = { exports: {} }
  runInNewContext(source, {
    module,
    require(name) {
      if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element }
      if (name === 'react/jsx-dev-runtime') return { jsxDEV: element }
      return mocks(name)
    },
  })
  return module.exports
}

function makeReactHooks() {
  const state = []
  let cursor = 0
  return {
    reset() {
      cursor = 0
    },
    clear() {
      state.length = 0
      cursor = 0
    },
    react: {
      useState(initial) {
        const index = cursor++
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial
        return [
          state[index],
          (next) => {
            state[index] = typeof next === 'function' ? next(state[index]) : next
          },
        ]
      },
      useRef(initial) {
        const index = cursor++
        if (!(index in state)) state[index] = { current: initial }
        return state[index]
      },
      useEffect() {},
      useCallback(fn) {
        return fn
      },
      useMemo(fn) {
        return fn()
      },
    },
  }
}

test('ManagerIssueScreen 完整讨论页：KeyboardArea 包裹滚动区与底部固定评论栏，不混入 CardActions', () => {
  const hooks = makeReactHooks()
  let keyboardShown = false
  let scrolledEnd = 0
  const issue = {
    id: 'X-1',
    kind: 'ordinary',
    title: '长议题',
    revision: 2,
    status: 'open',
    author: { kind: 'user' },
    followUp: { state: 'on' },
    updatedAt: 1000,
    discussion: { opened: true, comments: [], questions: [] },
    timeline: [],
    relations: [],
  }
  const exports = loadModule('../src/screens/managers/issues/ManagerIssueScreen.tsx', (name) => {
    if (name === 'react') return hooks.react
    if (name === 'react-native')
      return {
        StyleSheet: { create: (v) => v, hairlineWidth: 1 },
        Text: 'Text',
        View: 'View',
      }
    if (name === 'react-native-keyboard-controller')
      return { useKeyboardState: (sel) => sel({ isVisible: keyboardShown }) }
    if (name === 'react-native-safe-area-context')
      return { useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }
    if (name === '@litch/core')
      return {
        keys: { manager: () => 'm', managerBoard: () => 'b', suggestions: 's', device: () => 'd' },
      }
    if (name.endsWith('/services'))
      return {
        useReplica: () => ({ openManagerBoard: () => () => {} }),
        useChannel: () => ({ command: async () => ({}) }),
        useKey: (k) => {
          if (k === 'm') return { deviceId: 'local', id: 'm1', status: 'active' }
          if (k === 'b') return { board: { posts: [], changes: [] }, features: {} }
          if (k === 'd') return { connection: 'online' }
          return []
        },
      }
    if (name.endsWith('/i18n')) return { useT: () => (k) => k }
    if (name.endsWith('/theme'))
      return { useTheme: () => ({ c: {}, font: { size: { title: 16, meta: 12 } } }) }
    if (name.endsWith('/KeyboardForm')) return { KeyboardArea: 'KeyboardArea' }
    if (name.endsWith('/Screen')) return { Screen: 'Screen' }
    if (name.endsWith('/CardActions')) return { BoardActionScrollView: 'BoardActionScrollView' }
    if (name.endsWith('/use-comment-scroll'))
      return {
        useCommentScrollFollow: () => ({
          onLayout: () => {},
          onContentSizeChange: () => {},
          onScroll: () => {},
          onAnchorLayout: () => {},
          scrollToEnd: () => {
            scrolledEnd += 1
          },
        }),
      }
    if (name.endsWith('/comment-scroll')) return { commentBottomPadding }
    if (name.endsWith('/issue-v2/data')) return { issueV2On: () => false }
    if (name.endsWith('/data'))
      return {
        useManagerIssues: () => ({ details: { 'X-1': issue }, discussions: true }),
        useIssueCommands: () => ({ read: async () => ({}), comment: async () => ({}) }),
        useIssueWatch: () => {},
      }
    if (name.endsWith('/IssueThread'))
      return {
        IssueComposer: 'IssueComposer',
        IssueMetaLine: 'IssueMetaLine',
        IssueNextTag: 'IssueNextTag',
        IssueThread: 'IssueThread',
        IssueWaitLine: 'IssueWaitLine',
      }
    if (name.endsWith('/issue-seen')) return { useIssueSeen: () => {} }
    return {}
  })

  const props = {
    route: { params: { deviceId: 'local', managerId: 'm1', id: 'X-1' } },
    navigation: { navigate: () => {} },
  }
  const renderV1 = () => {
    hooks.reset()
    const wrapper = exports.ManagerIssueScreen(props)
    assert.equal(typeof wrapper.type, 'function', '非 v2 X-n 时渲染 ManagerIssueV1')
    return wrapper.type(wrapper.props)
  }
  const closedTree = renderV1()
  const closedNodes = nodes(closedTree)
  const area = closedNodes.find((n) => n.type === 'KeyboardArea')
  assert.ok(area, '必须由 KeyboardArea 包裹')
  const areaChildren = [area.props.children].flat()
  assert.equal(areaChildren[0].type, 'BoardActionScrollView')
  assert.equal(areaChildren[1].props.testID, 'manager-issue-composer-bar')
  assert.equal(areaChildren[1].props.style[1].paddingBottom, 44)
  assert.equal(
    closedNodes.some((n) => n.type === 'CardActions' || n.type === 'CardActionArea'),
    false,
    '不再把 IssueComposer 塞入 CardActions',
  )

  keyboardShown = true
  const openTree = renderV1()
  const openBar = nodes(openTree).find((n) => n.props?.testID === 'manager-issue-composer-bar')
  assert.equal(openBar.props.style[1].paddingBottom, 10, '键盘打开时去掉底部安全区空白')
  const composer = nodes(openTree).find((n) => n.type === 'IssueComposer')
  composer.props.onSent()
  assert.equal(scrolledEnd, 1, '提交评论后触发滚到底部')
})

test('DiscussionDrawer 抽屉：键盘打开时去掉底栏安全区空白并同步 settled', () => {
  const hooks = makeReactHooks()
  let keyboardShown = false
  let followArgs = null
  const exports = loadModule('../src/screens/managers/DiscussionDrawer.tsx', (name) => {
    if (name === 'react') return hooks.react
    if (name === '@react-navigation/native') return { useIsFocused: () => true }
    if (name === 'react-native')
      return {
        Animated: {
          Value: class {
            interpolate() {
              return 0
            }
            setValue() {}
          },
          View: 'AnimatedView',
          timing: () => ({ start: () => {}, stop: () => {} }),
        },
        Easing: { out: () => () => {}, cubic: () => {} },
        Modal: 'Modal',
        PanResponder: { create: () => ({ panHandlers: {} }) },
        Pressable: 'Pressable',
        StyleSheet: { create: (v) => v, hairlineWidth: 1, absoluteFill: {} },
        Text: 'Text',
        useWindowDimensions: () => ({ width: 412, height: 915 }),
        View: 'View',
      }
    if (name === 'react-native-keyboard-controller')
      return { useKeyboardState: (sel) => sel({ isVisible: keyboardShown }) }
    if (name === 'react-native-safe-area-context')
      return { useSafeAreaInsets: () => ({ top: 44, bottom: 24, left: 0, right: 0 }) }
    if (name.endsWith('/ConsentPresentation')) return { ModalConsentHost: 'ModalConsentHost' }
    if (name.endsWith('/i18n')) return { useT: () => (k) => k }
    if (name.endsWith('/Icon')) return { IconButton: 'IconButton' }
    if (name.endsWith('/KeyboardForm')) return { KeyboardFormScrollView: 'KeyboardFormScrollView' }
    if (name.endsWith('/ModalKeyboardArea')) return { ModalKeyboardArea: 'ModalKeyboardArea' }
    if (name.endsWith('/theme'))
      return {
        useTheme: () => ({
          c: {},
          font: { size: { body: 15, meta: 12 } },
          hit: 44,
          radius: { l: 12 },
        }),
      }
    if (name.endsWith('/CardActions'))
      return {
        BoardActionScrollView: 'BoardActionScrollView',
        FixedCardActions: 'FixedCardActions',
      }
    if (name.endsWith('/card-motion')) return { motionReduced: () => true }
    if (name.endsWith('/comment-scroll')) return { commentBottomPadding }
    if (name.endsWith('/use-comment-scroll'))
      return {
        useCommentScrollFollow(args) {
          followArgs = args
          return { onLayout: () => {}, onContentSizeChange: () => {}, onScroll: () => {} }
        },
      }
    return {}
  })
  const props = {
    visible: true,
    id: 'D-17',
    title: '讨论',
    onClose: () => {},
    onBack: () => {},
    stickToEnd: true,
    revealEnd: 2,
    children: 'body',
    footer: 'composer',
  }

  hooks.reset()
  const closedTree = exports.DiscussionDrawer(props)
  const closedSheet = nodes(closedTree).find((n) => n.props?.testID === 'discussion-drawer:D-17')
  const closedBody = nodes(closedTree).find((n) => n.props?.testID === 'discussion-drawer:body')
  assert.equal(closedSheet.props.style[1].paddingBottom, 24)
  assert.ok(String(closedBody.props.settled).endsWith(':false'))
  assert.equal(followArgs.follow, true)
  assert.equal(followArgs.revealTrigger, 2)

  keyboardShown = true
  hooks.reset()
  const openTree = exports.DiscussionDrawer(props)
  const openSheet = nodes(openTree).find((n) => n.props?.testID === 'discussion-drawer:D-17')
  const openBody = nodes(openTree).find((n) => n.props?.testID === 'discussion-drawer:body')
  assert.equal(
    openSheet.props.style[1].paddingBottom,
    0,
    '抽屉在键盘弹出时不再在键盘上方留 insets.bottom',
  )
  assert.ok(String(openBody.props.settled).endsWith(':true'))
})

test('IssueDetailScreen 第二版详情页：KeyboardArea 避让、多行增高与草稿保留、成功后清空', async () => {
  const hooks = makeReactHooks()
  let keyboardShown = false
  let failSend = false
  const sent = []
  let growArg = null
  const detail = {
    issue: { id: 'X-12', title: '跳转修复', state: 'waiting', revision: 4 },
    contents: null,
  }
  const exports = loadModule('../src/screens/managers/issue-v2/IssueDetailScreen.tsx', (name) => {
    if (name === 'react') return hooks.react
    if (name === 'react-native')
      return {
        StyleSheet: { create: (v) => v, hairlineWidth: 1, absoluteFill: {} },
        Pressable: 'Pressable',
        Text: 'Text',
        TextInput: 'TextInput',
        View: 'View',
      }
    if (name === 'react-native-keyboard-controller')
      return { useKeyboardState: (sel) => sel({ isVisible: keyboardShown }) }
    if (name === 'react-native-safe-area-context')
      return { useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }
    if (name === '@litch/core')
      return { keys: { manager: () => 'm', managerBoard: () => 'b', device: () => 'd' } }
    if (name.endsWith('/services'))
      return {
        useKey: (k) => {
          if (k === 'm') return { deviceId: 'local', id: 'm1', status: 'active', threadId: 't1' }
          if (k === 'b') return { board: {} }
          if (k === 'd') return { connection: 'online' }
          return null
        },
      }
    if (name.endsWith('/composer/grow'))
      return {
        useGrow(ref, text) {
          growArg = { ref, text }
          return { numberOfLines: 1 }
        },
      }
    if (name.endsWith('/i18n')) return { useT: () => (k) => k }
    if (name.endsWith('/theme'))
      return {
        useTheme: () => ({
          c: {},
          font: { size: { body: 15, meta: 12, title: 16 } },
          radius: { m: 8 },
          hit: 44,
        }),
      }
    if (name.endsWith('/KeyboardForm')) return { KeyboardArea: 'KeyboardArea' }
    if (name.endsWith('/Screen')) return { Screen: 'Screen' }
    if (name.endsWith('/controls')) return { Button: 'Button', Empty: 'Empty' }
    if (name.endsWith('/CardActions')) return { BoardActionScrollView: 'BoardActionScrollView' }
    if (name.endsWith('/comment-scroll')) return { commentBottomPadding }
    if (name.endsWith('/data'))
      return {
        errorText: (e) => String(e),
        issueV2View: () => ({ details: { 'X-12': detail }, writing: [], list: { groups: {} } }),
        useIssueV2Commands: () => ({
          comment: async (id, revision, body) => {
            if (failSend) throw new Error('网络中断')
            sent.push({ id, revision, body })
          },
        }),
        useIssueV2Watch: () => {},
        useNow: () => 1000,
      }
    if (name.endsWith('/labels')) return { closeBlock: () => null }
    return { IssueBlocks: 'IssueBlocks', IssueFolds: 'IssueFolds', NeedCards: 'NeedCards' }
  })

  const props = {
    route: { params: { deviceId: 'local', managerId: 'm1', id: 'X-12' } },
    navigation: { push: () => {}, navigate: () => {} },
  }
  const render = () => {
    hooks.reset()
    return exports.IssueDetailScreen(props)
  }

  let tree = render()
  const area = nodes(tree).find((n) => n.type === 'KeyboardArea')
  assert.ok(area, 'IssueDetailScreen 必须由 KeyboardArea 包裹')
  const closedBar = nodes(tree).find((n) => n.props?.testID === 'iv2-comment-bar')
  assert.equal(closedBar.props.style[1].paddingBottom, 44)

  keyboardShown = true
  tree = render()
  const openBar = nodes(tree).find((n) => n.props?.testID === 'iv2-comment-bar')
  assert.equal(openBar.props.style[1].paddingBottom, 10)

  const input = () => nodes(tree).find((n) => n.props?.testID === 'iv2-comment')
  const sendBtn = () => nodes(tree).find((n) => n.props?.testID === 'iv2-comment-send')
  input().props.onChangeText('第一行\n第二行\n第三行')
  tree = render()
  assert.equal(growArg.text, '第一行\n第二行\n第三行')

  // 收键盘重挂后草稿保留
  keyboardShown = false
  hooks.clear()
  tree = render()
  assert.equal(input().props.value, '第一行\n第二行\n第三行')

  // 失败保留草稿
  failSend = true
  sendBtn().props.onPress()
  await new Promise((r) => setImmediate(r))
  tree = render()
  assert.equal(input().props.value, '第一行\n第二行\n第三行')

  // 成功清空草稿
  failSend = false
  sendBtn().props.onPress()
  await new Promise((r) => setImmediate(r))
  tree = render()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].body, '第一行\n第二行\n第三行')
  assert.equal(input().props.value, '')
})

test('IssueSheetDrawer 讨论抽屉：进入讨论贴底、看正文暂停贴底、发送后触发滚底', () => {
  const hooks = makeReactHooks()
  const issue = {
    id: 'D-42',
    kind: 'decision',
    title: '测试决策',
    author: { kind: 'manager' },
    followUp: { state: 'on' },
    discussion: { comments: [] },
  }
  const exports = loadModule('../src/screens/managers/issues/IssueConsole.tsx', (name) => {
    if (name === 'react') return hooks.react
    if (name === 'react-native') return { StyleSheet: { create: (v) => v } }
    if (name.endsWith('/i18n')) return { useT: () => (k) => k }
    if (name.endsWith('/theme')) return { useTheme: () => ({ c: {}, font: { size: {} } }) }
    if (name.endsWith('/services')) return { useChannel: () => ({ command: async () => ({}) }) }
    if (name === '../IssueRelations') return { IssueContext: { Provider: 'context' } }
    if (name === '../Issue') return { Issue: 'quick' }
    if (name === './IssueThread')
      return {
        IssueThread: 'thread',
        IssueComposer: 'composer',
        IssueMetaLine: 'meta',
        IssueWaitLine: 'wait',
      }
    if (name === '../DiscussionDrawer') return { DiscussionDrawer: 'drawer' }
    if (name === './issue-seen') return { useIssueSeen() {} }
    return {}
  })
  const props = {
    issueId: 'D-42',
    board: { posts: [issue] },
    issues: { details: { 'D-42': issue } },
    commands: {},
    manager: { deviceId: 'local', id: 'm1' },
    features: { paging: false },
    suggestions: [],
    disabled: false,
    reason: '',
    onClose: () => {},
    onFull: () => {},
    onOpenItem: () => {},
  }
  const render = () => {
    hooks.reset()
    return exports.IssueSheetDrawer(props)
  }

  let tree = render()
  assert.equal(tree.props.stickToEnd, false, '卡片模式不自动贴底')
  nodes(tree)
    .find((n) => n.type === 'quick')
    .props.onTalk(true)
  tree = render()
  assert.equal(tree.props.stickToEnd, true, '切入讨论模式后自动贴底看最新回复')
  assert.equal(tree.props.revealEnd, 0)

  // 点“查看正文”时暂停自动贴底，免得从顶部正文抢回底部
  tree.props.bodyAction.onPress()
  tree = render()
  assert.equal(tree.props.stickToEnd, false)

  // 收起正文后恢复贴底
  tree.props.bodyAction.onPress()
  tree = render()
  assert.equal(tree.props.stickToEnd, true)

  // 发送评论后递增 revealEnd 通知抽屉滚到底部
  tree.props.footer.props.onSent()
  tree = render()
  assert.equal(tree.props.revealEnd, 1)
})
