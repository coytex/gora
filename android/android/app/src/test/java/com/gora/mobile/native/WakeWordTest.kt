package com.gora.mobile.native

import org.junit.Assert.*
import org.junit.Test

class WakeWordTest {
    @Test fun phraseIsNormalised() {
        assertEquals("окей гора", WakePhrase.normalize("  Окей, Гора! "))
        assertEquals("елка", WakePhrase.normalize("Ёлка"))
        assertEquals("[\"окей гора\",\"[unk]\"]", WakePhrase.grammar("Окей, Гора"))
    }
    private fun result(vararg w: Pair<String, Double>) = "{\"result\":[" + w.joinToString(",") { "{\"conf\":${it.second},\"word\":\"${it.first}\"}" } + "],\"text\":\"${w.joinToString(" ") { it.first }}\"}"
    @Test fun finalNeedsConfidenceAndWholePhrase() {
        val m = WakeMatcher("Окей, Гора", 0.5)
        assertTrue(m.onFinal(result("окей" to 1.0, "гора" to 0.9)))
        assertTrue(m.onFinal(result("[unk]" to 1.0, "окей" to 0.8, "гора" to 0.8)))
        assertFalse(m.onFinal(result("окей" to 1.0)))
        assertFalse(m.onFinal(result("окей" to 0.4, "гора" to 0.4)))
        assertFalse(m.onFinal("{\"text\":\"\"}"))
    }
    @Test fun partialsOnlyAtHighSensitivity() {
        assertFalse(WakeMatcher("Окей, Гора", 0.5).onPartial("{\"partial\":\"окей гора\"}"))
        assertTrue(WakeMatcher("Окей, Гора", 0.9).onPartial("{\"partial\":\"окей гора\"}"))
        assertFalse(WakeMatcher("Окей, Гора", 0.9).onPartial("{\"partial\":\"окей\"}"))
    }
    @Test fun voicesRankedAndChunked() {
        val local = VoiceInfo("ru-ru-x-ruc-local", "ru-RU", 400, 300, false, true)
        val net = VoiceInfo("ru-ru-x-ruf-network", "ru-RU", 400, 400, true, true)
        val missing = VoiceInfo("ru-ru-x-rud-local", "ru-RU", 500, 100, false, false)
        val en = VoiceInfo("en-us-x-tpf-local", "en-US", 500, 100, false, true)
        val sorted = VoiceRanking.sorted(listOf(en, local, missing, net))
        assertEquals(listOf("ru-ru-x-ruf-network", "ru-ru-x-ruc-local", "en-us-x-tpf-local"), sorted.map { it.id })
        assertEquals("ru-ru-x-ruf-network", VoiceRanking.defaultRussian(sorted)!!.id)
        val chunks = VoiceRanking.chunks("Привет. ".repeat(1000), 3500)
        assertTrue(chunks.all { it.length <= 3500 } && chunks.size >= 2)
    }
    @Test fun settingsClamp() {
        val merged = TtsSettings.merge(TtsSettings(null, 1f, "voice"), kotlinx.serialization.json.Json.parseToJsonElement("{\"rate\":9,\"autoSpeak\":\"x\"}") as kotlinx.serialization.json.JsonObject)
        assertEquals(2f, merged.rate); assertEquals("voice", merged.autoSpeak)
    }
}
