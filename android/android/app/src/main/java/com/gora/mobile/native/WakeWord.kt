package com.gora.mobile.native

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.app.Notification
import android.media.AudioManager
import com.gora.mobile.AssistantActivity
import com.gora.mobile.MainActivity
import com.gora.mobile.NativeEvents
import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/** Phrase normalisation shared by the Vosk grammar and the matcher: lowercase, ё→е, punctuation → single spaces. */
object WakePhrase {
    const val DEFAULT = "Окей, Гора"
    fun normalize(phrase: String): String {
        val n = phrase.lowercase().replace('ё', 'е').replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim()
        return n.ifEmpty { normalize(DEFAULT) }
    }
    /** Grammar given to the recognizer: only the phrase (plus [unk] for everything else), e.g. ["окей гора","[unk]"]. */
    fun grammar(phrase: String): String = JsonArray(listOf(JsonPrimitive(normalize(phrase)), JsonPrimitive("[unk]"))).toString()
}

/**
 * Decides whether a Vosk result contains the wake phrase. Sensitivity 0..1: higher accepts lower word confidence, and from 0.75 also
 * partial results (earlier, but without confidence); lower waits for the final result with every word of the phrase confident.
 */
class WakeMatcher(phrase: String, sensitivity: Double) {
    private val words = WakePhrase.normalize(phrase).split(' ')
    private val s = sensitivity.coerceIn(0.0, 1.0)
    val minConfidence = (0.95 - 0.6 * s).coerceIn(0.3, 0.95)
    val usePartial = s >= 0.75
    private fun find(tokens: List<String>): Int {
        if (tokens.size < words.size) return -1
        for (i in 0..tokens.size - words.size) if (words.indices.all { tokens[i + it] == words[it] }) return i
        return -1
    }
    fun onPartial(json: String): Boolean {
        if (!usePartial) return false
        val text = try { Json.parseToJsonElement(json).jsonObject["partial"]?.jsonPrimitive?.contentOrNull } catch (_: Exception) { null } ?: return false
        return find(text.lowercase().replace('ё', 'е').split(' ').filter { it.isNotEmpty() }) >= 0
    }
    fun onFinal(json: String): Boolean {
        val obj = try { Json.parseToJsonElement(json).jsonObject } catch (_: Exception) { return false }
        val result = obj["result"] as? JsonArray
        if (result != null && result.isNotEmpty()) {
            val tokens = result.map { it.jsonObject["word"]?.jsonPrimitive?.contentOrNull.orEmpty().lowercase().replace('ё', 'е') }
            val at = find(tokens)
            if (at < 0) return false
            val conf = words.indices.map { result[at + it].jsonObject["conf"]?.jsonPrimitive?.doubleOrNull ?: 1.0 }
            return conf.average() >= minConfidence && conf.min() >= minConfidence - 0.15
        }
        val text = obj["text"]?.jsonPrimitive?.contentOrNull ?: return false
        return find(text.lowercase().replace('ё', 'е').split(' ').filter { it.isNotEmpty() }) >= 0
    }
}

/** How the assistant overlay was opened; read once by `assistTakeLaunch`. */
object AssistLaunch {
    @Volatile private var kind: String? = null
    fun set(intent: Intent?) { kind = if (intent?.getBooleanExtra("wake", false) == true) "wake" else "assist" }
    fun take(): String? = kind.also { kind = null }
}

