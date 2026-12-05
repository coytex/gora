package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** 2.0.0-beta.62: the live protocol never fails on harmless input. The sequences are the ones an API agent run really sends. */
class ProtocolToleranceTest {
    private fun chunk(json:String)=Json.parseToJsonElement(json).jsonObject
    private fun StreamProjection.feed(vararg chunks:String):StreamProjection {
        var p=this
        chunks.forEach { p=p.apply(ViewerFrame.Event(p.cursor+1,chunk(it))) }
        return p
    }
    /** One step of an API agent run: every step reuses txt-0 and reasoning-0. */
    private fun step(text:String)=arrayOf(
        """{"type":"start-step"}""",
        """{"type":"reasoning-start","id":"reasoning-0"}""","""{"type":"reasoning-delta","id":"reasoning-0","delta":"думаю про $text"}""","""{"type":"reasoning-end","id":"reasoning-0"}""",
        """{"type":"text-start","id":"txt-0"}""","""{"type":"text-delta","id":"txt-0","delta":"$text"}""","""{"type":"text-end","id":"txt-0"}""",
        """{"type":"finish-step"}""")

    @Test fun theSameTextIdInEveryStepOpensANewPartEachTime() {
        val p=StreamProjection("run").feed(*step("один"),*step("два"),*step("три"),"""{"type":"finish"}""")
        assertEquals(listOf("txt-0","txt-0#1","txt-0#2"),p.parts.map { it.id })
        assertEquals("один\n\nдва\n\nтри",p.text)
        assertTrue(p.finished);assertTrue(p.parts.all { it.closed })
    }
    @Test fun theSameReasoningIdInEveryStepIsOneCardPerStepInOrder() {
        val p=StreamProjection("run").feed(*step("раз"),*step("два"))
        val cards=p.details.filter { it.kind=="reasoning" }
        assertEquals(listOf("reasoning-0","reasoning-0#1"),cards.map { it.id })
        assertEquals(listOf("думаю про раз","думаю про два"),cards.map { it.text })
        assertTrue(cards.all { it.state=="complete" })
    }
    @Test fun aRepeatedStartOfAnOpenPartKeepsAppendingToIt() {
        val p=StreamProjection("run").feed("""{"type":"text-start","id":"a"}""","""{"type":"text-delta","id":"a","delta":"раз "}""","""{"type":"text-start","id":"a"}""","""{"type":"text-delta","id":"a","delta":"два"}""")
        assertEquals(1,p.parts.size);assertEquals("раз два",p.text)
    }
    @Test fun aServerThatSkipsTextEndStillSeparatesTheStepsAtFinishStep() {
        val p=StreamProjection("run").feed("""{"type":"text-start","id":"t"}""","""{"type":"text-delta","id":"t","delta":"A"}""","""{"type":"finish-step"}""","""{"type":"text-start","id":"t"}""","""{"type":"text-delta","id":"t","delta":"B"}""")
        assertEquals("A\n\nB",p.text)
    }
    @Test fun deltaAndEndForAPartThatNeverStartedOpenItAndNeverAskForAReplay() {
        val p=StreamProjection("run").feed("""{"type":"text-delta","id":"ghost","delta":"привет"}""","""{"type":"text-end","id":"nobody"}""","""{"type":"text-delta","id":"ghost","delta":" мир"}""")
        assertEquals("привет мир",p.text)
    }
    @Test fun aDeltaForAClosedPartOpensTheNextOneInsteadOfAskingForAReplay() {
        val p=StreamProjection("run").feed("""{"type":"text-start","id":"t"}""","""{"type":"text-delta","id":"t","delta":"A"}""","""{"type":"text-end","id":"t"}""","""{"type":"text-delta","id":"t","delta":"B"}""")
        assertEquals("A\n\nB",p.text)
    }
    @Test fun missingNullOrNonStringDeltaIsEmptyAndNeverThrows() {
        val p=StreamProjection("run").feed("""{"type":"text-start","id":"t"}""","""{"type":"text-delta","id":"t"}""","""{"type":"text-delta","id":"t","delta":null}""","""{"type":"text-delta","id":"t","delta":5}""","""{"type":"text-delta","id":"t","delta":"ок"}""")
        assertEquals("ок",p.text);assertEquals(5L,p.cursor)
    }
    @Test fun aChunkAfterFinishIsData() {
        val p=StreamProjection("run").feed("""{"type":"text-start","id":"t"}""","""{"type":"text-delta","id":"t","delta":"A"}""","""{"type":"finish"}""","""{"type":"text-start","id":"t"}""","""{"type":"text-delta","id":"t","delta":"B"}""")
        assertEquals("A\n\nB",p.text);assertFalse("a later chunk reopens the run",p.finished)
    }
    @Test fun aChunkWithoutAUsableTypeOnlyMovesTheCursor() {
        val p=StreamProjection("run").feed("""{}""","""{"type":7}""","""{"type":""}""","""{"type":null,"id":"t"}""")
        assertEquals(4L,p.cursor);assertEquals("",p.text);assertTrue(p.details.isEmpty())
    }
    @Test fun unknownTypesAreDisplayMetadataAndExtraFieldsAreIgnored() {
        val p=StreamProjection("run").feed("""{"type":"start","messageId":"m"}""","""{"type":"message-metadata","messageMetadata":{"a":1}}""","""{"type":"data-whatever","data":{"x":1},"extra":true}""","""{"type":"source-url","url":"u"}""","""{"type":"error","errorText":"x"}""")
        assertEquals(5L,p.cursor)
    }
    @Test fun aSavedProjectionWithTheOldSingleIdKeepsWorking() {
        // Journals written before beta.62 hold the plain id; a later start under it gets "#1".
        val old=StreamProjection("run",3,listOf(TextPart("txt-0","старый",true)))
        val p=old.feed("""{"type":"text-start","id":"txt-0"}""","""{"type":"text-delta","id":"txt-0","delta":"новый"}""")
        assertEquals(listOf("txt-0","txt-0#1"),p.parts.map { it.id });assertEquals("старый\n\nновый",p.text)
        val back=JournalCodec.decode(sel,JournalCodec.encode(sel,SavedConversation(null,p))).projection!!
        assertEquals(p.parts,back.parts)
    }

