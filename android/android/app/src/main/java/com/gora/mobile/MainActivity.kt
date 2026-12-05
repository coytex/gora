package com.gora.mobile

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.Bundle
import android.view.WindowManager
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    applySecureFlag(intent)
    com.gora.mobile.native.ReminderNotifications.handleLaunch(intent)
    com.gora.mobile.native.waiting.WaitingNotifications.handleLaunch(intent)
    val content = findViewById<android.view.View>(android.R.id.content)
    // Edge-to-edge: the app owns the system-bar areas, painted with the app canvas.
    WindowCompat.setDecorFitsSystemWindows(window, false)
    AppTheme.apply(this)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      // As in the CRM app: the React root sits inside the system bars and is lifted by the keyboard
      // (adjustResize is a no-op edge-to-edge); the bar areas show the themed window background.
      val pad = RootInsets.pad(bars, keyboard.bottom)
      view.setPadding(pad.left, pad.top, pad.right, pad.bottom)
      // The bars are applied once, here: below the root they read as zero (a site in a WebView must not get a status-bar band as safe-area-inset-top).
      RootInsets.forChildren(insets)
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun onResume() {
    super.onResume()
    // Whatever a secret screen did to the flag, the base state comes back (A-12).
    com.gora.mobile.native.SecureScreen.sync(window)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    applySecureFlag(intent)
    com.gora.mobile.native.ReminderNotifications.handleLaunch(intent)
    com.gora.mobile.native.waiting.WaitingNotifications.handleLaunch(intent)
  }

  /**
   * Screens can show private data: no screenshots, no recents thumbnails. The only exception is a debuggable build
   * opened with a fixture deep link (gora-mobile://fixture/...): it shows test data, and QA needs screencap.
   * Release builds always keep FLAG_SECURE (not debuggable there): SecureScreen keeps the base state, re-applied on resume and by every launch.
   */
  private fun applySecureFlag(intent: Intent?) {
    val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    val data = intent?.data
    val fixture = debuggable && data != null && data.scheme == "gora-mobile" && data.host == "fixture"
    com.gora.mobile.native.SecureScreen.setBase(window, !fixture)
    // The fixture link carries ?theme=light|dark that JS honours; system bars must follow the same scheme.
    AppTheme.override = if (fixture) data?.getQueryParameter("theme")?.takeIf { it == "light" || it == "dark" } else null
    AppTheme.apply(this)
  }

  override fun onConfigurationChanged(config: android.content.res.Configuration) {
    super.onConfigurationChanged(config)
    AppTheme.apply(this)
  }

  /** Name of the main component registered from JavaScript (app.json "name"). */
  override fun getMainComponentName(): String = "GoraMobile"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
