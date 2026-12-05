package com.gora.mobile.native.voice

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.SystemClock
import android.util.Log

/**
 * 2.0.0-beta.16 voice-mode audio policy (owner P0: «нейронка сама себя слышит», crackle during synthesis).
 *
 * - **Half-duplex on the loudspeaker.** Talking over a spoken answer by voice is allowed only with a headset (wired / Bluetooth / USB)
 *   or when the owner chose «Перебивать голосом: Всегда»; otherwise the microphone is deaf while an answer plays and for [TAIL_MS]
 *   after it, and the answer is interrupted by a tap.
 * - **Platform echo cancellation that actually has a reference.** While voice mode is open the phone is in MODE_IN_COMMUNICATION, the
 *   microphone uses VOICE_COMMUNICATION (+ AEC + NS on its session) and the neural voice plays as USAGE_VOICE_COMMUNICATION, so the
 *   echo canceller sees the far-end signal. Output is forced to the loudspeaker when no headset is connected (communication mode would
 *   otherwise pick the earpiece). The previous mode is restored when voice mode closes.
 * - **Echo text guard.** Whatever the assistant said in the last [ECHO_WINDOW_MS] is remembered (in memory only); a transcript that
 *   fuzzy-matches it (≥ [ECHO_SIMILARITY]) is the speaker heard back, not the owner, and is dropped.
 */
object VoiceAudio {
    const val TAIL_MS = 400L
    const val ECHO_WINDOW_MS = 10_000L
    const val ECHO_SIMILARITY = 0.6
    private const val PREFS = "gora-voice-input"
    val BARGE = setOf("auto", "always", "never")

    /* ───────────── setting «Перебивать голосом» ───────────── */
    fun bargeSetting(context: Context): String = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("bargeIn", "auto")?.takeIf { it in BARGE } ?: "auto"
    fun setBargeSetting(context: Context, value: String) { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("bargeIn", value.takeIf { it in BARGE } ?: "auto").apply() }
    /** Whether talking over an answer may interrupt it right now. */
    fun bargeByVoice(context: Context): Boolean = when (bargeSetting(context)) { "always" -> true; "never" -> false; else -> headset(context) }

