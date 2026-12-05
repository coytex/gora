package com.gora.mobile.native

import org.junit.Assert.*
import org.junit.Test

class SecureScreenTest {
    @Test fun settingTheFlagKeepsTheOtherWindowFlags() {
        val other = 0x0000_0400 or 0x0100_0000
        assertEquals(other or SecureScreen.FLAG, SecureScreen.flagsFor(other, true))
        assertEquals(other, SecureScreen.flagsFor(other or SecureScreen.FLAG, false))
    }
    @Test fun settingTwiceOrClearingTwiceChangesNothing() {
        assertEquals(SecureScreen.FLAG, SecureScreen.flagsFor(SecureScreen.FLAG, true))
        assertEquals(0, SecureScreen.flagsFor(0, false))
    }
    @Test fun theFlagIsAndroidsFlagSecure() {
        assertEquals(0x2000, SecureScreen.FLAG)
    }
    @Test fun theBaseFlagSurvivesGivingTheRequestBack() {
        // A-12: release base is always secure; a secret screen on/off (or an unbalanced off) never leaves the window open.
        assertTrue(SecureScreen.secure(base = true, requested = false))
        assertTrue(SecureScreen.secure(base = true, requested = true))
        assertTrue(SecureScreen.secure(base = false, requested = true))
        // Only a debug fixture launch has no base, and only then the flag is off while nothing is requested.
        assertFalse(SecureScreen.secure(base = false, requested = false))
    }
}
