// 执行正式 ComposeBox 与 Sheet 的点击回调；手动控制选择器何时返回和 iOS Modal 何时收起。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { MAX_IMAGES } from '@litch/core'
import { transformSync } from '../../../node_modules/esbuild/lib/main.js'
import { nodes } from '../../../packages/ui/test/issue-thread-fixture.mjs'
import * as images from '../src/detail/composer/images.ts'
import * as sendMode from '../src/detail/composer/send-mode.ts'

const shot = { name: 'photo.jpg', url: 'data:image/jpeg;base64,/9j/' }

function fixture(os = 'android') {
  let cursor = 0
  const slots = []
  const events = []
  const useState = (initial) => {
    const i = cursor++
    if (!(i in slots)) slots[i] = initial
    return [
      slots[i],
      (next) => {
        events.push('state')
        slots[i] = typeof next === 'function' ? next(slots[i]) : next
      },
    ]
  }
  const useEffect = (effect, deps) => {
    const i = cursor++
    if (slots[i] && deps.every((value, j) => slots[i].deps[j] === value)) return
    slots[i]?.cleanup?.()
    slots[i] = { deps, cleanup: effect() }
  }
  const element = (type, props) => ({ type, props })
  const calls = []
  const sent = []
  const pick = (room, source = 'library') => {
    events.push(source)
    return new Promise((resolve, reject) => calls.push({ room, source, resolve, reject }))
  }
  const modules = {
    react: {
      useState,
      useRef: (current) => useState({ current })[0],
      useEffect,
      useLayoutEffect: useEffect,
      useMemo: (get) => get(),
    },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': {
      Platform: { OS: os },
      ScrollView: 'scroll',
      StyleSheet: { create: (styles) => styles },
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0, top: 0 }) },
    '@litch/core': { uploadDraftAttachments: async () => [] },
    '../../../../../packages/ui/src/composer/session-hits.ts': { keepMentioned: () => [] },
    '../../../modules/litch-keyboard/src/HardwareKeyboard': { HardwareKeyboard: 'keyboard' },
    '../../shell/services': { useServices: () => ({}) },
    './controls': { sectionFont: () => ({}) },
    '../../ui/kit/overlays': { Sheet: 'sheet' },
    '../theme': { colors: {}, useTheme: () => ({ c: {}, radius: {}, font: { size: {} } }) },
    '../i18n': { useT: () => (key) => key },
    '../usage/logic': { contextLine: () => ({}) },
    './grow': { useGrow: () => ({}) },
    './MentionInput': { useMentionInput: () => ({}) },
    './MentionList': { mentionTrigger: () => null },
    './SettingsBar': { useComposeSettings: () => ({ entries: [] }) },
    './send-mode': sendMode,
    './images': { ...images, pickImages: pick },
    './files': { pickFile: () => pick(1, 'file') },
  }
  const load = (path) => {
    const module = { exports: {} }
    const source = readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), 'utf8')
    runInNewContext(
      transformSync(source, { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code,
      {
        Error,
        module,
        require: (name) => modules[name.replace('../../ui/', '../')] ?? modules[name] ?? {},
      },
    )
    return module.exports
  }
  const { ComposeBox } = load('detail/composer/ComposeBox')
  const { Sheet } = load('ui/kit/overlays')
  let draft = {
    key: 'a',
    text: '说明',
    images: [],
    comments: [],
    files: [],
    sessions: [],
    setImages(update) {
      draft.images = update(draft.images)
    },
    clear() {
      draft.text = ''
      draft.images = []
    },
  }
  const props = {
    draft,
    blocked: null,
    error: null,
    mentions: { deviceId: 'd', sessionId: 'a' },
    onError: (value) => {
      events.push('note')
      props.error = value
    },
    onSend: async (text, list) => sent.push({ text, list }),
  }
  function render() {
    cursor = 0
    const box = nodes(ComposeBox(props))
    const sheet = Sheet(box.find((n) => n.type === 'sheet').props)
    const items = [...box, ...nodes(sheet)]
    const get = (suffix) => items.find((n) => n.props.testID === `composer-${suffix}`)?.props
    return { get, sheet, keyboard: box.find((n) => n.type === 'keyboard').props }
  }
  const open = () => {
    render().get('more').onPress()
    const menu = render()
    events.length = 0
    return menu
  }
  async function finish(value, index = 0) {
    calls[index].resolve(value)
    await new Promise((resolve) => setImmediate(resolve))
    return render()
  }
  function switchTo(key) {
    draft = { ...draft, key, text: '', images: [] }
    props.draft = draft
    props.mentions = { ...props.mentions, sessionId: key }
    render()
  }
  return {
    get draft() {
      return draft
    },
    props,
    render,
    open,
    calls,
    sent,
    finish,
    switchTo,
    events,
  }
}

