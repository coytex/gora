package com.gora.mobile.native.voice

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Process
import android.os.SystemClock
import android.util.Log
import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

/**
 * Gora's neural voice (voice.synthesize, add-assistant-voice-pro). Each queued sentence is POSTed as soon as it is queued, so later
 * sentences download while the current one plays (the jitter buffer between them).
 *
 * 2.0.0-beta.16 playback, rebuilt after the owner heard crackle and dropouts on a Samsung:
 * - one continuous AudioTrack per answer (MODE_STREAM, buffer ≥ 4× the minimum and ≥ pre-roll + 400 ms, no low-latency mode), fed by this high-priority writer
 *   thread;
 * - an adaptive pre-roll (0.4 s, growing to 1.2 s after a late chunk) before it starts, or the whole sentence when shorter;
 * - silence instead of an underrun whenever audio is late (the track never runs dry, stops or restarts mid-answer), and between
 *   sentences;
 * - 8 ms fades at every join;
 * - whole samples only: a network read can end in the middle of a sample, and the odd byte is carried over, never dropped;
 * - the exact rate from X-Voice-Sample-Rate, PCM16 mono, no resampling;
 * - USAGE_VOICE_COMMUNICATION while voice mode is open, so the platform echo canceller gets the far-end reference.
 *
 * Each answer logs its track underruns and the silence it had to insert (GoraVoice `tts answer …`). Reports speaking (with
 * `latencyMs` for the first sentence), a level from the real audio, done/stopped/error. A sentence that fails before any audio goes to
 * [fallback] (the phone's TextToSpeech), and the server voice is then skipped for a minute. Text and audio are never logged or stored —
 * except for QA: with a `qa/record-tts` marker in the app's external files dir, the exact PCM written to the track is saved as
 * `qa/tts-out-N.wav`.
 */
