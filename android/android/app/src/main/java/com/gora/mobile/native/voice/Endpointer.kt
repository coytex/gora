package com.gora.mobile.native.voice

/**
 * 2.0.0-beta.13: decides, frame by frame, when the owner has finished a sentence. Fed one VAD decision per 20 ms frame (plus the live
 * partial text when there is one). Pure Kotlin so the rules are unit-tested (EndpointerTest).
 *
 * - Speech starts after [ONSET_MS] of speech within the last [ONSET_WINDOW_MS] (a click or a cough is not a start).
 * - The utterance ends after a trailing silence of [pauseMs] («Пауза до отправки», 1–3 s, default 1.6 s), longer when the sentence is
 *   obviously not finished: the partial ends with a conjunction/preposition/filler (+[CONTINUATION_MS]), only a little has been said yet
 *   (+[SHORT_START_MS]), or the speech so far is choppy (+[CHOPPY_MS]). Never cuts mid-sentence on a short breath: a silence is only
 *   counted once it has lasted [GAP_MS]; shorter gaps are part of speech.
 * - `hold` mode (hold-to-talk) never ends by itself — only [finish] or the [maxMs] cap.
 * - While an answer is being spoken ([playing]), nothing times out and a barge-in needs [BARGE_MS] of continuous speech (echo and
 *   the TTS tail are short and broken; a person talking over it is not).
 */
class Endpointer(pauseMs: Int, private val hold: Boolean = false, private val noSpeechMs: Long = 8_000, private val maxMs: Long = 60_000) {
    enum class Event { NONE, SPEECH_START, BARGE_IN, END, NO_SPEECH, MAX }
    companion object {
        const val FRAME_MS = 20
        const val ONSET_MS = 120
        const val ONSET_WINDOW_MS = 240
        const val GAP_MS = 200
        const val CONTINUATION_MS = 900
        const val SHORT_START_MS = 500
        const val CHOPPY_MS = 400
        const val BARGE_MS = 280
        const val MAX_PAUSE_MS = 4_000
        /** Words after which a Russian (or English) sentence goes on. Lower-case, ё→е. */
        val CONTINUATIONS = setOf(
            "и", "а", "но", "или", "либо", "что", "чтобы", "как", "когда", "если", "потому", "поэтому", "так", "то", "же", "ли", "да",
            "в", "во", "на", "с", "со", "к", "ко", "по", "о", "об", "обо", "от", "до", "из", "у", "за", "под", "над", "для", "без", "про", "через", "при", "перед", "между", "около",
            "мне", "меня", "мой", "моя", "мою", "мои", "это", "этот", "эту", "который", "которая", "которые", "где", "куда", "чем", "чтоб",
            "ну", "э", "эм", "м", "мм", "вот", "типа", "короче", "значит", "например", "также", "тоже", "еще", "ещё", "очень", "самый", "самая",
            "and", "or", "but", "the", "a", "an", "to", "of", "in", "on", "for", "with", "at", "from", "that", "because", "if", "so", "um", "uh",
        )
        fun continues(partial: String): Boolean {
            val last = partial.trim().lowercase().replace('ё', 'е').trimEnd('.', ',', '!', '?', '…', ' ').substringAfterLast(' ')
            if (last.isEmpty()) return false
            if (partial.trim().endsWith(",") || partial.trim().endsWith("-") || partial.trim().endsWith(":")) return true
            return last in CONTINUATIONS
        }
    }

    var pauseMs: Int = pauseMs.coerceIn(800, 3_000)
    /** An answer is being spoken (voice mode duplex): no timeouts, barge-in rules. */
    var playing = false
        set(value) { if (field && !value) sinceStartMs = 0; if (!field && value) bargeReported = false; field = value }

    private var elapsedMs = 0L
    private var sinceStartMs = 0L            // time without speech before the first word (reset when playback ends)
    private var started = false
    private var speechMs = 0                 // total speech so far
    private var silenceMs = 0                // trailing silence
    private var runMs = 0                    // current continuous speech run
    private var segments = 0                 // speech runs separated by counted gaps
    private val window = ArrayDeque<Boolean>()
    private var partial = ""
    private var bargeReported = false
    var ended = false; private set

    fun partial(text: String) { if (text.isNotBlank()) partial = text }

    /** The trailing silence that ends the sentence right now. */
    fun threshold(): Int {
        var t = pauseMs
        if (continues(partial)) t += CONTINUATION_MS
        if (speechMs < 700) t += SHORT_START_MS
        if (segments >= 3 && speechMs / segments < 450) t += CHOPPY_MS
        return t.coerceAtMost(MAX_PAUSE_MS)
    }

    fun frame(speech: Boolean): Event {
        if (ended) return Event.NONE
        elapsedMs += FRAME_MS
        window.addLast(speech); while (window.size > ONSET_WINDOW_MS / FRAME_MS) window.removeFirst()
        runMs = if (speech) runMs + FRAME_MS else 0
        if (!started) {
            if (playing) {
                if (runMs >= BARGE_MS && !bargeReported) { bargeReported = true; started = true; speechMs = runMs; segments = 1; return Event.BARGE_IN }
                return Event.NONE
            }
            sinceStartMs += FRAME_MS
            if (window.count { it } * FRAME_MS >= ONSET_MS) { started = true; speechMs = window.count { it } * FRAME_MS; segments = 1; return Event.SPEECH_START }
            if (!hold && sinceStartMs >= noSpeechMs) { ended = true; return Event.NO_SPEECH }
            if (elapsedMs >= maxMs) { ended = true; return Event.MAX }
            return Event.NONE
        }
        // Already talking (or noise started the utterance) when the answer began: sustained speech over it is still a barge-in.
        if (playing && runMs >= BARGE_MS && !bargeReported) { bargeReported = true; speechMs += FRAME_MS; silenceMs = 0; return Event.BARGE_IN }
        if (speech) {
            if (silenceMs >= GAP_MS) segments++
            speechMs += FRAME_MS; silenceMs = 0
        } else silenceMs += FRAME_MS
        if (elapsedMs >= maxMs) { ended = true; return Event.MAX }
        if (!hold && !playing && silenceMs >= threshold()) { ended = true; return Event.END }
        return Event.NONE
    }

    /** Hold-to-talk release or «Готово»: the utterance ends now. */
    fun finish() { ended = true }
    val heardSpeech get() = started
}
