package com.gora.mobile.native.push

import com.gora.mobile.native.waiting.QuietHours

/**
 * UnifiedPush wake-up, the decisions with no Android in it (JVM tests: PushWakeTest). The push message carries nothing readable: when it
 * arrives the phone either fetches what waits through its own session and raises the normal detailed notifications (the session is
 * unlocked or can be reopened without a prompt), or, when the session is locked or the fetch fails, raises ONE generic notification.
 * Quiet hours decide on the phone: a generic notification at night is held until the morning.
 */
enum class SessionState { LIVE, RECOVERABLE, LOCKED }

sealed class Fallback {
    object Post : Fallback()
    data class Hold(val untilMs: Long) : Fallback()
}

object PushWakeLogic {
    const val GENERIC_TEXT = "В Gora вас ждёт решение"
    const val FETCH_TIMEOUT_MS = 15_000L
    const val SNAPSHOT_TIMEOUT_MS = 10_000L

    /** The key is in RAM only while unlocked: a device lock, the idle lock or a killed process leaves nothing to fetch with. */
    fun classify(holdsKey: Boolean, hasClient: Boolean, tunnelDropped: Boolean, deviceLocked: Boolean): SessionState = when {
        deviceLocked || !holdsKey -> SessionState.LOCKED
        hasClient && !tunnelDropped -> SessionState.LIVE
        else -> SessionState.RECOVERABLE
    }

    fun canFetch(state: SessionState) = state != SessionState.LOCKED

    fun fallback(quiet: QuietHours, minuteOfDay: Int, nowMs: Long): Fallback =
        if (quiet.isQuiet(minuteOfDay)) Fallback.Hold(nowMs - nowMs % 60_000L + quiet.minutesUntilEnd(minuteOfDay) * 60_000L + 1_000L) else Fallback.Post
}

/** What the runner needs from the phone; the real one is [PushWake], tests pass a fake. */
interface WakeEnv {
    fun state(): SessionState
    fun nowMs(): Long
    fun minuteOfDay(): Int
    fun quiet(): QuietHours
    /** Starts reopening the session if needed and waits until it is live; false on timeout. */
    fun ensureLive(timeoutMs: Long): Boolean
    /** Waits for the first `waiting.onChange` snapshot at or after [sinceMs] (true at once when a subscription was already delivering). */
    fun awaitSnapshot(sinceMs: Long, timeoutMs: Long): Boolean
    /** Raises the notifications of what arrived without waiting for the batching window (quiet hours still apply). */
    fun flush()
    fun postGeneric()
    fun holdGeneric(untilMs: Long)
}

class PushWakeRunner(private val env: WakeEnv) {
    enum class Outcome { DETAILED, GENERIC, HELD }

    fun onWake(): Outcome {
        if (!PushWakeLogic.canFetch(env.state())) return fallbackWaiting()
        val since = env.nowMs()
        if (!env.ensureLive(PushWakeLogic.FETCH_TIMEOUT_MS)) return fallbackWaiting()
        if (!env.awaitSnapshot(since, PushWakeLogic.SNAPSHOT_TIMEOUT_MS)) return fallbackWaiting()
        env.flush()
        return Outcome.DETAILED
    }

    private fun fallbackWaiting(): Outcome = when (val f = PushWakeLogic.fallback(env.quiet(), env.minuteOfDay(), env.nowMs())) {
        Fallback.Post -> { env.postGeneric(); Outcome.GENERIC }
        is Fallback.Hold -> { env.holdGeneric(f.untilMs); Outcome.HELD }
    }
}
