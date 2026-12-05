package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class JournalCodecTest {
    private val scope=ChatSelection(BoundIdentity("s","p","d"),"chat","sub","codex","opaque[]")
    @Test fun restorePreservesFrozenPayloadAndCursorTogether() {
        val pending=PendingTurn.freeze(scope,obj("contractFixture" to JsonPrimitive(true))).accepted("run")
        val saved=SavedConversation(pending,StreamProjection("run",2,listOf(TextPart("p","partial"))))
        val restored=JournalCodec.decode(scope,JournalCodec.encode(scope,saved))
        assertEquals(pending.clientMessageId,restored.pending!!.clientMessageId)
        assertEquals(pending.envelope,restored.pending.envelope)
        assertEquals(2L,restored.projection!!.cursor)
        assertEquals("partial",restored.projection.text)
    }
    @Test fun changedProfileOrModelCannotReuseOldIntent() {
        val pending=PendingTurn.freeze(scope,JsonObject(emptyMap()))
        val body=JournalCodec.encode(scope,SavedConversation(pending))
        assertThrows(ProtocolFailure::class.java) { JournalCodec.decode(scope.copy(modelId="other"),body) }
        assertThrows(ProtocolFailure::class.java) { JournalCodec.decode(scope.copy(identity=scope.identity.copy(profileId="other")),body) }
    }
    @Test fun mutableCallerInputCannotChangeAnAlreadyFrozenTurn() {
        val values=mutableMapOf<String,JsonElement>("contractFixture" to text("original"))
        val pending=PendingTurn.freeze(scope,JsonObject(values));val original=pending.wirePayload
        values["contractFixture"]=text("changed")
        assertEquals(original,pending.wirePayload)
    }
    @Test fun payloadCorruptionIsRejectedInsteadOfMintingNewId() {
        val pending=PendingTurn.freeze(scope,obj("contractFixture" to text("original")))
        assertThrows(ProtocolFailure::class.java) { PendingTurn.restore(scope,pending.clientMessageId,pending.wirePayload.replace("original","changed"),pending.digest,null) }
    }
    @Test fun reconnectUsesPersistedModelEvenWhenCurrentCatalogSelectionChanged() {
        val pending=PendingTurn.freeze(scope,JsonObject(emptyMap()))
        val body=JournalCodec.encode(scope,SavedConversation(pending))
        val resumed=JournalCodec.resumeSelection(scope.copy(modelId="new-catalog-model"),body)
        assertEquals("opaque[]",resumed.modelId)
        assertEquals(pending.clientMessageId,JournalCodec.decode(resumed,body).pending!!.clientMessageId)
    }
}
