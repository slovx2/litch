// 往消息里加图片：从系统的相册选，读成 data URL。图片内联在消息里发给设备（和桌面端同一条路，不往设备上传文件），
// 所以照桌面端的规矩卡住类型、单张大小、张数（packages/ui/src/composer/images.ts），核心发之前还会再验一遍。
import { base64Bytes, decodeBase64, type ImageAttachment, MAX_IMAGES } from '@litch/core'
import { launchImageLibraryAsync, requestCameraPermissionsAsync } from 'expo-image-picker'
import { androidImages, type PickedImage } from '../../../modules/litch-images/src'
import type { Key } from '../../ui/i18n'

export { MAX_IMAGES }

/** 单张图片的上限 */
export const MAX_IMAGE_MB = 8
const MAX_IMAGE_BYTES = MAX_IMAGE_MB * 1024 * 1024

export type ImageSource = 'library' | 'camera'
export type ImageRefusal = 'type' | 'size' | 'count' | 'read' | 'open' | 'camera' | 'permission'

export const REFUSAL_TEXT: Record<ImageRefusal, Key> = {
  type: 'composer.image.type',
  size: 'composer.image.size',
  count: 'composer.image.count',
  read: 'compose.image.read',
  open: 'compose.image.open',
  camera: 'compose.image.cameraOpen',
  permission: 'compose.image.cameraPermission',
}

const EXTENSION_TYPE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

function typeOf(data: string): string | null {
  // Expo iOS 的 base64 是转码后的 JPEG，mimeType、uri、fileSize 仍可能属于原始 HEIC/PNG。
  // 只解格式头，避免为了识别类型再分配整张图片；Android 保留它实际返回的 PNG/GIF/WebP。
  const head = decodeBase64(data.slice(0, 16))
  const word = (start: number, end: number) => String.fromCharCode(...head.subarray(start, end))
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (word(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png'
  if (['GIF87a', 'GIF89a'].includes(word(0, 6))) return 'image/gif'
  if (word(0, 4) === 'RIFF' && word(8, 12) === 'WEBP') return 'image/webp'
  return null
}

function imageName(name: string | null | undefined, type: string): string | null {
  if (!name) return null
  const extension = name.split('.').pop()?.toLowerCase() ?? ''
  if (EXTENSION_TYPE[extension] === type) return name
  const suffix = type === 'image/jpeg' ? 'jpg' : type.slice('image/'.length)
  return `${name.replace(/\.[^.]+$/, '')}.${suffix}`
}

function attachment(asset: PickedImage): ImageAttachment | ImageRefusal {
  if (asset.refused) return asset.refused
  if (!asset.base64) return 'read'
  const type = typeOf(asset.base64)
  if (!type) return 'type'
  if (base64Bytes(asset.base64) > MAX_IMAGE_BYTES) return 'size'
  return {
    url: `data:${type};base64,${asset.base64}`,
    name: imageName(asset.fileName, type),
  }
}

/** 文件选择器可能把 HEIC 报成 JPEG；复用原生转换，仍由调用方清理缓存副本。 */
export async function androidFileImage(uri: string, name: string): Promise<ImageAttachment | null> {
  const native = androidImages()
  if (!native) return null
  const asset = await native.read(uri, MAX_IMAGE_BYTES).catch(() => null)
  if (!asset) throw new Error('imageRead')
  const image = attachment({ ...asset, fileName: name })
  if (typeof image === 'string') throw new Error(image === 'size' ? 'imageTooLarge' : 'imageRead')
  return image
}

/** 取消返回 null。Android 只在用户点拍照时要相机权限，相册无需申请读取权限。 */
export async function pickImages(
  room: number,
  source: ImageSource = 'library',
): Promise<{ images: ImageAttachment[]; refused: ImageRefusal | null } | null> {
  if (room <= 0) return { images: [], refused: 'count' }
  const requestedAt = Date.now()
  const images: ImageAttachment[] = []
  let refused: ImageRefusal | null = null
  function add(asset: PickedImage) {
    const image = attachment(asset)
    if (typeof image === 'string') refused ??= image
    else if (images.length >= room) refused ??= 'count'
    else images.push(image)
  }
  try {
    const native = androidImages()
    if (source === 'camera') {
      if (!native) return { images, refused: 'camera' }
      if (!(await requestCameraPermissionsAsync()).granted) return { images, refused: 'permission' }
      const photo = await native.capture(MAX_IMAGE_BYTES)
      if (!photo) return null
      add(photo)
      return { images, refused }
    }
    if (native) {
      const uris = await native.select(room, requestedAt)
      if (!uris) return null
      if (!uris.length) return { images, refused: 'read' }
      // 原生端逐张打开、编码、释放；坏图不影响其余项，也不把整批原件留在原生堆上。
      for (const uri of uris.slice(0, room)) {
        try {
          add(await native.read(uri, MAX_IMAGE_BYTES))
        } catch {
          refused ??= 'read'
        }
      }
      if (uris.length > room) refused ??= 'count'
      return { images, refused }
    }
    const result = await launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: room,
      base64: true,
    })
    if (result.canceled) return null
    for (const asset of result.assets) add(asset)
    return { images, refused }
  } catch (error) {
    if (source === 'camera') return { images, refused: 'camera' }
    // 同一个原生 Promise 也会在选择结束后的读取/编码阶段拒绝，不能全说成相册打不开。
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    const reading =
      typeof code === 'string' && /^ERR_FAILED_TO_(READ|WRITE|CREATE|EXPORT|PICK)_/.test(code)
    return { images: [], refused: reading ? 'read' : 'open' }
  }
}