    private val identity=BoundIdentity("s","p","d");private val sel=ChatSelection(identity,"c","sc","codex","m")

    @Test fun toolChunksUpdateInPlaceAndNeverGoBackwards() {
        var items=emptyList<MessageDetail>()
        fun feed(json:String) { items=MessageDetails.apply(items,chunk(json)) }
        feed("""{"type":"tool-input-available","toolCallId":"a","toolName":"Bash","input":{"command":"ls"}}""")
        feed("""{"type":"tool-input-available","toolCallId":"b","toolName":"Read","input":{"path":"x"}}""")
        feed("""{"type":"tool-input-available","toolCallId":"a","toolName":"Bash","input":{"command":"ls"}}""")
        assertEquals(listOf("a","b"),items.map { it.id })
        feed("""{"type":"tool-output-available","toolCallId":"a","output":"ok"}""")
        feed("""{"type":"tool-input-start","toolCallId":"a"}""")
        val a=items.first { it.id=="a" }
        assertEquals("output-available",a.state);assertEquals("Bash",a.label);assertTrue(a.text.contains("ok"))
        assertEquals(listOf("a","b"),items.map { it.id })
    }
    @Test fun toolChunksWithOddFieldsAreSkipped() {
        var items=emptyList<MessageDetail>()
        listOf("""{"type":"tool-input-available","toolCallId":5,"toolName":"x"}""","""{"type":"tool-input-available"}""","""{"type":"tool-output-available","toolCallId":"z","toolName":9,"output":"r"}""").forEach { items=MessageDetails.apply(items,chunk(it)) }
        assertEquals(listOf("z"),items.map { it.id });assertEquals("Инструмент",items.single().label)
    }
    @Test fun reasoningWithoutAStartOrAnIdIsOpenedAndEndWithoutOneIsIgnored() {
        var items=emptyList<MessageDetail>()
        listOf("""{"type":"reasoning-delta","id":"r","delta":"a"}""","""{"type":"reasoning-end","id":"other"}""","""{"type":"reasoning-delta","delta":"b"}""","""{"type":"reasoning-delta","id":"r","delta":5}""").forEach { items=MessageDetails.apply(items,chunk(it)) }
        assertEquals(listOf("r","reasoning"),items.map { it.id });assertEquals("a",items[0].text);assertEquals("streaming",items[0].state)
    }
    @Test fun anOversizeEventBecomesAQuietNoteAndMovesTheCursor() {
        val huge="""{"id":1,"result":{"type":"data","data":{"json":{"type":"event","seq":42,"event":{"type":"tool-output-available","toolCallId":"t","output":""""+"x".repeat(ContractV1.maxFrameBytes+10)+""""}}}}}"""
        val event=ContractV1.oversizeEvent(huge)!!
        assertEquals(42L,event.seq)
        val p=StreamProjection("run",41).apply(event)
        assertEquals(42L,p.cursor);assertEquals("Шаг пропущен",p.details.single().label)
        assertNull(ContractV1.oversizeEvent("""{"id":1,"result":{"type":"started"}}"""))
        assertNull("no seq in the first bytes: not recoverable here",ContractV1.oversizeEvent("x".repeat(ContractV1.maxFrameBytes+10)))
    }

