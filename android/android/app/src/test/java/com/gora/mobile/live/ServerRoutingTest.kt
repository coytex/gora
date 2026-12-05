package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** 2.0.0-beta.36: hub turns go as provider "auto" without a model; the outbox accepts them like the chat's own provider. */
class ServerRoutingTest {
    private val selection = ChatSelection(BoundIdentity("s", "p", "d"), "chat", "sub", "kimi", "kimi-k2[low]")

    @Test fun autoInputDropsModelAndAddsPurpose() {
        val input = buildJsonObject { put("chatId", "chat"); put("subChatId", "sub"); put("prompt", "hi"); put("model", "kimi-k2[low]"); put("maxThinkingTokens", 32000) }
        val auto = ServerRouting.autoInput(input, "locked")
        assertFalse(auto.containsKey("model")); assertFalse(auto.containsKey("maxThinkingTokens"))
        assertEquals("locked", auto["purpose"]!!.jsonPrimitive.content)
        assertEquals("hi", auto["prompt"]!!.jsonPrimitive.content)
    }

    @Test fun autoEnvelopeSurvivesTheOutboxAndRetries() {
        val pending = PendingTurn.freeze(selection, buildJsonObject { put("prompt", "hi") }, wireProvider = "auto")
        assertEquals("auto", pending.envelope["provider"]!!.jsonPrimitive.content)
        val restored = PendingTurn.restore(selection, pending.clientMessageId, pending.wirePayload, pending.digest, null)
        assertEquals("auto", restored.withInput(buildJsonObject { put("prompt", "again") }).envelope["provider"]!!.jsonPrimitive.content)
    }
}
