package com.gora.mobile.native.voice

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.SystemClock
import android.provider.ContactsContract
import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * 2.0.0-beta.13 the server's recognizer (add-voice-module contract §1): the utterance — collected from the moment the VAD heard speech,
 * kept in memory only — goes as one `POST voice/transcribe?lang=` WAV (PCM16 16 kHz mono) when the phone decides the sentence is over;
 * the best engines with vocabulary biasing work on whole utterances, so the live text meanwhile is Vosk's. The server adds the owner's
 * «Словарь», dossier, projects, boards and habits; the phone adds its top contact names (`X-Voice-Hints`, never stored server-side).
 */
class ServerAsr(private val context: Context, private val client: () -> OwnerClient?, private val lang: String) {
    companion object {
        /** Until when the server's recognizer is skipped (404 on an older server, 503 nothing configured): elapsedRealtime. */
        @Volatile private var downUntil = 0L
        fun usable() = SystemClock.elapsedRealtime() >= downUntil
        private const val MAX_BYTES = 2 * 60 * VoiceCapture.RATE * 2     // 2 min
        /** 2.0.0-beta.35 streaming: until when `/voice/transcribe/stream` is skipped (an older server, a failed upgrade). */
        @Volatile private var streamDownUntil = 0L
        /**
         * Streaming only when the server says it's ready (cs-deploy verifies the endpoint before enabling it): set from `voice.isAvailable`
         * → `streamingAsr: true` on connect ([refreshStreaming]). Off by default, so an endpoint that upgrades but isn't verified is never used.
         */
        @Volatile var streamingAllowed = false
        /** Asks the server whether streaming ASR is switched on (a blocking tRPC call; run off the main thread). */
        fun refreshStreaming(client: OwnerClient) {
            streamingAllowed = try { ((client.call("voice.isAvailable", JsonObject(emptyMap()), false) as? JsonObject)?.get("streamingAsr") as? JsonPrimitive)?.booleanOrNull == true } catch (_: Exception) { false }
            android.util.Log.i("GoraVoice", "streaming asr ${if (streamingAllowed) "on" else "off"}")
        }
        private const val STREAM_CHUNK = VoiceCapture.RATE * 2 / 10        // 100 ms of PCM16
        private const val FINAL_WAIT_MS = 8_000L
        @Volatile private var hints: Pair<Long, String>? = null
        /** Up to 100 contact names, starred and most contacted first; URL-encoded and comma-joined. Cached 10 min. */
        fun contactHints(context: Context): String {
            hints?.let { (at, value) -> if (SystemClock.elapsedRealtime() - at < 600_000) return value }
            val value = try {
                if (context.checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) "" else {
                    val names = LinkedHashSet<String>()
                    context.contentResolver.query(ContactsContract.Contacts.CONTENT_URI, arrayOf(ContactsContract.Contacts.DISPLAY_NAME_PRIMARY), null, null,
                        "${ContactsContract.Contacts.STARRED} DESC, ${ContactsContract.Contacts.TIMES_CONTACTED} DESC, ${ContactsContract.Contacts.LAST_TIME_CONTACTED} DESC")?.use { c ->
                        while (c.moveToNext() && names.size < 100) c.getString(0)?.trim()?.replace(",", " ")?.takeIf { it.length in 2..60 }?.let { names.add(it) }
                    }
                    URLEncoder.encode(names.joinToString(","), "UTF-8").replace("+", "%20")
                }
            } catch (_: Exception) { "" }
            hints = SystemClock.elapsedRealtime() to value
            return value
        }
    }
    private val audio = ByteArrayOutputStream()

    fun feed(frame: ShortArray) {
        if (audio.size() >= MAX_BYTES) return
        val bytes = ByteBuffer.allocate(frame.size * 2).order(ByteOrder.LITTLE_ENDIAN).apply { asShortBuffer().put(frame) }.array()
        synchronized(audio) { audio.write(bytes) }
        if (stream == null && streamingAllowed && SystemClock.elapsedRealtime() >= streamDownUntil) stream = Stream().also { it.open() }
        stream?.add(bytes)
    }

    /** The server's live transcript while the owner talks (streaming), taken once; null when there is nothing new. */
    fun takePartial(): String? = stream?.takePartial()

