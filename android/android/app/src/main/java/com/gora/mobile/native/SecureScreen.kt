package com.gora.mobile.native

import android.view.Window
import android.view.WindowManager

/**
 * N4: Android's `FLAG_SECURE` for the app window. There is a BASE state and a temporary request on top of it:
 *  - [base]: true everywhere except a debuggable build opened with a fixture deep link (QA needs screencap there). In release it is always true.
 *  - [requested]: JS asks for the flag while a screen shows a secret (`gora/secure-screen.ts` counts the screens, 0 to 1 and back).
 * The window is secure when either is set, so giving the request back (or an unbalanced `setSecureScreen(false)`) can never drop the
 * base flag for good (A-12). MainActivity re-applies the state on every resume.
 */
object SecureScreen {
    const val FLAG = WindowManager.LayoutParams.FLAG_SECURE
    @Volatile var base: Boolean = true
    @Volatile var requested: Boolean = false

    /** Whether the window must be secure: the base state or an active request. */
    fun secure(base: Boolean, requested: Boolean): Boolean = base || requested
    /** The window flags after the change: only `FLAG_SECURE` differs. */
    fun flagsFor(current: Int, enabled: Boolean): Int = if (enabled) current or FLAG else current and FLAG.inv()
    /** JS request on/off; the window keeps the base flag whatever is asked. */
    fun request(window: Window, enabled: Boolean) { requested = enabled; sync(window) }
    /** MainActivity: a new base (fixture launch or not); the pending request stays. */
    fun setBase(window: Window, secureBase: Boolean) { base = secureBase; sync(window) }
    fun sync(window: Window) { window.setFlags(flagsFor(window.attributes.flags, secure(base, requested)), FLAG) }
}
