package com.gora.mobile.native.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * 2.0.0-beta.13 Gora's own microphone capture: 16 kHz mono PCM16 in 20 ms frames, the platform noise suppressor (and echo canceller
 * in duplex mode, so the owner can talk over a spoken answer), other apps ducked through audio focus (never muted), no tones.
 *
 * QA: a WAV (PCM16, 16 kHz, mono) placed in the app's external files dir `qa/inject*.wav` (adb push; nothing else can write there)
 * replaces the microphone for one utterance, paced in real time, followed by silence; the file is deleted once read. Audio is never stored.
 */
class VoiceCapture(private val context: Context, private val duplex: Boolean) {
    companion object {
        const val RATE = 16_000
        const val FRAME = 320                     // 20 ms
        /** The oldest pending QA injection file, if any. */
        /** Only a finished file (not modified for 1.5 s): never one adb is still writing. */
        fun injection(context: Context): File? = if (!com.gora.mobile.BuildConfig.QA_HOOKS) null else context.getExternalFilesDir("qa")?.listFiles { f -> f.name.startsWith("inject") && f.name.endsWith(".wav") && System.currentTimeMillis() - f.lastModified() > 1_500 }?.minByOrNull { it.name }
    }
    private var record: AudioRecord? = null
    private var suppressor: NoiseSuppressor? = null
    private var echo: AcousticEchoCanceler? = null
    private var focus: AudioFocusRequest? = null
    private var injected: ShortArray? = null
    private var injectedAt = 0
    private var startedAt = 0L
    private var frames = 0L
    var source = "mic"; private set

    /** Switches to a pending QA injection file (at open, or when one appears while listening — barge-in QA). */
    private fun inject(): Boolean {
        val file = injection(context) ?: return false
        val pcm = try { wav(file.readBytes()) } catch (_: Exception) { null }
        file.delete()
        if (pcm == null) return false
        injected = pcm; injectedAt = 0; frames = 0; source = "qa"; startedAt = SystemClock.elapsedRealtime()
        Log.i("GoraVoice", "capture qa inject frames=${pcm.size / FRAME}")
        return true
    }

    /** Null on success, else an error code (MIC_PERMISSION_DENIED, MIC_BUSY, SPEECH_UNAVAILABLE). */
    fun open(): String? {
        if (inject()) return null
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) return "SPEECH_UNAVAILABLE"
        val created = try {
            AudioRecord(if (duplex) MediaRecorder.AudioSource.VOICE_COMMUNICATION else MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, RATE / 2))
        } catch (_: SecurityException) { return "MIC_PERMISSION_DENIED" } catch (_: Exception) { return "MIC_BUSY" }
        if (created.state != AudioRecord.STATE_INITIALIZED) { created.release(); return "MIC_BUSY" }
        record = created
        try { if (NoiseSuppressor.isAvailable()) suppressor = NoiseSuppressor.create(created.audioSessionId)?.apply { enabled = true } } catch (_: Exception) {}
        try { if (duplex && AcousticEchoCanceler.isAvailable()) echo = AcousticEchoCanceler.create(created.audioSessionId)?.apply { enabled = true } } catch (_: Exception) {}
        duck()
        try { created.startRecording() } catch (_: Exception) { close(); return "MIC_BUSY" }
        if (created.recordingState != AudioRecord.RECORDSTATE_RECORDING) { close(); return "MIC_BUSY" }
        startedAt = SystemClock.elapsedRealtime()
        return null
    }

    /** Fills [frame] (FRAME samples); false when the source failed. */
    fun read(frame: ShortArray): Boolean {
        injected?.let { pcm ->
            // Real-time pacing: one 20 ms frame per 20 ms of wall clock, silence after the file ends.
            val due = startedAt + (frames + 1) * 20
            val wait = due - SystemClock.elapsedRealtime(); if (wait > 0) Thread.sleep(wait)
            for (i in 0 until FRAME) frame[i] = if (injectedAt + i < pcm.size) pcm[injectedAt + i] else 0
            injectedAt += FRAME; frames++
            return true
        }
        val r = record ?: return false
        if (frames % 25 == 0L && inject()) return read(frame)
        var got = 0
        while (got < FRAME) { val n = r.read(frame, got, FRAME - got); if (n < 0) return false; got += n }
        frames++
        return true
    }

    fun close() {
        try { record?.stop() } catch (_: Exception) {}
        try { record?.release() } catch (_: Exception) {}
        try { suppressor?.release() } catch (_: Exception) {}
        try { echo?.release() } catch (_: Exception) {}
        record = null; suppressor = null; echo = null; injected = null
        focus?.let { f -> try { context.getSystemService(AudioManager::class.java)?.abandonAudioFocusRequest(f) } catch (_: Exception) {} }
        focus = null
    }

    /** Other apps lower their volume while the owner talks (they are not muted and nothing beeps). */
    private fun duck() {
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setWillPauseWhenDucked(false).build()
        try { if (context.getSystemService(AudioManager::class.java)?.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focus = request } catch (_: Exception) {}
    }

    /** PCM16 mono 16 kHz WAV → samples (QA injection only). */
    private fun wav(bytes: ByteArray): ShortArray? {
        val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        if (bytes.size < 44 || String(bytes, 0, 4) != "RIFF" || String(bytes, 8, 4) != "WAVE") return null
        var pos = 12; var rate = 0; var channels = 0; var bits = 0
        while (pos + 8 <= bytes.size) {
            val id = String(bytes, pos, 4); val size = b.getInt(pos + 4)
            if (id == "fmt ") { channels = b.getShort(pos + 10).toInt(); rate = b.getInt(pos + 12); bits = b.getShort(pos + 22).toInt() }
            if (id == "data") {
                if (rate != RATE || channels != 1 || bits != 16) return null
                val n = minOf(size, bytes.size - pos - 8) / 2
                return ShortArray(n) { b.getShort(pos + 8 + it * 2) }
            }
            pos += 8 + size + (size and 1)
        }
        return null
    }
}