class NeuralSpeech(
    private val client: () -> OwnerClient?,
    private val qaDir: () -> File? = { null },
    private val emit: (state: String, utteranceId: String, level: Float?, error: String?, latencyMs: Long?) -> Unit,
    private val fallback: (text: String, utteranceId: String) -> Unit,
) {
    companion object {
        @Volatile private var downUntil = 0L
        fun usable() = SystemClock.elapsedRealtime() >= downUntil
        /** Adaptive pre-roll (2.0.0-beta.17): starts at [PREROLL_MIN_MS] for a fast first sound; an answer that had to be padded with
         *  silence (a late chunk) grows it by [PREROLL_STEP_MS] up to [PREROLL_MAX_MS]; every clean answer eases it back 100 ms. */
        private const val PREROLL_MIN_MS = 400
        private const val PREROLL_MAX_MS = 1_200
        private const val PREROLL_STEP_MS = 400
        @Volatile private var preroll = PREROLL_MIN_MS
        private const val LOW_WATER_MS = 120          // less queued than this while waiting → pad with silence
        private const val PAD_MS = 20
        private const val FADE_MS = 8
        private const val HOLD_MS = 1_500L            // the track idles on silence this long between sentences before the answer ends
        private const val CHUNK_TIMEOUT_MS = 15_000L
        /** 2.0.0-beta.24: the expressive «Живой голос» (voice `emotive-…`) runs on the server's CPU — 6–13 s to the first sound. */
        private const val FIRST_CHUNK_EMOTIVE_MS = 30_000L
        /** «Живой голос» and 2.0.0-beta.27 «Свой голос» (`clone-…`, the same expressive engine with the owner's reference). */
        fun slowVoice(voice: String?) = voice?.startsWith("emotive-") == true || voice?.startsWith("clone-") == true
    }
    private class Chunk(val samples: ShortArray?, val rate: Int = 0, val failure: String? = null)
    private inner class Item(val text: String, val id: String, val voice: String?, val speed: Float, val first: Boolean) {
        val queuedAt = SystemClock.elapsedRealtime()
        val chunks = LinkedBlockingQueue<Chunk>()
        @Volatile var cancelled = false
        val fetch = Thread({ download() }, "gora-tts-fetch").apply { isDaemon = true }
        fun download() {
            val c = client() ?: return chunks.put(Chunk(null, failure = "NOT_CONNECTED"))
            try {
                val body = buildJsonObject { put("text", text); voice?.let { put("voice", it) }; Pronunciation.language?.let { put("lang", it) }; put("speed", speed.toDouble()); put("format", "pcm_s16le_24000") }.toString().toByteArray()
                c.voicePost("voice/synthesize", "application/json", body) { response ->
                    val type = response.header("Content-Type").orEmpty()
                    if (type.contains("ogg") || type.contains("mpeg") || type.contains("json")) throw ProtocolFailure("TTS_FORMAT")
                    val rate = response.header("X-Voice-Sample-Rate")?.toIntOrNull() ?: 24_000
                    val source = response.body!!.source()
                    var header = if (type.contains("wav")) 44 else 0
                    var odd = -1                                   // a byte left over from the previous read (half a sample)
                    val buffer = ByteArray(4_800)
                    while (!cancelled) {
                        val n = source.read(buffer); if (n < 0) break
                        var start = 0
                        if (header > 0) { val skip = minOf(header, n); header -= skip; start = skip }
                        val bytes = (if (odd >= 0) byteArrayOf(odd.toByte()) else ByteArray(0)) + buffer.copyOfRange(start, n)
                        odd = if (bytes.size % 2 == 1) bytes.last().toInt() and 0xff else -1
                        val count = bytes.size / 2
                        if (count == 0) continue
                        chunks.put(Chunk(ShortArray(count) { i -> ((bytes[2 * i + 1].toInt() shl 8) or (bytes[2 * i].toInt() and 0xff)).toShort() }, rate))
                    }
                }
                chunks.put(Chunk(null))
            } catch (failure: ProtocolFailure) { chunks.put(Chunk(null, failure = failure.code)) }
            catch (_: Exception) { chunks.put(Chunk(null, failure = "TTS_STREAM")) }
        }
    }

    private val queue = LinkedBlockingQueue<Item>()
    @Volatile private var current: Item? = null
    @Volatile private var track: AudioTrack? = null
    private var trackRate = 0
    private var trackComm = false
    /** The track is started and fed (sentences or padding silence). */
    @Volatile private var running = false
    /** An answer is audible: true from the first sample until the last one has been heard. */
    @Volatile var playing = false; private set
    private var totalFrames = 0L
    private var tail = ShortArray(0)                      // the last FADE_MS of audio, held back so a join can fade it out
    private var fadeInNext = true
    // Per-answer stats.
    private var underrunsAtStart = 0
    private var padded = 0
    private var sentences = 0
    private var qa: RandomAccessFile? = null
    private var qaBytes = 0L
    private var qaFile: File? = null

    @Suppress("unused") private val player = Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO); loop() }, "gora-tts-play").apply { isDaemon = true; start() }

    fun speak(text: String, utteranceId: String, flush: Boolean, voice: String?, speed: Float) {
        if (flush) stop(emitStopped = true)
        // Latency is reported for a sentence queued while nothing was playing (the first of an answer); later ones wait their turn.
        val first = !busy()
        // 2.0.0-beta.24 «Живой голос»: like the server (first sentence expressive, the rest in Piper), only an answer's first sentence
        // goes to the slow expressive engine; the following ones — fetched in parallel — use the matching fast Piper voice.
        val spoken = if (!first && voice?.startsWith("emotive-") == true) (if (voice.endsWith("-male")) "ru_RU-dmitri-medium" else "ru_RU-irina-medium") else voice
        val item = Item(text, utteranceId, spoken, speed, first = first)
        item.fetch.start()
        queue.put(item)
    }

    fun busy() = playing || current != null || queue.isNotEmpty()

    fun stop(emitStopped: Boolean = true) {
        val dropped = ArrayList<Item>(); queue.drainTo(dropped)
        current?.let { dropped.add(0, it) }
        dropped.forEach { it.cancelled = true }
        current = null
        try { track?.pause(); track?.flush() } catch (_: Exception) {}
        running = false; playing = false; totalFrames = 0; tail = ShortArray(0); fadeInNext = true
        closeQa()
        if (emitStopped) dropped.map { it.id }.distinct().forEach { emit("stopped", it, null, null, null) }
    }

    private fun loop() {
        var idleSince = 0L
        while (true) {
            val item = try { if (running) queue.poll(PAD_MS.toLong(), TimeUnit.MILLISECONDS) else queue.take() } catch (_: InterruptedException) { return }
            if (item == null) {
                // Between sentences of a running answer: keep the track fed with silence for a while (the next sentence may still be
                // coming from the model), then let the answer end.
                val t = track ?: continue
                if (idleSince == 0L) idleSince = SystemClock.elapsedRealtime()
                if (SystemClock.elapsedRealtime() - idleSince < HOLD_MS) { padIfLow(t, countGap = false); continue }
                endAnswer(t); idleSince = 0L
                continue
            }
            idleSince = 0L
            if (item.cancelled) continue
            current = item
            try { play(item) } catch (_: Exception) { if (!item.cancelled) emit("error", item.id, null, "TTS_FAILED", null) }
            if (current === item) current = null
        }
    }

    private fun play(item: Item) {
        var written = 0L
        var started = false
        var lastLevelAt = 0L
        var waitedSince = SystemClock.elapsedRealtime()
        val pre = ArrayList<ShortArray>(); var preFrames = 0; var rate = trackRate.takeIf { it > 0 } ?: 24_000
        sentences++
        fadeInNext = true
        while (!item.cancelled) {
            val chunk = item.chunks.poll(PAD_MS.toLong(), TimeUnit.MILLISECONDS)
            if (item.cancelled) return
            if (chunk == null) {
                // Audio is late. A running track gets silence instead of running dry; give up after CHUNK_TIMEOUT_MS.
                track?.takeIf { running }?.let { padIfLow(it, countGap = started) }
                val limit = if (written == 0L && !started && slowVoice(item.voice)) FIRST_CHUNK_EMOTIVE_MS else CHUNK_TIMEOUT_MS
                if (SystemClock.elapsedRealtime() - waitedSince > limit) { finishFailed(item, written, "TTS_TIMEOUT"); return }
                continue
            }
            waitedSince = SystemClock.elapsedRealtime()
            if (chunk.rate > 0) rate = chunk.rate
            val samples = chunk.samples
            if (samples == null) {
                if (chunk.failure != null) { if (pre.isNotEmpty()) startAndWrite(item, pre, rate); finishFailed(item, written + preFrames, chunk.failure); return }
                break
            }
            if (!running) {
                // Prebuffer before the track starts, so the first sentence never stutters while the next bytes are in flight.
                pre.add(samples); preFrames += samples.size
                if (preFrames * 1000L / chunk.rate < preroll) continue
                startAndWrite(item, pre, chunk.rate); written += preFrames; pre.clear(); preFrames = 0; started = true
            } else {
                if (!started) { started = true; VoiceAudio.touch(); emit("speaking", item.id, 0.3f, null, latency(item)); playing = true }
                write(ensureTrack(chunk.rate), samples); written += samples.size
            }
            val now = SystemClock.elapsedRealtime()
            if (now - lastLevelAt > 90) { lastLevelAt = now; VoiceAudio.touch(); emit("speaking", item.id, level(samples), null, null) }
        }
        if (item.cancelled) return
        if (pre.isNotEmpty()) { startAndWrite(item, pre, rate); written += preFrames }
        // The sentence ends: fade its last few ms out (the next one fades in, or silence follows).
        track?.let { flushTail(it, fade = true) }
        val sentenceEnd = totalFrames
        // «done» once this sentence has actually been heard when nothing else is queued (the next sentence then continues seamlessly);
        // the silence padded after it meanwhile does not count.
        val t = track
        if (t != null && queue.isEmpty()) {
            val deadline = SystemClock.elapsedRealtime() + 2_000 + written * 1000 / maxOf(trackRate, 1)
            while (!item.cancelled && queue.isEmpty() && head(t) < sentenceEnd && SystemClock.elapsedRealtime() < deadline) { padIfLow(t, countGap = false); VoiceAudio.touch(); Thread.sleep(10) }
            if (queue.isEmpty()) playing = false          // nothing audible now; the track idles on silence until the next sentence
        }
        if (!item.cancelled) emit("done", item.id, null, null, null)
        t?.let { Log.i("GoraVoice", "tts sentence done underruns=${try { it.underrunCount - underrunsAtStart } catch (_: Exception) { -1 }} padded=$padded") }
    }

    private fun latency(item: Item): Long? = if (item.first) SystemClock.elapsedRealtime() - item.queuedAt else null

    private fun startAndWrite(item: Item, pre: List<ShortArray>, rate: Int) {
        val t = ensureTrack(rate)
        if (!running) {
            underrunsAtStart = try { t.underrunCount } catch (_: Exception) { 0 }
            padded = 0; sentences = 1
            openQa(rate)
        }
        pre.forEach { write(t, it) }
        if (!running) { t.play(); running = true }
        playing = true
        VoiceAudio.touch()
        emit("speaking", item.id, 0.3f, null, latency(item))
    }

    private fun finishFailed(item: Item, written: Long, failure: String) {
        if (written == 0L) {
            Log.i("GoraVoice", "neural tts failed $failure, phone voice")
            downUntil = SystemClock.elapsedRealtime() + 60_000
            fallback(item.text, item.id)
        } else emit("done", item.id, null, null, null)
    }

    /** Silence when less than LOW_WATER_MS is queued: the track keeps playing instead of underrunning. */
    private fun padIfLow(t: AudioTrack, countGap: Boolean) {
        if (!running) return
        val ahead = (totalFrames - head(t)) * 1000 / maxOf(trackRate, 1)
        if (ahead >= LOW_WATER_MS) return
        flushTail(t, fade = true)
        // Top back up to LOW_WATER + one pad (a HAL period can be longer than one pad on some devices).
        val ms = maxOf(PAD_MS.toLong(), LOW_WATER_MS + PAD_MS - ahead)
        write(t, ShortArray((trackRate * ms / 1000).toInt()))
        fadeInNext = true
        if (countGap) padded++
    }

    /** The answer is over: let the last audio play out, stop the track, log the stats. */
    private fun endAnswer(t: AudioTrack) {
        if (!running) return
        flushTail(t, fade = true)
        // Underruns while the answer was audible; draining the last buffer below counts as one more on most HALs, so it is excluded.
        val audibleUnderruns = try { t.underrunCount - underrunsAtStart } catch (_: Exception) { -1 }
        val deadline = SystemClock.elapsedRealtime() + 1_500
        while (queue.isEmpty() && head(t) < totalFrames && SystemClock.elapsedRealtime() < deadline) Thread.sleep(10)
        VoiceAudio.touch()                                                 // the echo window starts when the answer has been heard
        if (queue.isNotEmpty()) return                                     // a late sentence arrived: keep going
        val underruns = try { t.underrunCount - underrunsAtStart } catch (_: Exception) { -1 }
        try { t.pause(); t.flush() } catch (_: Exception) {}
        running = false; playing = false; totalFrames = 0
        val used = preroll
        preroll = if (padded > 0) minOf(PREROLL_MAX_MS, preroll + PREROLL_STEP_MS) else maxOf(PREROLL_MIN_MS, preroll - 100)
        Log.i("GoraVoice", "tts answer sentences=$sentences underruns=$audibleUnderruns (incl. final drain $underruns) padded=$padded preroll=${used}ms→${preroll}ms rate=$trackRate comm=$trackComm")
        closeQa()
    }

    /** Writes [samples], fading in after a join and holding back the last FADE_MS for the next join. */
    private fun write(t: AudioTrack, samples: ShortArray) {
        if (samples.isEmpty()) return
        val fade = maxOf(1, trackRate * FADE_MS / 1000)
        val data = if (fadeInNext) samples.copyOf().also { s -> val n = minOf(fade, s.size); for (i in 0 until n) s[i] = (s[i] * (i + 1) / n).toShort(); fadeInNext = false } else samples
        val all = if (tail.isEmpty()) data else tail + data
        val keep = minOf(fade, all.size)
        push(t, all, all.size - keep)
        tail = all.copyOfRange(all.size - keep, all.size)
    }
    private fun flushTail(t: AudioTrack, fade: Boolean) {
        if (tail.isEmpty()) return
        val out = tail.copyOf()
        if (fade) { val n = out.size; for (i in 0 until n) out[i] = (out[i] * (n - i) / n).toShort() }
        push(t, out, out.size)
        tail = ShortArray(0)
    }
    private fun push(t: AudioTrack, samples: ShortArray, count: Int) {
        if (playing) VoiceAudio.touch()
        var offset = 0
        while (offset < count) {
            val n = t.write(samples, offset, count - offset, AudioTrack.WRITE_BLOCKING)
            if (n <= 0) break
            offset += n
        }
        totalFrames += offset
        qa?.let { file -> try { val b = ByteArray(offset * 2); for (i in 0 until offset) { b[2 * i] = samples[i].toByte(); b[2 * i + 1] = (samples[i].toInt() shr 8).toByte() }; file.write(b); qaBytes += b.size } catch (_: Exception) {} }
    }
    private fun head(t: AudioTrack): Long = t.playbackHeadPosition.toLong() and 0xffffffffL

    private fun ensureTrack(rate: Int): AudioTrack {
        val comm = VoiceAudio.active
        track?.let { if (trackRate == rate && (running || trackComm == comm)) return it }
        try { track?.release() } catch (_: Exception) {}
        val min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val attributes = if (comm) AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
            else AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
        val created = AudioTrack.Builder()
            .setAudioAttributes(attributes)
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(maxOf(min * 4, rate * 2 * (PREROLL_MAX_MS + 400) / 1000))   // ≥ 4× minimum and room for the whole pre-roll + 400 ms (written before play())
            .setTransferMode(AudioTrack.MODE_STREAM).build()
        track = created; trackRate = rate; trackComm = comm; totalFrames = 0; running = false
        return created
    }

    private fun openQa(rate: Int) {
        if (!com.gora.mobile.BuildConfig.QA_HOOKS) return   // A-16: the QA recorder exists only in QA builds
        val dir = try { qaDir() } catch (_: Exception) { null } ?: return
        if (!File(dir, "record-tts").exists()) return
        val n = (dir.listFiles { f -> f.name.startsWith("tts-out-") }?.size ?: 0) + 1
        val file = File(dir, "tts-out-$n.wav")
        try { qa = RandomAccessFile(file, "rw").apply { setLength(0); write(ByteArray(44)) }; qaBytes = 0; qaFile = file; qaRate = rate } catch (_: Exception) { qa = null }
    }
    private var qaRate = 24_000
    private fun closeQa() {
        val file = qa ?: return
        qa = null
        try {
            val b = java.nio.ByteBuffer.allocate(44).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            b.put("RIFF".toByteArray()); b.putInt((36 + qaBytes).toInt()); b.put("WAVE".toByteArray())
            b.put("fmt ".toByteArray()); b.putInt(16); b.putShort(1); b.putShort(1); b.putInt(qaRate); b.putInt(qaRate * 2); b.putShort(2); b.putShort(16)
            b.put("data".toByteArray()); b.putInt(qaBytes.toInt())
            file.seek(0); file.write(b.array()); file.close()
            Log.i("GoraVoice", "qa tts recorded ${qaFile?.name} bytes=$qaBytes")
        } catch (_: Exception) {}
    }

    private fun level(samples: ShortArray): Float {
        var sum = 0.0
        for (s in samples) sum += s.toDouble() * s
        val rms = sqrt(sum / maxOf(1, samples.size)) / 32768.0
        return (rms * 4).toFloat().coerceIn(0.1f, 1f)
    }
}
