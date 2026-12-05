package com.gora.mobile.native

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.serialization.json.*
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * «Проверить фразу»: the phone's own TTS says the wake phrase (and a phrase that must NOT wake) into WAV files, and both are run
 * through the same Vosk grammar + [WakeMatcher] the microphone service uses. Proves the model, grammar and sensitivity work
 * without a microphone (emulator, quiet room). Off the main thread; ~2–4 s.
 */
object WakeSelfTest {
    private const val NEGATIVE = "привет как дела"

    fun run(context: Context): String {
        val app = context.applicationContext
        if (!WakeModel.ready(app)) return """{"ok":false,"error":"model"}"""
        val settings = WakeWord.settings(app)
        val dir = File(app.cacheDir, "wake-test").apply { mkdirs() }
        val positive = File(dir, "positive.wav"); val negative = File(dir, "negative.wav")
        val spoken = synthesize(app, listOf(settings.phrase to positive, NEGATIVE to negative))
            ?: return """{"ok":false,"error":"tts"}"""
        if (!spoken) return """{"ok":false,"error":"tts"}"""
        val model = Model(WakeModel.dir(app).path)
        try {
            val yes = detect(model, settings.phrase, settings.sensitivity, positive)
            val no = detect(model, settings.phrase, settings.sensitivity, negative)
            return buildJsonObject {
                put("ok", true); put("phrase", settings.phrase)
                put("positive", yes); put("negative", no)
                put("passed", yes["detected"]?.jsonPrimitive?.boolean == true && no["detected"]?.jsonPrimitive?.boolean == false)
            }.toString()
        } finally { model.close(); positive.delete(); negative.delete() }
    }

    /** Speaks each text into its file with a private TextToSpeech instance; null when no engine is installed. */
    private fun synthesize(context: Context, jobs: List<Pair<String, File>>): Boolean? {
        val ready = CountDownLatch(1); var status = TextToSpeech.ERROR
        val engine = TextToSpeech(context) { status = it; ready.countDown() }
        try {
            if (!ready.await(8, TimeUnit.SECONDS) || status != TextToSpeech.SUCCESS) return null
            engine.language = Locale("ru", "RU")
            val done = CountDownLatch(jobs.size)
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) {}
                override fun onDone(id: String?) { done.countDown() }
                @Deprecated("Deprecated in Java") override fun onError(id: String?) { done.countDown() }
            })
            jobs.forEachIndexed { index, (text, file) -> engine.synthesizeToFile(text, null, file, "wake-test-$index") }
            if (!done.await(20, TimeUnit.SECONDS)) return false
            return jobs.all { it.second.length() > 1000 }
        } finally { engine.shutdown() }
    }

    private fun detect(model: Model, phrase: String, sensitivity: Double, wav: File): JsonObject {
        val pcm = resample16k(readWav(wav))
        val matcher = WakeMatcher(phrase, sensitivity)
        var detected = false; var heard = ""
        Recognizer(model, 16000f, WakePhrase.grammar(phrase)).use { recognizer ->
            recognizer.setWords(true)
            val chunk = 3200
            var at = 0
            while (at < pcm.size && !detected) {
                val n = minOf(chunk, pcm.size - at)
                val bytes = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN).apply { for (i in 0 until n) putShort(pcm[at + i]) }.array()
                if (recognizer.acceptWaveForm(bytes, bytes.size)) { val result = recognizer.result; heard = textOf(result); detected = matcher.onFinal(result) }
                else detected = matcher.onPartial(recognizer.partialResult)
                at += n
            }
            if (!detected) { val result = recognizer.finalResult; if (heard.isEmpty()) heard = textOf(result); detected = matcher.onFinal(result) }
        }
        return buildJsonObject { put("detected", detected); put("heard", heard) }
    }

    private fun textOf(json: String) = try { Json.parseToJsonElement(json).jsonObject["text"]?.jsonPrimitive?.contentOrNull.orEmpty() } catch (_: Exception) { "" }

    private class Pcm(val samples: ShortArray, val rate: Int)
    /** Minimal RIFF/WAVE reader for 16-bit PCM (mono or stereo → mono). */
    private fun readWav(file: File): Pcm {
        RandomAccessFile(file, "r").use { raf ->
            val bytes = ByteArray(raf.length().toInt()); raf.readFully(bytes)
            val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            var pos = 12; var rate = 22050; var channels = 1; var dataAt = -1; var dataLen = 0
            while (pos + 8 <= bytes.size) {
                val id = String(bytes, pos, 4, Charsets.US_ASCII); val size = buffer.getInt(pos + 4)
                if (id == "fmt ") { channels = buffer.getShort(pos + 10).toInt(); rate = buffer.getInt(pos + 12) }
                if (id == "data") { dataAt = pos + 8; dataLen = minOf(size, bytes.size - dataAt); break }
                pos += 8 + size + (size and 1)
            }
            if (dataAt < 0) return Pcm(ShortArray(0), rate)
            val frames = dataLen / (2 * channels)
            val out = ShortArray(frames) { i -> var sum = 0; for (c in 0 until channels) sum += buffer.getShort(dataAt + (i * channels + c) * 2); (sum / channels).toShort() }
            return Pcm(out, rate)
        }
    }
    private fun resample16k(pcm: Pcm): ShortArray {
        if (pcm.rate == 16000 || pcm.samples.isEmpty()) return pcm.samples
        val ratio = pcm.rate / 16000.0; val size = (pcm.samples.size / ratio).toInt()
        // Silence padding around the utterance, like a real capture.
        val pad = 8000
        return ShortArray(size + 2 * pad) { i ->
            val j = i - pad
            if (j < 0 || j >= size) 0 else {
                val x = j * ratio; val k = x.toInt(); val f = x - k
                val a = pcm.samples[k]; val b = pcm.samples[minOf(k + 1, pcm.samples.size - 1)]
                (a + (b - a) * f).toInt().toShort()
            }
        }
    }
}