/** Vosk model files: no-backup app storage, downloaded through the tunnel with the device token. */
object WakeModel {
    /** Route on the owner's server (`GET /models/<file>`, device token). A 404 reports MODEL_UNAVAILABLE. */
    const val SERVER_PATH = "models/vosk-model-small-ru-0.22.zip"
    /** Pinned zip size / sha256 (lowercase hex; also the server's ETag / X-Content-SHA256). Blank/0 would skip the check. */
    const val EXPECTED_SIZE = 46_236_750L
    const val EXPECTED_SHA256 = "961d5ff98a17f4aa6de69864d0aa71fa5bac682301d2b5d17a3f24c5c99a46d4"
    fun dir(context: Context) = File(context.noBackupFilesDir, "vosk/ru-small")
    fun ready(context: Context) = File(dir(context), ".ready").exists() && File(dir(context), "am").isDirectory

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256"); val buffer = ByteArray(64 * 1024)
        file.inputStream().use { input -> while (true) { val n = input.read(buffer); if (n < 0) break; digest.update(buffer, 0, n) } }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /**
     * Downloads the zip into a `.part` file (resuming with a Range request after an interrupted attempt), verifies size and sha256 BEFORE
     * unzipping, then unpacks it (first path component stripped) into [dir]. Throws [ProtocolFailure].
     */
    fun fetch(context: Context, client: OwnerClient, progress: (Float) -> Unit) {
        val root = File(context.noBackupFilesDir, "vosk").apply { mkdirs() }
        val part = File(root, "model.zip.part"); val tmp = File(root, "ru-small.tmp")
        try {
            var have = if (part.exists()) part.length() else 0L
            if (EXPECTED_SIZE > 0 && have > EXPECTED_SIZE) { part.delete(); have = 0L }
            if (EXPECTED_SIZE == 0L || have < EXPECTED_SIZE) {
                try {
                    client.modelStream(SERVER_PATH, have, { resumed -> java.io.FileOutputStream(part, resumed).buffered() }, progress = { done, total -> if (total > 0) progress(done.toFloat() / total * 0.9f) })
                } catch (failure: ProtocolFailure) {
                    if (failure.code == "MODEL_RANGE") part.delete()    // stale partial: next attempt starts over
                    throw failure
                }
            }
            if (EXPECTED_SIZE > 0 && part.length() != EXPECTED_SIZE) { part.delete(); throw ProtocolFailure("MODEL_CORRUPT") }
            if (EXPECTED_SHA256.isNotBlank() && sha256(part) != EXPECTED_SHA256.lowercase()) { part.delete(); throw ProtocolFailure("MODEL_CORRUPT") }
            progress(0.93f)
            tmp.deleteRecursively(); tmp.mkdirs()
            unzip(part, tmp)
            if (!File(tmp, "am").isDirectory) throw ProtocolFailure("MODEL_CORRUPT")
            dir(context).deleteRecursively()
            dir(context).parentFile?.mkdirs()
            if (!tmp.renameTo(dir(context))) throw ProtocolFailure("MODEL_CORRUPT")
            File(dir(context), ".ready").writeText("1")
            part.delete()
            progress(1f)
        } finally { tmp.deleteRecursively() }   // the .part survives failures so the next attempt resumes
    }

    internal fun unzip(zip: File, target: File) {
        val base = target.canonicalPath + File.separator
        ZipInputStream(zip.inputStream().buffered()).use { input ->
            while (true) {
                val entry = input.nextEntry ?: break
                val rel = entry.name.replace('\\', '/').substringAfter('/', "")
                if (rel.isEmpty()) continue
                val out = File(target, rel)
                if (!out.canonicalPath.startsWith(base)) throw ProtocolFailure("MODEL_CORRUPT")   // zip-slip
                if (entry.isDirectory) out.mkdirs() else { out.parentFile?.mkdirs(); out.outputStream().buffered().use { input.copyTo(it) } }
            }
        }
    }
}

/**
 * 2.0.0-beta.8 custom wake word. Process singleton: persisted settings, model state, pause conditions and the `wakeStatus` event.
 * The microphone work itself is [WakeWordService]. Android limits (documented in the settings footer): a microphone foreground
 * service may only be started while the app is visible (Android 11+; BOOT_COMPLETED included), so after a reboot or app update
 * listening resumes the next time the app is opened ([onAppVisible]); a reminder notification invites the user to do that.
 */
object WakeWord {
    private const val PREFS = "gora_wake"
    const val ACTION_SHOW_SESSION = "com.gora.mobile.action.WAKE_SHOW_SESSION"
    private const val CHANNEL_OPEN = "wake-open"
    private const val CHANNEL_RESUME = "wake-resume"
    private const val NOTE_OPEN = 7432
    private const val NOTE_RESUME = 7433
    private const val COOLDOWN_MS = 2_500L
    private val main = Handler(Looper.getMainLooper())

