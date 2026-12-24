// “Antigravity 思考按正文显示”记在这台电脑的界面里（litch.agyThoughtAsProse），全局一份、不经核心。
// 验收和开发时可在控制台里经 window.__litchAgyThoughtAsProse 切换（走的就是设置页用的函数）。
import { useSyncExternalStore } from 'react'
import { standalone } from '../app/standalone.ts'
import { readAgyThoughtAsProse } from './thought-prose-logic.ts'

const STORAGE_KEY = 'litch.agyThoughtAsProse'

function readSaved(): boolean {
  try {
    return readAgyThoughtAsProse(localStorage.getItem(STORAGE_KEY))
  } catch {
    return readAgyThoughtAsProse(null)
  }
}

let current = standalone && readSaved()
const listeners = new Set<() => void>()
const publish = (next: boolean) => {
  if (next === current) return
  current = next
  for (const listener of listeners) listener()
}

// 别的窗口改了这一项：跟着变
if (standalone && typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) publish(readSaved())
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useAgyThoughtAsProse = (): boolean => useSyncExternalStore(subscribe, () => current)
export const agyThoughtAsProse = (): boolean => current

export function setAgyThoughtAsProse(enabled: boolean): void {
  if (enabled === current) return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled }))
  } catch {
    // 记不下来不影响这一次
  }
  publish(enabled)
}

export interface AgyThoughtAsProseHandle {
  get(): boolean
  set(enabled: boolean): void
}

declare global {
  interface Window {
    __litchAgyThoughtAsProse?: AgyThoughtAsProseHandle
  }
}

if (standalone && typeof window !== 'undefined') {
  window.__litchAgyThoughtAsProse = { get: () => current, set: setAgyThoughtAsProse }
}
