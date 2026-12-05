package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.Closeable

class CompatibleReplayTest {
    private val identity=BoundIdentity("server-a","profile-a","phone-a")
    private val selection=ChatSelection(identity,"chat-a","sub-a","openai:fixture","opaque-model[]")
    private class Journal:ChatJournal {
        var value:SavedConversation?=null
        var failWrites=false
        override fun load(selection:ChatSelection)=value
        override fun save(selection:ChatSelection,state:SavedConversation) { if(failWrites) throw IllegalStateException("locked");value=state }
    }
    private inner class Client(private val journal:Journal):LiveGoraClient {
        override val identity=this@CompatibleReplayTest.identity
        var requests=mutableListOf<JsonObject>();var observer:RunObserver?=null;var cancelCalls=0;var detaches=0
        var loseAck=false;var attachCursor:Long?=null
        var beforeStart:(()->Unit)?=null
        var missingRun=false
        var externalRun:WireRun?=null
        override fun connect()=Unit
        override fun projects()=emptyList<ServerProject>()
        override fun chats(projectId:String?)=emptyList<ServerChat>()
        override fun chat(id:String):JsonObject?=null
        override fun subChat(id:String)=ServerSubChat(id,"chat-a","chat",emptyList())
        override fun catalog()=emptyList<DynamicProvider>()
        override fun start(envelope:JsonObject):StartAcknowledgement {
            assertNotNull("Intent must be persisted before network start",journal.value?.pending)
            beforeStart?.invoke()
            requests.add(envelope)
            if(loseAck){loseAck=false;throw ProtocolFailure("NETWORK_UNCERTAIN")}
            return StartAcknowledgement("run-a","accepted",0,requests.size>1)
        }
        override fun run(id:String)=if(missingRun) null else WireRun(id,journal.value?.pending?.clientMessageId ?: "message-a","sub-a","chat-a","openai:fixture","completed",3,7)
        override fun latest(subChatId:String):WireRun?=null
        override fun active(subChatId:String)=listOfNotNull(externalRun)
        override fun cancel(runId:String):Boolean {cancelCalls++;return true}
        override fun attach(runId:String,afterSeq:Long,observer:RunObserver):Closeable { this.observer=observer;attachCursor=afterSeq;return Closeable {detaches++} }
        override fun close()=Unit
    }
    // Outer envelope is verified; opaque input fixture does NOT claim an engine schema.
    private fun turn()=PendingTurn.freeze(selection,VerifiedProviderTurnAdapter.prepare(selection,ServerSubChat("sub-a","chat-a","",emptyList(),TurnContext("/fixture",null,"agent",null,null,null,null)),"Own fixture"))
    @Test fun lostAckRetriesExactlySamePersistedIdPayloadAndModel() {
        val journal=Journal();val client=Client(journal);val first=ChatCoordinator(selection,client,journal)
        client.loseAck=true;first.send(turn());assertNotNull(journal.value!!.pending)
        val restored=ChatCoordinator(selection,client,journal);restored.reconnect()
        assertEquals(2,client.requests.size);assertEquals(client.requests[0],client.requests[1])
        assertEquals("opaque-model[]",journal.value!!.pending!!.selection.modelId)
    }
    @Test fun snapshotLastSeqDoesNotSkipReplayAndDuplicateDoesNotAppendTwice() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(ViewerFrame.Snapshot(WireRun("run-a",pending.clientMessageId,"sub-a","chat-a","openai:fixture","completed",3,7),1))
        assertEquals(0L,journal.value!!.projection!!.cursor)
        client.observer!!.onFrame(ViewerFrame.Event(1,obj("type" to text("text-start"),"id" to text("p"))))
        val delta=ViewerFrame.Event(2,obj("type" to text("text-delta"),"id" to text("p"),"delta" to text("Hi")))
        client.observer!!.onFrame(delta);client.observer!!.onFrame(delta)
        assertEquals("Hi",session.state.streamText)
        assertEquals(2L,journal.value!!.projection!!.cursor)
    }
    @Test fun replayWithSkippedSeqIsAppliedAndMovesTheCursor() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());val pending=journal.value!!.pending!!
        client.observer!!.onFrame(ViewerFrame.Snapshot(WireRun("run-a",pending.clientMessageId,"sub-a","chat-a","openai:fixture","running",3,7),1))
        client.observer!!.onFrame(ViewerFrame.Event(1,obj("type" to text("text-start"),"id" to text("p"))))
        client.observer!!.onFrame(ViewerFrame.Event(7,obj("type" to text("text-delta"),"id" to text("p"),"delta" to text("merged"))))
        assertNull(session.state.problem);assertEquals("merged",session.state.streamText)
        assertEquals(7L,journal.value!!.projection!!.cursor)
    }
    @Test fun snapshotIdentityMismatchCannotChangeCursorOrStartAgain() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn())
        client.observer!!.onFrame(ViewerFrame.Snapshot(WireRun("wrong","x","sub-a","chat-a","openai:fixture","running",4,7),1))
        assertEquals("RUN_IDENTITY_MISMATCH",session.state.problem)
        assertEquals(1,client.requests.size)
    }
    @Test fun terminalReconciliationClearsOutboxAndPartialProjectionOnlyAfterAuthoritativeRead() {
        val journal=Journal();val client=Client(journal);val session=ChatCoordinator(selection,client,journal)
        session.send(turn());client.observer!!.onComplete()
        assertNull(journal.value!!.pending);assertNull(journal.value!!.projection)
        assertEquals("completed",session.state.phase);assertFalse(session.state.pending)
    }
}
