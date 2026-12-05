package com.gora.mobile.native.actions

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.MediaStore
import androidx.core.content.FileProvider
import com.facebook.react.bridge.UiThreadUtil
import com.gora.mobile.native.FileUploads
import com.gora.mobile.native.PickedFiles
import kotlinx.serialization.json.*
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** camera.capture ⚠: the system camera takes the shot (the shutter press is the user's confirmation), then the file is uploaded to library/Камера. */
internal object Camera {
    private const val REQUEST = 7431
    private const val DIR = "library/Камера"

    fun capture(env: Env): Outcome {
        val video = (env.str("mode", 10) ?: "photo").lowercase().let { it == "video" || it == "видео" }
        val router = env.router ?: throw Failure("камера недоступна: нет активного экрана Gora")
        if (env.activity == null) throw Failure("откройте Gora на экране телефона, чтобы сделать снимок")
        // The merged manifest may declare CAMERA (QR scanner library): then the camera intent needs the permission granted.
        val declared = try { env.context.packageManager.getPackageInfo(env.context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions?.contains(Manifest.permission.CAMERA) == true } catch (_: Exception) { false }
        if (declared) Permissions.require(env, listOf(Manifest.permission.CAMERA), "камере", "чтобы сделать снимок", "CAMERA")
        val app = env.app
        val dir = File(app.cacheDir, "camera").apply { mkdirs() }
        val name = (if (video) "VID_" else "IMG_") + SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date()) + if (video) ".mp4" else ".jpg"
        val file = File(dir, name)
        val uri = FileProvider.getUriForFile(app, "${app.packageName}.files", file)
        val intent = Intent(if (video) MediaStore.ACTION_VIDEO_CAPTURE else MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION).also { it.clipData = ClipData.newRawUri("", uri) }
        if (env.context.packageManager.queryIntentActivities(intent, 0).isEmpty()) throw Failure("на телефоне нет приложения камеры")
        val latch = CountDownLatch(1); val code = AtomicReference<Int?>(null); val error = AtomicReference<String?>(null)
        UiThreadUtil.runOnUiThread {
            try { router.launch(intent, REQUEST) { result, _ -> code.set(result); latch.countDown() } }
            catch (e: IllegalStateException) { error.set("камера уже используется или нет активного экрана"); latch.countDown() }
            catch (e: Exception) { error.set("не удалось открыть камеру"); latch.countDown() }
        }
        val wait = maxOf(env.remainingMs() - 25_000, 15_000)
        if (!latch.await(wait, TimeUnit.MILLISECONDS)) throw Failure("снимок не сделан: пользователь не вернулся из камеры вовремя")
        error.get()?.let { throw Failure(it) }
        if (code.get() != Activity.RESULT_OK || file.length() <= 0) { file.delete(); throw Failure("пользователь отменил") }

        val picked = PickedFiles.addCameraMedia(file, name, uri, if (video) "video/mp4" else "image/jpeg")
        val uploads = FileUploads.get(app)
        val known = "$DIR/$name"
        val cardOk = card("media", "Камера", if (video) "Видео записано" else "Фото сделано", title = name, subtitle = "Загрузка в «Файлы»", appPackage = Ui.resolvePackage(env.context, Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA)))
        try { uploads.enqueue(DIR, listOf(picked.id)) }
        catch (e: Exception) { return Outcome("Снимок сделан, но загрузить его в «Файлы» не удалось (нет связи с сервером). Файл остался на телефоне", "📷 Снимок сделан, не загружен", obj("path" to null, "uploaded" to false, "local" to name), cardOk, ok = false) }
        var state = "queued"; var path: String? = null
        val end = android.os.SystemClock.elapsedRealtime() + maxOf(env.remainingMs() - 2000, 1000)
        while (android.os.SystemClock.elapsedRealtime() < end) {
            val job = uploads.list().firstOrNull { (it["name"] as? JsonPrimitive)?.content == name }
            state = (job?.get("state") as? JsonPrimitive)?.content ?: "queued"
            if (state == "done") { path = ((job?.get("entry") as? JsonObject)?.get("path") as? JsonPrimitive)?.contentOrNull ?: known; break }
            if (state == "failed" || state == "cancelled") break
            Thread.sleep(400)
        }
        return when (state) {
            "done" -> Outcome("Фото загружено в «Файлы»: $path", "📷 Сохранено в «Файлы» · $name", obj("path" to path, "uploaded" to true), cardOk)
            "failed", "cancelled" -> Outcome("Снимок сделан, но загрузка в «Файлы» не удалась. Её можно повторить в разделе загрузок", "📷 Снимок сделан, загрузка не удалась", obj("path" to null, "uploaded" to false, "local" to name), cardOk, ok = false)
            else -> Outcome("Снимок сделан, загрузка в «Файлы» ещё идёт; файл появится как $known", "📷 Снимок делается… · загрузка идёт", obj("path" to known, "uploaded" to false, "uploading" to true), cardOk)
        }
    }
}