    data class Settings(val enabled: Boolean, val phrase: String, val sensitivity: Double, val onlyCharging: Boolean, val onlyUnlocked: Boolean)
    fun settings(context: Context): Settings {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return Settings(p.getBoolean("enabled", false), p.getString("phrase", WakePhrase.DEFAULT) ?: WakePhrase.DEFAULT, p.getFloat("sensitivity", 0.5f).toDouble().coerceIn(0.0, 1.0),
            p.getBoolean("onlyCharging", false), !p.getBoolean("lockScreen", true))   // 2.0.0-beta.9: «Работать на заблокированном экране», default on
    }

    // ---- live state -----------------------------------------------------------------------------------------------------
    @Volatile var pause: String? = "disabled"; private set
    @Volatile private var listening = false
    @Volatile private var downloading = false
    @Volatile private var progress = 0f
    @Volatile private var error: String? = null
    @Volatile private var overlayOpen = false
    @Volatile private var overlayPending = false
    @Volatile private var cooldownUntil = 0L
    private var lastEmitted = ""

    fun permissionGranted(context: Context) = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    fun charging(context: Context): Boolean {
        val i = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return false
        val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        return i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0 || status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
    }
    private fun unlockedAndOn(context: Context): Boolean {
        val power = context.getSystemService(PowerManager::class.java)
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        return power?.isInteractive != false && keyguard?.isKeyguardLocked != true
    }
    private fun inCall(context: Context): Boolean {
        val mode = context.getSystemService(AudioManager::class.java)?.mode ?: return false
        return mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION || mode == AudioManager.MODE_RINGTONE
    }
    /** Why the microphone must not be open right now (null = listen). Order: the reasons in voice.ts first, then the overlay/call. */
    fun computePause(context: Context): String? {
        val s = settings(context)
        return when {
            !s.enabled -> "disabled"
            !permissionGranted(context) -> "no-permission"
            !WakeModel.ready(context) -> "model"
            s.onlyCharging && !charging(context) -> "not-charging"
            s.onlyUnlocked && !unlockedAndOn(context) -> "screen-locked"
            overlayOpen || overlayPending || System.currentTimeMillis() < cooldownUntil || inCall(context) -> "busy"
            else -> null
        }
    }
    /** Recomputes [pause], emits `wakeStatus` when anything visible changed and wakes the engine. */
    fun refresh(context: Context) {
        val app = context.applicationContext
        pause = computePause(app)
        WakeWordService.poke()
        emit(app)
    }
    fun setListening(context: Context, value: Boolean) { if (listening != value) { listening = value; emit(context.applicationContext) } }
    fun setError(context: Context, code: String?) { if (error != code) { error = code; emit(context.applicationContext) } }

    fun statusJson(context: Context): String {
        val s = settings(context)
        val model = when { downloading -> "downloading"; WakeModel.ready(context) -> "ready"; error != null && !WakeModel.ready(context) && error!!.startsWith("MODEL") -> "error"; else -> "missing" }
        return buildJsonObject {
            put("enabled", s.enabled); put("phrase", s.phrase); put("sensitivity", s.sensitivity); put("onlyCharging", s.onlyCharging); put("onlyUnlocked", s.onlyUnlocked)
            put("model", model); put("progress", if (model == "ready") 1.0 else progress.toDouble()); put("running", listening)
            put("paused", pause?.let { JsonPrimitive(it) } ?: JsonNull); put("error", error?.let { JsonPrimitive(it) } ?: JsonNull)
        }.toString()
    }
    private fun emit(context: Context) {
        val json = statusJson(context)
        synchronized(this) { if (json == lastEmitted) return; lastEmitted = json }
        NativeEvents.emit("wakeStatus", json)
    }

