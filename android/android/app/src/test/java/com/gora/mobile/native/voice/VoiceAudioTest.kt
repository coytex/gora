package com.gora.mobile.native.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 2.0.0-beta.16 echo text guard: the loudspeaker heard back is dropped, the owner's own words are not. */
class VoiceAudioTest {
    private val said = "Сейчас в Москве плюс девять градусов, переменная облачность. Вечером обещают небольшой дождь."

    @Test fun echoOfTheAnswerIsDropped() {
        assertTrue(VoiceAudio.isEcho("сейчас в москве плюс девять градусов", said))
        // ASR mishears a word or two of the echo: still the speaker.
        assertTrue(VoiceAudio.isEcho("вечером обещают небольшие дожди", said))
        assertTrue(VoiceAudio.isEcho("переменная облачность вечером обещают", said))
    }

    @Test fun theOwnersWordsAreKept() {
        assertFalse(VoiceAudio.isEcho("а что у меня завтра в календаре", said))
        assertFalse(VoiceAudio.isEcho("поставь будильник на семь тридцать", said))
        // Short replies are never dropped, even when they repeat a word of the answer.
        assertFalse(VoiceAudio.isEcho("дождь", said))
        assertFalse(VoiceAudio.isEcho("да, сейчас", said))
        assertFalse(VoiceAudio.isEcho("сейчас в москве плюс девять", ""))
    }

    @Test fun similarityIsTheShareOfHeardWords() {
        assertEquals(1.0, VoiceAudio.similarity("плюс девять градусов", said), 1e-9)
        assertEquals(0.0, VoiceAudio.similarity("", said), 1e-9)
        assertTrue(VoiceAudio.similarity("плюс девять градусов и ещё что-то совсем другое про работу", said) < 0.6)
    }
}
