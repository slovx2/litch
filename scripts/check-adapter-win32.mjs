// 校验 win32-x64 适配器独立发布包：SHA-256 清单、ZIP 完整性、目录布局、PE x64 二进制与 .cmd 入口。
//
//   node scripts/check-adapter-win32.mjs [--release 目录] [--go-from 目录] [--device-from 目录]
//     不带 --release 时在临时目录现场交叉编译并打包 win32-x64（跑完自动清理，不污染仓库）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { auditPlatform } from './adapter-stage.mjs'
import {
  archiveName,
  CHECKSUMS,
  packageName,
  stageStandalone,
  withWork,
  writeArchive,
  writeChecksums,
} from './package-adapter.mjs'
import { extractZipEntries, listZipEntries } from './zip-archive.mjs'

const TARGET = 'win32-x64'

function readPeMachine(buffer, label) {
  assert.ok(buffer.length >= 64, `${label} 文件过短，不是 PE 可执行文件`)
  assert.equal(buffer.readUInt16BE(0), 0x4d5a, `${label} 缺少 MZ 头`)
  const peOffset = buffer.readUInt32LE(60)
  assert.ok(peOffset + 6 <= buffer.length, `${label} PE 头偏移越界`)
  assert.equal(buffer.toString('latin1', peOffset, peOffset + 4), 'PE\0\0', `${label} 缺少 PE 签名`)
  return buffer.readUInt16LE(peOffset + 4)
}

