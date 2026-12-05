package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class InlineImagesTest {
    @Test fun realSchemaInlineImageFrozenWithoutUploadsAndStableRetry() {
        val image=InlineImage.create("own.png","image/png",ComposerDraftTest.png())
        val selection=ChatSelection(BoundIdentity("s","p","d"),"chat","sub","codex","actual")
        val sub=ServerSubChat("sub","chat","x",emptyList(),TurnContext("/test",null,"agent",null,null,null,null))
        for(provider in listOf("codex","claude-code","cursor","opencode","qwen","kimi","acp:custom")) {
            val input=InlineImages.attach(provider,VerifiedProviderTurnAdapter.prepare(selection.copy(providerId=provider),sub,"describe"),listOf(image))
            val value=input.getValue("images").jsonArray.single().jsonObject
            assertEquals(setOf("base64Data","mediaType","filename"),value.keys)
            assertArrayEquals(ComposerDraftTest.png(),java.util.Base64.getDecoder().decode(value.getValue("base64Data").jsonPrimitive.content))
            val turn=PendingTurn.freeze(selection.copy(providerId=provider),input)
            assertEquals(turn.wirePayload,PendingTurn.restore(turn.selection,turn.clientMessageId,turn.wirePayload,turn.digest,null).wirePayload)
            assertFalse(turn.wirePayload.contains("uploadId"))
        }
    }
    @Test fun imageOnlyTurnKeepsEmptyPromptRatherThanInventingFilenameText() {
        val selection=ChatSelection(BoundIdentity("s","p","d"),"c","sub","codex","")
        val sub=ServerSubChat("sub","c","",emptyList(),TurnContext("/test",null,"agent",null,null,null,null))
        val input=VerifiedProviderTurnAdapter.prepareDocument(selection,sub,"",null,hasImages=true)
        assertEquals("",input.getValue("prompt").jsonPrimitive.content)
        assertThrows(ProtocolFailure::class.java){VerifiedProviderTurnAdapter.prepare(selection,sub,"")}
    }
    @Test fun wrongMimeCorruptionUnsupportedProviderAndLimitsFailClosed() {
        for(mime in listOf("application/pdf","text/plain","image/svg+xml")) try{InlineImage.create("f",mime,ComposerDraftTest.png());fail()}catch(_:ProtocolFailure){}
        try{InlineImage.create("f","image/jpeg",ComposerDraftTest.png());fail()}catch(_:ProtocolFailure){}
        val image=InlineImage.create("p","image/png",ComposerDraftTest.png())
        try{InlineImages.attach("unknown:real",JsonObject(emptyMap()),listOf(image));fail()}catch(e:ProtocolFailure){assertEquals("ATTACHMENT_PROVIDER_UNAVAILABLE",e.code)}
        try{InlineImages.attach("codex",JsonObject(emptyMap()),List(4){image});fail()}catch(e:ProtocolFailure){assertEquals("ATTACHMENT_LIMIT",e.code)}
        val encoded=InlineImages.encode(listOf(image));val corrupted=JsonArray(listOf(JsonObject(encoded.single().jsonObject+("sha256" to JsonPrimitive("0".repeat(64))))))
        try{InlineImages.decode(corrupted);fail()}catch(e:ProtocolFailure){assertEquals("ATTACHMENT_INTEGRITY",e.code)}
    }
}
