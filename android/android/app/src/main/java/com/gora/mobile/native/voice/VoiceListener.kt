package com.gora.mobile.native.voice

import android.content.Context
import android.util.Log
import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.native.VoskDictation
import com.konovalov.vad.webrtc.VadWebRTC
import com.konovalov.vad.webrtc.config.FrameSize
import com.konovalov.vad.webrtc.config.Mode
import com.konovalov.vad.webrtc.config.SampleRate
import org.vosk.Recognizer
import kotlin.math.log10
import kotlin.math.sqrt

/**
 * 2.0.0-beta.13 one utterance on Gora's own capture: VoiceCapture → WebRTC VAD → Endpointer (adaptive end of sentence, hold-to-talk,
 * barge-in) → the server's recognizer ([client] non-null; the whole utterance once it ends) and/or the offline Vosk model (the live
 * partial text, and the result when there is no server). Audio is kept only from the moment the VAD hears speech (with 400 ms of
 * pre-roll), so silence and the echo of a spoken answer never leave the phone. Events (same channel as the system recognizer): listening, speech, bargeIn, level, partial,
 * processing, final | end | error. Recognised text is never logged.
 */
class VoiceListener(
    private val context: Context,
    /** The server's recognizer (resolved when the utterance ends; may connect), or null for offline only. */
    private val client: (() -> OwnerClient?)?,
    private val lang: String,
    private val pauseMs: Int,
    private val hold: Boolean,
    private val duplex: Boolean,
    /** Whether an answer is being spoken right now (duplex barge-in) and how to stop it. */
    private val speaking: () -> Boolean,
    private val stopSpeaking: () -> Unit,
    private val emit: (state: String, text: String, level: Float, engine: String) -> Unit,
) {
    companion object {
        /** Audio kept from before the detected start: 400 ms normally; 1.2 s for a barge-in, which fires only after sustained speech (a
         *  short «Стоп,» followed by a pause would otherwise be lost). */
        private const val PREROLL_FRAMES = 20
        private const val BARGE_PREROLL_FRAMES = 60
    }
    @Volatile private var cancelled = false
    @Volatile private var finishing = false
    private val engine = if (client != null) "server" else "offline"

    fun start() { Thread({ run() }, "gora-voice").apply { isDaemon = true; start() } }
    /** Hold-to-talk release / «Готово»: recognise what was said so far. */
    fun finish() { finishing = true }
    fun cancel() { cancelled = true }

    private fun run() {
        val capture = VoiceCapture(context, duplex)
        var vad: VadWebRTC? = null
        var vosk: Recognizer? = null
        var asr: ServerAsr? = null
        try {
            capture.open()?.let { emit("error", it, 0f, engine); return }
            vad = VadWebRTC(SampleRate.SAMPLE_RATE_16K, FrameSize.FRAME_SIZE_320, Mode.AGGRESSIVE, 0, 0)
            if (VoskDictation.ready(context)) vosk = try { Recognizer(VoskDictation.model(context), VoiceCapture.RATE.toFloat()).apply { setWords(true) } } catch (_: Throwable) { null }
            if (client == null && vosk == null) { emit("error", "SPEECH_UNAVAILABLE", 0f, engine); return }
            val endpointer = Endpointer(pauseMs, hold)
            // 2.0.0-beta.16: on the loudspeaker the microphone is deaf while an answer plays (+ a tail); talking over it by voice is
            // only allowed with a headset or «Перебивать голосом: Всегда» (VoiceAudio). Hold-to-talk is the owner's explicit turn.
            val bargeByVoice = duplex && !hold && VoiceAudio.bargeByVoice(context)
            var lastAudibleAt = 0L
            var deafFrames = 0
            Log.i("GoraVoice", "listen mode=${if (hold) "hold" else "auto"} duplex=$duplex bargeByVoice=$bargeByVoice engine=$engine source=${capture.source}")
            emit("listening", "", 0f, engine)
            val frame = ShortArray(VoiceCapture.FRAME)
            val preroll = ArrayDeque<ShortArray>()
            var streaming = false
            var lastPartial = ""
            var levelTick = 0
            var floorDb = -60.0
            val voskText = StringBuilder()
            fun partial(text: String) {
                if (text.isBlank() || text == lastPartial) return
                lastPartial = text; endpointer.partial(text); emit("partial", text, 0f, engine)
            }
            var speechAt = 0L
            var serverPartial = false
            fun begin(keep: Int) {
                streaming = true; speechAt = android.os.SystemClock.elapsedRealtime()
                if (client != null) asr = ServerAsr(context, client, lang)
                preroll.toList().takeLast(keep).forEach { f -> asr?.feed(f); vosk?.acceptWaveForm(f, f.size) }
                preroll.clear()
            }
            while (!cancelled) {
                if (!capture.read(frame)) { emit("error", "MIC_BUSY", 0f, engine); return }
                var sum = 0.0
                for (s in frame) sum += s.toDouble() * s
                val db = 20 * log10(sqrt(sum / frame.size) / 32768.0 + 1e-9)
                // The room's noise floor, learnt from non-speech frames only (a long monologue never raises it): VAD speech must also
                // stand 6 dB out of it, so steady noise (fan, traffic) is not taken for speech.
                val voiced = try { vad.isSpeech(frame) } catch (_: Exception) { db > -45 }
                floorDb = if (db < floorDb) floorDb + (db - floorDb) * 0.05 else if (!voiced) floorDb + (db - floorDb) * 0.01 else floorDb
                val audible = duplex && speaking()
                val now = android.os.SystemClock.elapsedRealtime()
                if (audible) lastAudibleAt = now
                val deaf = duplex && !hold && !bargeByVoice && (audible || now - lastAudibleAt < VoiceAudio.TAIL_MS)
                if (deaf) {
                    // Half-duplex: nothing heard while the assistant talks (or right after) opens an utterance or is ever sent.
                    endpointer.playing = true                       // no timeouts while deaf
                    preroll.clear(); deafFrames++
                    if (!streaming) { endpointer.frame(false); if (++levelTick % 3 == 0) emit("level", "", 0f, engine); continue }
                }
                endpointer.playing = audible
                // While an answer plays, its echo must not count: a barge-in needs a voice clearly above the room — 12 dB over the floor
                // and louder than -42 dBFS — not the speaker leaking back into the microphone (with a headset there is little to leak).
                val speech = voiced && db > (if (endpointer.playing) maxOf(-42.0, floorDb + 12) else maxOf(-55.0, floorDb + 6))
                if (++levelTick % 3 == 0) emit("level", "", ((db + 55) / 40).toFloat().coerceIn(0f, 1f), engine)
                if (deaf) continue                                  // an utterance already open keeps its audio clean of the answer
                // 2.0.0-beta.35: the server's live transcript (streaming ASR) beats the offline partial when it comes.
                if (streaming) asr?.takePartial()?.let { serverPartial = true; partial(it) }
                if (streaming) { asr?.feed(frame.copyOf()); vosk?.let { r ->
                    // Vosk closes a segment on its own pauses: keep the segments, show them with the running partial (unless the server's
                    // live text is coming — Vosk keeps listening for the offline fallback).
                    if (r.acceptWaveForm(frame, frame.size)) VoskDictation.meaningful(r.result).takeIf { it.isNotEmpty() }?.let { voskText.append(it).append(' ') }
                    else if (!serverPartial) partial((voskText.toString() + VoskDictation.textOf(r.partialResult, "partial")).trim())
                } }
                else { preroll.addLast(frame.copyOf()); while (preroll.size > BARGE_PREROLL_FRAMES) preroll.removeFirst() }
                if (finishing) { Log.i("GoraVoice", "finish requested speech=$streaming"); endpointer.finish(); break }
                when (endpointer.frame(speech)) {
                    Endpointer.Event.SPEECH_START -> { begin(PREROLL_FRAMES); emit("speech", "", 0f, engine) }
                    Endpointer.Event.BARGE_IN -> { stopSpeaking(); if (!streaming) begin(BARGE_PREROLL_FRAMES); emit("bargeIn", "", 0f, engine); Log.i("GoraVoice", "barge-in: spoken answer stopped") }
                    Endpointer.Event.END, Endpointer.Event.MAX -> { Log.i("GoraVoice", "end of speech after ${endpointer.threshold()}ms pause"); com.gora.mobile.live.VoiceTiming.endOfSpeech(); break }
                    Endpointer.Event.NO_SPEECH -> { Log.i("GoraVoice", "no speech"); emit("end", "", 0f, engine); return }
                    Endpointer.Event.NONE -> {}
                }
            }
            if (cancelled) { asr?.cancel(); return }
            capture.close()
            if (!streaming) { emit("end", "", 0f, engine); return }   // hold released before any speech
            emit("processing", "", 0f, engine)
            val offline = vosk?.let { (voskText.toString() + VoskDictation.meaningful(it.finalResult)).trim() }.orEmpty()
            var by = "offline"
            val text = asr?.let { server ->
                try { server.finish().also { if (it.isNotBlank()) by = "server" }.ifBlank { offline } } catch (failure: ProtocolFailure) {
                    Log.i("GoraVoice", "server transcribe failed ${failure.code}")
                    if (offline.isEmpty()) { emit("error", if (failure.code == "VOICE_UNAVAILABLE") "SPEECH_UNAVAILABLE" else "NETWORK", 0f, engine); return }
                    offline
                }
            } ?: offline
            if (cancelled) return
            // 2.0.0-beta.16 echo guard: a transcript that is mostly what the assistant just said is the loudspeaker, not the owner.
            // Compared with what was said up to ECHO_WINDOW_MS before the utterance began (a long echo outlives the window otherwise).
            if (text.isNotBlank() && VoiceAudio.isEcho(text, VoiceAudio.recent(speechAt))) { Log.i("GoraVoice", "echo guard: dropped a transcript matching the spoken answer (deafFrames=$deafFrames)"); emit("end", "", 0f, engine); return }
            if (text.isBlank()) emit("end", "", 0f, engine) else { com.gora.mobile.live.VoiceTiming.mark("asr-result $by"); emit("final", text, 0f, by) }
        } catch (failure: Throwable) {
            Log.i("GoraVoice", "listener failed ${failure.javaClass.simpleName}")
            emit("error", "SPEECH_UNAVAILABLE", 0f, engine)
        } finally {
            capture.close()
            try { vad?.close() } catch (_: Throwable) {}
            try { vosk?.close() } catch (_: Throwable) {}
        }
    }
}
