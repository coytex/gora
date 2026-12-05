package com.gora.mobile

import android.os.Bundle
import android.view.WindowManager
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

/**
 * 2.0.0-beta.2: the system assistant overlay. Started by GoraVoiceSession.startAssistantActivity (assist gesture, Gora as the
 * default digital assistant app) or from inside Gora. Translucent, own task affinity, excluded from recents: it draws a bottom
 * sheet over whatever app is open and never switches to Gora's task. JS component "GoraAssistant" (src/assistant/).
 */
class AssistantActivity : ReactActivity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(null)
    com.gora.mobile.native.AssistTiming.begin(intent?.getLongExtra("shownAt", 0L) ?: 0L, if (intent?.getBooleanExtra("wake", false) == true) "wake" else if (intent?.hasExtra("shownAt") == true) "assist" else "app")
    com.gora.mobile.native.AssistTiming.mark("activity-create")
    com.gora.mobile.native.OwnerRuntime.get(applicationContext).prewarm("activity")
    com.gora.mobile.native.AssistLaunch.set(intent)
    com.gora.mobile.widgets.WidgetsBridge.offerPrefill(intent?.getStringExtra("prefill"))
    showOverWhenWake(intent)
    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    window.statusBarColor = android.graphics.Color.TRANSPARENT
    window.navigationBarColor = android.graphics.Color.TRANSPARENT
    if (android.os.Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    val content = findViewById<android.view.View>(android.R.id.content)
    // The scrim covers the whole screen; only the sheet keeps clear of the navigation bar and the keyboard (padding in JS).
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(0, 0, 0, maxOf(bars.bottom, keyboard.bottom))
      insets
    }
    ViewCompat.requestApplyInsets(content)
  }

  /**
   * 2.0.0-beta.9: the sheet always shows over the lock screen (wake word, widget mic, assist gesture) and runs phone commands
   * there; anything private asks for a device unlock first (JS, LockedAssistant). Only the wake phrase turns the screen on.
   */
  private fun showOverWhenWake(intent: android.content.Intent?) {
    setShowWhenLocked(true)
    if (intent?.getBooleanExtra("wake", false) == true) setTurnScreenOn(true)
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    com.gora.mobile.native.AssistLaunch.set(intent)
    com.gora.mobile.widgets.WidgetsBridge.offerPrefill(intent?.getStringExtra("prefill"))
    // 2.0.0-beta.13: the sheet is already open (a widget chip tapped again): it takes the prefill now, not only on its first mount.
    if (intent.getStringExtra("prefill") != null) com.gora.mobile.NativeEvents.emit("assistPrefill", "1")
    showOverWhenWake(intent)
  }

  override fun onStart() {
    super.onStart()
    com.gora.mobile.native.WakeWord.overlay(this, true)
  }

  override fun onDestroy() {
    com.gora.mobile.native.WakeWord.overlay(this, false)
    // Never leave the phone muted, whatever way the overlay went away (2.0.0-beta.9 EarconGuard).
    com.gora.mobile.native.EarconGuard.restoreNow()
    com.gora.mobile.native.VoskDictation.release()
    super.onDestroy()
  }

  /** An assistant is transient: leaving it (home, another app) closes it instead of keeping a task around. */
  override fun onStop() {
    super.onStop()
    com.gora.mobile.native.WakeWord.overlay(this, false)
    // A device-credential prompt or picker we launched stops this activity too: keep it for that.
    if (!isChangingConfigurations && !com.gora.mobile.native.OwnerRuntime.get(this).externalUiActive) finish()
  }

  override fun finish() {
    super.finish()
    @Suppress("DEPRECATION") overridePendingTransition(0, android.R.anim.fade_out)
  }

  override fun getMainComponentName(): String = "GoraAssistant"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
