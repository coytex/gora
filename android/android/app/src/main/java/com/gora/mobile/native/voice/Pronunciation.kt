package com.gora.mobile.native.voice

/**
 * 2.0.0-beta.25 «Произношение / English» (english-pronunciation-api.md): while the practice toggle is on, the server recognizer is asked
 * for English with pronunciation scoring (`lang=en&pronunciation=1&target=…&accent=…`), the full scoring result goes to JS as a
 * `pronunciation` event, and the next hub turn carries `deviceContext.pronunciation = {practice: true, id}` so the assistant coaches
 * on exactly that utterance. [target] is the phrase the assistant asked to repeat (`<repeat>…</repeat>`), set from JS.
 */
object Pronunciation {
    @Volatile var enabled = false; private set
    @Volatile var target: String? = null; private set
    @Volatile var accent: String = "en-us"; private set
    /** 2.0.0-beta.27: the lesson sub-chat — the server then picks the target itself and tells attempts from conversation. */
    @Volatile var lesson: String? = null; private set
    /** 2.0.0-beta.30: the lesson's language (en, de, …): synthesis speaks `<repeat>` in it (`lang` in /voice/synthesize). */
    @Volatile var language: String? = null; private set
    @Volatile private var lastId: String? = null
    @Volatile private var lastAt = 0L
    private const val ID_TTL_MS = 30 * 60_000L

    fun set(on: Boolean, phrase: String?, accentCode: String?) {
        enabled = on
        if (!on) { lesson = null; language = null }
        target = phrase?.trim()?.takeIf { it.isNotEmpty() && it.length <= 300 }
        accent = if (accentCode == "en-gb") "en-gb" else "en-us"
        if (!on) { lastId = null; lastAt = 0L }
    }

    /** Extra query for `/voice/transcribe` (empty when practice is off). */
    fun query(): Map<String, String> = if (!enabled) emptyMap() else lesson?.let { id ->
        // A lesson: no `lang` (the server's default `mixed` keeps Russian questions Russian), the target comes from the lesson chat.
        // 2.0.0-beta.34: `async=1` — the text at ~2.4 s, the score later via voice.pronunciationResult (older servers ignore it).
        mapOf("pronunciation" to "1", "lesson" to id, "accent" to accent, "async" to "1")
    } ?: buildMap {
        put("lang", "en"); put("language", "en"); put("pronunciation", "1"); put("accent", accent)
        target?.let { put("target", it) }
    }

    /** Lesson mode on (practice on, transcribe with `lesson=`) or off (null). */
    fun setLesson(subChatId: String?, lang: String? = null) {
        lesson = subChatId?.takeIf { it.isNotBlank() }
        language = if (lesson == null) null else lang?.takeIf { it.matches(Regex("[a-z]{2}(-[a-z]{2})?")) }
        if (lesson != null) enabled = true
    }

    fun remember(id: String?) { if (id != null) { lastId = id; lastAt = System.currentTimeMillis() } }

    /** For the turn's deviceContext: practice on, plus the last fresh analysis id (consumed once). */
    fun takeContextId(): String? {
        val id = lastId; val fresh = id != null && System.currentTimeMillis() - lastAt < ID_TTL_MS
        lastId = null
        return if (fresh) id else null
    }
}
