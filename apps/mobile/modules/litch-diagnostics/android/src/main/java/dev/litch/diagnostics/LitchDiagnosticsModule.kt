package dev.litch.diagnostics

import android.os.Build
import android.util.AtomicFile
import android.util.Log
import androidx.core.content.pm.PackageInfoCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class LitchDiagnosticsModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("LitchDiagnostics")
    Function("metadata") {
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      mapOf(
        "platform" to "android",
        "version" to (info.versionName ?: ""),
        "build" to PackageInfoCompat.getLongVersionCode(info).toString(),
        "model" to Build.MODEL,
        "os" to Build.VERSION.RELEASE,
      )
    }
    Function("read") {
      try {
        file().readFully().toString(Charsets.UTF_8)
      } catch (_: java.io.FileNotFoundException) {
        ""
      }
    }
    Function("write") { json: String, summary: String? ->
      val bytes = json.toByteArray(Charsets.UTF_8)
      require(bytes.size <= 128 * 1024) { "Diagnostic history exceeds local storage limit" }
      val file = file()
      val stream = file.startWrite()
      try {
        stream.write(bytes)
        file.finishWrite(stream)
      } catch (error: Throwable) {
        file.failWrite(stream)
        throw error
      }
      // RN 的原生异常已经收到过滤后的 JS 错误；额外写一条便于筛选的系统日志。
      if (summary != null) Log.e("LitchJSFatal", "Unhandled JS Exception: $summary")
    }
  }

  private fun file() = AtomicFile(File(context.noBackupFilesDir, "litch-diagnostics.json"))
}
