import { devToolsEnabled } from '../shell/build-mode'

// 只在验收包的模拟核心里触发，真设备入口不接收这条深链。
let renderFailure = false
export function armTestRenderFailure() {
  if (devToolsEnabled()) renderFailure = true
}
export function DiagnosticTestRender() {
  if (renderFailure) {
    throw new TypeError("Cannot read property 'body' of undefined")
  }
  return null
}
export function finishTestRenderFailure() {
  renderFailure = false
}
export function triggerTestFatal() {
  if (devToolsEnabled()) {
    setTimeout(() => {
      throw new TypeError("Cannot read property 'status' of undefined")
    }, 0)
  }
}
