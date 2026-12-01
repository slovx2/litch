// 回合进行中发的消息：立即发送（session.send 带 now，插进正在进行的回合）还是排队。判断和桌面是同一份
// （packages/ui/src/composer/send-mode-logic.ts）：选了立即发送而这个会话插不了话的，照样排队。
// 这一项记在手机本地 prefs.json 的 sendMode（src/shell/services.tsx），设置页“对话”一组里改。
import {
  DEFAULT_SEND_MODE,
  type RunningSend,
  runningSend,
  SEND_MODES,
  type SendMode,
} from '../../../../../packages/ui/src/composer/send-mode-logic.ts'

/** prefs.json 里存着的那一项：没有的、认不得的都按默认（立即发送） */
export function sendModeOf(saved: unknown): SendMode {
  return SEND_MODES.find((mode) => mode === saved) ?? DEFAULT_SEND_MODE
}

/** 这个会话回合进行中按下发送会怎样。会话还没到时先当插得了（和桌面一样），插不进去的核心照常排着 */
export const whenRunning = (mode: SendMode, can: { steer?: boolean } | undefined): RunningSend =>
  runningSend(mode, can?.steer !== false)

/** session.send 要多带的：要插进去才带 now（没有回合在跑时核心不看它） */
export const sendFlags = (send: RunningSend): { now?: true } =>
  send === 'steer' ? { now: true } : {}

/**
 * 发送按钮现在是哪个：有东西要发时，回合不在跑、或者在跑而这条会插进当前回合，是“发送”；在跑而这条要排队
 * （选了排队、这个会话插不了话、带着图片而 harness 插话不收图片）是“排队”。什么都没写而回合在跑，是“停止”。
 * 和桌面一样，插话不另起名字，就叫“发送”
 */
export function sendButton(state: {
  filled: boolean
  running: boolean
  /** 回合在跑时发出去会插进当前回合（whenRunning 是 steer，图片也插得进去） */
  steer: boolean
  stoppable: boolean
}): 'send' | 'queue' | 'stop' {
  if (state.filled) return state.running && !state.steer ? 'queue' : 'send'
  return state.running && state.stoppable ? 'stop' : 'send'
}

/**
 * 按下发送时接不接这一条（和桌面一样）。上一条还在发（sending）时照样接：已有的会话里核心按会话一条一条处理，
 * 接着发的按发送方式排队或插进当前回合，不能吞掉。新建会话时（fresh）不接：上一条还在建会话，再发会另建一个
 */
export function takesSend(state: {
  filled: boolean
  blocked: boolean
  sending: boolean
  fresh: boolean
}): boolean {
  if (!state.filled || state.blocked) return false
  return !(state.fresh && state.sending)
}

/**
 * 输入框空着时按发送（和桌面的回车一样）：停止后留着待发、现在没有回合在跑才把待发全部发出，
 * 等同托盘上的“全部发送”。回合在跑时空着按的是停止，不碰待发
 */
export function sendsHeld(state: {
  filled: boolean
  held: number
  running: boolean
  blocked: boolean
}): boolean {
  return !state.filled && state.held > 0 && !state.running && !state.blocked
}
