package com.gora.mobile.native.voice

import org.junit.Assert.*
import org.junit.Test

class EndpointerTest {
    private fun Endpointer.run(speech: Boolean, ms: Int): List<Endpointer.Event> = (0 until ms / Endpointer.FRAME_MS).map { frame(speech) }.filter { it != Endpointer.Event.NONE }

    @Test fun shortClickIsNotSpeechAndSilenceTimesOut() {
        val e = Endpointer(1600)
        assertTrue(e.run(true, 60).isEmpty())
        assertEquals(listOf(Endpointer.Event.NO_SPEECH), e.run(false, 8_000))
    }

    @Test fun sentenceEndsAfterThePause() {
        val e = Endpointer(1600)
        assertEquals(listOf(Endpointer.Event.SPEECH_START), e.run(true, 1_500))
        e.partial("поставь будильник на семь утра")
        assertTrue(e.run(false, 1_500).isEmpty())
        assertEquals(listOf(Endpointer.Event.END), e.run(false, 200))
    }

    @Test fun midSentencePausesAfterAConjunctionWaitLonger() {
        val e = Endpointer(1600)
        e.run(true, 1_500)
        e.partial("напомни завтра купить молоко и")
        assertTrue("never cut after «и»", e.run(false, 2_400).isEmpty())
        e.run(true, 800)                      // the sentence goes on
        e.partial("напомни завтра купить молоко и хлеб")
        assertTrue(e.run(false, 1_500).isEmpty())
        assertEquals(listOf(Endpointer.Event.END), e.run(false, 200))
    }

    @Test fun longSentenceWithBreathsIsOneUtterance() {
        val e = Endpointer(1600)
        val events = mutableListOf<Endpointer.Event>()
        repeat(6) { events += e.run(true, 900); events += e.run(false, 700) }   // speech with 0.7 s breaths
        assertEquals(listOf(Endpointer.Event.SPEECH_START), events)
    }

    @Test fun holdModeNeverEndsByItself() {
        val e = Endpointer(1000, hold = true)
        e.run(true, 500)
        assertTrue(e.run(false, 10_000).isEmpty())
        e.finish(); assertTrue(e.ended)
    }

    @Test fun pauseSettingIsHonouredAndClamped() {
        val e = Endpointer(3000)
        e.run(true, 1_500); e.partial("какая погода завтра")
        assertTrue(e.run(false, 2_980).isEmpty())
        assertEquals(listOf(Endpointer.Event.END), e.run(false, 40))
        assertEquals(3000, Endpointer(9999).pauseMs)
    }

    @Test fun duringPlaybackOnlySustainedSpeechBargesIn() {
        val e = Endpointer(1600); e.playing = true
        assertTrue("echo blips and long silence are ignored while speaking", (e.run(true, 120) + e.run(false, 20_000)).isEmpty())
        assertEquals(listOf(Endpointer.Event.BARGE_IN), e.run(true, 400))
        assertTrue(e.run(true, 1_000).isEmpty())
        e.playing = false
        e.partial("стоп, лучше расскажи про погоду")
        assertEquals(listOf(Endpointer.Event.END), e.run(false, 1_700))
    }

    @Test fun talkingWhenTheAnswerStartsStillBargesIn() {
        val e = Endpointer(1600)
        assertEquals(listOf(Endpointer.Event.SPEECH_START), e.run(true, 300))   // noise or an early word started the utterance
        e.playing = true
        assertTrue("no end while the answer plays", e.run(false, 5_000).isEmpty())
        assertEquals(listOf(Endpointer.Event.BARGE_IN), e.run(true, 600))
        e.playing = false
        e.run(true, 800)
        assertEquals(listOf(Endpointer.Event.END), e.run(false, 1_700))
    }

    @Test fun continuationWords() {
        assertTrue(Endpointer.continues("купи молоко и"))
        assertTrue(Endpointer.continues("я хочу поехать в"))
        assertTrue(Endpointer.continues("напомни, что,"))
        assertFalse(Endpointer.continues("купи молоко"))
        assertFalse(Endpointer.continues(""))
    }
}
