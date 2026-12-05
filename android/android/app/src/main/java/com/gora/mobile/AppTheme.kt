package com.gora.mobile

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import androidx.core.view.WindowCompat

/** Light/dark/system preference shared by the native window and the JS palette. */
object AppTheme {
    /** Defaults before JavaScript has said its palette (first start): the light and dark `bg` of src/theme.ts. */
    private val LIGHT = Color.parseColor("#FBFAF8")
    private val DARK = Color.parseColor("#0E0E10")
    /** The JS palette `bg` per scheme, remembered so the next cold start paints the bars right before JS runs. */
    fun canvas(context: Context, dark: Boolean): Int = context.getSharedPreferences("ui", Context.MODE_PRIVATE).getInt(if (dark) "canvas_dark" else "canvas_light", if (dark) DARK else LIGHT)
    fun setCanvas(context: Context, dark: Boolean, color: Int) { context.getSharedPreferences("ui", Context.MODE_PRIVATE).edit().putInt(if (dark) "canvas_dark" else "canvas_light", color).apply() }
    fun preference(context: Context): String = context.getSharedPreferences("ui", Context.MODE_PRIVATE).getString("theme", "system") ?: "system"
    fun setPreference(context: Context, value: String) { require(value in listOf("system", "light", "dark")); context.getSharedPreferences("ui", Context.MODE_PRIVATE).edit().putString("theme", value).apply() }
    /** A fixture deep link (debug builds) can force a scheme for this process only; JS resolves the same value. */
    @Volatile var override: String? = null
    fun isDark(context: Context): Boolean = when (override ?: preference(context)) {
        "dark" -> true; "light" -> false
        else -> (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    }
    /** Paints the window behind the system bars and picks matching bar icon colours. */
    fun apply(activity: Activity) {
        val dark = isDark(activity); val color = canvas(activity, dark)
        val window = activity.window
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        // Three-button navigation: without this the system paints its own light scrim over the transparent bar.
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            window.isNavigationBarContrastEnforced = false
            window.isStatusBarContrastEnforced = false
        }
        window.decorView.setBackgroundColor(color)
        activity.findViewById<android.view.View>(android.R.id.content)?.setBackgroundColor(color)
        WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply { isAppearanceLightStatusBars = !dark; isAppearanceLightNavigationBars = !dark }
    }
}
