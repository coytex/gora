package com.gora.mobile.native

import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import android.graphics.BitmapFactory
import android.os.Bundle
import android.util.Log
import android.os.Handler
import android.os.Looper
import com.gora.mobile.NativeEvents
import com.gora.mobile.native.locked.LockedAssistant
import java.util.concurrent.atomic.AtomicInteger

/**
 * Lock policy (2.0.0-beta.7): while unlocked a foreground service ([SessionKeepAliveService]) stops Android from freezing the process, so
 * the tunnel survives app switching and the PIN is asked only after a device lock (screen off → keyguard engaged) or [idleLockMs] without
 * the app in front. A dropped tunnel is rebuilt silently when the Keystore allows it.
 *
 * Process singleton (like CallCoordinator in the CRM app): the session survives ReactHost reloads (theme change).
 * Locks [idleLockMs] after the React activity stops; while a system picker / device-credential prompt we launched is on screen the lock waits up to [deferredLockMs].
 * Coming back before the timer fires cancels it.
 */
class OwnerRuntime private constructor(private val app:Application) {
    /** Logcat tag GoraOwner: operation names, epochs and error codes only; never tokens, keys, codes, paths of files or message text. */
    val session=SessionOwner(AndroidSessionPlatform(app),EventSink {name,json->NativeEvents.emit(name,json)},log={Log.i("GoraOwner",it)})
    val imageBounds=ImageBounds {bytes->
        val options=BitmapFactory.Options().apply {inJustDecodeBounds=true}
        BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)
        if(options.outWidth>0 && options.outHeight>0) options.outWidth to options.outHeight else null
    }
    /** Downscale + JPEG re-encode until the bytes fit [budget]: longer side 1600→640 px, quality 82→45. */
    val imageShrinker=ImageShrinker {bytes,budget->
        val probe=BitmapFactory.Options().apply {inJustDecodeBounds=true}
        BitmapFactory.decodeByteArray(bytes,0,bytes.size,probe)
        if(probe.outWidth<=0 || probe.outHeight<=0) return@ImageShrinker null
        var sample=1;while(maxOf(probe.outWidth,probe.outHeight)/(sample*2)>=1600) sample*=2
        val decoded=BitmapFactory.decodeByteArray(bytes,0,bytes.size,BitmapFactory.Options().apply {inSampleSize=sample}) ?: return@ImageShrinker null
        var result:ByteArray?=null
        try {
            loop@ for(side in intArrayOf(1600,1280,1024,800,640)) {
                val scale=minOf(1f,side.toFloat()/maxOf(decoded.width,decoded.height))
                val bitmap=if(scale<1f) android.graphics.Bitmap.createScaledBitmap(decoded,(decoded.width*scale).toInt().coerceAtLeast(1),(decoded.height*scale).toInt().coerceAtLeast(1),true) else decoded
                try {
                    for(quality in intArrayOf(82,68,55,45)) {
                        val out=java.io.ByteArrayOutputStream()
                        bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG,quality,out)
                        if(out.size()<=budget) {result=out.toByteArray();break@loop}
                    }
                } finally {if(bitmap!==decoded) bitmap.recycle()}
            }
        } finally {decoded.recycle()}
        result
    }
    val chat=ChatSessionOwner(session,imageBounds=imageBounds,imageShrinker=imageShrinker,deviceContext={DeviceContext.build(app,consumeVoice=true)},freshDeviceContext={DeviceContext.build(app)})
    /** The lock-screen assistant credential + runner (add-locked-assistant-token). */
    val locked=LockedAssistant(app,session)
    private val main=Handler(Looper.getMainLooper())
    /** 2.0.0-beta.8: spoken answers (TextToSpeech created on first use). */
    /** 2.0.0-beta.13: who serves the voice endpoints: the session while unlocked, the lock-screen token over its own tunnel while locked. Blocking. */
    init {com.gora.mobile.live.VoiceTiming.sink={android.util.Log.i("GoraVoiceTiming",it)}}
    fun voiceClient():com.gora.mobile.live.OwnerClient? =
        if(app.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked==true) locked.voiceClient() else try {session.live()} catch(_:Exception) {null}
    /** Blocks up to [timeoutMs] while a connect/restore is in flight (or about to start), then returns [voiceClient]. */
    fun awaitVoiceClient(timeoutMs:Long):com.gora.mobile.live.OwnerClient? {
        val deadline=android.os.SystemClock.elapsedRealtime()+timeoutMs;val grace=android.os.SystemClock.elapsedRealtime()+1_500L
        while(true) {
            if(voiceReady()) return voiceClient().also {AssistTiming.mark("asr-client","waited")}
            val now=android.os.SystemClock.elapsedRealtime()
            if(now>=deadline || (now>=grace && !session.connectingNow)) {AssistTiming.mark("asr-client","none");return null}
            Thread.sleep(100)
        }
    }
    /** The device is unlocked and the session can be brought back without a prompt being certain (it may still need one). */
    fun reconnectable():Boolean = app.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked!=true && (session.client!=null || session.connectingNow || lastConnectedAt>0L)
    @Volatile private var lastConnectedAt=0L
    /**
     * 2.0.0-beta.27 «Ok Google» lag/«авторизуйтесь»: a device lock (or the 30-min idle lock) ends the session, and the Keystore key may
     * be used without a prompt only ~30 s after the phone was unlocked. Reconnect right when the phone is unlocked (USER_PRESENT) and
     * when the assist gesture starts, silently: a key that needs a prompt fails quietly here and the sheet asks as before.
     */
    fun prewarm(why:String) {
        if(session.client!=null && !session.tunnelDropped) {AssistTiming.mark("session","live");return}
        if(app.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked==true) return
        if(lastConnectedAt==0L) return            // never connected in this process: the app/sheet connects with its own flow
        if(session.tunnelDropped) {session.recoverTunnelAsync();return}
        session.onForeground()
        // Not on screen: the idle lock still ends this session after 30 min, as for any session left in the background.
        if(!resumed) main.post {if(!resumed) {main.removeCallbacks(backgroundLock);main.postDelayed(backgroundLock,idleLockMs)}}
        session.task("restore",connecting=true,done={code->
            com.gora.mobile.native.AssistTiming.note("prewarm $why ${code ?: "ok"}")
            if(code==null) AssistTiming.mark("session","prewarmed")
        }) {owner->session.restoreConnection(owner)}
    }
    /** Cheap (no network) check of the same. */
    fun voiceReady():Boolean =
        if(app.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked==true) locked.voiceReady() else try {session.live();true} catch(_:Exception) {false}
    val speech:SpeechOutput by lazy {SpeechOutput(app,client={voiceClient()},voiceReady={voiceReady()})}
    init {
        // A-10/A-11: FIRST connect hook: caches and reminders of another identity are wiped before anything below (reminder queue flush) runs.
        session.onConnect {session.client?.identity?.let {ServerBoundCaches.bind(app,it)}}
        session.onConnect {lastConnectedAt=System.currentTimeMillis();Thread({try {val live=session.live();com.gora.mobile.native.voice.ServerAsr.refreshStreaming(live);com.gora.mobile.live.ServerRouting.refresh(live)} catch(_:Exception) {}},"gora-asr-caps").apply {isDaemon=true}.start();AssistTiming.mark("session","connected");ReminderNotifications.flushQueueAsync(app);com.gora.mobile.native.waiting.WaitingWatcher.start(app);main.post {ensureKeepAlive()};locked.onConnected()}
        // Hooks also fire on every internal reconnect; re-check shortly after so a restore does not flap the service.
        session.onForget {com.gora.mobile.native.waiting.WaitingWatcher.forget()}
        session.onForget {ServerBoundCaches.forget(app);FileUploads.peek()?.dropAll()}
        session.onConnect {com.gora.mobile.native.push.PushRegistration.onConnected(app)}
        session.onBeforeRevoke {client->com.gora.mobile.native.push.PushRegistration.beforeRevoke(app,client)}
        session.onForget {com.gora.mobile.native.push.PushRegistration.forget(app)}
        session.onDisconnect {main.postDelayed({if(session.client==null) stopKeepAlive()},1500L)}
    }
    private val externalUi=AtomicInteger(0)
    private val deferredLock=Runnable {if(externalUi.get()>0) {externalUi.set(0);session.lock(reason="idle")}}
    // A running file upload keeps the session (tunnel + key in RAM) alive in the background; it is re-checked every 30 s.
    private val backgroundLock:Runnable=Runnable {if(!resumed) {if(FileUploads.busy()) main.postDelayed(backgroundLock,30_000L) else session.lock(reason="idle")}}
    @Volatile var resumed=false;private set
    private val resumeWaiters=java.util.concurrent.CopyOnWriteArrayList<()->Unit>()

    // ---- keep-alive service, device-lock detection, silent tunnel recovery --------------------------------------------------
    private val keyguard=app.getSystemService(KeyguardManager::class.java)
    private val deviceSecure get()=keyguard?.isDeviceSecure==true
    /** Foreground-service start is only allowed while an activity is visible; refusals are swallowed inside [SessionKeepAliveService.start]. */
    private fun ensureKeepAlive() {
        if(session.client==null || !resumed) return
        SessionKeepAliveService.start(app)
        main.removeCallbacks(tunnelWatch);main.postDelayed(tunnelWatch,tunnelWatchMs)
    }
    private fun stopKeepAlive() {
        com.gora.mobile.native.waiting.WaitingWatcher.stop()
        main.removeCallbacks(tunnelWatch)
        if(SessionKeepAliveService.running) Log.i("GoraOwner","keepalive stop requested")
        SessionKeepAliveService.stop(app)
    }
    /** Lock requested from the keep-alive notification. */
    fun lockFromUser() {main.post {session.lock(stayForeground=resumed,reason="user");cancelDevicePoll();stopKeepAlive()}}
    /**
     * A device lock always ends the session (tunnel, client, RAM vault key), as in beta.9. The lock-screen sheet never uses it: its
     * server turns go through [locked] (a second, non-auth-bound tunnel key + the sub-chat-bound `gla_` token, see LockedRunner.kt).
     */
    private fun lockForDevice() {
        cancelDevicePoll()
        session.lock(reason="device-locked");stopKeepAlive()
    }
    private var lastRecovery=0L
    private val tunnelWatch:Runnable=Runnable {
        if(session.client==null) return@Runnable
        if(session.tunnelDropped && !session.recoveryScheduled && System.currentTimeMillis()-lastRecovery>=recoveryRetryMs) {lastRecovery=System.currentTimeMillis();session.recoverTunnelAsync()}
        main.postDelayed(tunnelWatch,tunnelWatchMs)
    }
    private var pollUntil=0L
    private var wakeLock:PowerManager.WakeLock?=null
    /** After SCREEN_OFF the device may lock later ("lock after" setting): poll isDeviceLocked every 5 s for up to 15 minutes. */
    private val devicePoll:Runnable=Runnable {
        if(!session.holdsKey || !deviceSecure) {cancelDevicePoll();return@Runnable}
        if(keyguard?.isDeviceLocked==true) {lockForDevice();return@Runnable}
        if(SystemClock.elapsedRealtime()<pollUntil) main.postDelayed(devicePoll,devicePollMs) else cancelDevicePoll()
    }
    private fun startDevicePoll() {
        if(!session.holdsKey || !deviceSecure) return
        pollUntil=SystemClock.elapsedRealtime()+devicePollWindowMs
        // Timers pause while the CPU sleeps; a bounded wake lock keeps the 5 s poll honest during the 15-minute window.
        try {
            if(wakeLock==null) wakeLock=app.getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"gora:devicelock")?.apply {setReferenceCounted(false)}
            wakeLock?.acquire(devicePollWindowMs+10_000L)
        } catch(_:Exception) {}
        main.removeCallbacks(devicePoll);main.post(devicePoll)
    }
    private fun cancelDevicePoll() {
        main.removeCallbacks(devicePoll)
        try {if(wakeLock?.isHeld==true) wakeLock?.release()} catch(_:Exception) {}
    }
    private val screenReceiver=object:BroadcastReceiver() {
        override fun onReceive(context:Context,intent:Intent) {
            when(intent.action) {
                Intent.ACTION_SCREEN_OFF->startDevicePoll()
                Intent.ACTION_USER_PRESENT->{cancelDevicePoll();locked.onDeviceUnlocked();if(com.gora.mobile.assistant.AssistRole.held(app)) prewarm("unlock")}
                Intent.ACTION_SCREEN_ON->if(keyguard?.isDeviceLocked!=true) cancelDevicePoll()
            }
        }
    }
    init {
        try {
            ContextCompat.registerReceiver(app,screenReceiver,IntentFilter().apply {addAction(Intent.ACTION_SCREEN_OFF);addAction(Intent.ACTION_SCREEN_ON);addAction(Intent.ACTION_USER_PRESENT)},ContextCompat.RECEIVER_NOT_EXPORTED)
        } catch(_:Exception) {}
    }

    /** The module may be created after the activity already resumed. */
    fun syncResumed(value:Boolean) {if(value) resumed=true}
    fun externalUiStarted() {externalUi.incrementAndGet()}
    val externalUiActive get()=externalUi.get()>0
    fun externalUiFinished() {if(externalUi.decrementAndGet()<=0) {externalUi.set(0);main.removeCallbacks(deferredLock)}}
    /** Runs [action] once the React activity is resumed (activity results are delivered before onResume). */
    fun whenResumed(action:()->Unit) {if(resumed) action() else resumeWaiters.add(action)}

    @Volatile var insets=InsetsDp(0.0,0.0);private set
    private var insetsHost:Pair<Activity,android.view.ViewTreeObserver.OnGlobalLayoutListener>?=null
    /** Recomputes insets and emits `insetsChanged` when they differ (rotation, gesture-bar hiding, IME-independent bars). */
    fun refreshInsets(activity:Activity?) {
        val next=SystemInsets.read(app,activity)
        if(next==insets) return
        insets=next;NativeEvents.emit("insetsChanged",next.json())
    }
    private fun watchInsets(activity:Activity) {
        unwatchInsets()
        // Not setOnApplyWindowInsetsListener: MainActivity already owns the content-view listener and a decor listener would replace dispatch.
        val listener=android.view.ViewTreeObserver.OnGlobalLayoutListener {refreshInsets(activity)}
        activity.window.decorView.viewTreeObserver.addOnGlobalLayoutListener(listener)
        insetsHost=activity to listener
        refreshInsets(activity)
    }
    private fun unwatchInsets() {
        insetsHost?.let {(activity,listener)->
            val observer=activity.window.decorView.viewTreeObserver
            if(observer.isAlive) observer.removeOnGlobalLayoutListener(listener)
        }
        insetsHost=null
    }
    private val callbacks=object:Application.ActivityLifecycleCallbacks {
        // 2.0.0-beta.2: the assistant overlay hosts React too (and may run while MainActivity was never started).
        private fun isHost(activity:Activity)=activity.javaClass.simpleName=="MainActivity" || activity.javaClass.simpleName=="AssistantActivity" || activity.javaClass.simpleName=="ShareActivity"
        override fun onActivityResumed(activity:Activity) {
            if(!isHost(activity)) return
            watchInsets(activity)
            main.removeCallbacks(backgroundLock)
            resumed=true;session.onForeground()
            ensureKeepAlive()
            WakeWord.onAppVisible(app)
            com.gora.mobile.update.Updates.onResume(app)
            if(session.tunnelDropped) session.recoverTunnelAsync()
            val waiting=resumeWaiters.toList();resumeWaiters.clear();waiting.forEach {it()}
        }
        override fun onActivityPaused(activity:Activity) {if(isHost(activity)) resumed=false}
        override fun onActivityStopped(activity:Activity) {
            if(!isHost(activity) || activity.isChangingConfigurations) return
            if(externalUi.get()>0) {main.removeCallbacks(deferredLock);main.postDelayed(deferredLock,deferredLockMs)} else {main.removeCallbacks(backgroundLock);main.postDelayed(backgroundLock,idleLockMs)}
        }
        override fun onActivityCreated(activity:Activity,state:Bundle?) {}
        override fun onActivityStarted(activity:Activity) {}
        override fun onActivitySaveInstanceState(activity:Activity,state:Bundle) {}
        override fun onActivityDestroyed(activity:Activity) {if(insetsHost?.first===activity) unwatchInsets()}
    }
    init {app.registerActivityLifecycleCallbacks(callbacks)}

    companion object {
        const val deferredLockMs=120_000L
        /** Idle lock: the session (tunnel + RAM vault key) survives this long since the app was last in front. */
        const val idleLockMs=30*60_000L
        const val devicePollMs=5_000L
        const val devicePollWindowMs=15*60_000L
        const val tunnelWatchMs=10_000L
        const val recoveryRetryMs=30_000L
        @Volatile private var instance:OwnerRuntime?=null
        /** The runtime if this process already created it (receivers must not start a session on their own). */
        fun peek():OwnerRuntime?=instance
        fun get(context:Context):OwnerRuntime=instance ?: synchronized(this) {instance ?: OwnerRuntime(context.applicationContext as Application).also {instance=it}}
    }
}
