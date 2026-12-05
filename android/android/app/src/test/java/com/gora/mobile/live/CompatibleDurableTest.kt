package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Frozen .78 runs-wire/chat schema. All identities/content are locally owned fixtures. */
class CompatibleDurableTest {
    private val selection=ChatSelection(BoundIdentity("s","p","d"),"chat","sub","openai:fixture","organization/model:exact[]")
    private val sub=ServerSubChat("sub","chat","",emptyList(),TurnContext("/server/db",null,"agent","codex","other","old-session","nested"))
    @Test fun exactSchemaNeverSendsCodingSessionFieldsOrInventsWorkingPath() {
        val input=VerifiedProviderTurnAdapter.prepare(selection,sub,"Fixture")
        assertEquals(setOf("chatId","subChatId","runId","model","prompt","mode"),input.keys)
        assertEquals(selection.modelId,input.string("model"));assertEquals("agent",input.string("mode"))
        val pending=PendingTurn.freeze(selection,input)
        assertEquals(selection.providerId,pending.envelope.string("provider"))
        val restored=JournalCodec.decode(selection,JournalCodec.encode(selection,SavedConversation(pending))).pending!!
        assertEquals(pending.wirePayload,restored.wirePayload);assertEquals(pending.clientMessageId,restored.clientMessageId)
    }
    @Test fun emptyModelAndInvalidOuterProviderFailClosed() {
        assertTrue(VerifiedProviderTurnAdapter.supports(selection.providerId))
        assertThrows(ProtocolFailure::class.java){VerifiedProviderTurnAdapter.prepare(selection.copy(modelId=""),sub,"Fixture")}
        assertThrows(ProtocolFailure::class.java){VerifiedProviderTurnAdapter.prepare(selection.copy(modelId="x".repeat(501)),sub,"Fixture")}
        for(id in listOf("openai:","openai:../escape","openai:a/b")) assertFalse(VerifiedProviderTurnAdapter.supports(id))
    }
    @Test fun advertisedDefaultIsARealExplicitModelEvenWhenDiscoveryListOmitsIt() {
        val p=MobileContract.compatibleProviders(ContractV1.parse("""[{"id":"openai:fixture","name":"Fixture","models":[],"defaultModel":"opaque/default[]","enabled":true}]""")).single()
        assertTrue(p.durable);assertFalse(p.supportsProviderDefault)
        assertEquals("opaque/default[]",p.defaultModelId)
        assertTrue(p.models.any {it.id==p.defaultModelId})
    }
    @Test fun documentAndInlineImagesUseSameFrozenRequestNotUploads() {
        val page=DocumentPage("page","space","Own fixture","Fixture body",7)
        val document=sub.copy(context=sub.context!!.copy(chatKind="document",documentSpaceId="space"))
        val image=InlineImage.create("own.png","image/png",ComposerDraftTest.png())
        val input=InlineImages.attach(selection.providerId,VerifiedProviderTurnAdapter.prepareDocument(selection,document,"Describe",page,true),listOf(image))
        assertEquals(7L,input.getValue("documentContext").objectValue().number("revision"))
        assertEquals(image.base64,input.getValue("images").arrayValue().single().objectValue().string("base64Data"))
        assertFalse(input.toString().contains("assetId"))
    }
}
