package dev.litch.images

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Base64OutputStream
import androidx.annotation.RequiresApi
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.IOException
import kotlin.math.max
import kotlin.math.sqrt

// 仅从实际文件头判断转码，系统选择器可能给无扩展名的 content URI、通用 MIME 或错误的文件名。
internal enum class Format { ORIGINAL, JPEG, HEIF, UNKNOWN }

internal fun format(input: InputStream): Format {
  val header = ByteArray(256)
  input.mark(header.size)
  var count = 0
  while (count < header.size) {
    val n = input.read(header, count, header.size - count)
    if (n < 0) break
    if (n == 0) throw IOException()
    count += n
  }
  input.reset()
  val head = String(header, 0, count, Charsets.ISO_8859_1)
  if (head.startsWith("\u00ff\u00d8\u00ff")) return Format.JPEG
  if (head.startsWith("\u0089PNG\r\n\u001a\n") || head.startsWith("GIF87a") ||
    head.startsWith("GIF89a") || (head.startsWith("RIFF") && head.startsWith("WEBP", 8))
  ) return Format.ORIGINAL
  if (count < 16 || !head.startsWith("ftyp", 4)) return Format.UNKNOWN
  // ISO BMFF 的主品牌和兼容品牌（跳过次版本）；AVIF 同样可能声明 mif1。
  val end = minOf(count, java.nio.ByteBuffer.wrap(header).int)
  if (end < 16) return Format.UNKNOWN
  var heif = false
  for (i in 8..end - 4 step 4) {
    if (i == 12) continue
    when (head.substring(i, i + 4).lowercase()) {
      "avif", "avis" -> return Format.UNKNOWN
      "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1" -> heif = true
    }
  }
  return if (heif) Format.HEIF else Format.UNKNOWN
}

// 流式读取，不依赖供应商报的大小；不把原图、缓存副本和完整 base64 同时留在内存。
private fun original(input: InputStream, limit: Int): String? {
  val output = ByteArrayOutputStream()
  Base64OutputStream(output, Base64.NO_WRAP).use { encoder ->
    val buffer = ByteArray(64 * 1024)
    var left = limit
    while (true) {
      val n = input.read(buffer, 0, minOf(left + 1, buffer.size))
      if (n < 0) break
      if (n == 0) throw IOException()
      if (n > left) return null
      encoder.write(buffer, 0, n)
      left -= n
    }
  }
  return output.toString("US-ASCII")
}

@RequiresApi(28)
private fun jpeg(resolver: ContentResolver, uri: Uri, limit: Int): String? {
  // ImageDecoder 在解码时应用方向信息。先要求缩小到约 4 百万像素，再分配软件位图。
  val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
    val (w, h) = info.size.run { width to height }
    val scale = max(1.0, max(max(w, h) / 3072.0, sqrt(w.toDouble() * h / 4_000_000)))
    decoder.setTargetSize(max(1, (w / scale).toInt()), max(1, (h / scale).toInt()))
    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
  }
  try {
    val output = ByteArrayOutputStream()
    for (quality in listOf(90, 75)) {
      output.reset()
      if (!bitmap.compress(Bitmap.CompressFormat.JPEG, quality, output)) throw IOException()
      if (output.size() <= limit) return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
    }
    return null
  } finally {
    bitmap.recycle()
  }
}

private fun displayName(resolver: ContentResolver, uri: Uri): String? {
  if (uri.scheme == "file") return uri.lastPathSegment
  return try {
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(it.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME)) else null
    }
  } catch (_: Exception) {
    null // 拿不到可选名称不影响图片内容
  }
}

internal fun readImage(resolver: ContentResolver, uri: Uri, limit: Int): Map<String, String?> {
  try {
    val data = resolver.openAssetFileDescriptor(uri, "r")?.use { source ->
      source.createInputStream().buffered().use stream@{ input ->
        val type = format(input)
        if (type == Format.UNKNOWN) return mapOf("refused" to "type")
        if (type != Format.HEIF) {
          val raw = if (source.length > limit) null else original(input, limit)
          if (raw != null) return@stream raw
          if (type != Format.JPEG || Build.VERSION.SDK_INT < 28) return mapOf("refused" to "size")
        }
        if (Build.VERSION.SDK_INT < 28) return mapOf("refused" to "read")
        jpeg(resolver, uri, limit) ?: return mapOf("refused" to "size")
      }
    } ?: return mapOf("refused" to "read")
    return mapOf("base64" to data, "fileName" to displayName(resolver, uri))
  } catch (_: Exception) {
    return mapOf("refused" to "read")
  } catch (_: OutOfMemoryError) {
    return mapOf("refused" to "size")
  }
}
