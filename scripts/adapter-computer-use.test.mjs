import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { computerUseFiles, stageComputerUse } from './adapter-computer-use.mjs'

test('集成包只允许匹配目标的原生组件；无原生产物时不能生成冒充可执行的桌面包', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-stage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const target of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
    const files = computerUseFiles(target)
    assert.deepEqual(
      files,
      target === 'win32-x64'
        ? ['litch-computer-use.exe', 'desktop-status.exe']
        : ['Litch Device Computer Use.app/Contents/MacOS/LitchComputerUse', 'desktop-status'],
    )
    assert.throws(() => stageComputerUse(dir, target, dir), /缺少原生组件/)
  }
  stageComputerUse(dir, 'linux-x64', dir)
  assert.ok(!existsSync(join(dir, 'computer-use')))
  assert.throws(() => computerUseFiles('win32-arm64'), /不支持/)
})
