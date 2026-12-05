package com.gora.mobile

import androidx.core.graphics.Insets
import androidx.core.view.WindowInsetsCompat

/**
 * The window insets of the React root. [pad] is the padding the root takes (system bars and cutout, lifted by the keyboard); [forChildren] is what
 * the views below the root are told: the bars and the cutout are consumed (the root already sits inside them), so a WebView far below the status bar
 * does not expose them as env(safe-area-inset-*) to the page. The keyboard (ime) is left untouched.
 */
object RootInsets {
  data class Pad(val left: Int, val top: Int, val right: Int, val bottom: Int)

  fun pad(bars: Insets, keyboardBottom: Int): Pad = Pad(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboardBottom))

  fun forChildren(insets: WindowInsetsCompat): WindowInsetsCompat =
      WindowInsetsCompat.Builder(insets)
          .setInsets(WindowInsetsCompat.Type.systemBars(), Insets.NONE)
          .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
          .build()
}
