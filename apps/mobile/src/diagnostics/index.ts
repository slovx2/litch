import type { ErrorUtils } from 'react-native'
import storage from './native'
import { chainGlobalErrorHandler, createDiagnostics, type GlobalErrorHandler } from './record'

export const diagnostics = createDiagnostics(storage)

type Globals = typeof globalThis & { ErrorUtils?: ErrorUtils & GlobalErrorHandler }
let installed = false
export function installDiagnostics() {
  const errorUtils = (globalThis as Globals).ErrorUtils
  if (!errorUtils || installed) return
  chainGlobalErrorHandler(errorUtils, (error) => diagnostics.capture(error, 'fatal'))
  installed = true
}