    private fun frame(json:String)=ContractV1.wsFrame(json,1)
    @Test fun unknownFramesAreSkippedNotFatal() {
        assertEquals(ViewerFrame.Started,frame("""{"id":1,"result":{"type":"ping"}}"""))
        assertEquals(ViewerFrame.Started,frame("""{"id":1,"result":{"type":"data","data":{"json":{"type":"future"}}}}"""))
        assertEquals(ViewerFrame.Started,frame("""{"id":1,"result":{"type":"data","data":{"json":{"type":"event","seq":3}}}}"""))
        assertEquals(ViewerFrame.Started,frame("""{"id":1,"result":{"type":"data","data":{"json":{"type":"event","seq":0,"event":{"type":"x"}}}}}"""))
        assertEquals(ViewerFrame.Started,frame("""{"id":1,"result":{"type":"data","data":{"json":{"type":"event","seq":"x","event":{"type":"x"}}}}}"""))
        assertEquals(ViewerFrame.Started,frame("""{"id":1,"result":{}}"""))
        assertTrue(frame("""{"id":1,"result":{"type":"data","data":{"json":{"type":"event","seq":3,"event":{"type":"x"}}}}}""") is ViewerFrame.Event)
    }
    @Test fun aSnapshotWithoutRevisionAndWithAnUnknownStatusIsRead() {
        val s=frame("""{"id":1,"result":{"type":"data","data":{"json":{"type":"snapshot","run":{"id":"r","clientMessageId":"c","subChatId":"s","chatId":"h","provider":"x","status":"queued","lastSeq":0,"ownerEpoch":1}}}}}""") as ViewerFrame.Snapshot
        assertEquals(0L,s.messageRevision);assertFalse(s.run.terminal);assertEquals("queued",s.run.status)
    }
    @Test fun aRunWithoutProviderOrClientMessageIdIsReadAsAForeignRun() {
        val run=ContractV1.run(chunk("""{"id":"r","subChatId":"s","chatId":"h","status":"running"}"""))
        assertEquals("",run.provider);assertEquals("",run.clientMessageId);assertEquals(0L,run.lastSeq)
    }

    @Test fun oneUnreadableMessageOrPartNeverKillsThePage() {
        val list=ContractV1.transcript(Json.parseToJsonElement("""[
            {"role":"assistant","parts":[{"type":"text","text":"без id"}]},
            {"id":"m1","parts":[5,{"type":7,"text":"x"},{"type":"text","text":3},{"type":"text","text":"видно"},{"type":"tool-X","toolCallId":9,"toolName":false,"state":1}]},
            {"id":"m2","role":"user"},
            "garbage",
            {"id":"m3","role":"assistant","parts":"nope"}]"""))
        assertEquals(listOf("m1","m2","m3"),list.map { it.id })
        assertEquals("assistant",list[0].role);assertEquals("видно",list[0].text);assertEquals("user",list[1].role);assertEquals("",list[1].text);assertEquals("",list[2].text)
    }
    @Test fun aServiceJobNoteKeepsItsMetadataAndOnlyTheShownKeys() {
        val list=ContractV1.transcript(Json.parseToJsonElement("""[{"id":"n1","role":"assistant","parts":[{"type":"text","text":"[Gora] Background job: Разбор (finished)"}],
            "metadata":{"gora":"service-job","origin":{"kind":"agent","from":"Gora","status":"info","secret":"x"},
            "serviceJob":{"runId":"r1","kind":"structure.groups","title":"Разбор","status":"done","reason":"","summary":"готово"},
            "contextTokens":1200,"modelContextWindow":200000,"sdkMessageUuid":"u","providerBlob":{"big":true},"createdAt":1700000000000}}]"""))
        val m=list.single().metadata!!
        assertEquals(setOf("gora","origin","serviceJob","contextTokens","modelContextWindow"),m.keys)
        assertEquals("service-job",m["gora"]!!.jsonPrimitive.content)
        assertEquals(setOf("kind","from","status"),m["origin"]!!.jsonObject.keys)
        assertEquals("done",m["serviceJob"]!!.jsonObject["status"]!!.jsonPrimitive.content)
        assertEquals("1700000000000",list.single().at)
        val sent=com.gora.mobile.native.Views.message(list.single())
        assertEquals("service-job",sent["metadata"]!!.jsonObject["gora"]!!.jsonPrimitive.content)
        assertNull(com.gora.mobile.native.Views.message(TranscriptMessage("x","user","t"))["metadata"])
    }
    @Test fun metadataWithoutAnyShownKeyIsNull() {
        assertNull(ContractV1.displayMetadata(chunk("""{"sdkMessageUuid":"u"}""")));assertNull(ContractV1.displayMetadata(null))
    }
}
