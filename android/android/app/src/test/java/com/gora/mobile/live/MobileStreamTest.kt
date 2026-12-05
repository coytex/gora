package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class MobileStreamTest {
    private fun event(seq:Long,body:String)=ViewerFrame.Event(seq,ContractV1.parse(body).objectValue())
    @Test fun reasoningAndToolProgressSurviveJournalRestoreWithoutReplayDuplication() {
        val scope=ChatSelection(BoundIdentity("s","p","d"),"chat","sub","codex","m")
        var p=StreamProjection("run")
        p=p.apply(event(1,"""{"type":"reasoning-start","id":"r"}"""))
        val delta=event(2,"""{"type":"reasoning-delta","id":"r","delta":"Thinking"}""")
        p=p.apply(delta).apply(delta)
        p=p.apply(event(3,"""{"type":"tool-input-start","toolCallId":"call","toolName":"read_file"}"""))
        p=p.apply(event(4,"""{"type":"tool-output-available","toolCallId":"call","output":{"ok":true}}"""))
        val restored=JournalCodec.decode(scope,JournalCodec.encode(scope,SavedConversation(projection=p))).projection!!
        assertEquals("Thinking",restored.details.first().text)
        assertEquals("output-available",restored.details.last().state)
        assertEquals(4L,restored.cursor);assertEquals(2,restored.details.size)
    }
    @Test fun historicalToolAndReasoningPartsAreVisibleWithoutExecutingActions() {
        val history=ContractV1.transcript(ContractV1.parse("""[{"id":"answer","role":"assistant","parts":[{"type":"reasoning","text":"Reason"},{"type":"tool-search","toolCallId":"c","state":"output-available"}]}]"""))
        assertEquals(2,history.single().details.size);assertEquals("Reason",history.single().details.first().text)
    }
}
