package com.gora.mobile.live

import com.gora.mobile.native.FakeVault
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Journal persistence as the owner uses it: through the vault, including stream details, and identity scoping. */
class JournalRoundTripTest {
    private val scope=ChatSelection(BoundIdentity("s","p","d"),"chat","sub","claude-code","model[1]")
    private fun frame(seq:Long,chunk:JsonObject)=ViewerFrame.Event(seq,chunk)
    @Test fun streamedProjectionWithToolDetailsSurvivesSaveLoadAndKeepsApplyingFromTheCursor() {
        val vault=FakeVault()
        val pending=PendingTurn.freeze(scope,obj("prompt" to text("hi"),"runId" to text("r"))).accepted("run-1")
        var projection=StreamProjection("run-1")
        projection=projection.apply(frame(1,obj("type" to text("text-start"),"id" to text("p"))))
        projection=projection.apply(frame(2,obj("type" to text("text-delta"),"id" to text("p"),"delta" to text("Привет, "))))
        projection=projection.apply(frame(3,obj("type" to text("tool-input-available"),"toolCallId" to text("call-1"),"toolName" to text("Read"),"input" to obj("path" to text("/etc/passwd"),"token" to text("sk-secret")))))
        vault.save(scope,SavedConversation(pending,projection))
        val loaded=vault.load(scope)!!
        assertEquals(pending.clientMessageId,loaded.pending!!.clientMessageId)
        assertEquals("run-1",loaded.pending.runId)
        assertEquals(3L,loaded.projection!!.cursor)
        assertEquals("Привет, ",loaded.projection.text)
        assertEquals(projection.details,loaded.projection.details)
        assertTrue(loaded.projection.details.none {it.text.contains("sk-secret")})
        val resumed=loaded.projection.apply(frame(4,obj("type" to text("text-delta"),"id" to text("p"),"delta" to text("мир"))))
        assertEquals("Привет, мир",resumed.text)
        // A replay may skip seq (the server merges deltas): the next event is any seq above the cursor.
        assertEquals(6L,loaded.projection.apply(frame(6,obj("type" to text("finish")))).cursor)
    }
    @Test fun anotherChatOrIdentityCannotReadTheRecord() {
        val vault=FakeVault()
        vault.save(scope,SavedConversation(PendingTurn.freeze(scope,obj("prompt" to text("secret")))))
        assertNull(vault.load(scope.copy(subChatId="other")))
        assertNull(vault.load(scope.copy(chatId="other")))
        assertNull(vault.load(scope.copy(identity=scope.identity.copy(deviceId="other"))))
        assertNotNull(vault.load(scope))
        assertFalse(vault.records.values.isEmpty())
    }
    @Test fun emptyConversationRoundTripsAsEmpty() {
        val body=JournalCodec.encode(scope,SavedConversation())
        val decoded=JournalCodec.decode(scope,body)
        assertNull(decoded.pending);assertNull(decoded.projection)
    }
}
