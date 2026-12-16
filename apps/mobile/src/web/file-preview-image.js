// imageInfo 是构建时引入的桌面纯函数；在 WebView 内核对后才交给图像解码器。
;(() => {
  const config = window.__litchPreview
  const post = (value) => window.ReactNativeWebView?.postMessage(JSON.stringify(value))
  const fail = () => post({ kind: 'failed', reason: 'imageInvalid' })
  const timer = setTimeout(() => post({ kind: 'failed', reason: 'timeout' }), 20000)
  try {
    document.body.style.background = config.background
    // 不用 Uint8Array.from 的字符串迭代器：多 MiB 图片会临时分配逐字符数组。
    const binary = atob(config.data)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
    config.data = ''
    const info =
      config.format === 'svg'
        ? bytes.length <= 1024 * 1024
          ? svgInfo(new TextDecoder().decode(bytes))
          : null
        : bytes.length <= IMAGE_BYTES
          ? imageInfo(bytes)
          : null
    if (!info || (config.format === 'svg' && info.width * info.height > 4_000_000)) {
      clearTimeout(timer)
      fail()
      return
    }
    const decode = () => {
      const url = URL.createObjectURL(new Blob([bytes], { type: info.mime }))
      const image = document.createElement('img')
      image.id = 'stage'
      image.alt = config.name
      let release = () => {}
      image.onload = () => {
        clearTimeout(timer)
        if (
          config.format !== 'svg' &&
          !(
            (image.naturalWidth === info.width && image.naturalHeight === info.height) ||
            (image.naturalWidth === info.height && image.naturalHeight === info.width)
          )
        ) {
          fail()
          return
        }
        // JPEG EXIF 可能交换宽高，以实际解码尺寸建立视口，避免横图被压成长图。
        const width = config.format === 'svg' ? info.width : image.naturalWidth
        const height = config.format === 'svg' ? info.height : image.naturalHeight
        image.width = width
        image.height = height
        release = previewGestures(
          image,
          width,
          height,
          config.thumbnail,
          config.dismissOnTap ? () => post({ kind: 'dismiss' }) : undefined,
        )
        if (config.thumbnail) {
          const scale = Math.min(1, 512 / width, 360 / height)
          const canvas = document.createElement('canvas')
          canvas.width = Math.max(1, Math.round(width * scale))
          canvas.height = Math.max(1, Math.round(height * scale))
          const context = canvas.getContext('2d')
          if (!context) {
            fail()
            return
          }
          context.drawImage(image, 0, 0, canvas.width, canvas.height)
          // Android WebView 对部分损坏的 PNG 也会触发 onload，但画布完全透明。
          // 只检查已经缩小的画布（最多 512×360），不为原图再分配像素副本。
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
          let alpha = 3
          while (alpha < pixels.length && pixels[alpha] === 0) alpha += 4
          if (alpha >= pixels.length) {
            post({ kind: 'empty' })
            return
          }
          post({ kind: 'thumbnail', uri: canvas.toDataURL('image/png'), width, height })
        }
        post({ kind: 'ready', page: 1, pages: 1 })
      }
      image.onerror = () => {
        clearTimeout(timer)
        fail()
      }
      image.src = url
      document.body.append(image)
      window.addEventListener(
        'pagehide',
        () => {
          clearTimeout(timer)
          release()
          URL.revokeObjectURL(url)
        },
        { once: true },
      )
    }
    if (config.checkBudget) {
      window.__litchImageAuthorize = (allowed) => {
        delete window.__litchImageAuthorize
        if (allowed) decode()
        else {
          clearTimeout(timer)
          fail()
        }
      }
      post({ kind: 'imageInfo', width: info.width, height: info.height })
    } else decode()
  } catch {
    clearTimeout(timer)
    fail()
  }
})()
