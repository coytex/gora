package com.gora.mobile.native.voice

import android.content.Context
import com.gora.mobile.NativeEvents
import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.ProtocolFailure
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sqrt

/**
 * 2.0.0-beta.27 «Свой голос»: a 10–30 s sample of the owner's voice (recorded here at 16 kHz mono, or a picked audio file) goes as the
 * raw body to `POST /voice/clones/check` (quality only) and `POST /voice/clones?name=…&consent=1` (saves; the voice is `clone-<id>`).
 * While recording, `cloneRecord` events carry `{level, seconds}`; recording stops itself at [MAX_SECONDS].
 */
class VoiceClones(private val context: Context, private val client: () -> OwnerClient?) {
    companion object { const val MAX_SECONDS = 40 }
    @Volatile private var recording: Thread? = null
    @Volatile private var stopping = false
    private val file get() = File(context.cacheDir, "clone").apply { mkdirs() }.let { File(it, "recording.wav") }

    /** Null when recording started, else MIC_PERMISSION_DENIED / MIC_BUSY / SPEECH_UNAVAILABLE / BUSY. */
    fun start(): String? {
        if (recording != null) return "BUSY"
        val capture = VoiceCapture(context, duplex = false)
        capture.open()?.let { return it }
        stopping = false
        val pcm = ByteArrayOutputStream()
        recording = Thread({
            val frame = ShortArray(VoiceCapture.FRAME)
            var frames = 0
            val max = MAX_SECONDS * VoiceCapture.RATE / VoiceCapture.FRAME
            try {
                while (!stopping && frames < max && capture.read(frame)) {
                    pcm.write(ByteBuffer.allocate(frame.size * 2).order(ByteOrder.LITTLE_ENDIAN).apply { asShortBuffer().put(frame) }.array())
                    frames++
                    if (frames % 5 == 0) {
                        var sum = 0.0; for (v in frame) sum += v.toDouble() * v
                        val level = (sqrt(sum / frame.size) / 6000.0).coerceIn(0.0, 1.0)
                        NativeEvents.emit("cloneRecord", """{"level":$level,"seconds":${frames * VoiceCapture.FRAME / VoiceCapture.RATE.toDouble()}}""")
                    }
                }
            } finally {
                capture.close()
                file.writeBytes(wav(pcm.toByteArray()))
                recording = null
                NativeEvents.emit("cloneRecord", """{"done":true,"seconds":${frames * VoiceCapture.FRAME / VoiceCapture.RATE.toDouble()}}""")
            }
        }, "gora-clone-record").apply { isDaemon = true; start() }
        return null
    }

    /** Stops and waits for the file → `{path, seconds}`. */
    fun stop(): String {
        val thread = recording
        stopping = true
        thread?.join(3_000)
        val f = file
        if (!f.exists()) throw ProtocolFailure("NO_RECORDING")
        val seconds = (f.length() - 44).coerceAtLeast(0) / 2.0 / VoiceCapture.RATE
        return """{"path":${kotlinx.serialization.json.JsonPrimitive(f.absolutePath)},"seconds":$seconds}"""
    }

    /** `check` → {durationSec, quality}; `create` → {id, name, voice, durationSec, quality}. Only files in the app's cache are sent. */
    fun upload(path: String, create: Boolean, name: String?): String {
        val source = File(path).canonicalFile
        if (!source.path.startsWith(File(context.cacheDir, "clone").canonicalPath) || !source.exists()) throw ProtocolFailure("FILE_MISSING")
        val c = client() ?: throw ProtocolFailure("NOT_CONNECTED")
        val type = if (source.name.endsWith(".wav")) "audio/wav" else "application/octet-stream"
        val query = if (create) mapOf("name" to (name?.trim()?.take(60)?.takeIf { it.isNotEmpty() } ?: "Мой голос"), "consent" to "1") else emptyMap()
        return c.voicePost(if (create) "voice/clones" else "voice/clones/check", type, source.readBytes(), query) { response -> response.body?.string().orEmpty() }
    }

    private fun wav(pcm: ByteArray): ByteArray {
        val b = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()); b.putInt(36 + pcm.size); b.put("WAVE".toByteArray())
        b.put("fmt ".toByteArray()); b.putInt(16); b.putShort(1); b.putShort(1); b.putInt(VoiceCapture.RATE); b.putInt(VoiceCapture.RATE * 2); b.putShort(2); b.putShort(16)
        b.put("data".toByteArray()); b.putInt(pcm.size); b.put(pcm)
        return b.array()
    }
}