    private val HEADSETS = setOf(
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        AudioDeviceInfo.TYPE_USB_HEADSET,
    ) + (if (Build.VERSION.SDK_INT >= 31) setOf(AudioDeviceInfo.TYPE_BLE_HEADSET) else emptySet())
    fun headset(context: Context): Boolean = try {
        context.getSystemService(AudioManager::class.java)?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)?.any { it.type in HEADSETS } == true
    } catch (_: Exception) { false }

    /* ───────────── communication mode ───────────── */
    @Volatile var active = false; private set
    private var previousMode: Int? = null
    private var forcedSpeaker = false

    /** Voice mode opened/closed (also refreshed every few minutes by the screen — idempotent). */
    @Synchronized fun voiceMode(context: Context, on: Boolean) {
        val audio = context.getSystemService(AudioManager::class.java) ?: return
        try {
            if (on && !active) {
                previousMode = audio.mode
                audio.mode = AudioManager.MODE_IN_COMMUNICATION
                if (!headset(context)) forcedSpeaker = speaker(audio, true)
                active = true
                Log.i("GoraVoice", "voice mode audio on: communication, speaker=$forcedSpeaker, barge=${bargeSetting(context)} headset=${headset(context)}")
            } else if (!on && active) {
                if (forcedSpeaker) speaker(audio, false)
                forcedSpeaker = false
                audio.mode = previousMode ?: AudioManager.MODE_NORMAL
                previousMode = null
                active = false
                Log.i("GoraVoice", "voice mode audio off")
            }
        } catch (failure: Exception) { Log.i("GoraVoice", "voice mode audio ${failure.javaClass.simpleName}") }
    }

    /** D44: where the voice goes right now — `headset` (a connected headset always wins), `earpiece` («Телефон») or `speaker` («Динамик»). */
    fun route(context: Context): String = when {
        headset(context) -> "headset"
        active && !forcedSpeaker -> "earpiece"
        else -> "speaker"
    }
    /** The «Динамик» / «Телефон» switch of voice mode; with a headset connected nothing changes. Answers the route now in force. */
    @Synchronized fun setRoute(context: Context, route: String): String {
        val audio = context.getSystemService(AudioManager::class.java) ?: return "speaker"
        if (headset(context)) return "headset"
        try {
            if (route == "earpiece") { speaker(audio, false); forcedSpeaker = false }
            else forcedSpeaker = speaker(audio, true)
        } catch (failure: Exception) { Log.i("GoraVoice", "route ${failure.javaClass.simpleName}") }
        return route(context)
    }

    @Suppress("DEPRECATION")
    private fun speaker(audio: AudioManager, on: Boolean): Boolean {
        if (Build.VERSION.SDK_INT >= 31) {
            if (!on) { audio.clearCommunicationDevice(); return false }
            val device = audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER } ?: return false
            return audio.setCommunicationDevice(device)
        }
        audio.isSpeakerphoneOn = on
        return on
    }

    /* ───────────── echo text guard ───────────── */
    private val spoken = ArrayDeque<Pair<Long, String>>()
    /** The assistant is about to say [text] (any engine). Kept in memory for [ECHO_WINDOW_MS] after it was said. */
    @Synchronized fun spoke(text: String) {
        val now = SystemClock.elapsedRealtime()
        spoken.addLast(now to text)
        while (spoken.size > 40 || (spoken.isNotEmpty() && now - spoken.first().first > 5 * 60_000)) spoken.removeFirst()
    }
    /** Called while audio plays: everything said in the last 2 minutes (the answer being spoken) stays «fresh» until playback ends —
     *  the window then runs from the end of the answer, not from when each sentence was queued. */
    @Synchronized fun touch() {
        val now = SystemClock.elapsedRealtime()
        for (i in spoken.indices) if (now - spoken[i].first < 2 * 60_000) spoken[i] = now to spoken[i].second
    }
    /** What was said within ECHO_WINDOW_MS before [at] (and anything said since). */
    @Synchronized fun recent(at: Long = SystemClock.elapsedRealtime()): String = spoken.filter { at - it.first <= ECHO_WINDOW_MS }.joinToString(" ") { it.second }

    /** True when [transcript] is (mostly) what the assistant just said — the loudspeaker heard back. Short replies («да», «стоп») are
     *  never dropped: they are too likely to be the owner. */
    fun isEcho(transcript: String, said: String = recent()): Boolean = words(transcript).size >= 3 && similarity(transcript, said) >= ECHO_SIMILARITY

    /** Share of the transcript's words that occur (fuzzily: same 5-letter stem, or edit distance ≤ 1) in [said]. 0 for empty input. */
    fun similarity(transcript: String, said: String): Double {
        val heard = words(transcript)
        if (heard.isEmpty()) return 0.0
        val source = words(said)
        if (source.isEmpty()) return 0.0
        val stems = source.map { it.take(5) }.toHashSet()
        val hits = heard.count { word -> word.take(5) in stems || source.any { close(it, word) } }
        return hits.toDouble() / heard.size
    }
    private fun words(text: String) = text.lowercase().replace('ё', 'е').split(Regex("[^\\p{L}\\p{N}]+")).filter { it.length >= 2 }
    private fun close(a: String, b: String): Boolean {
        if (kotlin.math.abs(a.length - b.length) > 1) return false
        var i = 0; var j = 0; var edits = 0
        while (i < a.length && j < b.length) {
            if (a[i] == b[j]) { i++; j++; continue }
            if (++edits > 1) return false
            when { a.length > b.length -> i++; a.length < b.length -> j++; else -> { i++; j++ } }
        }
        return edits + (a.length - i) + (b.length - j) <= 1
    }
}
