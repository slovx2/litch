import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { openDiagnostics, sealDiagnostics } from './mobile-diagnostics-artifact.mjs'

test('公开发版作业的产物只能由接收者恢复，数据损坏时拒绝解密', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const payload = Buffer.from('private Hermes source map and native symbols')
  const box = sealDiagnostics(payload, publicKey.export({ type: 'spki', format: 'pem' }))
  assert.equal(box.includes(payload), false)
  assert.deepEqual(openDiagnostics(box, privateKey), payload)
  box[box.length - 1] ^= 1
  assert.throws(() => openDiagnostics(box, privateKey))
})
