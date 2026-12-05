package com.gora.mobile.live

/**
 * 2.0.0-beta.33: where a voice turn's time goes — `adb logcat -s GoraVoiceTiming` prints, per turn, the milliseconds from the end of the
 * owner's speech to the ASR result, the sent turn, the first LLM token, the first TTS chunk queued and the first sound. Step names and
 * times only (no text). Pure Kotlin (the coordinator is JVM-tested): the app plugs the Android log in as [sink].
 */
object VoiceTiming {
    @Volatile var sink: (String) -> Unit = {}
    @Volatile var clock: () -> Long = { System.nanoTime() / 1_000_000 }
    @Volatile private var start = 0L
    private val seen = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    /** The owner stopped talking: a new turn's clock starts. */
    fun endOfSpeech() { start = clock(); seen.clear(); sink("+0ms end-of-speech") }
    /** One step, logged once per turn (only while a voice turn is being timed). */
    fun mark(step: String) {
        val at = start
        if (at == 0L || !seen.add(step)) return
        val ms = clock() - at
        if (ms > 120_000) { start = 0L; return }   // a stale turn: stop timing
        sink("+${ms}ms $step")
    }
}
