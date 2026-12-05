package com.gora.mobile.assistant

import org.junit.Assert.*
import org.junit.Test

class SpeechQueueTest {
    private class Sink:SpeechSink {
        val sent=mutableListOf<Pair<String,String>>();var stops=0;var fail=false
        override fun enqueue(text:String,id:String):Boolean {sent+=text to id;return !fail}
        override fun stop(){stops++}
    }
    @Test fun completeAnswerOneInFlightUnicodeAndSentenceBoundaries() {
        val input="Привет! Это ответ с 😀 и ё.\n".repeat(12)
        val sink=Sink();val statuses=mutableListOf<String>();val q=SpeechQueue(sink){statuses+=it}
        q.play(input,32);assertEquals(1,sink.sent.size)
        var i=0
        while(q.active){val (text,id)=sink.sent[i++];assertTrue(text.length<=32);assertFalse(Character.isHighSurrogate(text.last()));assertFalse(Character.isLowSurrogate(text.first()));q.done(id)}
        assertEquals(input,sink.sent.joinToString(""){it.first});assertTrue(statuses.last().contains("завершена"))
    }
    @Test fun joinedEmojiAndCombiningSequencesStayTogether() {
        val family="👨‍👩‍👧‍👦"
        val input="abc $family конец "+"e\u0301".repeat(10)
        val chunks=SpeechQueue.split(input,12)
        assertEquals(input,chunks.joinToString(""));assertTrue(chunks.any {it.contains(family)})
        assertFalse(chunks.any {it.startsWith("\u0301") || it.startsWith("\u200d") || it.endsWith("\u200d")})
    }
    @Test fun preferredSentenceBoundaryCannotSplitCombiningWhitespace() {
        val input="a".repeat(7)+". \u0301"+"x".repeat(8)
        val chunks=SpeechQueue.split(input,10)
        assertEquals(input,chunks.joinToString(""));assertFalse(chunks.any {it.startsWith("\u0301")})
    }
    @Test fun stopNewPlaybackDuplicateAndErrorFenceLateCallbacks() {
        val sink=Sink();val q=SpeechQueue(sink){}
        q.play("old ".repeat(20),10);val old=sink.sent.last().second
        q.stop();q.done(old);assertEquals(1,sink.sent.size)
        q.play("new ".repeat(20),10);val current=sink.sent.last().second
        q.done(old);assertEquals(2,sink.sent.size)
        q.done(current);val next=sink.sent.last().second;val count=sink.sent.size
        q.done(current);assertEquals(count,sink.sent.size)
        q.error(next);q.done(next);assertFalse(q.active);assertEquals(count,sink.sent.size)
    }
    @Test fun overLimitAndEngineRejectionAreExplicitNoPrefixPlayback() {
        val sink=Sink();val q=SpeechQueue(sink){}
        try{q.play("x".repeat(SpeechQueue.maxText+1),4000);fail()}catch(e:VoiceFailure){assertEquals("TTS_TEXT_LIMIT",e.code)}
        assertTrue(sink.sent.isEmpty())
        sink.fail=true;q.play("short",4000);assertFalse(q.active)
    }
}