    // ---- settings ---------------------------------------------------------------------------------------------------------
    /** Merges [patch], persists it and starts/stops the service. Call with the app visible (a microphone service cannot start from the background). */
    fun apply(context: Context, patch: JsonObject): String {
        val app = context.applicationContext
        val old = settings(app)
        val enabled = (patch["enabled"] as? JsonPrimitive)?.booleanOrNull ?: old.enabled
        val phrase = (patch["phrase"] as? JsonPrimitive)?.contentOrNull?.trim()?.take(40)?.takeIf { WakePhrase.normalize(it).isNotEmpty() && it.isNotEmpty() } ?: old.phrase
        val sensitivity = (patch["sensitivity"] as? JsonPrimitive)?.doubleOrNull?.coerceIn(0.0, 1.0) ?: old.sensitivity
        val charging = (patch["onlyCharging"] as? JsonPrimitive)?.booleanOrNull ?: old.onlyCharging
        val unlocked = (patch["onlyUnlocked"] as? JsonPrimitive)?.booleanOrNull ?: old.onlyUnlocked
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("enabled", enabled).putString("phrase", phrase).putFloat("sensitivity", sensitivity.toFloat())
            .putBoolean("onlyCharging", charging).putBoolean("lockScreen", !unlocked).apply()
        if (enabled) { error = null; main.post { cancelResumeNote(app); maybeStart(app) } } else { listening = false; WakeWordService.stop(app); cancelResumeNote(app) }
        // «Работать на заблокированном экране» toggled: provision or revoke + erase the lock-screen credential (native/locked).
        if (unlocked != old.onlyUnlocked) try { OwnerRuntime.peek()?.locked?.settingChanged(!unlocked) } catch (_: Exception) {}
        pause = computePause(app); WakeWordService.poke(); WakeWordService.refreshNotification()
        emit(app)
        return statusJson(app)
    }

    /** Starts the service when everything it needs is in place (enabled, permission, model). Swallows background-start refusals. */
    fun maybeStart(context: Context) {
        val s = settings(context)
        if (s.enabled && permissionGranted(context) && WakeModel.ready(context) && !WakeWordService.running) WakeWordService.start(context)
    }
    /** An activity of ours is in front: the one moment a microphone service may be started after a reboot / update / process death. */
    fun onAppVisible(context: Context) {
        val s = settings(context)
        if (!s.enabled) return
        if (!WakeWordService.running) maybeStart(context)
        cancelResumeNote(context)
        pause = computePause(context); emit(context)
    }

    // ---- model download -----------------------------------------------------------------------------------------------------
    /** Needs the unlocked session's HTTP client (throws LOCKED / NOT_ENROLLED); the transfer runs on its own thread and reports through `wakeStatus`. */
    fun startDownload(context: Context) {
        val app = context.applicationContext
        if (downloading || WakeModel.ready(app)) return
        val client = OwnerRuntime.get(app).session.live()
        downloading = true; progress = 0f; error = null; emit(app)
        Thread({
            var last = 0L
            try {
                WakeModel.fetch(app, client) { p ->
                    progress = p
                    val now = System.currentTimeMillis()
                    if (now - last > 400) { last = now; emit(app) }
                }
                error = null
            } catch (failure: Throwable) {
                error = (failure as? ProtocolFailure)?.code?.let { if (it == "ITEM_NOT_FOUND" || it == "HTTP_404") "MODEL_UNAVAILABLE" else if (it.startsWith("MODEL")) it else "MODEL_DOWNLOAD_FAILED" } ?: "MODEL_DOWNLOAD_FAILED"
            } finally {
                downloading = false
                main.post { pause = computePause(app); emit(app); maybeStart(app); WakeWordService.poke() }
            }
        }, "gora-wake-model").apply { isDaemon = true }.start()
    }

    // ---- overlay hand-over ----------------------------------------------------------------------------------------------------
    /** The assistant overlay appeared (true) / went away (false): the microphone belongs to its recognizer meanwhile. */
    fun overlay(context: Context, open: Boolean) {
        val app = context.applicationContext
        if (open) { overlayOpen = true; overlayPending = false; (app.getSystemService(NotificationManager::class.java))?.cancel(NOTE_OPEN) }
        else if (overlayOpen) { overlayOpen = false; cooldownUntil = System.currentTimeMillis() + COOLDOWN_MS }
        refresh(app)
        if (!open) main.postDelayed({ refresh(app) }, COOLDOWN_MS + 100)
    }

