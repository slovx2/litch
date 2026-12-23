// 隔离的无副作用 Electron 测试夹具：只后台显示（showInactive），绝不抢用户焦点。
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const arg = (name) => process.argv[process.argv.indexOf(name) + 1]
const directory = arg('--directory')
if (!directory || !path.isAbsolute(directory)) throw new Error('需要绝对 --directory')

const titleBarStyle = process.argv.includes('--default-titlebar') ? 'default' : 'hidden'
const enableAX = !process.argv.includes('--no-ax')
app.setPath('userData', path.join(directory, 'profile'))
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
fs.mkdirSync(directory, { recursive: true })

let latest = {}
let lastCommandId = ''
let win
let timer

function save() {
  if (!win || win.isDestroyed()) return
  const content = win.getContentBounds()
  const frame = win.getBounds()
  const points = Object.fromEntries(
    Object.entries(latest.rects ?? {}).map(([k, r]) => [
      k,
      { x: content.x + r.x, y: content.y + r.y, w: r.w, h: r.h },
    ]),
  )
  const data = {
    ...latest,
    pid: process.pid,
    bundleId: 'com.github.Electron',
    titleBarStyle,
    frame,
    contentFrame: content,
    windowId: Number(win.getMediaSourceId().split(':')[1]),
    isFocused: win.isFocused(),
    webFocused: win.webContents.isFocused(),
    points,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
  }
  fs.writeFileSync(path.join(directory, 'state.tmp'), JSON.stringify(data))
  fs.renameSync(path.join(directory, 'state.tmp'), path.join(directory, 'state.json'))
}

app.whenReady().then(async () => {
  if (enableAX) app.setAccessibilitySupportEnabled(true)
  win = new BrowserWindow({
    x: 90,
    y: 120,
    width: 640,
    height: 440,
    show: false,
    titleBarStyle,
    title: 'Litch Electron BG Check',
    webPreferences: {
      preload: path.join(__dirname, '../background/electron-preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  })
  ipcMain.on('fixture-state', (event, body) => {
    if (event.sender !== win.webContents) return
    latest = body
    save()
  })
  await win.loadFile(path.join(__dirname, 'electron-fixture.html'))
  // 仅后台显示，绝不激活窗口或抢夺当前用户焦点。
  win.showInactive()
  timer = setInterval(() => {
    try {
      const cmd = JSON.parse(fs.readFileSync(path.join(directory, 'command.json'), 'utf8'))
      if (cmd.id !== lastCommandId) {
        lastCommandId = cmd.id
        if (cmd.action === 'quit') {
          app.quit()
          return
        }
        win.webContents.send('fixture-command', cmd)
      }
    } catch {}
    save()
  }, 40)
})

app.on('window-all-closed', () => {
  clearInterval(timer)
  app.quit()
})
