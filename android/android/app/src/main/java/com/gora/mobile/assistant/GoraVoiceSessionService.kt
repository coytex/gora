package com.gora.mobile.assistant

import android.app.assist.AssistStructure
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.view.View
import com.gora.mobile.AssistantActivity
import java.io.File

/**
 * Process `:assistant`. 2.0.0-beta.2: Gora as the system digital assistant. On the assist gesture the session waits briefly
 * for the screen context the OS hands over (screenshot + AssistStructure), keeps it only in the app's private cache
 * ([AssistFiles]) — it leaves the phone only if the user taps «Что на экране?» — and opens [AssistantActivity] over the current
 * app via startAssistantActivity (no task switch). The session's own window stays empty and is hidden right away.
 */
class GoraVoiceSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = GoraVoiceSession(this)
}

private class GoraVoiceSession(private val appContext: Context) : VoiceInteractionSession(appContext) {
  private val main = Handler(Looper.getMainLooper())
  private var structure: AssistStructure? = null
  private var screenshot: Bitmap? = null
  private var gotAssist = false
  private var gotScreenshot = false
  private var launched = false
  private var wake = false
  private var shownAt = 0L
  private val fallback = Runnable { launch() }

  override fun onCreateContentView(): View = View(appContext)

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    launched = false; structure = null; screenshot = null
    shownAt = android.os.SystemClock.elapsedRealtime()
    wake = args?.getBoolean("wake", false) == true
    gotAssist = showFlags and SHOW_WITH_ASSIST == 0
    gotScreenshot = showFlags and SHOW_WITH_SCREENSHOT == 0
    AssistFiles.clear(appContext)
    if (gotAssist && gotScreenshot) launch() else main.postDelayed(fallback, 700)
  }

  override fun onHandleAssist(state: AssistState) {
    if (state.isFocused) structure = state.assistStructure
    gotAssist = true
    if (gotScreenshot) launch()
  }

  override fun onHandleScreenshot(bitmap: Bitmap?) {
    screenshot = bitmap
    gotScreenshot = true
    if (gotAssist) launch()
  }

  private fun launch() {
    if (launched) return
    launched = true
    main.removeCallbacks(fallback)
    val hasScreen = AssistFiles.save(appContext, screenshot, structure)
    screenshot = null; structure = null
    startAssistantActivity(Intent(appContext, AssistantActivity::class.java).putExtra("assistScreen", hasScreen).putExtra("wake", wake).putExtra("shownAt", shownAt))
    hide()
  }

  override fun onHide() {
    super.onHide()
    main.removeCallbacks(fallback)
  }
}

/** The assist screen context on disk (app-private cache, shared by the `:assistant` and main processes). */
object AssistFiles {
  private fun dir(context: Context) = File(context.cacheDir, "assist").apply { mkdirs() }
  fun image(context: Context) = File(dir(context), "screen.jpg")
  fun text(context: Context) = File(dir(context), "screen.txt")
  fun clear(context: Context) { image(context).delete(); text(context).delete() }

  /** Downscaled JPEG of the screen and the visible text of the focused app; true when anything was saved. */
  fun save(context: Context, bitmap: Bitmap?, structure: AssistStructure?): Boolean {
    var saved = false
    try {
      if (bitmap != null) {
        val scale = minOf(1f, 1280f / maxOf(bitmap.width, bitmap.height))
        val small = if (scale < 1f) Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt(), (bitmap.height * scale).toInt(), true) else bitmap
        image(context).outputStream().use { small.compress(Bitmap.CompressFormat.JPEG, 80, it) }
        if (small !== bitmap) small.recycle()
        saved = true
      }
      val lines = structure?.let(::visibleText).orEmpty()
      if (lines.isNotBlank()) { text(context).writeText(lines.take(6000)); saved = true }
    } catch (_: Exception) { clear(context); return false }
    return saved
  }

  private fun visibleText(structure: AssistStructure): String {
    val out = LinkedHashSet<String>()
    fun walk(node: AssistStructure.ViewNode) {
      if (node.visibility == View.VISIBLE) {
        node.text?.toString()?.trim()?.takeIf { it.isNotEmpty() && it.length < 2000 }?.let(out::add)
        node.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() && it.length < 300 }?.let(out::add)
        for (index in 0 until node.childCount) walk(node.getChildAt(index))
      }
    }
    for (index in 0 until structure.windowNodeCount) walk(structure.getWindowNodeAt(index).rootViewNode)
    val app = structure.activityComponent?.packageName
    return (listOfNotNull(app?.let { "Приложение: $it" }) + out).joinToString("\n")
  }
}
