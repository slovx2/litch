import { requireOptionalNativeModule } from 'expo-modules-core'

export interface PickedImage {
  base64?: string | null
  fileName?: string | null
  refused?: 'size' | 'type' | 'read'
}

interface AndroidImages {
  select(room: number, requestedAt: number): Promise<string[] | null>
  capture(limit: number): Promise<PickedImage | null>
  read(uri: string, limit: number): Promise<PickedImage>
}

export const androidImages = () => requireOptionalNativeModule<AndroidImages>('LitchImages')
