package com.gora.mobile.native

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.content.ContextCompat
import org.vosk.LibVosk
import org.vosk.LogLevel
import org.vosk.Model
import org.vosk.Recognizer

/**
 * Microphone foreground service for the wake phrase. One background thread: AudioRecord 16 kHz mono → Vosk [Recognizer] restricted to a
 * grammar of just the phrase. Audio never leaves the process and is never stored. While a pause condition holds (see [WakeWord.computePause])
 * the AudioRecord is released but the service stays up, so no restart from the background is ever needed. No wake lock: the foreground
 * service keeps the process running; with «только с разблокированным экраном» (default) the mic is closed while the screen is off.
 */
class WakeWordService : Service() {
    @Volatile private var stopping = false
    private var worker: Thread? = null
    private var receiver: BroadcastReceiver? = null
    private var shownPhrase = ""
    private var shownPause: String? = "?"

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            WakeWord.apply(this, kotlinx.serialization.json.JsonObject(mapOf("enabled" to kotlinx.serialization.json.JsonPrimitive(false))))
            stopSelf(); return START_NOT_STICKY
        }
        instance = this
        try {
            val note = build()
            if (Build.VERSION.SDK_INT >= 30) startForeground(NOTIFICATION, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) else startForeground(NOTIFICATION, note)
        } catch (failure: Exception) {
            Log.i("GoraWake", "start refused ${failure.javaClass.simpleName}"); instance = null; stopSelf(); return START_NOT_STICKY
        }
        running = true
        if (worker == null) {
            registerConditions()
            worker = Thread({ engine() }, "gora-wake").apply { isDaemon = true; start() }
        }
        return START_NOT_STICKY   // never restarted by the system: Android would refuse a background microphone start anyway
    }

    override fun onDestroy() {
        stopping = true; running = false; instance = null
        synchronized(signal) { signal.notifyAll() }
        receiver?.let { try { unregisterReceiver(it) } catch (_: Exception) {} }
        WakeWord.setListening(this, false)
        super.onDestroy()
    }

    private fun registerConditions() {
        receiver = object : BroadcastReceiver() { override fun onReceive(context: Context, intent: Intent) { WakeWord.refresh(context) } }
        ContextCompat.registerReceiver(this, receiver, IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED); addAction(Intent.ACTION_POWER_DISCONNECTED)
            addAction(Intent.ACTION_SCREEN_OFF); addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_USER_PRESENT)
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    private fun build(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Прослушивание фразы", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false); setSound(null, null); enableVibration(false) })
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val stop = PendingIntent.getService(this, 31, Intent(this, WakeWordService::class.java).setAction(ACTION_STOP), flags)
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let { PendingIntent.getActivity(this, 32, it, flags) }
        val settings = WakeWord.settings(this)
        shownPhrase = settings.phrase; shownPause = WakeWord.pause
        val detail = when (WakeWord.pause) {
            null -> "Работает на телефоне, звук никуда не отправляется"
            "not-charging" -> "Пауза: ждёт зарядку"
            "screen-locked" -> "Пауза: экран заблокирован"
            "busy" -> "Пауза: микрофон занят"
            "no-permission" -> "Пауза: нет доступа к микрофону"
            else -> "Пауза"
        }
        return Notification.Builder(this, CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
            .setContentTitle("Гора слушает фразу «${settings.phrase}»").setContentText(detail).setCategory(Notification.CATEGORY_SERVICE)
            .addAction(Notification.Action.Builder(null, "Выключить", stop).build()).apply { open?.let { setContentIntent(it) } }.build()
    }
    private fun updateNotification() {
        val settings = WakeWord.settings(this)
        if (settings.phrase == shownPhrase && WakeWord.pause == shownPause) return
        try { getSystemService(NotificationManager::class.java).notify(NOTIFICATION, build()) } catch (_: Exception) {}
    }

    private enum class Outcome { DETECTED, PAUSED, FAILED }

    private fun waitSignal(ms: Long) { synchronized(signal) { if (!stopping) try { signal.wait(ms) } catch (_: InterruptedException) {} } }

    private fun engine() {
        var model: Model? = null
        var backoff = 1_000L
        try {
            while (!stopping) {
                WakeWord.refresh(this); updateNotification()
                if (WakeWord.pause != null) { WakeWord.setListening(this, false); waitSignal(2_000L); continue }
                if (model == null) {
                    model = try { LibVosk.setLogLevel(LogLevel.WARNINGS); Model(WakeModel.dir(this).path) } catch (failure: Throwable) {
                        Log.i("GoraWake", "model load failed ${failure.javaClass.simpleName}")
                        WakeWord.setError(this, "MODEL_LOAD_FAILED"); waitSignal(15_000L); null
                    }
                    if (model == null) continue
                }
                val started = System.currentTimeMillis()
                when (listen(model)) {
                    Outcome.DETECTED -> { backoff = 1_000L; WakeWord.onDetected(this) }
                    Outcome.PAUSED -> backoff = 1_000L
                    Outcome.FAILED -> {
                        // The microphone is in use by a call / another app, or the system refused: retry with backoff.
                        if (System.currentTimeMillis() - started > 10_000L) backoff = 1_000L
                        WakeWord.setError(this, "MIC_UNAVAILABLE"); waitSignal(backoff); backoff = minOf(backoff * 2, 30_000L)
                    }
                }
            }
        } finally {
            try { model?.close() } catch (_: Throwable) {}
        }
    }

    private fun listen(model: Model): Outcome {
        val settings = WakeWord.settings(this)
        val matcher = WakeMatcher(settings.phrase, settings.sensitivity)
        var recognizer: Recognizer? = null
        var record: AudioRecord? = null
        try {
            recognizer = Recognizer(model, SAMPLE_RATE, WakePhrase.grammar(settings.phrase)).apply { setWords(true) }
            val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE.toInt(), AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (minBuffer <= 0) return Outcome.FAILED
            record = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE.toInt(), AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuffer, SAMPLE_RATE.toInt() / 2 * 2))
            if (record.state != AudioRecord.STATE_INITIALIZED) return Outcome.FAILED
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) return Outcome.FAILED
            WakeWord.setError(this, null); WakeWord.setListening(this, true)
            val buffer = ShortArray(1600)            // 100 ms
            var lastCheck = System.currentTimeMillis()
            while (!stopping && WakeWord.pause == null) {
                val n = record.read(buffer, 0, buffer.size)
                if (n < 0) return Outcome.FAILED
                if (n == 0) { Thread.sleep(20); continue }
                if (recognizer.acceptWaveForm(buffer, n)) { if (matcher.onFinal(recognizer.result)) return Outcome.DETECTED }
                else if (matcher.usePartial && matcher.onPartial(recognizer.partialResult)) return Outcome.DETECTED
                val now = System.currentTimeMillis()
                if (now - lastCheck > 2_000L) { lastCheck = now; WakeWord.refresh(this); updateNotification() }
            }
            return Outcome.PAUSED
        } catch (_: SecurityException) {
            WakeWord.refresh(this); return Outcome.FAILED
        } catch (failure: Throwable) {
            Log.i("GoraWake", "listen failed ${failure.javaClass.simpleName}"); return Outcome.FAILED
        } finally {
            try { record?.stop() } catch (_: Exception) {}
            try { record?.release() } catch (_: Exception) {}
            try { recognizer?.close() } catch (_: Throwable) {}
            WakeWord.setListening(this, false)
        }
    }

    companion object {
        private const val CHANNEL = "wake"
        private const val NOTIFICATION = 7431
        private const val ACTION_STOP = "com.gora.mobile.action.WAKE_STOP"
        private const val SAMPLE_RATE = 16000f
        private val signal = Object()
        @Volatile private var instance: WakeWordService? = null
        @Volatile var running = false; private set
        /** Must be called while an activity is visible (Android 11+); a refusal is swallowed and retried next time the app opens. */
        fun start(context: Context) {
            if (running) return
            try { ContextCompat.startForegroundService(context, Intent(context, WakeWordService::class.java)) }
            catch (failure: Exception) { Log.i("GoraWake", "start skipped ${failure.javaClass.simpleName}") }
        }
        fun stop(context: Context) { try { context.stopService(Intent(context, WakeWordService::class.java)) } catch (_: Exception) {} }
        /** Wakes the engine thread after a condition or setting changed. */
        fun poke() { synchronized(signal) { signal.notifyAll() } }
        fun refreshNotification() { instance?.let { service -> Thread { service.updateNotification() }.start() } }
    }
}

/** BOOT_COMPLETED / MY_PACKAGE_REPLACED: listening cannot restart from here (Android 11+ forbids a background microphone service); post the reminder. */
class WakeBootReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { WakeWord.postResumeNote(context.applicationContext) }
}
