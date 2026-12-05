package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Domain fixtures derived from the deployed map's exported zod input declarations. */
class TurnInputAdapterTest {
    private val identity=BoundIdentity("s","p","d")
    private fun scope(provider:String)=ChatSelection(identity,"chat","sub",provider,"opaque:model/[]")
    private fun detail(extra:String="")=ContractV1.subChat(ContractV1.parse("""{
        "id":"sub","chatId":"chat","name":"conversation","messages":"[]","mode":"plan",
        "provider":"codex","model":"opaque:model/[]","sessionId":"existing-session",
        "chat":{"id":"chat","worktreePath":"/workspace/worktree","project":{"path":"/workspace/project"}}
        $extra }"""))
    @Test fun codexUsesServerContextAndOpaqueModelWithStableInnerRunId() {
        val input=VerifiedProviderTurnAdapter.prepare(scope("codex"),detail(),"Hello")
        assertEquals("/workspace/worktree",input.string("cwd"))
        assertEquals("/workspace/project",input.string("projectPath"))
        assertEquals("plan",input.string("mode"))
        assertEquals("opaque:model/[]",input.string("model"))
        assertEquals("existing-session",input.string("sessionId"))
        assertFalse(input.containsKey("engine"))
        val pending=PendingTurn.freeze(scope("codex"),input)
        val restored=PendingTurn.restore(pending.selection,pending.clientMessageId,pending.wirePayload,pending.digest,null)
        assertEquals(input.string("runId"),restored.envelope.getValue("input").objectValue().string("runId"))
    }
    @Test fun claudeOmitsTransportRunIdAndNeverResumesOtherProviderSession() {
        val input=VerifiedProviderTurnAdapter.prepare(scope("claude-code"),detail(),"Hello")
        assertFalse(input.containsKey("runId"));assertFalse(input.containsKey("sessionId"))
        assertTrue(input.flag("forceNewSession"))
    }
    @Test fun hubWithoutRecordedProviderKeepsTheConversation() {
        // The hub sub-chat has provider/model null on the server: the turn must not force a new (history-less) session.
        val hub=ContractV1.subChat(ContractV1.parse("""{"id":"sub","chatId":"chat","name":"hub","messages":"[]","mode":"agent",
            "provider":null,"model":null,"sessionId":"hub-session","chat":{"id":"chat","worktreePath":"/workspace/home"}}"""))
        val input=VerifiedProviderTurnAdapter.prepare(scope("claude-code"),hub,"Да")
        assertFalse(input.containsKey("forceNewSession"));assertFalse(input.containsKey("sessionId"))
    }
    @Test fun sameProviderOtherModelResumesTheSession() {
        val sameProvider=ContractV1.subChat(ContractV1.parse("""{"id":"sub","chatId":"chat","name":"c","messages":"[]","mode":"agent",
            "provider":"claude-code","model":"opus","sessionId":"s-1","chat":{"id":"chat","worktreePath":"/workspace/home"}}"""))
        val input=VerifiedProviderTurnAdapter.prepare(scope("claude-code"),sameProvider,"в 8")
        assertEquals("s-1",input.string("sessionId"));assertFalse(input.containsKey("forceNewSession"))
    }
    @Test fun acpProviderIsOuterDiscriminatorAndCustomIdsUseServerValidation() {
        for(provider in listOf("cursor","kimi","opencode","qwen","acp:owner-agent")) {
            assertTrue(VerifiedProviderTurnAdapter.supports(provider))
            val input=VerifiedProviderTurnAdapter.prepare(scope(provider),detail(),"Hello")
            assertTrue(input.containsKey("runId"));assertFalse(input.containsKey("engine"))
        }
        for(provider in listOf("unknown","acp:","acp:Bad","acp:-bad","acp:a/unsafe"))
            assertFalse(VerifiedProviderTurnAdapter.supports(provider))
    }
    @Test fun mismatchedChatMissingPathAndUnimplementedWorkingDirectoryFailClosed() {
        assertThrows(ProtocolFailure::class.java) { VerifiedProviderTurnAdapter.prepare(scope("codex").copy(chatId="other"),detail(),"Hello") }
        assertThrows(ProtocolFailure::class.java) { VerifiedProviderTurnAdapter.prepare(scope("codex"),detail().copy(context=null),"Hello") }
        assertThrows(ProtocolFailure::class.java) { VerifiedProviderTurnAdapter.prepare(scope("codex"),detail(",\"workingDir\":\"nested\""),"Hello") }
    }
    @Test fun providerDefaultIsAnOmittedWireFieldNeverAnInventedModelId() {
        val input=VerifiedProviderTurnAdapter.prepare(scope("cursor").copy(modelId=""),detail(),"Hello")
        assertFalse(input.containsKey("model"))
        val catalog=ContractV1.catalog(ContractV1.parse("""{"providers":[{"id":"cursor","label":"Cursor","available":true,"stale":false,"modelSource":"runtime","models":[],"supportsProviderDefault":true}]}"""))
        assertTrue(catalog.single().supportsProviderDefault)
        val pending=PendingTurn.freeze(scope("cursor").copy(modelId=""),input)
        assertEquals("",JournalCodec.decode(pending.selection,JournalCodec.encode(pending.selection,SavedConversation(pending))).pending!!.selection.modelId)
    }
}
