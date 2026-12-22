// 工作机运行的助手和只读桌面探针都来自同一份适配器，绝不搜索 PATH 或用户工作区。
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { DeviceComputerUseDesktop } from '../../protocol/src/device-computer-use.mjs'

export function computerUseHost(
  root: string | undefined,
  stateDir: string,
  platform: string,
  override?: string,
) {
  // 不用路径散列：不同工作机上的同名用户常有完全相同的状态路径。
  const idFile = join(stateDir, 'computer-use-device-id')
  let deviceId: string
  try {
    deviceId = readFileSync(idFile, 'utf8').trim()
    if (!deviceId) throw new Error('empty device id')
  } catch {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    deviceId = randomUUID()
    writeFileSync(idFile, deviceId, { mode: 0o600 })
  }
  const dir = override !== undefined ? override : root && join(root, 'computer-use')
  if (!dir || !isAbsolute(dir) || (platform !== 'darwin' && platform !== 'win32'))
    return { deviceId }
  const windows = platform === 'win32'
  const helperPath = join(dir, windows ? 'litch-computer-use.exe' : 'Litch Device Computer Use.app')
  const probe = join(dir, windows ? 'desktop-status.exe' : 'desktop-status')
  return { deviceId, helperPath, probePath: probe }
}

export function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export async function desktopStatus(probe: string): Promise<DeviceComputerUseDesktop> {
  const { stdout } = await promisify(execFile)(probe, [], {
    timeout: 3000,
    windowsHide: true,
    maxBuffer: 1024,
  })
  const state = stdout.trim()
  return state === 'locked' ||
    state === 'interactive' ||
    state === 'asleep' ||
    state === 'unavailable'
    ? state
    : 'unknown'
}

export function computerUsePreference(stateDir: string) {
  const file = join(stateDir, 'enabled.json')
  return {
    read(): boolean {
      try {
        return JSON.parse(readFileSync(file, 'utf8')) === true
      } catch {
        return false
      }
    },
    write(enabled: boolean) {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(enabled), { mode: 0o600 })
      renameSync(tmp, file)
    },
  }
}
