package com.gora.mobile

import androidx.core.graphics.Insets
import org.junit.Assert.assertEquals
import org.junit.Test

class RootInsetsTest {
  @Test fun rootTakesTheBarsAndTheKeyboardLiftsTheBottom() {
    val bars = Insets.of(0, 80, 0, 48)
    assertEquals(RootInsets.Pad(0, 80, 0, 48), RootInsets.pad(bars, 0))
    assertEquals(RootInsets.Pad(0, 80, 0, 700), RootInsets.pad(bars, 700))
    assertEquals(RootInsets.Pad(12, 0, 12, 0), RootInsets.pad(Insets.of(12, 0, 12, 0), 0))
  }
}
