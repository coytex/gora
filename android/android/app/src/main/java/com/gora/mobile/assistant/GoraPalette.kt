package com.gora.mobile.assistant

/**
 * Native-panel colours. Source of truth: docs/plan/04-DESIGN-SYSTEM.md §1 (src/theme/tokens.ts, WS-01);
 * duplicated here because the :assistant process never starts React. Keep in sync by hand.
 */
class GoraPalette(
  val background: Int, val pressed: Int, val controlBorder: Int, val ink: Int,
  val textSecondary: Int, val primaryFill: Int, val onPrimaryFill: Int,
)

object GoraPaletteTokens {
  val light = GoraPalette(
    background = 0xFFFFFFFF.toInt(), pressed = 0xFFE9ECF1.toInt(), controlBorder = 0xFF767E89.toInt(), ink = 0xFF1B1D22.toInt(),
    textSecondary = 0xFF5B626C.toInt(), primaryFill = 0xFF1B1D22.toInt(), onPrimaryFill = 0xFFFFFFFF.toInt(),
  )
  val dark = GoraPalette(
    background = 0xFF0F1216.toInt(), pressed = 0xFF262C34.toInt(), controlBorder = 0xFF7A838F.toInt(), ink = 0xFFEBEEF2.toInt(),
    textSecondary = 0xFFA7B0BC.toInt(), primaryFill = 0xFFEBEEF2.toInt(), onPrimaryFill = 0xFF0F1216.toInt(),
  )
}
