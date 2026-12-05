package com.gora.mobile.native.push

import com.gora.mobile.native.waiting.QuietHours
import org.junit.Assert.*
import org.junit.Test

class PushWakeTest {
    private class Env(
        var state: SessionState,
        var live: Boolean = true,
        var snapshot: Boolean = true,
        var quiet: QuietHours = QuietHours(enabled = false),
        var minute: Int = 12 * 60,
    ) : WakeEnv {
        val calls = ArrayList<String>()
        override fun state() = state
        override fun nowMs() = 1_000_000L
        override fun minuteOfDay() = minute
        override fun quiet() = quiet
        override fun ensureLive(timeoutMs: Long): Boolean { calls += "live"; return live }
        override fun awaitSnapshot(sinceMs: Long, timeoutMs: Long): Boolean { calls += "snapshot"; return snapshot }
        override fun flush() { calls += "flush" }
        override fun postGeneric() { calls += "generic" }
        override fun holdGeneric(untilMs: Long) { calls += "hold:$untilMs" }
    }

    @Test fun classifyFollowsTheLock() {
        assertEquals(SessionState.LOCKED, PushWakeLogic.classify(holdsKey = false, hasClient = false, tunnelDropped = false, deviceLocked = false))
        assertEquals(SessionState.LOCKED, PushWakeLogic.classify(holdsKey = true, hasClient = true, tunnelDropped = false, deviceLocked = true))
        assertEquals(SessionState.LIVE, PushWakeLogic.classify(true, true, false, false))
        assertEquals(SessionState.RECOVERABLE, PushWakeLogic.classify(true, true, true, false))
        assertEquals(SessionState.RECOVERABLE, PushWakeLogic.classify(true, false, false, false))
    }

    @Test fun lockedSessionRaisesTheGenericNotificationAndNeverFetches() {
        val env = Env(SessionState.LOCKED)
        assertEquals(PushWakeRunner.Outcome.GENERIC, PushWakeRunner(env).onWake())
        assertEquals(listOf("generic"), env.calls)
    }

    @Test fun reachableSessionFetchesAndRaisesTheDetailedNotifications() {
        for (state in listOf(SessionState.LIVE, SessionState.RECOVERABLE)) {
            val env = Env(state)
            assertEquals(PushWakeRunner.Outcome.DETAILED, PushWakeRunner(env).onWake())
            assertEquals(listOf("live", "snapshot", "flush"), env.calls)
        }
    }

    @Test fun aFailedFetchFallsBackToTheGenericNotification() {
        val noSession = Env(SessionState.RECOVERABLE, live = false)
        assertEquals(PushWakeRunner.Outcome.GENERIC, PushWakeRunner(noSession).onWake())
        assertEquals(listOf("live", "generic"), noSession.calls)
        val noData = Env(SessionState.LIVE, snapshot = false)
        assertEquals(PushWakeRunner.Outcome.GENERIC, PushWakeRunner(noData).onWake())
        assertEquals(listOf("live", "snapshot", "generic"), noData.calls)
    }

    @Test fun atNightTheGenericNotificationWaitsForTheMorning() {
        val night = QuietHours(enabled = true, startMinute = 23 * 60, endMinute = 8 * 60)
        val env = Env(SessionState.LOCKED, quiet = night, minute = 2 * 60)
        assertEquals(PushWakeRunner.Outcome.HELD, PushWakeRunner(env).onWake())
        val held = env.calls.single().removePrefix("hold:").toLong()
        // 06:00 left to 08:00, from the minute boundary of the clock the env reports
        assertEquals(1_000_000L - 1_000_000L % 60_000L + 6 * 60 * 60_000L + 1_000L, held)
        // the same wake in the daytime is posted
        val day = Env(SessionState.LOCKED, quiet = night, minute = 12 * 60)
        assertEquals(PushWakeRunner.Outcome.GENERIC, PushWakeRunner(day).onWake())
    }

    @Test fun genericTextIsTheAgreedSentence() {
        assertEquals("В Gora вас ждёт решение", PushWakeLogic.GENERIC_TEXT)
    }
}
