package com.gora.mobile.native

import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * 2.0.0-beta.9: the phone's speech recognizer (Google, Samsung) plays a start/stop "earcon" around every utterance. Gora's
 * assistant is silent: the music, notification and system streams are muted for the whole utterance and unmuted shortly after it
 * ends (the stop tone plays right after the result). Only streams Gora muted itself are unmuted; a watchdog and a persisted
 * marker restore them even if the overlay dies mid-utterance (next process start calls [recover]).
 */
object EarconGuard {
    private const val PREFS = "gora-earcon"
    private const val KEY = "muted"
    private const val TAIL_MS = 700L
    private const val WATCHDOG_MS = 25_000L
    private val STREAMS = intArrayOf(AudioManager.STREAM_MUSIC, AudioManager.STREAM_NOTIFICATION, AudioManager.STREAM_SYSTEM)
    private val main = Handler(Looper.getMainLooper())
    private val muted = mutableSetOf<Int>()
    private var app: Context? = null
    private val restoreTask = Runnable { restoreNow() }

    /** Before startListening: mutes what is audible now. Re-entrant (a second utterance just extends the guard). */
    @Synchronized fun mute(context: Context) {
        val ctx = context.applicationContext; app = ctx
        val audio = ctx.getSystemService(AudioManager::class.java) ?: return
        main.removeCallbacks(restoreTask)
        for (stream in STREAMS) {
            if (stream in muted) continue
            try {
                if (audio.isStreamMute(stream) || audio.getStreamVolume(stream) == 0) continue
                audio.adjustStreamVolume(stream, AudioManager.ADJUST_MUTE, 0)
                muted += stream
            } catch (failure: SecurityException) {
                // Do Not Disturb forbids touching the notification stream without policy access: it is silent anyway.
                Log.i("GoraEarcon", "mute $stream refused")
            } catch (_: RuntimeException) {}
        }
        persist(ctx)
        main.postDelayed(restoreTask, WATCHDOG_MS)
    }

    /** The utterance ended (result, error, cancel): unmute after the stop tone would have played. */
    fun release() { main.removeCallbacks(restoreTask); main.postDelayed(restoreTask, TAIL_MS) }

    /** Unmute at once (spoken answer starting, overlay closing). */
    @Synchronized fun restoreNow() {
        main.removeCallbacks(restoreTask)
        val ctx = app ?: return
        if (muted.isEmpty()) return
        val audio = ctx.getSystemService(AudioManager::class.java)
        for (stream in muted) try { audio?.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, 0) } catch (_: RuntimeException) {}
        muted.clear(); persist(ctx)
    }

    /** Process start: streams left muted by a previous process that died mid-utterance are unmuted. */
    fun recover(context: Context) {
        val ctx = context.applicationContext
        val saved = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "").orEmpty()
        if (saved.isBlank()) return
        val audio = ctx.getSystemService(AudioManager::class.java)
        for (stream in saved.split(',').mapNotNull { it.toIntOrNull() }) try { audio?.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, 0) } catch (_: RuntimeException) {}
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY).apply()
    }

    private fun persist(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, muted.joinToString(",")).commit()

    /** For QA: which streams Gora holds muted right now. */
    @Synchronized fun state(): String = muted.joinToString(",")
}
