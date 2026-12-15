let result = { canceled: true, assets: null }
export let options
let granted = false
export const allowCamera = (value) => {
  granted = value
}
export const requestCameraPermissionsAsync = async () => ({ granted })
export const setResult = (next) => {
  result = next
  options = undefined
}
export const launchImageLibraryAsync = async (value) => {
  options = value
  if (result instanceof Error) throw result
  return result
}