    // ---- 2.0.0-beta.35 streaming ASR: `wss …/voice/transcribe/stream` while the owner is still talking ----------------------------
    // The audio goes up in 100 ms frames as it is heard; at the phone's end of speech `eos` asks for the final (the same shape as
    // /voice/transcribe), so the transcript lands well under a second later. Any failure falls back to the POST with the same audio.
    @Volatile private var stream: Stream? = null
    private inner class Stream {
        @Volatile var socket: okhttp3.WebSocket? = null
        @Volatile var failed = false
        @Volatile var final: JsonObject? = null
        @Volatile private var partialText: String? = null
        private val done = java.util.concurrent.CountDownLatch(1)
        /** Heard but not yet sent (everything from the first frame until the socket is open, then 100 ms at a time). */
        private val pending = ByteArrayOutputStream()
        fun add(bytes: ByteArray) { synchronized(pending) { pending.write(bytes) }; if (socket != null) pump() }
        fun takePartial(): String? { val text = partialText; partialText = null; return text }
        fun open() = Thread({
            try {
                val c = client() ?: throw ProtocolFailure("NOT_CONNECTED")
                socket = c.voiceSocket("voice/transcribe/stream", object : okhttp3.WebSocketListener() {
                    override fun onMessage(webSocket: okhttp3.WebSocket, text: String) {
                        val msg = try { Json.parseToJsonElement(text).jsonObject } catch (_: Exception) { return }
                        when (msg["type"]?.jsonPrimitive?.contentOrNull) {
                            "partial" -> msg["text"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let { partialText = it }
                            "final" -> { final = msg; done.countDown() }
                            "error" -> { fail("error ${msg["code"]?.jsonPrimitive?.contentOrNull}") }
                        }
                    }
                    override fun onFailure(webSocket: okhttp3.WebSocket, t: Throwable, response: okhttp3.Response?) {
                        if (response?.code == 404 || response?.code == 426) streamDownUntil = SystemClock.elapsedRealtime() + 10 * 60_000
                        fail("socket ${response?.code ?: t.javaClass.simpleName}")
                    }
                    override fun onClosed(webSocket: okhttp3.WebSocket, code: Int, reason: String) { if (final == null) fail("closed $code") }
                })
                socket!!.send(start().toString())
                pump()
            } catch (failure: Exception) {
                if ((failure as? ProtocolFailure)?.code == "VOICE_UNAVAILABLE") streamDownUntil = SystemClock.elapsedRealtime() + 10 * 60_000
                fail("open ${(failure as? ProtocolFailure)?.code ?: failure.javaClass.simpleName}")
            }
        }, "gora-asr-stream").apply { isDaemon = true; start() }
        private fun fail(why: String) { if (!failed) android.util.Log.i("GoraVoice", "asr stream fallback: $why"); failed = true; done.countDown() }
        /** Sends what was heard so far in 100 ms frames; with [all] also the tail. */
        @Synchronized fun pump(all: Boolean = false) {
            val ws = socket ?: return
            if (failed) return
            val bytes = synchronized(pending) {
                if (pending.size() < STREAM_CHUNK && !(all && pending.size() > 0)) return
                pending.toByteArray().also { pending.reset() }
            }
            var at = 0
            while (bytes.size - at >= STREAM_CHUNK) { ws.send(okio.ByteString.of(*bytes.copyOfRange(at, at + STREAM_CHUNK))); at += STREAM_CHUNK }
            if (at < bytes.size) { if (all) ws.send(okio.ByteString.of(*bytes.copyOfRange(at, bytes.size))) else synchronized(pending) { val rest = pending.toByteArray(); pending.reset(); pending.write(bytes, at, bytes.size - at); pending.write(rest) } }
        }
        private fun start() = buildJsonObject {
            put("type", "start")
            val practice = Pronunciation.query()
            if (practice.isEmpty()) {
                put("lang", lang)
                contactHints(context).takeIf { it.isNotEmpty() }?.let { put("hints", it) }
            } else {
                practice["lang"]?.let { put("lang", it) }
                putJsonObject("pronunciation") {
                    practice["lesson"]?.let { put("lesson", it) } ?: put("practice", practice["lang"] ?: "en")
                    practice["accent"]?.let { put("accent", it) }
                    practice["target"]?.let { put("target", it) }
                }
            }
        }
        /** End of speech: the rest of the audio, `eos`, and the final (null → the POST fallback). */
        fun finish(): JsonObject? {
            if (socket == null) { val opened = SystemClock.elapsedRealtime() + 1_500; while (socket == null && !failed && SystemClock.elapsedRealtime() < opened) Thread.sleep(20) }
            val ws = socket ?: return null
            if (failed) return null
            pump(all = true)
            ws.send("""{"type":"eos"}""")
            done.await(FINAL_WAIT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
            val result = final
            if (result == null) { ws.send("""{"type":"cancel"}"""); fail("no final in ${FINAL_WAIT_MS}ms") }
            ws.close(1000, null)
            return result
        }
        fun cancel() { socket?.let { it.send("""{"type":"cancel"}"""); it.close(1000, null) } }
    }

    /** The utterance was dropped (barge-in, close): the stream, if any, is cancelled. */
    fun cancel() { stream?.cancel(); stream = null }

    /** The recognised text ("" = nothing said), or a ProtocolFailure (VOICE_UNAVAILABLE / ENGINE_FAILED / NETWORK_UNCERTAIN / HTTP_n). */
    fun finish(): String {
        val hints = contactHints(context)
        val c = client() ?: throw ProtocolFailure("NOT_CONNECTED")
        // 2.0.0-beta.35: the streamed final when it came; the POST below otherwise (older server, a dropped socket, a timeout).
        stream?.let { live ->
            stream = null
            live.finish()?.let { body ->
                com.gora.mobile.live.VoiceTiming.mark("asr-stream ${body["msAfterEos"]?.jsonPrimitive?.contentOrNull ?: "?"}ms-server")
                audio.reset()
                return handle(body, Pronunciation.query().isNotEmpty())
            }
        }
        return try {
            // 2.0.0-beta.25: English pronunciation practice replaces the language and adds scoring (no Russian contact hints then).
            val practice = Pronunciation.query()
            val query = if (practice.isEmpty()) mapOf("language" to lang, "lang" to lang) else practice
            val headers = if (practice.isNotEmpty() || hints.isEmpty()) emptyMap() else mapOf("X-Voice-Hints" to hints)
            c.voicePost("voice/transcribe", "audio/wav", wav(synchronized(audio) { audio.toByteArray() }), query, headers) { response ->
                handle(Json.parseToJsonElement(response.body?.string().orEmpty()).jsonObject, practice.isNotEmpty())
            }
        } catch (failure: ProtocolFailure) {
            when (failure.code) {
                "VOICE_UNAVAILABLE", "HTTP_503" -> { downUntil = SystemClock.elapsedRealtime() + 5 * 60_000; throw ProtocolFailure("VOICE_UNAVAILABLE") }
                "HTTP_502" -> throw ProtocolFailure("ENGINE_FAILED")
                else -> throw failure
            }
        } finally { audio.reset() }
    }

    /** A transcribe answer (POST or the streamed final) → the text for the turn; practice answers also go to JS. */
    private fun handle(body: JsonObject, practice: Boolean): String {
        if (practice) {
            Pronunciation.remember(body["pronunciationId"]?.jsonPrimitive?.contentOrNull)
            com.gora.mobile.NativeEvents.emit("pronunciation", body.toString())
        }
        // In a lesson the bubble and the turn use `messageText` (what was heard); whisper's free text of an attempt is noise.
        val message = if (Pronunciation.lesson != null) body["messageText"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } else null
        return (message ?: body["text"]?.jsonPrimitive?.contentOrNull ?: "").trim()
    }

    private fun wav(pcm: ByteArray): ByteArray {
        val b = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()); b.putInt(36 + pcm.size); b.put("WAVE".toByteArray())
        b.put("fmt ".toByteArray()); b.putInt(16); b.putShort(1); b.putShort(1); b.putInt(VoiceCapture.RATE); b.putInt(VoiceCapture.RATE * 2); b.putShort(2); b.putShort(16)
        b.put("data".toByteArray()); b.putInt(pcm.size); b.put(pcm)
        return b.array()
    }
}
