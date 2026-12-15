package dev.litch.images

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

// 只拿系统临时授权的 URI。不要在 Activity 结果回调里查询媒体库、复制原件或解析图片。
private object Library : AppContextActivityResultContract<Int, List<String>?> {
  override fun createIntent(context: Context, input: Int): Intent {
    val request = PickVisualMediaRequest(PickVisualMedia.ImageOnly)
    return if (input == 1) PickVisualMedia().createIntent(context, request)
    else PickMultipleVisualMedia(input).createIntent(context, request)
  }

  override fun parseResult(input: Int, resultCode: Int, intent: Intent?): List<String>? {
    if (resultCode == Activity.RESULT_CANCELED) return null
    val uris = if (input == 1) listOfNotNull(PickVisualMedia().parseResult(resultCode, intent))
    else PickMultipleVisualMedia(input).parseResult(resultCode, intent)
    // 老系统回退到系统文档选择器，可能忽略张数限制；多留一项告知界面超限。
    return uris.take(input + 1).map { if (it.scheme == "content") it.toString() else "" }
  }
}

private object Camera : AppContextActivityResultContract<String, Boolean> {
  override fun createIntent(context: Context, input: String): Intent =
    TakePicture().createIntent(context, Uri.parse(input))

  override fun parseResult(input: String, resultCode: Int, intent: Intent?) =
    TakePicture().parseResult(resultCode, intent)
}

class LitchImagesModule : Module() {
  private lateinit var library: AppContextActivityResultLauncher<Int, List<String>?>
  private lateinit var camera: AppContextActivityResultLauncher<String, Boolean>

  override fun definition() = ModuleDefinition {
    Name("LitchImages")
    RegisterActivityContracts {
      library = registerForActivityResult(Library)
      camera = registerForActivityResult(Camera)
    }
    // 点按后直接交给主线程，避免和其他 Expo 模块的文件操作在默认队列里排队。
    AsyncFunction("select") { room: Int, requestedAt: Double, promise: Promise ->
      val dispatchMs = System.currentTimeMillis() - requestedAt.toLong()
      val launchAt = SystemClock.elapsedRealtime()
      library.launch(room) { uris -> promise.resolve(uris) }
      // 只计到系统启动调用返回；外部选择器何时绘制首帧只有系统知道。
      val launchMs = SystemClock.elapsedRealtime() - launchAt
      Log.i("LitchImages", "picker dispatchMs=$dispatchMs launchCallMs=$launchMs")
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("read") Coroutine { uri: String, limit: Int ->
      val context = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) { readImage(context.contentResolver, Uri.parse(uri), limit) }
    }
    AsyncFunction("capture") Coroutine { limit: Int ->
      val context = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        // 复用 expo-image-picker 的缓存 FileProvider，只有系统相机能按临时授权写这一个文件。
        val file = File.createTempFile("camera-", ".jpg", context.cacheDir)
        try {
          val uri = FileProvider.getUriForFile(context, "${context.packageName}.ImagePickerFileProvider", file)
          val taken = withContext(Dispatchers.Main.immediate) { camera.launch(uri.toString()) }
          if (taken) readImage(context.contentResolver, Uri.fromFile(file), limit) else null
        } finally {
          file.delete()
        }
      }
    }
  }
}
