package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.Closeable

class ChatCoordinatorTest {
    private val identity=BoundIdentity("server-a","profile-a","phone-a")
    private val selection=ChatSelection(identity,"chat-a","sub-a","codex","opaque-model[]")
    private class Journal:ChatJournal {
        var value:SavedConversation?=null
        var failWrites=false
        override fun load(selection:ChatSelection)=value
        override fun save(selection:ChatSelection,state:SavedConversation) { if(failWrites) throw IllegalStateException("locked");value=state }
    }
    private inner class Client(private val journal:Journal):LiveGoraClient {
        override val identity=this@ChatCoordinatorTest.identity
        var requests=mutableListOf<JsonObject>();var observer:RunObserver?=null;var cancelCalls=0;var detaches=0
        var loseAck=false;var attachCursor:Long?=null
        var beforeStart:(()->Unit)?=null
        var missingRun=false
        var externalRun:WireRun?=null
        override fun connect()=Unit
        override fun projects()=emptyList<ServerProject>()
        override fun chats(projectId:String?)=emptyList<ServerChat>()
        override fun chat(id:String):JsonObject?=null
        override fun subChat(id:String):ServerSubChat {fullFetches++;return ServerSubChat(id,"chat-a","chat",emptyList())}
        var fullFetches=0;var pageFetches=0
        /** 2.0.0-beta.40: history is re-read as the compact newest page, never as a full sub-chat plus head. */
        override fun newestMessages(id:String):OlderMessages {
            pageFetches++
            return OlderMessages(listOf(TranscriptMessage("m1","assistant","ответ")),HistoryPage(start=4,hasMore=true,revision=9))
        }
        override fun catalog()=emptyList<DynamicProvider>()
        override fun start(envelope:JsonObject):StartAcknowledgement {
            assertNotNull("Intent must be persisted before network start",journal.value?.pending)
            beforeStart?.invoke()
            requests.add(envelope)
            if(rejectWhen?.invoke(envelope)==true) throw ProtocolFailure("BAD_REQUEST")
            if(loseAck){loseAck=false;throw ProtocolFailure("NETWORK_UNCERTAIN")}
            return StartAcknowledgement("run-a","accepted",0,requests.size>1)
        }
        var runStatus="completed";var runFailures=0
        override fun run(id:String):WireRun? {
            if(runFailures>0) {runFailures--;throw ProtocolFailure("NETWORK_UNCERTAIN")}
            return if(missingRun) null else WireRun(id,journal.value?.pending?.clientMessageId ?: "message-a","sub-a","chat-a","codex",runStatus,3,7)
        }
        var attaches=0;val attachCursors=mutableListOf<Long>()
        var latestRun:WireRun?=null
        var rejectWhen:((JsonObject)->Boolean)?=null
        override fun latest(subChatId:String):WireRun?=latestRun
        override fun active(subChatId:String)=listOfNotNull(externalRun)
        var cancelFailures=0;var queue=listOf<OwnerQueued>()
        override fun cancel(runId:String):Boolean {cancelCalls++;if(cancelFailures>0) {cancelFailures--;throw ProtocolFailure("NETWORK_UNCERTAIN")};return true}
        override fun ownerQueue(subChatId:String)=queue
        override fun attach(runId:String,afterSeq:Long,observer:RunObserver):Closeable { this.observer=observer;attachCursor=afterSeq;attaches++;attachCursors.add(afterSeq);return Closeable {detaches++} }
        override fun close()=Unit
    }
    @Test fun adoptHistoryShowsWhatAnotherDeviceWroteAndLeavesARunningTurnAlone() {
        val journal=Journal();val client=Client(journal)
        val coordinator=ChatCoordinator(selection,client,journal,initialHistory=listOf(TranscriptMessage("m0","user","старое")),initialPage=HistoryPage(start=3,hasMore=true,revision=5))
        val fresh=OlderMessages(listOf(TranscriptMessage("m0","user","старое"),TranscriptMessage("m1","assistant","с другого устройства")),HistoryPage(3,true,7))
        assertTrue(coordinator.adoptHistory(fresh))
        assertEquals(listOf("m0","m1"),coordinator.state.history.map { it.id });assertEquals(7L,coordinator.state.page.revision)
        assertEquals("ready",coordinator.state.phase)
        assertFalse("the same page again is no change",coordinator.adoptHistory(fresh))
        // The phone's own turn owns the view until it settles (settle re-reads history itself).
        coordinator.send(turn())
        assertTrue(coordinator.state.pending)
        val newer=OlderMessages(fresh.messages+TranscriptMessage("m2","user","ещё"),HistoryPage(3,true,8))
        assertFalse(coordinator.adoptHistory(newer))
        assertEquals(listOf("m0","m1"),coordinator.state.history.map { it.id })
    }
    // Outer envelope is verified; opaque input fixture does NOT claim an engine schema.
    private fun turn()=PendingTurn.freeze(selection,JsonObject(mapOf("contractFixture" to JsonPrimitive(true))))
    @Test fun persistedDraftConsumedBeforeNetworkAndParallelEditSurvivesUncertainAck() {
        val data=mutableMapOf<String,String>()
        val storage=object:DraftStorage {
            override fun readDraft(binding:String)=data[binding]
            override fun writeDraft(binding:String,value:String){data[binding]=value}
            override fun eraseDraft(binding:String){data.remove(binding)}
        }
        val book=DraftBook(storage,DraftTarget(identity,selection.chatId,selection.subChatId))
        val draft=book.replace(book.load().revision,"question",null,emptyList())
        val journal=Journal();val client=Client(journal);client.loseAck=true
        client.beforeStart={
            assertEquals("",book.load().message)
            assertEquals(draft.revision,journal.value!!.pending!!.draftRevision)
            book.replace(book.load().revision,"new parallel text",null,emptyList())
        }
        val coordinator=ChatCoordinator(selection,client,journal,persisted={pending->book.restore(pending=pending)})
        coordinator.send(PendingTurn.freeze(selection,obj("prompt" to text(draft.message)),draftRevision=draft.revision))
        assertEquals("new parallel text",book.restore(pending=journal.value!!.pending).message)
        assertTrue(coordinator.state.pending);assertEquals(1,client.requests.size)
        assertFalse(client.requests.single().toString().contains("draftRevision"))
    }
    @Test fun failedDraftConsumeKeepsCommittedOutboxAndDoesNotStartOrMintAnotherId() {
        val journal=Journal();val client=Client(journal)
        val coordinator=ChatCoordinator(selection,client,journal,persisted={error("locked")})
        val frozen=turn();coordinator.send(frozen)
        assertTrue(coordinator.state.pending);assertTrue(client.requests.isEmpty())
        assertEquals(frozen.clientMessageId,journal.value!!.pending!!.clientMessageId)
        assertThrows(ProtocolFailure::class.java){coordinator.send(turn())}
    }
    @Test fun lostAckRetriesExactlySamePersistedIdPayloadAndModel() {
        val journal=Journal();val client=Client(journal);val first=ChatCoordinator(selection,client,journal)
        client.loseAck=true;first.send(turn());assertNotNull(journal.value!!.pending)
        val restored=ChatCoordinator(selection,client,journal);restored.reconnect()
        assertEquals(2,client.requests.size);assertEquals(client.requests[0],client.requests[1])
        assertEquals("opaque-model[]",journal.value!!.pending!!.selection.modelId)
    }
    // 2.0.0-beta.12: a turn resent after an outage carries the context of the actual send, unless the server already has it.
    private fun hubTurn()=PendingTurn.freeze(selection,obj("prompt" to text("сколько время"),"deviceContext" to obj("localTime" to text("2026-10-24T02:21:00+03:00"),"voice" to JsonPrimitive(true))))
    private val refresh:(JsonObject)->JsonObject?={input->JsonObject(input+("deviceContext" to obj("localTime" to text("2026-10-24T12:40:00+03:00"),"voice" to (input["deviceContext"] as JsonObject)["voice"]!!)))}
    @Test fun unacknowledgedResendRebuildsDeviceContextUnderTheSameId() {
        val journal=Journal();val client=Client(journal)
        client.loseAck=true;ChatCoordinator(selection,client,journal,refreshInput=refresh).send(hubTurn())
        val id=journal.value!!.pending!!.clientMessageId
        ChatCoordinator(selection,client,journal,refreshInput=refresh).reconnect()
        assertEquals(2,client.requests.size)
        val resent=client.requests[1]
        assertEquals(id,resent["clientMessageId"]!!.jsonPrimitive.content)
        val context=resent["input"]!!.jsonObject["deviceContext"]!!.jsonObject
        assertEquals("2026-10-24T12:40:00+03:00",context["localTime"]!!.jsonPrimitive.content)
        assertEquals(true,context["voice"]!!.jsonPrimitive.boolean)
        assertEquals("сколько время",resent["input"]!!.jsonObject["prompt"]!!.jsonPrimitive.content)
        assertEquals("run-a",journal.value!!.pending!!.runId)
    }
    @Test fun resendAttachesWhenTheServerAlreadyAcceptedTheTurn() {
        val journal=Journal();val client=Client(journal)
        client.loseAck=true;ChatCoordinator(selection,client,journal,refreshInput=refresh).send(hubTurn())
        val pending=journal.value!!.pending!!
        client.latestRun=WireRun("run-x",pending.clientMessageId,"sub-a","chat-a","codex","running",2,7)
        ChatCoordinator(selection,client,journal,refreshInput=refresh).reconnect()
        assertEquals(1,client.requests.size)
        assertEquals("run-x",journal.value!!.pending!!.runId)
        assertEquals(pending.wirePayload,journal.value!!.pending!!.wirePayload)
    }
    @Test fun olderServerRefusingAFieldGetsTheSameTurnOnceWithoutIt() {
        val journal=Journal();val client=Client(journal)
        client.rejectWhen={it["input"]!!.jsonObject["deviceContext"]!!.jsonObject.containsKey("voiceMode")}
        val strip:(JsonObject)->JsonObject?={input->(input["deviceContext"] as JsonObject).let { c -> if(c.containsKey("voiceMode")) JsonObject(input+("deviceContext" to JsonObject(c-"voiceMode"))) else null }}
        val coordinator=ChatCoordinator(selection,client,journal,rejectedInput=strip)
        coordinator.send(PendingTurn.freeze(selection,obj("prompt" to text("привет"),"deviceContext" to obj("voice" to JsonPrimitive(true),"voiceMode" to JsonPrimitive(true)))))
        assertEquals(2,client.requests.size)
        assertEquals(client.requests[0]["clientMessageId"],client.requests[1]["clientMessageId"])
        assertFalse(client.requests[1]["input"]!!.jsonObject["deviceContext"]!!.jsonObject.containsKey("voiceMode"))
        assertEquals("run-a",journal.value!!.pending!!.runId)
        client.rejectWhen={true}
        val journal2=Journal();val client2=Client(journal2);client2.rejectWhen={true}
        ChatCoordinator(selection,client2,journal2,rejectedInput=strip).send(PendingTurn.freeze(selection,obj("prompt" to text("x"),"deviceContext" to obj("voiceMode" to JsonPrimitive(true)))))
        assertEquals("only one retry",2,client2.requests.size)
        assertTrue(ChatCoordinator(selection,client2,journal2).state.pending)
    }
    @Test fun snapshotLastSeqDoesNotSkipReplayAndDuplicateDoesNotAppendTwice() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(ViewerFrame.Snapshot(WireRun("run-a",pending.clientMessageId,"sub-a","chat-a","codex","completed",3,7),1))
        assertEquals(0L,journal.value!!.projection!!.cursor)
        client.observer!!.onFrame(ViewerFrame.Event(1,obj("type" to text("text-start"),"id" to text("p"))))
        val delta=ViewerFrame.Event(2,obj("type" to text("text-delta"),"id" to text("p"),"delta" to text("Hi")))
        client.observer!!.onFrame(delta);client.observer!!.onFrame(delta)
        assertEquals("Hi",session.state.streamText)
        assertEquals(2L,journal.value!!.projection!!.cursor)
    }
    @Test fun afterARunHistoryComesFromTheCompactNewestPageNotAFullSubChat() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(ViewerFrame.Snapshot(WireRun("run-a",pending.clientMessageId,"sub-a","chat-a","codex","completed",3,7),1))
        client.observer!!.onComplete()
        assertEquals(1,client.pageFetches);assertEquals(0,client.fullFetches)
        assertEquals("ответ",session.state.history.single().text)
        assertEquals(HistoryPage(start=4,hasMore=true,revision=9),session.state.page)
        session.reconnect()
        assertEquals(2,client.pageFetches);assertEquals(0,client.fullFetches)
    }
    /** Manual clock for the reattach backoff. */
    private class Scheduler {
        val delays=mutableListOf<Long>();private var task:(()->Unit)?=null
        val schedule:(Long,()->Unit)->Closeable={delay,action->delays.add(delay);task=action;Closeable {task=null}}
        val pending get()=task!=null
        fun fire() {val run=task ?: error("nothing scheduled");task=null;run()}
    }
    private val compacted=javaClass.getResource("/protocol/v1/replay-compacted.json")!!.readText().let { Json.parseToJsonElement(it).jsonObject["frames"]!!.jsonArray.map { frame->ContractV1.wsFrame(frame.toString(),1) as ViewerFrame.Event } }
    private fun running(client:Client,pending:PendingTurn)=ViewerFrame.Snapshot(WireRun("run-a",pending.clientMessageId,"sub-a","chat-a","codex","running",3,7),1)
    private val answer="Смотрю проект, сейчас вернусь.\n\nГотово: файл прочитан, ошибок нет."

    @Test fun realCompactedReplayAppliesAcrossSkippedSeqWithoutAGap() {
        assertTrue("the fixture must really skip seq",compacted.zipWithNext().any {(a,b)->b.seq!=a.seq+1})
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        compacted.forEach {client.observer!!.onFrame(it)}
        assertNull(session.state.problem);assertEquals("finishing",session.state.phase)
        assertEquals(answer,session.state.streamText)
        assertEquals(compacted.last().seq,journal.value!!.projection!!.cursor)
        assertEquals("no re-attach was needed",1,client.attaches)
    }
    @Test fun reattachFromTheCursorOfAMergedEventContinuesTheSameAnswer() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        val head=compacted.takeWhile {it.seq<=9}
        head.forEach {client.observer!!.onFrame(it)}
        client.runStatus="running"
        client.observer!!.onFailure("STREAM_CLOSED");scheduler.fire()
        assertEquals(9L,client.attachCursor)
        client.observer!!.onFrame(running(client,pending))
        compacted.filter {it.seq>9}.forEach {client.observer!!.onFrame(it)}
        assertEquals(answer,session.state.streamText);assertNull(session.state.problem)
    }
    @Test fun aFreshSendNeverShowsTheRestoringPhaseButAReattachDoes() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        val phases=mutableListOf<String>()
        session.send(turn());val pending=journal.value!!.pending!!
        phases.add(session.state.phase)
        client.observer!!.onFrame(running(client,pending));phases.add(session.state.phase)
        assertEquals("sending the first message goes sending then streaming, never replaying",listOf("streaming","streaming"),phases)
        client.runStatus="running"
        client.observer!!.onFailure("STREAM_CLOSED");scheduler.fire()
        client.observer!!.onFrame(running(client,pending))
        assertEquals("a quiet reattach after a blip stays reconnecting, no restoring header","reconnecting",session.state.phase)
        client.observer!!.onFrame(ViewerFrame.Event(2,obj("type" to text("text-start"),"id" to text("p"))))
        assertEquals("the first event moves it to streaming","streaming",session.state.phase)
    }
    @Test fun aSeqAfterFinishIsDataAndTheEndOfTheStreamSettlesTheRun() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        client.runStatus="running"
        client.observer!!.onFrame(ViewerFrame.Event(2,obj("type" to text("finish"))))
        client.runStatus="completed"
        client.observer!!.onFrame(ViewerFrame.Event(5,obj("type" to text("text-start"),"id" to text("late"))))
        assertEquals("streaming",session.state.phase);assertNull(session.state.problem);assertEquals(1,client.attaches)
        client.observer!!.onComplete()
        assertEquals("completed",session.state.phase);assertNull(session.state.problem)
        assertEquals("ответ",session.state.history.single().text);assertNull(journal.value!!.projection)
    }
    @Test fun droppedStreamOfALiveRunReattachesWithBackoffInTheReconnectingPhaseThenShowsTheBanner() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());client.runStatus="running"
        client.observer!!.onFailure("NETWORK_UNCERTAIN")
        assertEquals("reconnecting",session.state.phase);assertNull(session.state.problem)
        scheduler.fire();assertEquals("reconnecting",session.state.phase);assertEquals(2,client.attaches)
        repeat(4) {client.observer!!.onFailure("STREAM_CLOSED");assertEquals("reconnecting",session.state.phase);scheduler.fire()}
        assertEquals(listOf(500L,1000L,2000L,4000L,4000L),scheduler.delays)
        assertEquals(6,client.attaches)
        client.observer!!.onFailure("STREAM_CLOSED")
        assertEquals("paused",session.state.phase);assertEquals("STREAM_CLOSED",session.state.problem)
        assertFalse(scheduler.pending);assertEquals(5,scheduler.delays.size)
    }
    @Test fun progressRestartsTheBackoff() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());val pending=journal.value!!.pending!!;client.runStatus="running"
        repeat(3) {client.observer!!.onFailure("STREAM_CLOSED");scheduler.fire()}
        assertEquals(listOf(500L,1000L,2000L),scheduler.delays)
        client.observer!!.onFrame(running(client,pending))
        client.observer!!.onFrame(ViewerFrame.Event(5,obj("type" to text("text-start"),"id" to text("p"))))
        client.observer!!.onFailure("STREAM_CLOSED")
        assertEquals(500L,scheduler.delays.last())
    }
    @Test fun reconnectFrameAndTransientRunLookupFailureAlsoRetry() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());client.runStatus="running"
        client.observer!!.onFrame(ViewerFrame.Reconnect)
        assertEquals("reconnecting",session.state.phase)
        client.runFailures=1;scheduler.fire()
        assertEquals("a failed lookup is another try, not a banner","reconnecting",session.state.phase);assertTrue(scheduler.pending)
        scheduler.fire();assertEquals(2,client.attaches);assertEquals(listOf(500L,1000L),scheduler.delays)
    }
    @Test fun aRunThatFinishedWhileTheSocketWasDownIsShownAsFinishedNotParked() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        client.observer!!.onFrame(ViewerFrame.Event(2,obj("type" to text("text-start"),"id" to text("p"))))
        client.observer!!.onFrame(ViewerFrame.Event(9,obj("type" to text("text-delta"),"id" to text("p"),"delta" to text("хвост"))))
        client.observer!!.onFailure("STREAM_CLOSED")
        client.runStatus="completed";scheduler.fire()
        assertEquals("completed",session.state.phase);assertNull(session.state.problem)
        assertEquals("no stale tail under the finished answer","",session.state.streamText)
        assertEquals("ответ",session.state.history.single().text)
        assertNull(journal.value!!.projection);assertNull(journal.value!!.pending);assertEquals(1,client.attaches)
    }
    @Test fun leavingTheChatCancelsAPendingReattach() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());client.runStatus="running"
        client.observer!!.onFailure("STREAM_CLOSED");assertTrue(scheduler.pending)
        session.pause();assertFalse(scheduler.pending);assertEquals("paused",session.state.phase)
    }
    @Test fun hardFailuresStillPauseAtOnce() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());client.observer!!.onFailure("UNAUTHORIZED")
        assertEquals("paused",session.state.phase);assertEquals("UNAUTHORIZED",session.state.problem);assertFalse(scheduler.pending)
    }
    @Test fun anUnknownProtocolFailureOnATerminalRunReconcilesFromHistoryInsteadOfPausing() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        client.observer!!.onFailure("MISSING_RESULT")
        assertEquals("completed",session.state.phase);assertNull(session.state.problem)
        assertEquals("ответ",session.state.history.single().text);assertEquals("",session.state.streamText)
        assertNull(journal.value!!.projection);assertEquals(1,client.attaches)
    }
    @Test fun anUnknownProtocolFailureOnALiveRunReplaysFromZeroTwiceThenStaysPausedWithTheRunKept() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!;client.runStatus="running"
        fun bad() {client.observer!!.onFrame(running(client,pending));client.observer!!.onFailure("MISSING_RESULT")}
        bad();assertEquals(0L,client.attachCursor);assertEquals("streaming",session.state.phase)
        bad();assertEquals(3,client.attaches)
        bad();assertEquals("paused",session.state.phase);assertNotNull(session.state.problem);assertNotNull("the run stays journaled so the composer stays blocked",journal.value!!.projection)
    }
    @Test fun snapshotIdentityMismatchCannotChangeCursorOrStartAgain() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn())
        client.observer!!.onFrame(ViewerFrame.Snapshot(WireRun("wrong","x","sub-a","chat-a","codex","running",4,7),1))
        assertEquals("RUN_IDENTITY_MISMATCH",session.state.problem)
        assertEquals(1,client.requests.size)
    }
    @Test fun detachDoesNotCancelAndCancelResponseIsNotTerminalConfirmation() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());session.cancel();assertEquals(1,client.cancelCalls)
        assertNotNull(journal.value!!.pending)
        session.detach();assertEquals(1,client.cancelCalls)
    }
    @Test fun changedProfileJournalCannotSend() {
        val journal=Journal();val client=Client(journal)
        assertThrows(ProtocolFailure::class.java){ChatCoordinator(selection.copy(identity=identity.copy(profileId="other")),client,journal)}
        assertTrue(client.requests.isEmpty())
    }
    @Test fun journalFailurePreventsAnyNetworkSend() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        journal.failWrites=true
        assertThrows(IllegalStateException::class.java) { session.send(turn()) }
        assertTrue(client.requests.isEmpty())
    }
    @Test fun terminalReconciliationClearsOutboxAndPartialProjectionOnlyAfterAuthoritativeRead() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());client.observer!!.onComplete()
        assertNull(journal.value!!.pending);assertNull(journal.value!!.projection)
        assertEquals("completed",session.state.phase);assertFalse(session.state.pending)
    }
    @Test fun missingAuthoritativeRunKeepsPendingIntentForRecovery() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());client.missingRun=true;client.observer!!.onComplete()
        assertNotNull(journal.value!!.pending);assertEquals("RUN_NOT_FOUND",session.state.problem)
        assertEquals(1,client.requests.size)
    }
    @Test fun startingTurnPreservesPreviouslyLoadedTranscript() {
        val journal=Journal();val client=Client(journal)
        val history=listOf(TranscriptMessage("history","assistant","Prior answer"))
        val session=ChatCoordinator(selection,client,journal,initialHistory=history)
        session.send(turn());assertEquals(history,session.state.history)
    }
    @Test fun attachedExternalRunCanBeExplicitlyCancelledWithoutCreatingTurn() {
        val journal=Journal();val client=Client(journal)
        client.externalRun=WireRun("external","external-message","sub-a","chat-a","codex","running",0,7)
        val session=ChatCoordinator(selection,client,journal);session.reconnect()
        assertEquals("external",session.state.runId);assertFalse(session.state.pending)
        session.cancel();assertEquals(1,client.cancelCalls);assertTrue(client.requests.isEmpty())
    }
    @Test fun newTurnCannotSilentlySupersedeAnAttachedExistingRun() {
        val journal=Journal();val client=Client(journal)
        client.externalRun=WireRun("external","external-message","sub-a","chat-a","codex","running",0,7)
        val session=ChatCoordinator(selection,client,journal);session.reconnect()
        assertThrows(ProtocolFailure::class.java) {session.send(turn())}
        assertTrue(client.requests.isEmpty());assertEquals("external",journal.value!!.projection!!.runId)
    }

    // ---- 2.0.0-beta.62: protocol tolerance and recovery ----
    private fun ev(seq:Long,json:String)=ViewerFrame.Event(seq,Json.parseToJsonElement(json).jsonObject)
    @Test fun theReportedApiRunWithTxt0InEveryStepNeverPausesTheChat() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        var seq=0L
        fun step(text:String) = listOf("""{"type":"start-step"}""","""{"type":"reasoning-start","id":"reasoning-0"}""","""{"type":"reasoning-end","id":"reasoning-0"}""","""{"type":"text-start","id":"txt-0"}""","""{"type":"text-delta","id":"txt-0","delta":"$text"}""","""{"type":"text-end","id":"txt-0"}""","""{"type":"finish-step"}""").forEach { client.observer!!.onFrame(ev(++seq,it)) }
        step("раз");step("два");step("три")
        assertNull(session.state.problem);assertEquals("streaming",session.state.phase);assertEquals(1,client.attaches)
        assertEquals("раз\n\nдва\n\nтри",session.state.streamText)
        assertEquals(3,session.state.details.count { it.kind=="reasoning" })
    }
    @Test fun aFinishPerStepFollowedByMoreEventsDoesNotReplayOrPark() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!;client.runStatus="running"
        client.observer!!.onFrame(running(client,pending))
        client.observer!!.onFrame(ev(1,"""{"type":"finish"}"""))
        assertEquals("finishing",session.state.phase)
        client.observer!!.onFrame(ev(2,"""{"type":"text-delta","id":"x","delta":"ещё"}"""))
        assertEquals("streaming",session.state.phase);assertEquals("ещё",session.state.streamText);assertNull(session.state.problem);assertEquals(1,client.attaches)
    }
    @Test fun anEventAheadOfTheSnapshotIsApplied() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn())
        client.observer!!.onFrame(ev(1,"""{"type":"text-delta","id":"t","delta":"раньше"}"""))
        assertEquals("раньше",session.state.streamText);assertNull(session.state.problem)
    }
    @Test fun aFailedJournalWriteDuringAnAnswerNeitherPausesNorTalksAboutALock() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        journal.failWrites=true
        client.observer!!.onFrame(ev(1,"""{"type":"text-delta","id":"t","delta":"идёт"}"""))
        assertEquals("streaming",session.state.phase);assertNull(session.state.problem);assertEquals("идёт",session.state.streamText)
        journal.failWrites=false
        client.observer!!.onFrame(ev(2,"""{"type":"text-delta","id":"t","delta":" дальше"}"""))
        assertEquals("идёт дальше",journal.value!!.projection!!.text)
    }
    @Test fun showOnAParkedFinishedRunSettlesFromHistoryAndFreesTheComposer() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(running(client,pending))
        client.observer!!.onFailure("UNAUTHORIZED")
        assertEquals("paused",session.state.phase);assertNotNull(journal.value!!.pending)
        val attaches=client.attaches
        client.runStatus="completed"
        session.reconnect()
        assertEquals("completed",session.state.phase);assertNull(session.state.problem);assertEquals(attaches,client.attaches)
        assertEquals("ответ",session.state.history.single().text)
        assertNull(journal.value!!.pending);assertNull(journal.value!!.projection);assertFalse(session.state.pending);assertNull(session.state.runId)
    }
    @Test fun showOnAParkedLiveRunReplaysFromZeroIntoAFreshProjection() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!;client.runStatus="running"
        client.observer!!.onFrame(running(client,pending))
        client.observer!!.onFrame(ev(5,"""{"type":"text-delta","id":"t","delta":"часть"}"""))
        client.observer!!.onFailure("UNAUTHORIZED")
        session.reconnect()
        assertEquals(0L,client.attachCursor);assertEquals("",session.state.streamText);assertEquals("streaming",session.state.phase)
        client.observer!!.onFrame(running(client,pending));client.observer!!.onFrame(ev(5,"""{"type":"text-delta","id":"t","delta":"часть"}"""))
        assertEquals("часть",session.state.streamText)
    }
    @Test fun reconnectOfARunTheServerForgotSettlesFromHistory() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());client.observer!!.onFailure("UNAUTHORIZED");client.missingRun=true
        session.reconnect()
        assertEquals("interrupted",session.state.phase);assertNull(journal.value!!.pending);assertEquals("ответ",session.state.history.single().text)
    }
    @Test fun aRunAnotherProviderStartedForThisChatIsFollowedNotRefused() {
        val journal=Journal();val client=Client(journal)
        client.externalRun=WireRun("svc-run","someone-else","sub-a","chat-a","anthropic-api","running",0,1)
        val session=ChatCoordinator(selection,client,journal)
        session.reconnect()
        assertEquals(1,client.attaches);assertNull(session.state.problem)
        client.observer!!.onFrame(ViewerFrame.Snapshot(client.externalRun!!,1))
        client.observer!!.onFrame(ev(1,"""{"type":"text-delta","id":"txt-0","delta":"фон"}"""))
        assertEquals("фон",session.state.streamText);assertNull(session.state.problem)
    }
    @Test fun aForeignRunOfAnotherChatIsSettledFromHistoryNotParked() {
        val journal=Journal();val client=Client(journal)
        client.externalRun=WireRun("svc-run","x","other-sub","chat-a","anthropic-api","running",0,1)
        val session=ChatCoordinator(selection,client,journal)
        session.reconnect()
        assertNull("the composer is not locked",session.state.problem);assertEquals("ready",session.state.phase);assertEquals("ответ",session.state.history.single().text)
    }
    @Test fun anOversizeLiveFrameLeavesANoteAndTheRunGoesOn() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!;client.runStatus="running"
        client.observer!!.onFrame(running(client,pending))
        client.observer!!.onFrame(ev(1,"""{"type":"text-delta","id":"t","delta":"до"}"""))
        client.observer!!.onFrame(ContractV1.oversizeEvent("""{"id":1,"result":{"type":"data","data":{"json":{"type":"event","seq":2,"event":{"output":""""+"x".repeat(ContractV1.maxFrameBytes)+""""}}}}}""")!!)
        client.observer!!.onFrame(ev(3,"""{"type":"text-delta","id":"t","delta":" после"}"""))
        assertNull(session.state.problem);assertEquals("до после",session.state.streamText);assertEquals(1,client.attaches)
        assertEquals("Шаг пропущен",session.state.details.single().label)
    }

    // ---- 2026-12-02: a message held behind a busy project chat, and «Стоп» while the link is down ----------------------------------------
    @Test fun aStartHeldBehindABusyProjectChatIsQueuedNotOffline() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        client.loseAck=true;client.externalRun=WireRun("run-busy","other","sub-a","chat-a","codex","running",1,1);client.queue=listOf(OwnerQueued("oq-1","привет",1))
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());val pending=journal.value!!.pending!!
        assertEquals("the server holds it: queued, not «нет связи»","queued",session.state.phase);assertNull(session.state.problem);assertTrue(session.state.pending)
        assertEquals(1,client.requests.size)
        scheduler.fire()
        assertEquals("the turn in flight still runs: still queued, nothing sent again","queued",session.state.phase);assertEquals(1,client.requests.size)
        // it ended and the server started ours: the next look finds the run by the message's own id and follows it
        client.externalRun=null;client.queue=emptyList()
        client.latestRun=WireRun("run-a",pending.clientMessageId,"sub-a","chat-a","codex","running",0,1);client.runStatus="running"
        scheduler.fire()
        assertEquals(1,client.attaches);assertEquals("run-a",session.state.runId);assertEquals(1,client.requests.size)
    }
    @Test fun aQueuedTurnTheServerNeverKnewIsSentAgainWithTheSameId() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        client.loseAck=true;client.externalRun=WireRun("run-busy","other","sub-a","chat-a","codex","running",1,1)
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());val id=journal.value!!.pending!!.clientMessageId
        assertEquals("queued",session.state.phase)
        client.externalRun=null                       // the busy turn ended; nothing waits on the server and our message is unknown to it
        scheduler.fire()
        assertEquals(2,client.requests.size);assertEquals(id,client.requests.last().string("clientMessageId"));assertEquals(1,client.attaches)
    }
    @Test fun aLostAckWithNothingOnTheServerStillParksTheTurnAsUnsent() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        client.loseAck=true
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn())
        assertEquals("paused",session.state.phase);assertEquals("NETWORK_UNCERTAIN",session.state.problem);assertTrue(session.state.pending);assertFalse(scheduler.pending)
    }
    @Test fun aLostAckOfATurnTheServerAcceptedIsFollowedNotParked() {
        val journal=Journal();val client=Client(journal)
        client.loseAck=true
        val session=ChatCoordinator(selection,client,journal)
        val turn=turn();client.externalRun=WireRun("run-a",turn.clientMessageId,"sub-a","chat-a","codex","running",0,1);client.runStatus="running"
        session.send(turn)
        assertEquals(1,client.attaches);assertEquals("run-a",session.state.runId);assertNull(session.state.problem)
    }
    @Test fun stopWhileTheLinkIsDownIsDeliveredOnTheNextReattach() {
        val journal=Journal();val client=Client(journal);val scheduler=Scheduler()
        val session=ChatCoordinator(selection,client,journal,schedule=scheduler.schedule)
        session.send(turn());client.runStatus="running"
        client.cancelFailures=1
        session.cancel()
        assertEquals("a dropped link is not a failed stop","reconnecting",session.state.phase);assertNull(session.state.problem);assertEquals(1,client.cancelCalls)
        scheduler.fire()
        assertEquals("the first reattach sends the stop",2,client.cancelCalls);assertEquals(2,client.attaches)
    }
    @Test fun aHardFailureOfTheStopStillParksTheChat() {
        val journal=Journal();val client=Client(journal)
        val session=ChatCoordinator(selection,client,journal)
        session.send(turn());client.runStatus="running"
        client.cancelFailures=0
        val failing=object:LiveGoraClient by client {override fun cancel(runId:String):Boolean=throw ProtocolFailure("FORBIDDEN","Нельзя")}
        val other=ChatCoordinator(selection,failing,Journal().also {it.value=journal.value})
        other.cancel()
        assertEquals("paused",other.state.phase);assertEquals("FORBIDDEN",other.state.problem)
    }
}
