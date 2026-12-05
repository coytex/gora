package com.gora.mobile

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.gora.mobile.native.FileUploads
import com.gora.mobile.native.OwnerRuntime
import com.gora.mobile.native.PickedFiles
import java.lang.ref.WeakReference

/**
 * «Отправить в Гору»: Android share sheet target (ACTION_SEND / ACTION_SEND_MULTIPLE, any type). Translucent overlay in its own task, like the
 * assistant; JS component "GoraShare" reads the shared items with filesSharedIn(). The activity outlives its UI while shared files are
 * still being uploaded, because the read grant of a shared content URI ends with the activity that received it.
 */
class ShareActivity : ReactActivity() {
  @Volatile private var visible = false

  override fun onCreate(state: Bundle?) {
    super.onCreate(null)
    window.setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE)   // A-15: server folder and file names are shown
    current = WeakReference(this)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    window.statusBarColor = android.graphics.Color.TRANSPARENT
    window.navigationBarColor = android.graphics.Color.TRANSPARENT
    if (android.os.Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    val content = findViewById<android.view.View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(0, 0, 0, maxOf(bars.bottom, keyboard.bottom))
      insets
    }
    ViewCompat.requestApplyInsets(content)
    if (state?.getBoolean(INGESTED) != true) ingest(intent)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putBoolean(INGESTED, true)
  }

  /** Another share arrived while this activity is alive: take the new items and remount the JS root so it reads them. */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    ingest(intent)
    recreate()
  }

  override fun onStart() { super.onStart(); visible = true }

  override fun onStop() {
    super.onStop()
    visible = false
    if (!isChangingConfigurations && !OwnerRuntime.get(this).externalUiActive && !FileUploads.sharedBusy()) finish()
  }

  override fun onDestroy() {
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  override fun finish() {
    super.finish()
    @Suppress("DEPRECATION") overridePendingTransition(0, android.R.anim.fade_out)
  }

  private fun ingest(intent: Intent?) {
    if (intent == null) return
    val action = intent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
    // D46: a shared text or link (EXTRA_TEXT, no file) is kept for the JS root; a new share replaces the old one.
    @Suppress("DEPRECATION") val hasStream = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) != null
    val hasClipUri = intent.clipData?.let { clip -> (0 until clip.itemCount).any { clip.getItemAt(it).uri != null } } == true
    sharedText = if (action == Intent.ACTION_SEND && !hasStream && !hasClipUri) intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.take(20_000)?.takeIf { it.isNotBlank() } else null
    val uris = LinkedHashSet<Uri>()
    @Suppress("DEPRECATION")
    if (action == Intent.ACTION_SEND) {
      (if (android.os.Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris.add(it) }
    } else {
      (if (android.os.Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris.addAll(it) }
    }
    intent.clipData?.let { clip -> for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) } }
    for (uri in uris.take(200)) try { PickedFiles.add(this, uri, persist = true, shared = true) } catch (_: Exception) {}
  }

  override fun getMainComponentName(): String = "GoraShare"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  companion object {
    private const val INGESTED = "gora.share.ingested"
    @Volatile private var current: WeakReference<ShareActivity>? = null
    /** The text or link of the last share (D46), until the sheet is closed. */
    @Volatile var sharedText: String? = null

    /** JS is done with the sheet: close it, or push it to the background while shared files are still uploading. */
    fun close() {
      val activity = current?.get() ?: return
      if (FileUploads.sharedBusy()) activity.moveTaskToBack(true) else activity.finish()
    }

    /** Upload state changed: a hidden share activity that no longer guards a running upload goes away. */
    fun uploadsChanged() {
      val activity = current?.get() ?: return
      if (activity.visible || FileUploads.sharedBusy()) return
      android.os.Handler(android.os.Looper.getMainLooper()).post { if (!activity.visible && !FileUploads.sharedBusy() && !activity.isFinishing) activity.finish() }
    }
  }
}
