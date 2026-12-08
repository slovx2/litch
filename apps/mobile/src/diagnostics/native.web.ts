import type { DiagnosticStorage } from './record'

const storage: DiagnosticStorage = {
  read: () => '',
  metadata: () => ({ platform: 'web', version: '', build: '', model: '', os: '' }),
  write() {},
}
export default storage
