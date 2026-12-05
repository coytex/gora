package com.gora.mobile.native.waiting

import android.app.Application
import android.util.Log
import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.SubscriptionObserver
import com.gora.mobile.native.OwnerRuntime
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.io.Closeable
import java.time.LocalTime
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Subscribes `waiting.onChange` natively over the already-open owner tunnel (so it works while JS is idle) and feeds the snapshots to
 * [WaitingDecider]. Started when the owner session connects, stopped when it locks / disconnects / is revoked (OwnerRuntime). While
 * the session is locked or dead the phone is woken by UnifiedPush instead (native/push/PushWake).
 * Logcat tag `GoraWaiting`: counts and codes only, never texts.
 */
object WaitingWatcher {
    const val TAG = "GoraWaiting"
    /** Shared background pool for notification actions (network under goAsync). */
    val io = Executors.newCachedThreadPool { r -> Thread(r, "gora-waiting-io").apply { isDaemon = true } }
    private val exec = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "gora-waiting").apply { isDaemon = true } }
    private var app: Application? = null
    private var decider: WaitingDecider? = null
    private var subscription: Closeable? = null
    private var subscribedTo: OwnerClient? = null
    private var retry: ScheduledFuture<*>? = null
    private var timer: ScheduledFuture<*>? = null
    private var retryMs = RETRY_MIN
    @Volatile private var wanted = false
    /** When the last `waiting.onChange` snapshot was handled (epoch ms); the push wake-up waits for one. */
    @Volatile var lastSnapshotAt = 0L; private set
    /** A `waiting.onChange` subscription is open right now. */
    val subscribed get() = subscription != null
    /** Raise what is due without waiting for the batching window (a wake-up must not depend on the process living another 20 s). Quiet hours still apply. */
    fun flushNow() {
        try {
            exec.submit {
                val application = app ?: return@submit
                val d = decider ?: return@submit
                apply(d.evaluate(maxOf(System.currentTimeMillis(), d.windowEndMs() ?: 0L), WaitingStore.quiet(application), minuteOfDay()))
            }.get(5, TimeUnit.SECONDS)
        } catch (_: Throwable) {}
    }

    /** Idempotent: also called on every internal reconnect of the session (a new client is subscribed again). */
    fun start(application: Application) { exec.execute { try { startOn(application) } catch (failure: Throwable) { Log.i(TAG, "start failed ${failure.javaClass.simpleName}") } } }
    fun stop() { exec.execute { stopOn() } }
    /** Re-evaluate now (quiet hours changed, alarm fired). */
    fun poke() { exec.execute { try { evaluate() } catch (_: Throwable) {} } }
    /** The enrollment was erased: forget everything and take our notifications down. */
    fun forget() { exec.execute { stopOn(); app?.let { WaitingStore.clear(it); WaitingNotifications.cancelAll(it) }; decider = null } }

    private fun startOn(application: Application) {
        app = application; wanted = true
        if (decider == null) decider = WaitingDecider(WaitingStore.notified(application), WaitingStore.held(application))
        val client = OwnerRuntime.peek()?.session?.client ?: return
        if (subscribedTo === client && subscription != null) { evaluate(); return }
        closeSubscription()
        try {
            subscription = client.subscribe("waiting.onChange", JsonObject(emptyMap()), object : SubscriptionObserver {
                override fun onData(data: JsonElement) { exec.execute { snapshot(client, data) } }
                override fun onComplete() { exec.execute { lost(client, null) } }
                override fun onFailure(code: String) { exec.execute { lost(client, code) } }
            })
            subscribedTo = client
            Log.i(TAG, "subscribed")
        } catch (failure: Exception) {
            Log.i(TAG, "subscribe refused ${(failure as? com.gora.mobile.live.ProtocolFailure)?.code ?: failure.javaClass.simpleName}")
            scheduleRetry()
        }
    }
    private fun stopOn() {
        wanted = false
        retry?.cancel(false); retry = null
        timer?.cancel(false); timer = null
        closeSubscription()
        app?.let { WaitingAlarmReceiver.cancel(it) }
        Log.i(TAG, "stopped")
    }
    private fun closeSubscription() { try { subscription?.close() } catch (_: Exception) {}; subscription = null; subscribedTo = null }
    private fun lost(client: OwnerClient, code: String?) {
        if (subscribedTo !== client) return
        subscription = null; subscribedTo = null
        Log.i(TAG, "stream closed code=${code ?: "none"}")
        if (code == "UNAUTHORIZED" || code == "FORBIDDEN" || code == "PROTOCOL_VERSION") return
        if (wanted) scheduleRetry()
    }
    private fun scheduleRetry() {
        retry?.cancel(false)
        val application = app ?: return
        retry = exec.schedule({ if (wanted) try { startOn(application) } catch (_: Throwable) {} }, retryMs, TimeUnit.MILLISECONDS)
        retryMs = minOf(retryMs * 2, RETRY_MAX)
    }
    private fun snapshot(client: OwnerClient, data: JsonElement) {
        if (subscribedTo !== client) return
        val snap = WaitingWire.snapshot(data) ?: return
        retryMs = RETRY_MIN
        val d = decider ?: return
        Log.i(TAG, "snapshot seq=${snap.seq} items=${snap.items.size} blocked=${snap.blocked}")
        apply(d.onSnapshot(snap, System.currentTimeMillis(), WaitingStore.quiet(app ?: return), minuteOfDay()))
        lastSnapshotAt = System.currentTimeMillis()
    }
    private fun evaluate() {
        val application = app ?: return
        val d = decider ?: return
        apply(d.evaluate(System.currentTimeMillis(), WaitingStore.quiet(application), minuteOfDay()))
    }
    private fun apply(outcome: Outcome) {
        val application = app ?: return
        val d = decider ?: return
        for (action in outcome.actions) {
            Log.i(TAG, "post ${action.javaClass.simpleName}")
            try { WaitingNotifications.apply(application, action) } catch (failure: Exception) { Log.i(TAG, "post failed ${failure.javaClass.simpleName}") }
        }
        WaitingStore.save(application, d.notified, d.held)
        timer?.cancel(false); timer = null
        WaitingAlarmReceiver.cancel(application)
        val wake = outcome.wakeAtMs ?: return
        val delay = wake - System.currentTimeMillis()
        if (delay <= 90_000L) timer = exec.schedule({ try { evaluate() } catch (_: Throwable) {} }, maxOf(delay, 0L) + 50L, TimeUnit.MILLISECONDS)
        else WaitingAlarmReceiver.schedule(application, wake)
    }
    private fun minuteOfDay(): Int { val t = LocalTime.now(); return t.hour * 60 + t.minute }

    private const val RETRY_MIN = 5_000L
    private const val RETRY_MAX = 60_000L
}