    /** The phrase was heard: free the microphone and open the overlay already listening. */
    fun onDetected(context: Context) {
        val app = context.applicationContext
        overlayPending = true
        tick(app)
        refresh(app)
        main.post {
            val viaRole = assistantRoleHeld(app)
            if (viaRole) app.sendBroadcast(Intent(ACTION_SHOW_SESSION).setPackage(app.packageName)) else startOverlay(app)
            main.postDelayed({
                if (!overlayOpen) { if (viaRole) startOverlay(app); fullScreenNotification(app) }
            }, 1_500L)
            main.postDelayed({
                if (!overlayOpen) { overlayPending = false; app.getSystemService(NotificationManager::class.java)?.cancel(NOTE_OPEN); refresh(app) }
            }, 8_000L)
        }
    }
    /** The only feedback that the phrase was heard before the sheet shows: one short haptic tick, never a sound. */
    private fun tick(app: Context) {
        try {
            val vibrator = if (android.os.Build.VERSION.SDK_INT >= 31) app.getSystemService(android.os.VibratorManager::class.java)?.defaultVibrator else @Suppress("DEPRECATION") app.getSystemService(android.os.Vibrator::class.java)
            if (vibrator?.hasVibrator() != true) return
            val effect = android.os.VibrationEffect.createPredefined(android.os.VibrationEffect.EFFECT_TICK)
            if (android.os.Build.VERSION.SDK_INT >= 33) vibrator.vibrate(effect, android.os.VibrationAttributes.createForUsage(android.os.VibrationAttributes.USAGE_TOUCH))
            else vibrator.vibrate(effect, android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).build())
        } catch (_: Exception) {}
    }
    private fun assistantRoleHeld(app: Context) = try { app.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true } catch (_: Exception) { false }
    private fun overlayIntent(app: Context) = Intent(app, AssistantActivity::class.java).putExtra("wake", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    /** Background activity starts are blocked by Android unless the app is visible; the full-screen notification below is the fallback. */
    private fun startOverlay(app: Context) { try { app.startActivity(overlayIntent(app)) } catch (_: Exception) {} }
    private fun fullScreenNotification(app: Context) {
        try {
            val manager = app.getSystemService(NotificationManager::class.java) ?: return
            manager.createNotificationChannel(NotificationChannel(CHANNEL_OPEN, "Вызов по фразе", NotificationManager.IMPORTANCE_HIGH).apply { setShowBadge(false); enableVibration(false); setSound(null, null) })
            val pending = PendingIntent.getActivity(app, 21, overlayIntent(app), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            manager.notify(NOTE_OPEN, Notification.Builder(app, CHANNEL_OPEN).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle("Гора слушает")
                .setContentText("Нажмите, чтобы открыть ассистента").setAutoCancel(true).setTimeoutAfter(15_000L).setContentIntent(pending).setFullScreenIntent(pending, true).setCategory(Notification.CATEGORY_CALL).build())
        } catch (_: Exception) {}
    }

    // ---- «after reboot» reminder ----------------------------------------------------------------------------------------------
    /** BOOT_COMPLETED / MY_PACKAGE_REPLACED: the microphone service cannot be started from here (Android 11+), so ask the user to open the app. */
    fun postResumeNote(context: Context) {
        if (!settings(context).enabled) return
        try {
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            manager.createNotificationChannel(NotificationChannel(CHANNEL_RESUME, "Прослушивание фразы", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
            val open = PendingIntent.getActivity(context, 22, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            manager.notify(NOTE_RESUME, Notification.Builder(context, CHANNEL_RESUME).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle("Нажмите, чтобы включить прослушивание")
                .setContentText("После перезагрузки Android разрешает включить микрофон только из открытого приложения").setAutoCancel(true).setContentIntent(open).build())
        } catch (_: Exception) {}
    }
    private fun cancelResumeNote(context: Context) { try { context.getSystemService(NotificationManager::class.java)?.cancel(NOTE_RESUME) } catch (_: Exception) {} }
}
