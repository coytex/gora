package com.gora.mobile.live

import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class TranscriptCacheTest {
    @Before fun clean() {TranscriptCache.clear()}
    private fun page(revision:Long,text:String="привет")=OlderMessages(listOf(TranscriptMessage("m$revision","user",text)),HistoryPage(3,true,revision))
    @Test fun keepsTheNewestPageOfAChatWithItsRevision() {
        TranscriptCache.put("s1",page(1));TranscriptCache.put("s1",page(2))
        assertEquals(2L,TranscriptCache.peek("s1")!!.page.revision)
        assertNull(TranscriptCache.peek("other"))
    }
    @Test fun forgetsTheLeastRecentlyUsedChatsAndNeverCachesAHugePage() {
        repeat(20) {TranscriptCache.put("s$it",page(it.toLong()))}
        assertNull(TranscriptCache.peek("s0"));assertNotNull(TranscriptCache.peek("s19"))
        TranscriptCache.put("big",page(1,"я".repeat(2_000_000)))
        assertNull(TranscriptCache.peek("big"))
    }
}
