// 设备配置和各台设备的侧栏快照存在哪：用户数据目录下的几个 JSON 文件。
// 里面只有主机名、别名、端口、用户名、密钥文件的路径和会话的摘要；没有密码，没有密钥的内容。
// 写的时候先写到旁边再改名，断电也不会留下半个文件。
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type CodexThreadNotesStore,
  checkCodexThreadNotes,
  checkNotes,
  checkSaved,
  checkSnapshot,
  createPendingInputStore,
  type DeviceSnapshot,
  type DeviceStore,
  type MachineLogStore,
  type SavedDevices,
  type SnapshotStore,
  type TerminalNotes,
  type TerminalNotesStore,
} from '@litch/core'
import { viewFiles } from './view-files.mjs'

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // 没有这个文件，或者内容坏了：当作没存过
    return null
  }
}

function writeJson(path: string, value: unknown): void {
  const next = `${path}.${process.pid}.tmp`
  writeFileSync(next, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(next, path)
}

/** 快照文件名里只留放心的字符。设备标识本来就是核心自己起的，这里再挡一次 */
const safe = (deviceId: string): string => deviceId.replace(/[^A-Za-z0-9_-]/g, '_')

/** dir 是用户数据目录；version 是应用的版本（存的会话视图换了版本就不用） */
export function fileDeviceStore(dir: string, version = '0.0.0'): DeviceStore {
  const devicesFile = join(dir, 'devices.json')
  const snapshotDir = join(dir, 'snapshots')
  const snapshotFile = (deviceId: string) => join(snapshotDir, `${safe(deviceId)}.json`)
  // 和设备上的终端有关、只记在这台电脑上的两样：改过的名字、留在设备上没开成标签的
  const terminalDir = join(dir, 'terminals')
  const terminalFile = (deviceId: string) => join(terminalDir, `${safe(deviceId)}.json`)
  // 远程设备在这台电脑上的操作记录（litch_machine，08 号 3.4）：只存在本机，条数由核心限着
  const machineDir = join(dir, 'machine-log')
  const machineFile = (deviceId: string) => join(machineDir, `${safe(deviceId)}.json`)
  const grantsDir = join(dir, 'machine-grants')
  const grantsFile = (deviceId: string) => join(grantsDir, `${safe(deviceId)}.json`)
  // 直连原生 codex 时哪些会话带了哪几个命名空间的规则（只有命名空间的名字），恢复、分叉时核心照它补开发者指令
  const codexDir = join(dir, 'codex-threads')
  const codexFile = (deviceId: string) => join(codexDir, `${safe(deviceId)}.json`)
  // 打开过的会话的视图（核心的 view-store.mts）：再打开时先摆出来，最新的到了再换
  const views = viewFiles(join(dir, 'views'), version)
  const inputFile = (deviceId: string) => join(dir, `pending-inputs-${safe(deviceId)}.json`)

  return {
    load(): SavedDevices {
      const raw = readJson(devicesFile)
      return checkSaved(typeof raw === 'object' && raw !== null ? raw : {})
    },

    save(devices) {
      mkdirSync(dir, { recursive: true })
      writeJson(devicesFile, { version: 1, ...devices })
    },

    snapshot(deviceId): SnapshotStore {
      return {
        // 形状由核心来认：读不懂的（文件坏了，或者是以前的版本记的）当作没记过
        load: (): DeviceSnapshot | null => checkSnapshot(readJson(snapshotFile(deviceId))),
        save(snapshot) {
          mkdirSync(snapshotDir, { recursive: true, mode: 0o700 })
          writeJson(snapshotFile(deviceId), snapshot)
        },
      }
    },

    terminals(deviceId): TerminalNotesStore {
      return {
        load: (): TerminalNotes | null => checkNotes(readJson(terminalFile(deviceId))),
        save(notes) {
          mkdirSync(terminalDir, { recursive: true, mode: 0o700 })
          writeJson(terminalFile(deviceId), notes)
        },
      }
    },

    machineLog(deviceId): MachineLogStore {
      return {
        load: () => readJson(machineFile(deviceId)),
        save(entries) {
          mkdirSync(machineDir, { recursive: true, mode: 0o700 })
          writeJson(machineFile(deviceId), entries)
        },
      }
    },
    machineGrants(deviceId) {
      return {
        load: () => readJson(grantsFile(deviceId)),
        save(value) {
          mkdirSync(grantsDir, { recursive: true, mode: 0o700 })
          writeJson(grantsFile(deviceId), value)
        },
      }
    },

    codexThreads(deviceId): CodexThreadNotesStore {
      return {
        load: () => checkCodexThreadNotes(readJson(codexFile(deviceId))),
        save(notes) {
          mkdirSync(codexDir, { recursive: true, mode: 0o700 })
          writeJson(codexFile(deviceId), notes)
        },
      }
    },

    views: (deviceId) => views.views(deviceId),
    pendingInputs: (deviceId) =>
      createPendingInputStore({
        read: () => readJson(inputFile(deviceId)),
        write(value) {
          mkdirSync(dir, { recursive: true, mode: 0o700 })
          writeJson(inputFile(deviceId), value)
        },
      }),

    forget(deviceId) {
      views.forgetDevice(deviceId)
      rmSync(inputFile(deviceId), { force: true })
      rmSync(snapshotFile(deviceId), { force: true })
      rmSync(terminalFile(deviceId), { force: true })
      rmSync(machineFile(deviceId), { force: true })
      rmSync(grantsFile(deviceId), { force: true })
      rmSync(codexFile(deviceId), { force: true })
    },
  }
}