/** 校验一个已产出的发布目录中的 win32-x64 压缩包与 SHA-256 清单。 */
export function verifyWin32Release(releaseDir, expectedVersion) {
  const dir = resolve(releaseDir)
  const expectedFile = expectedVersion
    ? archiveName(expectedVersion, TARGET)
    : readdirSync(dir).find(
        (name) => name.startsWith('codex-harness-adapter-') && name.endsWith(`-${TARGET}.zip`),
      )
  assert.ok(expectedFile, `${dir} 里缺少 ${TARGET} 的 .zip 压缩包`)
  const zipPath = join(dir, expectedFile)
  assert.ok(existsSync(zipPath), `找不到 ${zipPath}`)

  const version =
    expectedVersion ?? expectedFile.slice('codex-harness-adapter-'.length, -`-${TARGET}.zip`.length)
  const top = packageName(version, TARGET)

  // 1. 校验 codex-harness-adapter-SHA256SUMS.txt
  const checksumsPath = join(dir, CHECKSUMS)
  assert.ok(existsSync(checksumsPath), `缺少校验和清单 ${CHECKSUMS}`)
  const actualSha = createHash('sha256').update(readFileSync(zipPath)).digest('hex')
  const listed = readFileSync(checksumsPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  assert.ok(
    listed.includes(`${actualSha}  ${expectedFile}`),
    `${CHECKSUMS} 未包含匹配的 ${expectedFile} 条目`,
  )

  // 2. 若本机有 unzip，用系统 unzip -t 做第三方 ZIP 兼容性校验
  const unzipTest = spawnSync('unzip', ['-tqq', zipPath], { encoding: 'utf8' })
  if (unzipTest.error?.code !== 'ENOENT') {
    assert.equal(unzipTest.status, 0, `unzip -t 校验失败：${unzipTest.stderr || unzipTest.stdout}`)
  }

  // 3. 检查 ZIP 条目布局与必需文件
  const { items } = listZipEntries(zipPath)
  const names = new Set(items.map((item) => item.name))
  assert.ok(names.size > 0, 'ZIP 归档为空')
  for (const name of names) {
    assert.ok(
      name === `${top}/` || name.startsWith(`${top}/`),
      `ZIP 条目未放在统一顶层目录 ${top}/ 下：${name}`,
    )
  }

  const requiredFiles = [
    `${top}/bin/codex-harness-adapter.cmd`,
    `${top}/bin/litch-machine.cmd`,
    `${top}/LICENSE`,
    `${top}/THIRD_PARTY_NOTICES.md`,
    `${top}/libexec/bin/codex-harness-adapter.exe`,
    `${top}/libexec/node/bin/node.exe`,
    `${top}/libexec/node/LICENSE`,
    `${top}/libexec/package.json`,
    `${top}/libexec/package-lock.json`,
    `${top}/libexec/LICENSE`,
    `${top}/libexec/THIRD_PARTY_NOTICES.md`,
    `${top}/libexec/packages/device/package.json`,
    `${top}/libexec/packages/device/dist/packages/device/src/main.mjs`,
    `${top}/libexec/packages/claude/dist/claude/src/adapter.mjs`,
    `${top}/libexec/packages/claude/dist/claude/src/process-guard/windows-amd64/claude-process-guard.exe`,
    `${top}/libexec/packages/claude/dist/claude/src/tui-helper/windows-amd64/claude-tui-helper.exe`,
    `${top}/libexec/packages/claude/dist/claude/src/tui-helper/licenses/UPSTREAM.json`,
    `${top}/libexec/packages/pi/dist/pi/src/adapter.mjs`,
    `${top}/libexec/packages/dsh/dist/dsh/src/adapter.mjs`,
    `${top}/libexec/packages/opencode/dist/opencode/src/adapter.mjs`,
    `${top}/libexec/packages/acp/dist/acp/src/adapter.mjs`,
    `${top}/libexec/packages/antigravity/dist/antigravity/src/adapter.mjs`,
  ]
  for (const required of requiredFiles) {
    assert.ok(names.has(required), `win32-x64 发布包缺少必需文件：${required}`)
  }
  assert.ok(!names.has(`${top}/install.sh`), 'win32-x64 发布包不应携带 POSIX install.sh')

  // 4. 提取关键可执行文件与脚本，逐一验 PE x64 文件头、版本号与 CRLF
  const extractDir = mkdtempSync(join(tmpdir(), 'litch-win32-verify-'))
  try {
    const cliExe = join(extractDir, 'codex-harness-adapter.exe')
    const nodeExe = join(extractDir, 'node.exe')
    const guardExe = join(extractDir, 'claude-process-guard.exe')
    const tuiExe = join(extractDir, 'claude-tui-helper.exe')
    const cliCmd = join(extractDir, 'codex-harness-adapter.cmd')
    const machineCmd = join(extractDir, 'litch-machine.cmd')
    const rootPkg = join(extractDir, 'root-package.json')
    const devicePkg = join(extractDir, 'device-package.json')

    extractZipEntries(zipPath, {
      [`${top}/libexec/bin/codex-harness-adapter.exe`]: cliExe,
      [`${top}/libexec/node/bin/node.exe`]: nodeExe,
      [`${top}/libexec/packages/claude/dist/claude/src/process-guard/windows-amd64/claude-process-guard.exe`]:
        guardExe,
      [`${top}/libexec/packages/claude/dist/claude/src/tui-helper/windows-amd64/claude-tui-helper.exe`]:
        tuiExe,
      [`${top}/bin/codex-harness-adapter.cmd`]: cliCmd,
      [`${top}/bin/litch-machine.cmd`]: machineCmd,
      [`${top}/libexec/package.json`]: rootPkg,
      [`${top}/libexec/packages/device/package.json`]: devicePkg,
    })

    for (const [label, path] of [
      ['codex-harness-adapter.exe', cliExe],
      ['node.exe', nodeExe],
      ['claude-process-guard.exe', guardExe],
      ['claude-tui-helper.exe', tuiExe],
    ]) {
      const machine = readPeMachine(readFileSync(path), label)
      assert.equal(
        machine,
        0x8664,
        `${label} 应为 x64 PE 二进制（0x8664），实际 0x${machine.toString(16)}`,
      )
    }

    for (const [label, path] of [
      ['codex-harness-adapter.cmd', cliCmd],
      ['litch-machine.cmd', machineCmd],
    ]) {
      const text = readFileSync(path, 'utf8')
      assert.ok(text.includes('\r\n'), `${label} 应使用 CRLF 换行`)
      assert.ok(text.includes('libexec\\bin\\codex-harness-adapter.exe'), `${label} 入口指向不对`)
    }

    assert.equal(JSON.parse(readFileSync(rootPkg, 'utf8')).version, version)
    assert.equal(JSON.parse(readFileSync(devicePkg, 'utf8')).version, version)
  } finally {
    rmSync(extractDir, { recursive: true, force: true })
  }

  return {
    ok: true,
    target: TARGET,
    version,
    file: expectedFile,
    bytes: statSync(zipPath).size,
    sha256: actualSha,
    entries: items.length,
  }
}

export async function runWin32Check({ releaseDir, goFrom, deviceFrom } = {}) {
  if (releaseDir) {
    return verifyWin32Release(releaseDir)
  }
  const outDir = mkdtempSync(join(tmpdir(), 'litch-win32-package-check-'))
  try {
    mkdirSync(outDir, { recursive: true })
    const { archive, version } = await withWork(outDir, async (work) => {
      const staged = await stageStandalone({ target: TARGET, work, goFrom, deviceFrom })
      // 再次显式确认暂存目录通过平台审计
      auditPlatform(join(staged.root, 'libexec'), 'win32', 'x64')
      const written = await writeArchive(staged, outDir, 1)
      return { archive: written, version: staged.version }
    })
    writeChecksums(outDir, [archive])
    return verifyWin32Release(outDir, version)
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const option = (name) => {
    const at = process.argv.indexOf(name)
    return at > 0 ? process.argv[at + 1] : undefined
  }
  const report = await runWin32Check({
    releaseDir: option('--release'),
    goFrom: option('--go-from'),
    deviceFrom: option('--device-from'),
  })
  console.log(JSON.stringify(report, null, 2))
}
