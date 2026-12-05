package com.gora.mobile.native

import android.os.SystemClock
import android.util.Log

/**
 * 2.0.0-beta.27: how long the assistant takes from the invoke (the system session's onShow, carried as `shownAt` in the launch intent)
 * to the sheet, the session, the open microphone and the first words. `adb logcat -s GoraAssist` on the owner's phone; no content,
 * no secrets — only step names, milliseconds and states.
 */
object AssistTiming {
    @Volatile private var start = 0L
    private val seen = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    fun begin(shownAt: Long, how: String) {
        start = if (shownAt > 0) shownAt else SystemClock.elapsedRealtime(); seen.clear()
        Log.i("GoraAssist", "invoke via=$how")
    }
    /** Logs a step once per invoke: `+812ms mic-open`. */
    fun mark(step: String, detail: String = "") {
        if (start == 0L || !seen.add(step)) return
        Log.i("GoraAssist", "+${SystemClock.elapsedRealtime() - start}ms $step${if (detail.isEmpty()) "" else " $detail"}")
    }
    fun note(text: String) = Log.i("GoraAssist", text)
}
