import { requireNativeModule } from 'expo-modules-core'
import type { DiagnosticStorage } from './record'

export default requireNativeModule<DiagnosticStorage>('LitchDiagnostics')
