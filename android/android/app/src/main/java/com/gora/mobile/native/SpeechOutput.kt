package com.gora.mobile.native

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import com.gora.mobile.NativeEvents
import kotlinx.serialization.json.*
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** A voice as the settings screen sees it; [rank] orders best-first. */
data class VoiceInfo(val id: String, val locale: String, val quality: Int, val latency: Int, val network: Boolean, val installed: Boolean) {
    val language get() = locale.substringBefore('-').lowercase()
    /** Higher is better: quality dominates; «neural»/«high» in the id and network voices (which are the modern ones) get a bonus, latency a small penalty. */
    fun rank(): Int {
        val lower = id.lowercase()
        return quality + (if (network) 60 else 0) + (if ("neural" in lower || "high" in lower) 120 else 0) - latency / 10 - (if (!installed) 1000 else 0)
    }
}

/**
 * Persisted «Голос ассистента» settings (SharedPreferences gora_tts). 2.0.0-beta.13: [engine] 'server' (Gora's neural voice, the
 * phone's TextToSpeech as fallback) or 'system'; [serverVoiceId] the neural voice. A `voiceId` of `server:<id>` picks a neural voice.
 */
data class TtsSettings(val voiceId: String?, val rate: Float, val autoSpeak: String, val engine: String = "server", val serverVoiceId: String? = null) {
    fun json() = buildJsonObject {
        put("voiceId", voiceId?.let { JsonPrimitive(it) } ?: JsonNull); put("rate", JsonPrimitive(rate.toDouble())); put("autoSpeak", JsonPrimitive(autoSpeak))
        put("engine", JsonPrimitive(engine)); put("serverVoiceId", serverVoiceId?.let { JsonPrimitive(it) } ?: JsonNull)
    }
    companion object {
        val AUTO = setOf("voice", "always", "never")
        val ENGINES = setOf("server", "system")
        private fun text(patch: JsonObject, key: String, old: String?) = if (patch.containsKey(key)) (patch[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content?.takeIf { it.isNotBlank() } else old
        fun merge(old: TtsSettings, patch: JsonObject): TtsSettings {
            var voice = text(patch, "voiceId", old.voiceId)
            var serverVoice = text(patch, "serverVoiceId", old.serverVoiceId)
            var engine = (patch["engine"] as? JsonPrimitive)?.contentOrNull?.takeIf { it in ENGINES } ?: old.engine
            // Picking a neural voice in the shared list: it becomes the server voice and the engine is the server.
            if (voice?.startsWith("server:") == true) { serverVoice = voice.removePrefix("server:"); voice = old.voiceId; engine = "server" }
            else if (patch.containsKey("voiceId") && voice != null && !patch.containsKey("engine")) engine = "system"
            val rate = ((patch["rate"] as? JsonPrimitive)?.doubleOrNull?.toFloat() ?: old.rate).coerceIn(0.5f, 2.0f)
            val auto = (patch["autoSpeak"] as? JsonPrimitive)?.contentOrNull?.takeIf { it in AUTO } ?: old.autoSpeak
            return TtsSettings(voice, rate, auto, engine, serverVoice)
        }
    }
}

object VoiceRanking {
    /** Russian first, English as the fallback; within a language best-first. Voices that need a missing download are dropped. */
    fun sorted(voices: List<VoiceInfo>): List<VoiceInfo> =
        voices.filter { it.installed && (it.language == "ru" || it.language == "en") }
            .sortedWith(compareBy<VoiceInfo>({ if (it.language == "ru") 0 else 1 }).thenByDescending { it.rank() }.thenBy { it.id })
    fun defaultRussian(voices: List<VoiceInfo>): VoiceInfo? = sorted(voices).firstOrNull { it.locale.lowercase().startsWith("ru-ru") } ?: sorted(voices).firstOrNull { it.language == "ru" }
    /** Splits [text] into chunks of at most [max] chars at sentence/space boundaries (TextToSpeech rejects >getMaxSpeechInputLength). */
    fun chunks(text: String, max: Int): List<String> {
        val clean = text.trim()
        if (clean.length <= max) return listOf(clean)
        val out = ArrayList<String>(); var rest = clean
        while (rest.length > max) {
            val window = rest.substring(0, max)
            var cut = maxOf(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "), window.lastIndexOf('\n'))
            if (cut < max / 3) cut = window.lastIndexOf(' ')
            if (cut < max / 3) cut = max - 1
            out.add(rest.substring(0, cut + 1).trim()); rest = rest.substring(cut + 1).trim()
        }
        if (rest.isNotEmpty()) out.add(rest)
        return out.filter { it.isNotEmpty() }
    }
}

/**
 * 2.0.0-beta.8: spoken answers. One [TextToSpeech] owned by [OwnerRuntime] (created lazily on first use), audio focus
 * (transient, may duck, ASSISTANT usage), `ttsState` events. The waveform level is a pseudo level (no RECORD_AUDIO/Visualizer):
 * word boundaries from onRangeStart pulse it, a ~10 Hz ticker adds motion while speaking. Spoken text is never logged.
 */
class SpeechOutput(private val app: Context, private val client: () -> com.gora.mobile.live.OwnerClient? = { null }, private val voiceReady: () -> Boolean = { false }) {
    private val prefs = app.getSharedPreferences("gora_tts", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())
    private val audio = app.getSystemService(AudioManager::class.java)
    private val ticker = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "gora-tts-level").apply { isDaemon = true } }
    private val lock = Any()
    @Volatile private var engine: TextToSpeech? = null
    @Volatile private var failed = false
    private val ready = CountDownLatch(1)
    private var creating = false
    /** Pending chunk ids; chunk ids are `<utteranceId>` (last chunk) or `<utteranceId>~<n>`. */
    private val pending = LinkedHashSet<String>()
    private var focus: AudioFocusRequest? = null
    private var tick: ScheduledFuture<*>? = null
    @Volatile private var pulse = 0f
    private var phase = 0.0
    private var lastBase = ""
    private var speakingBase: String? = null

    fun settings(): TtsSettings = TtsSettings(prefs.getString("voiceId", null), prefs.getFloat("rate", 1f).coerceIn(0.5f, 2f), prefs.getString("autoSpeak", "voice")?.takeIf { it in TtsSettings.AUTO } ?: "voice",
        prefs.getString("engine", "server")?.takeIf { it in TtsSettings.ENGINES } ?: "server", prefs.getString("serverVoiceId", null))
    fun setSettings(patch: JsonObject): TtsSettings {
        val next = TtsSettings.merge(settings(), patch)
        prefs.edit().apply { if (next.voiceId == null) remove("voiceId") else putString("voiceId", next.voiceId) }.putFloat("rate", next.rate).putString("autoSpeak", next.autoSpeak)
            .putString("engine", next.engine).apply { if (next.serverVoiceId == null) remove("serverVoiceId") else putString("serverVoiceId", next.serverVoiceId) }.apply()
        return next
    }

    /** 2.0.0-beta.13: the neural voice; sentences it cannot speak go to the phone's TextToSpeech. */
    private val neural by lazy {
        com.gora.mobile.native.voice.NeuralSpeech(client, qaDir = { app.getExternalFilesDir("qa") }, emit = { state, id, level, error, latency ->
            emit(state, id, level, error, latency, "server")
            if (state != "speaking") main.postDelayed({ if (!isSpeaking()) { stopTicker(); abandonFocus() } }, 300)
        },
            fallback = { text, id -> systemSpeak(text, id, false, null) })
    }
    private fun neuralFor(s: TtsSettings, voiceOverride: String?): Boolean =
        (voiceOverride?.startsWith("server:") ?: (s.engine == "server")) && com.gora.mobile.native.voice.NeuralSpeech.usable() && voiceReady()
    /** An answer is being spoken (or queued) right now: voice-mode barge-in watches this. */
    fun isSpeaking(): Boolean = synchronized(pending) { pending.isNotEmpty() } || (neuralStarted && neural.busy())
    @Volatile private var neuralStarted = false
    /** Settings as shown: a never-chosen voice resolves to the current default so the picker can mark it. */
    fun settingsJson(): String {
        val s = settings()
        val shown = s.voiceId ?: (if (await()) VoiceRanking.defaultRussian(infos())?.id else null)
        return s.copy(voiceId = shown).json().toString()
    }

    private fun ensure() {
        synchronized(lock) { if (engine != null || creating) return; creating = true }
        main.post {
            try {
                var created: TextToSpeech? = null
                created = TextToSpeech(app) { status ->
                    if (status == TextToSpeech.SUCCESS) {
                        engine = created
                        created?.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                        created?.setOnUtteranceProgressListener(listener)
                    } else failed = true
                    ready.countDown()
                }
            } catch (_: RuntimeException) { failed = true; ready.countDown() }
        }
    }
    /** Waits (off the main thread) for the engine; false when TTS is unavailable on this phone. */
    private fun await(): Boolean {
        ensure()
        if (!ready.await(8, TimeUnit.SECONDS)) return false
        return engine != null && !failed
    }

    private fun infos(): List<VoiceInfo> {
        val tts = engine ?: return emptyList()
        val all = try { tts.voices } catch (_: Exception) { null } ?: return emptyList()
        return all.map { v -> VoiceInfo(v.name, v.locale.toLanguageTag(), v.quality, v.latency, v.isNetworkConnectionRequired, !v.features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) }
    }
    private fun label(v: VoiceInfo): String {
        val locale = Locale.forLanguageTag(v.locale)
        val code = Regex("-x-([a-z0-9]+)").find(v.id)?.groupValues?.get(1)
        val q = when { v.quality >= Voice.QUALITY_VERY_HIGH -> "очень высокое"; v.quality >= Voice.QUALITY_HIGH -> "высокое"; else -> "" }
        return listOfNotNull(locale.getDisplayName(Locale("ru")).replaceFirstChar { it.uppercase() }, code, if (v.network) "онлайн" else "офлайн", q.takeIf { it.isNotEmpty() }).joinToString(" · ")
    }
    @Volatile private var serverVoices: Pair<Long, List<JsonObject>>? = null
    /** 2.0.0-beta.13: the server's neural voices (`voice.voices`), cached 10 min; empty on an older server or offline. */
    private fun neuralVoices(): List<JsonObject> {
        serverVoices?.let { (at, list) -> if (System.currentTimeMillis() - at < 600_000) return list }
        if (app.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked == true) return serverVoices?.second.orEmpty()   // voice.* tRPC is not for the lock-screen token
        val c = client() ?: return serverVoices?.second.orEmpty()
        val list = try {
            val result = c.call("voice.voices", JsonObject(emptyMap()), false)
            val items = (result as? JsonArray) ?: ((result as? JsonObject)?.get("voices") as? JsonArray) ?: JsonArray(emptyList())
            items.mapNotNull { it as? JsonObject }.mapNotNull { v ->
                val id = (v["id"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
                buildJsonObject {
                    put("id", "server:$id"); put("name", (v["name"] as? JsonPrimitive)?.contentOrNull ?: id); put("locale", (v["locale"] as? JsonPrimitive)?.contentOrNull ?: "ru-RU")
                    put("quality", 500); put("network", true); put("latency", 0); put("engine", "server")
                    (v["gender"] as? JsonPrimitive)?.contentOrNull?.let { put("gender", it) }
                }
            }
        } catch (failure: Exception) { android.util.Log.w("GoraVoice", "voice.voices failed: ${failure.message}"); emptyList() }
        // 2.0.0-beta.24 «Живой голос»: `voice.voices` lists only the active engine; the expressive voices come from the full catalog
        // in `voice.settings` (voices.emotive). Picking one is enough — an `emotive-…` voice id routes synthesis to that engine.
        val emotive = if (list.isEmpty()) emptyList() else try {
            val catalog = ((c.call("voice.settings", JsonObject(emptyMap()), false) as? JsonObject)?.get("voices") as? JsonObject)?.get("emotive") as? JsonArray
            catalog.orEmpty().mapNotNull { it as? JsonObject }.mapNotNull { v ->
                val id = (v["id"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
                val label = (v["label"] as? JsonPrimitive)?.contentOrNull ?: id
                buildJsonObject {
                    put("id", "server:$id"); put("name", label.replace(Regex("\\s*\\([^)]*\\)\\s*$"), "")); put("locale", "ru-RU")
                    put("quality", 450); put("network", true); put("latency", 6000); put("engine", "server"); put("group", "emotive")
                    put("gender", if (id.endsWith("male") && !id.endsWith("female")) "male" else "female")
                }
            }
        } catch (failure: Exception) { android.util.Log.w("GoraVoice", "voice.settings (emotive) failed: ${failure.message}"); emptyList() }
        serverVoices = System.currentTimeMillis() to (list + emotive)
        return list + emotive
    }
    fun voicesJson(): String {
        val neural = neuralVoices()
        val phone = if (await()) VoiceRanking.sorted(infos()).map { v ->
            buildJsonObject { put("id", v.id); put("name", label(v)); put("locale", v.locale); put("quality", v.quality); put("network", v.network); put("latency", v.latency); put("engine", "system") }
        } else emptyList()
        return JsonArray(neural + phone).toString()
    }

    private fun applyVoice(tts: TextToSpeech, voiceId: String?) {
        val voices = try { tts.voices } catch (_: Exception) { null }.orEmpty()
        val chosen = voiceId?.let { id -> voices.firstOrNull { it.name == id } }
            ?: VoiceRanking.defaultRussian(infos())?.let { d -> voices.firstOrNull { it.name == d.id } }
        if (chosen != null) tts.voice = chosen else tts.language = Locale("ru", "RU")
    }

    private fun emit(state: String, base: String, level: Float? = null, error: String? = null, latencyMs: Long? = null, engine: String = "system") {
        val json = buildJsonObject {
            put("state", state); put("utteranceId", base); if (level != null) put("level", level.toDouble()); if (error != null) put("error", error)
            if (latencyMs != null) put("latencyMs", latencyMs); put("engine", engine)
        }
        if (latencyMs != null) { android.util.Log.i("GoraVoice", "tts first audio engine=$engine latency=${latencyMs}ms"); com.gora.mobile.live.VoiceTiming.mark("first-sound $engine") }
        NativeEvents.emit("ttsState", json.toString())
    }
    private fun baseOf(chunk: String) = chunk.substringBefore('~')

    private val systemQueuedAt = java.util.concurrent.ConcurrentHashMap<String, Long>()

    fun speak(text: String, utteranceId: String, flush: Boolean, voiceOverride: String? = null, rateOverride: Float? = null) {
        EarconGuard.restoreNow()   // the answer plays on the music stream the recognizer guard may still hold muted
        com.gora.mobile.live.VoiceTiming.mark("first-tts-chunk")
        val clean = text.trim()
        if (clean.replace(LANG_TAGS, "").isBlank()) { emit("done", utteranceId); return }
        com.gora.mobile.native.voice.VoiceAudio.spoke(clean.replace(LANG_TAGS, ""))   // 2.0.0-beta.16 echo guard: what the assistant says is not the owner talking
        val s = settings()
        if (neuralFor(s, voiceOverride)) {
            if (flush) stopSystem(emitStopped = synchronized(pending) { pending.isNotEmpty() })
            if (!requestFocus()) { emit("error", utteranceId, error = "AUDIO_FOCUS_DENIED"); return }
            neuralStarted = true
            neural.speak(clean, utteranceId, flush, voiceOverride?.removePrefix("server:") ?: s.serverVoiceId, rateOverride ?: s.rate)
            return
        }
        if (flush && neuralStarted) neural.stop(emitStopped = true)
        // 2.0.0-beta.30: language tags are for the server's voices; the phone's TextToSpeech reads plain text.
        systemSpeak(clean.replace(LANG_TAGS, " ").replace(Regex("\\s+"), " ").trim(), utteranceId, flush, voiceOverride)
    }
    /** Language tags (server voices) and OmniVoice's non-verbal tags ([laughter], [sigh]) — the phone's TextToSpeech must not read them. */
    private val LANG_TAGS = Regex("</?(repeat|en|lang)\\b[^>]*>|\\[(laughter|laugh|sigh|breath|cough|surprise-oh|question-ah|confirmation-en|dissatisfaction-hnn|gasp|sniff|cry|chuckle)]", RegexOption.IGNORE_CASE)

    private fun systemSpeak(clean: String, utteranceId: String, flush: Boolean, voiceOverride: String?) {
        if (!await()) { emit("error", utteranceId, error = "TTS_UNAVAILABLE"); return }
        systemQueuedAt[utteranceId] = android.os.SystemClock.elapsedRealtime()
        val tts = engine ?: return
        val s = settings()
        val max = minOf(3500, (try { TextToSpeech.getMaxSpeechInputLength() } catch (_: Throwable) { 4000 }) - 100)
        val parts = VoiceRanking.chunks(clean, max)
        val ids = parts.indices.map { if (it == parts.lastIndex) utteranceId else "$utteranceId~$it" }
        val stale: Set<String>
        synchronized(pending) {
            stale = if (flush) pending.map { baseOf(it) }.toSet() else emptySet()
            if (flush) pending.clear()
            pending.addAll(ids)
        }
        if (flush) stale.filter { it != utteranceId }.forEach { emit("stopped", it) }
        if (!requestFocus()) { synchronized(pending) { pending.removeAll(ids.toSet()) }; emit("error", utteranceId, error = "AUDIO_FOCUS_DENIED"); return }
        try {
            applyVoice(tts, voiceOverride?.takeUnless { it.startsWith("server:") } ?: s.voiceId)
            tts.setSpeechRate(s.rate)
            parts.forEachIndexed { index, part ->
                val mode = if (flush && index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
                if (tts.speak(part, mode, null, ids[index]) != TextToSpeech.SUCCESS) throw IllegalStateException("speak")
            }
        } catch (_: Exception) {
            synchronized(pending) { pending.removeAll(ids.toSet()) }
            emit("error", utteranceId, error = "TTS_FAILED"); settle()
        }
    }

    fun stop() {
        if (neuralStarted) neural.stop(emitStopped = true)
        stopSystem(emitStopped = true)
    }

    private fun stopSystem(emitStopped: Boolean) {
        val bases: Set<String>
        synchronized(pending) { bases = pending.map { baseOf(it) }.toSet(); pending.clear() }
        try { engine?.stop() } catch (_: Exception) {}
        stopTicker(); abandonFocus()
        speakingBase = null
        if (emitStopped) { if (bases.isEmpty()) emit("stopped", lastBase) else bases.forEach { emit("stopped", it) } }
    }

    fun preview(voiceId: String) = speak("Привет! Я Гора. Так звучит мой голос.", "preview", true, voiceId)

    private val listener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String) {
            val base = baseOf(utteranceId); lastBase = base
            if (!synchronized(pending) { pending.contains(utteranceId) }) return
            if (speakingBase != base) { speakingBase = base; emit("speaking", base, 0.3f, latencyMs = systemQueuedAt.remove(base)?.let { android.os.SystemClock.elapsedRealtime() - it }) }
            startTicker()
        }
        override fun onRangeStart(utteranceId: String, start: Int, end: Int, frame: Int) { pulse = 1f }
        override fun onDone(utteranceId: String) { finish(utteranceId, null) }
        @Deprecated("Deprecated in Java") override fun onError(utteranceId: String) { finish(utteranceId, "TTS_FAILED") }
        override fun onError(utteranceId: String, errorCode: Int) { finish(utteranceId, "TTS_FAILED_$errorCode") }
        override fun onStop(utteranceId: String, interrupted: Boolean) { finish(utteranceId, null, stopped = true) }
    }
    private fun finish(chunk: String, error: String?, stopped: Boolean = false) {
        val known = synchronized(pending) { pending.remove(chunk) }
        if (!known) return                      // already reported by stop()/flush
        val base = baseOf(chunk)
        val last = chunk == base
        if (error != null) { dropBase(base); emit("error", base, error = error) }
        else if (stopped) { dropBase(base); emit("stopped", base) }
        else if (last) { speakingBase = null; emit("done", base) }
        settle()
    }
    private fun dropBase(base: String) { synchronized(pending) { pending.removeAll { baseOf(it) == base } }; if (speakingBase == base) speakingBase = null }
    private fun settle() { if (synchronized(pending) { pending.isEmpty() }) { stopTicker(); abandonFocus() } }

    private fun startTicker() = synchronized(lock) {
        if (tick != null) return@synchronized
        tick = ticker.scheduleWithFixedDelay({
            val base = speakingBase ?: return@scheduleWithFixedDelay
            phase += 0.9
            val level = (0.22f + 0.5f * pulse + 0.18f * (0.5f + 0.5f * kotlin.math.sin(phase).toFloat()) + 0.1f * Math.random().toFloat()).coerceIn(0f, 1f)
            pulse *= 0.62f
            emit("speaking", base, level)
        }, 100, 100, TimeUnit.MILLISECONDS)
    }
    private fun stopTicker() = synchronized(lock) { tick?.cancel(false); tick = null; pulse = 0f }

    private fun requestFocus(): Boolean {
        if (focus != null) return true
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setOnAudioFocusChangeListener { change -> if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stop() }.build()
        val result = audio?.requestAudioFocus(request) ?: return true
        if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { focus = request; return true }
        return false
    }
    private fun abandonFocus() { focus?.let { try { audio?.abandonAudioFocusRequest(it) } catch (_: Exception) {} }; focus = null }
}

/** One-shot «next hub turn is spoken» flag (assistSetVoiceTurn); expires so a stale mark never leaks into a typed message. */
object VoiceTurn {
    /** The server's strict deviceContext schema accepts `voice` (add-assistant-voice). Flip to false to stop sending the field. */
    const val VOICE_FIELD_ENABLED = true
    private const val TTL_MS = 2 * 60_000L
    @Volatile private var armedAt = 0L
    fun set(on: Boolean) { armedAt = if (on) System.currentTimeMillis() else 0L }
    fun take(): Boolean { val at = armedAt; armedAt = 0L; return at != 0L && System.currentTimeMillis() - at < TTL_MS }

    /**
     * 2.0.0-beta.13: in-app voice mode is open — every hub/chat turn carries `voiceMode: true` (add-voice-module: spoken-style answers,
     * `<display>` for the screen). Refreshed by the screen; expires after [MODE_TTL_MS] so a crashed screen never leaks it.
     */
    const val VOICE_MODE_FIELD_ENABLED = true
    private const val MODE_TTL_MS = 15 * 60_000L
    @Volatile private var modeAt = 0L
    /** An older server refused `voiceMode` (BAD_REQUEST): `voice: true` alone until the app restarts. */
    @Volatile var modeRejected = false
    fun modeField(): Boolean = VOICE_MODE_FIELD_ENABLED && !modeRejected
    fun setMode(on: Boolean) { modeAt = if (on) System.currentTimeMillis() else 0L }
    fun mode(): Boolean = modeField() && modeAt != 0L && System.currentTimeMillis() - modeAt < MODE_TTL_MS
    /** [input] without `deviceContext.voiceMode`, or null when it has none. */
    fun withoutMode(input: JsonObject): JsonObject? {
        val context = input["deviceContext"] as? JsonObject ?: return null
        if (!context.containsKey("voiceMode")) return null
        modeRejected = true
        return JsonObject(input + ("deviceContext" to JsonObject(context - "voiceMode")))
    }
}