test('Android 点相册当场启动；等结果时连点、文件选择和外接键盘发送都不穿透', async () => {
  const f = fixture()
  const menu = f.open()
  menu.get('image').onPress()
  assert.equal(f.calls.length, 1)
  assert.equal(f.events[0], 'library', '在菜单收起、重绘或清错之前发起相册选择')
  assert.equal(f.render().sheet.props.visible, false)
  menu.get('image').onPress()
  menu.get('file').onPress()
  menu.keyboard.onSubmit()
  assert.equal(f.calls.length, 1)
  assert.equal(f.draft.text, '说明')
  assert.equal(f.render().get('adding').text, 'compose.image.adding')
  assert.equal(f.render().keyboard.submitEnabled, false)
  assert.equal(f.render().get('send').disabled, true)
  const ready = await f.finish(null)
  assert.equal(ready.keyboard.submitEnabled, true)
  assert.equal(f.sent.length, 0)
  assert.equal(f.draft.text, '说明')
})

test('会话切换后，前一份草稿的图片和部分失败提示都不能进入新草稿', async () => {
  const f = fixture()
  f.open().get('image').onPress()
  f.switchTo('b')
  f.draft.text = '另一份草稿'
  f.open().get('camera').onPress()
  const current = await f.finish({ images: [shot], refused: 'read' })
  assert.equal(f.draft.images.length, 0)
  assert.equal(f.props.error, null)
  assert.equal(current.keyboard.submitEnabled, false)
  assert.equal((await f.finish(null, 1)).keyboard.submitEnabled, true)
})

test('只有 Android 相册旁可拍照，和相册共享剩余张数、草稿与发送', async () => {
  const f = fixture()
  f.draft.images = Array(MAX_IMAGES - 1).fill(shot)
  const menu = f.open()
  const ids = nodes(menu.sheet)
    .map((n) => n.props.testID)
    .filter(Boolean)
  assert.equal(ids[ids.indexOf('composer-image') + 1], 'composer-camera')
  assert.equal(
    nodes(menu.sheet).find((n) => n.type === 'scroll').props.keyboardShouldPersistTaps,
    'handled',
  )
  menu.get('camera').onPress()
  assert.equal(f.calls[0].source, 'camera')
  assert.equal(f.calls[0].room, 1)
  const ready = await f.finish({ images: [shot], refused: null })
  assert.equal(f.draft.images.length, MAX_IMAGES)
  assert.equal(ready.get('adding'), undefined)
  assert.equal(f.sent.length, 0)
  ready.get('send').onPress()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.sent[0].list.length, MAX_IMAGES)
  assert.equal(f.sent[0].text, '说明')
  assert.equal(f.draft.images.length, 0)
  assert.equal(fixture('web').open().get('camera'), undefined)
})

test('相机打开失败、权限拒绝、读取失败分别提示；相册部分成功保留已添加图片', async () => {
  const f = fixture()
  for (const [reason, key] of [
    ['camera', 'cameraOpen'],
    ['permission', 'cameraPermission'],
    ['read', 'read'],
  ]) {
    f.open().get('camera').onPress()
    const ready = await f.finish({ images: [], refused: reason }, f.calls.length - 1)
    assert.equal(f.props.error, `compose.image.${key}`)
    assert.equal(f.draft.images.length, 0)
    assert.equal(ready.keyboard.submitEnabled, true)
  }
  f.open().get('image').onPress()
  await f.finish({ images: [shot], refused: 'size' }, f.calls.length - 1)
  assert.equal(f.props.error, 'composer.image.size')
  assert.equal(f.draft.images[0], shot)
})

test('图片处理期间不误发停止后留下的待发消息，取消后恢复发送', async () => {
  const f = fixture()
  f.draft.text = ''
  f.props.pending = { count: 1 }
  let held = 0
  f.props.onSendHeld = () => held++
  const menu = f.open()
  menu.get('image').onPress()
  menu.get('send').onPress()
  assert.equal(held, 0)
  const ready = await f.finish(null)
  ready.get('send').onPress()
  assert.equal(held, 1)
})

test('文件选择器的图片读取或超限错误不显示原生异常', async () => {
  for (const [code, key] of [
    ['imageRead', 'compose.image.read'],
    ['imageTooLarge', 'composer.image.size'],
  ]) {
    const f = fixture()
    f.open().get('file').onPress()
    f.calls[0].reject(new Error(code))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(f.props.error, key)
    assert.equal(f.render().get('adding'), undefined)
    assert.equal(f.draft.text, '说明')
  }
})

test('iOS 相册和文件仍等原生菜单关闭后才打开，重复回调不重开', async () => {
  for (const item of ['image', 'file']) {
    const f = fixture('ios')
    const menu = f.open()
    assert.equal(menu.get('camera'), undefined)
    menu.get(item).onPress()
    assert.equal(f.calls.length, 0)
    const { sheet } = f.render()
    assert.equal(sheet.props.visible, false)
    sheet.props.onDismiss()
    sheet.props.onDismiss()
    assert.equal(f.calls.length, 1)
    assert.equal(f.calls[0].source, item === 'image' ? 'library' : 'file')
    await f.finish(null)
  }
})
