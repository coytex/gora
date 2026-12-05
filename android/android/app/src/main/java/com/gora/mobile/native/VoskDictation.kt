package com.gora.mobile.native

import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.vosk.LibVosk
import org.vosk.LogLevel
import org.vosk.Model
import org.vosk.Recognizer
import kotlin.math.log10
import kotlin.math.sqrt

/**
 * 2.0.0-beta.9 «Встроенное распознавание»: the overlay's utterance recognised on the phone with the Vosk model already
 * downloaded for the wake word (free-form, no grammar). No system recognizer is involved, so there is no earcon, no network
 * and no Google app needed. Events mirror AssistantBridge's: listening → level/partial → processing → final | end | error.
 * Audio is never stored.
 */
class VoskDictation(private val context: Context, private val emit: (state: String, text: String, level: Float) -> Unit) {
    companion object {
        private const val RATE = 16000
        private const val NO_SPEECH_MS = 8_000L
        private const val MAX_MS = 30_000L
        @Volatile private var cached: Model? = null
        internal fun model(context: Context): Model = cached ?: synchronized(this) {
            cached ?: Model(WakeModel.dir(context).path).also { LibVosk.setLogLevel(LogLevel.WARNINGS); cached = it }
        }
        /** Frees the model's memory (~60 MB) when the overlay closes. */
        fun release() = synchronized(this) { try { cached?.close() } catch (_: Throwable) {}; cached = null }
        fun ready(context: Context) = WakeModel.ready(context)
        private val FILLERS = setOf("э", "а", "м", "мм", "ммм", "эм", "ам", "ну", "о", "у", "и", "ы", "ой", "ах", "эх", "хм")
        /** «да» counts; noise («м», «э а») does not: filler sounds are dropped and the words must be recognised with confidence. */
        internal fun meaningful(json: String): String {
            val root = try { Json.parseToJsonElement(json).jsonObject } catch (_: Exception) { return "" }
            val words = (root["result"] as? kotlinx.serialization.json.JsonArray)?.mapNotNull { item ->
                val o = item as? kotlinx.serialization.json.JsonObject ?: return@mapNotNull null
                val word = o["word"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                word to (o["conf"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull() ?: 1.0)
            } ?: root["text"]?.jsonPrimitive?.contentOrNull.orEmpty().split(' ').filter { it.isNotBlank() }.map { it to 1.0 }
            val kept = words.filter { it.first.lowercase() !in FILLERS }
            if (kept.isEmpty() || kept.joinToString("") { it.first }.length < 2 || kept.map { it.second }.average() < 0.6) return ""
            return kept.joinToString(" ") { it.first }
        }
        internal fun textOf(json: String, key: String) = try { Json.parseToJsonElement(json).jsonObject[key]?.jsonPrimitive?.contentOrNull.orEmpty().trim() } catch (_: Exception) { "" }
    }

    @Volatile private var stopping = false
    @Volatile private var finishing = false
    private var thread: Thread? = null

    fun start() {
        thread = Thread({ run() }, "gora-dictation").apply { isDaemon = true; start() }
    }

    /** The user tapped stop: recognise what was said so far. */
    fun finish() { finishing = true }
    /** Discard (overlay closed, new utterance). */
    fun cancel() { stopping = true }

    private fun meaningful(json: String) = Companion.meaningful(json)
    private fun textOf(json: String, key: String) = Companion.textOf(json, key)


    private fun run() {
        var record: AudioRecord? = null
        var recognizer: Recognizer? = null
        try {
            recognizer = Recognizer(model(context), RATE.toFloat()).apply { setWords(true) }
            val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (min <= 0) { emit("error", "SPEECH_UNAVAILABLE", 0f); return }
            record = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, RATE))
            if (record.state != AudioRecord.STATE_INITIALIZED) { emit("error", "MIC_BUSY", 0f); return }
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) { emit("error", "MIC_BUSY", 0f); return }
            if (stopping) return
            emit("listening", "", 0f)
            val buffer = ShortArray(1600)            // 100 ms
            val started = System.currentTimeMillis()
            var heard = ""
            var lastPartial = ""
            while (!stopping) {
                val n = record.read(buffer, 0, buffer.size)
                if (n < 0) { emit("error", "MIC_BUSY", 0f); return }
                if (n == 0) { Thread.sleep(20); continue }
                var sum = 0.0
                for (i in 0 until n) sum += buffer[i].toDouble() * buffer[i]
                val db = 20 * log10(sqrt(sum / n) / 32768.0 + 1e-9)
                emit("level", "", ((db + 55) / 40).toFloat().coerceIn(0f, 1f))
                if (recognizer.acceptWaveForm(buffer, n)) {
                    // End of the first real utterance; a lone sound («м», «э а») from noise is not a request.
                    val text = meaningful(recognizer.result)
                    if (text.isNotEmpty()) { heard = text; break } else { lastPartial = ""; emit("partial", "", 0f) }
                } else {
                    val partial = textOf(recognizer.partialResult, "partial")
                    if (partial.isNotEmpty() && partial != lastPartial) { lastPartial = partial; emit("partial", partial, 0f) }
                }
                val elapsed = System.currentTimeMillis() - started
                if (finishing || elapsed > MAX_MS || (lastPartial.isEmpty() && elapsed > NO_SPEECH_MS)) break
            }
            if (stopping) return
            emit("processing", "", 0f)
            if (heard.isEmpty()) heard = meaningful(recognizer.finalResult)
            if (heard.isEmpty()) emit("end", "", 0f) else emit("final", heard, 0f)
        } catch (_: SecurityException) {
            emit("error", "MIC_PERMISSION_DENIED", 0f)
        } catch (failure: Throwable) {
            Log.i("GoraDictation", "failed ${failure.javaClass.simpleName}"); emit("error", "SPEECH_UNAVAILABLE", 0f)
        } finally {
            try { record?.stop() } catch (_: Exception) {}
            try { record?.release() } catch (_: Exception) {}
            try { recognizer?.close() } catch (_: Throwable) {}
        }
    }
}

