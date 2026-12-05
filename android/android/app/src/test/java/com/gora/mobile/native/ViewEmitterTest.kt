package com.gora.mobile.native

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executors

class ViewEmitterTest {
    @Test fun streamingUpdatesAreCoalescedButTheFinalStateAlwaysArrives() {
        val sink=RecordingSink();val scheduler=Executors.newSingleThreadScheduledExecutor()
        try {
            val emitter=ViewEmitter(sink,scheduler,60)
            repeat(200) {i->emitter.chat {"""{"streamText":"$i"}"""};Thread.sleep(0,100_000)}
            val last=sink.waitFor("chatChanged") {it.getValue("streamText").toString()=="\"199\""}
            assertNotNull(last)
            val count=sink.named("chatChanged").size
            assertTrue("coalesced, got $count",count<10)
            assertEquals("""{"streamText":"0"}""",sink.events.first().second)   // leading edge is immediate
        } finally {scheduler.shutdownNow()}
    }
    @Test fun identicalViewsAreNotEmittedTwiceAndImmediateBypassesTheWindow() {
        val sink=RecordingSink();val scheduler=Executors.newSingleThreadScheduledExecutor()
        try {
            val emitter=ViewEmitter(sink,scheduler,10_000)
            emitter.session("""{"a":1}""");emitter.session("""{"a":1}""");emitter.session("""{"a":2}""")
            assertEquals(2,sink.named("sessionChanged").size)
            emitter.chat {"""{"v":1}"""};emitter.chat {"""{"v":2}"""}
            assertEquals(1,sink.named("chatChanged").size)       // inside the 10 s window: held back
            emitter.chat(immediate=true) {"""{"v":3}"""}
            assertEquals("""{"v":3}""",sink.events.last().second)
        } finally {scheduler.shutdownNow()}
    }
}
