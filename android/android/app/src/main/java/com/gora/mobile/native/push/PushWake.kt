package com.gora.mobile.native.push

import android.app.Application
import android.content.Context
import android.os.PowerManager
import android.util.Log
import com.gora.mobile.native.OwnerRuntime
import com.gora.mobile.native.waiting.WaitingAlarmReceiver
import com.gora.mobile.native.waiting.WaitingNotifications
import com.gora.mobile.native.waiting.WaitingStore
import com.gora.mobile.native.waiting.WaitingWatcher
import java.time.LocalTime

/**
 * The phone side of a wake-up (a content-free UnifiedPush message, see [GoraPushService]). Runs the decisions of [PushWakeRunner] on the
 * real session. Logcat tag GoraPush: states and counts only.
 */
class PushWake(private val app: Application) : WakeEnv {
    override fun state(): SessionState {
        val runtime = OwnerRuntime.peek() ?: return SessionState.LOCKED
        val s = runtime.session
        val locked = app.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked == true
        return PushWakeLogic.classify(s.holdsKey, s.client != null, s.tunnelDropped, locked)
    }
    override fun nowMs() = System.currentTimeMillis()
    override fun minuteOfDay(): Int { val t = LocalTime.now(); return t.hour * 60 + t.minute }
    override fun quiet() = WaitingStore.quiet(app)
    private fun live(): Boolean { val s = OwnerRuntime.peek()?.session ?: return false; return s.client != null && !s.tunnelDropped }

    override fun ensureLive(timeoutMs: Long): Boolean {
        val runtime = OwnerRuntime.peek() ?: return false
        if (!live()) runtime.prewarm("push")
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!live()) {
            if (System.currentTimeMillis() >= deadline) return false
            Thread.sleep(200)
        }
        return true
    }
    private var subscribedBefore = false
    override fun awaitSnapshot(sinceMs: Long, timeoutMs: Long): Boolean {
        WaitingWatcher.start(app)
        val deadline = System.currentTimeMillis() + timeoutMs
        while (WaitingWatcher.lastSnapshotAt < sinceMs) {
            if (subscribedBefore) return true
            if (System.currentTimeMillis() >= deadline) return false
            Thread.sleep(100)
        }
        return true
    }
    override fun flush() { WaitingWatcher.flushNow() }
    override fun postGeneric() { WaitingNotifications.generic(app) }
    override fun holdGeneric(untilMs: Long) { PushStore.setHeldUntil(app, untilMs); WaitingAlarmReceiver.schedule(app, untilMs) }

    companion object {
        const val TAG = "GoraPush"
        /** A message arrived. Blocks up to ~30 s on the calling (binder) thread: the process is allowed to run while a push is handled. */
        fun handle(context: Context) {
            val app = context.applicationContext as Application
            val lock = try { app.getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gora:push")?.apply { setReferenceCounted(false); acquire(35_000L) } } catch (_: Exception) { null }
            try {
                val env = PushWake(app)
                env.subscribedBefore = WaitingWatcher.subscribed && env.live()
                val state = env.state()
                val outcome = PushWakeRunner(env).onWake()
                Log.i(TAG, "wake state=$state outcome=$outcome")
            } catch (failure: Throwable) {
                Log.i(TAG, "wake failed ${failure.javaClass.simpleName}")
            } finally { try { if (lock?.isHeld == true) lock.release() } catch (_: Exception) {} }
        }
        /** The alarm of a night-held generic notification fired (or quiet hours changed): try again now. */
        fun releaseHeld(context: Context) {
            if (PushStore.heldUntil(context) <= 0L) return
            if (PushStore.heldUntil(context) > System.currentTimeMillis() + 1_000L) return
            PushStore.setHeldUntil(context, 0L)
            WaitingWatcher.io.execute { handle(context) }
        }
    }
}