/**
 * Which recognizer the overlay, voice mode and the composer use: 2.0.0-beta.13 'server' (default: Gora's own capture + the server's
 * recognizer with the owner's vocabulary), the phone's ('system', earcons muted) or Gora's offline one ('gora'); plus the
 * «Пауза до отправки» ([pauseMs], 1000–3000) and «Подтверждать перед отправкой» ([confirm]) settings.
 */
object VoiceInput {
    private const val PREFS = "gora-voice-input"
    private val ENGINES = setOf("server", "system", "gora")
    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun engine(context: Context): String = prefs(context).getString("engine", "server")?.takeIf { it in ENGINES } ?: "server"
    fun setEngine(context: Context, value: String) { prefs(context).edit().putString("engine", value.takeIf { it in ENGINES } ?: "server").apply() }
    fun pauseMs(context: Context): Int = prefs(context).getInt("pauseMs", 1600).coerceIn(1000, 3000)
    fun confirm(context: Context): Boolean = prefs(context).getBoolean("confirm", false)
    fun update(context: Context, patch: kotlinx.serialization.json.JsonObject) {
        val edit = prefs(context).edit()
        patch["engine"]?.jsonPrimitive?.contentOrNull?.takeIf { it in ENGINES }?.let { edit.putString("engine", it) }
        patch["pauseMs"]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()?.let { edit.putInt("pauseMs", it.toInt().coerceIn(1000, 3000)) }
        patch["confirm"]?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull()?.let { edit.putBoolean("confirm", it) }
        // 2.0.0-beta.16 «Перебивать голосом»: auto (only with a headset) | always | never — same prefs file as VoiceAudio reads.
        patch["bargeIn"]?.jsonPrimitive?.contentOrNull?.takeIf { it in com.gora.mobile.native.voice.VoiceAudio.BARGE }?.let { edit.putString("bargeIn", it) }
        edit.apply()
    }
}
