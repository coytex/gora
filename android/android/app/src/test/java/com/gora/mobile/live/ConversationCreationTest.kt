package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ConversationCreationTest {
    private val who=BoundIdentity("server","profile","device")
    private val page=DocumentPage("page","space","Own test page","Own text",4)
    private class Peer(var reply:(String,JsonObject,Boolean)->JsonElement):FeatureRpc {
        val calls=mutableListOf<Triple<String,JsonObject,Boolean>>()
        override fun featureCall(path:String,input:JsonObject,mutation:Boolean):JsonElement {calls+=Triple(path,input,mutation);return reply(path,input,mutation)}
    }
    private fun sub()=obj("id" to text("new-sub"),"chatId" to text("parent"),"name" to text("Branch"),"messages" to JsonArray(emptyList()))
    @Test fun acknowledgedSubChatRetainsExactIdAndRefreshNeverRepeatsCreation() {
        val p=Peer {path,_,_->if(path=="chats.createSubChat") sub() else throw ProtocolFailure("NETWORK_UNCERTAIN")};val creator=ConversationCreation(MobileApi(p),who)
        var receipt:ConfirmedConversation?=null;var savedReadFailure=false;val reads=mutableListOf<Pair<String,String?>>()
        confirmedWriteReadback({creator.subChat("parent","Branch"){receipt=it};Unit},{creator.read(receipt!!){reads+=it.chatId to it.subChatId;throw ProtocolFailure("NETWORK_UNCERTAIN")}},{savedReadFailure=true})
        assertTrue(savedReadFailure);assertEquals("new-sub",receipt!!.subChatId);assertEquals(who,receipt!!.identity)
        assertEquals(obj("chatId" to text("parent"),"name" to text("Branch"),"mode" to text("agent")),p.calls.single().second)
        creator.read(receipt!!){reads+=it.chatId to it.subChatId}
        assertEquals(listOf("parent" to "new-sub","parent" to "new-sub"),reads);assertEquals(1,p.calls.count {it.third})
    }
    @Test fun acknowledgedDocumentCreateRetainsPageAndChatWhileRetryOnlyReadsConfirmedEntity() {
        val p=Peer {_,_,_->obj("chatId" to text("created-doc-chat"))};val creator=ConversationCreation(MobileApi(p),who);var retained:ConfirmedConversation?=null;var acknowledged=false
        confirmedWriteReadback({creator.document(page){retained=it};Unit},{creator.read(retained!!){throw ProtocolFailure("NETWORK_UNCERTAIN")}},{acknowledged=true})
        assertTrue(acknowledged);assertEquals(page,retained!!.document);assertEquals("created-doc-chat",retained!!.chatId)
        assertEquals(Triple("documentChat.create",obj("spaceId" to text("space")),true),p.calls.single())
        var opened:String?=null;creator.read(retained!!){opened=it.chatId};assertEquals("created-doc-chat",opened);assertEquals(1,p.calls.size)
        // An existing conversation follows a read receipt without invoking either create function.
        creator.read(ConfirmedConversation(who,"already-existing",document=page)){opened=it.chatId};assertEquals("already-existing",opened);assertEquals(1,p.calls.size)
    }
    @Test fun lostCreateAckStaysUnknownAndCannotBecomeSavedOrAutomaticallyRetried() {
        for(document in listOf(false,true)) {
            val p=Peer {_,_,_->throw ProtocolFailure("NETWORK_UNCERTAIN")};val creator=ConversationCreation(MobileApi(p),who);var retained:ConfirmedConversation?=null;var reads=0
            try {confirmedWriteReadback({if(document) creator.document(page){retained=it} else creator.subChat("parent","Branch"){retained=it};Unit},{reads++},{fail("No confirmed ACK; not a readback error")});fail()}catch(f:ProtocolFailure){assertEquals("NETWORK_UNCERTAIN",f.code)}
            assertNull(retained);assertEquals(0,reads);assertEquals(1,p.calls.size)
        }
    }
    @Test fun foreignReceiptOrForeignReturnedParentCannotOpenOrPublishAnotherIdentity() {
        val p=Peer {_,_,_->sub()+obj("chatId" to text("foreign-parent"))};val creator=ConversationCreation(MobileApi(p),who);var retained=false
        try {creator.subChat("parent","Branch"){retained=true};fail()}catch(f:ProtocolFailure){assertEquals("CHAT_IDENTITY_MISMATCH",f.code)};assertFalse(retained)
        var opened=false
        for(other in listOf(who.copy(serverId="other"),who.copy(profileId="other"),who.copy(deviceId="other"))) {
            try {creator.read(ConfirmedConversation(other,"c")){opened=true};fail()}catch(f:ProtocolFailure){assertEquals("SERVER_PROFILE_MISMATCH",f.code)}
        };assertFalse(opened)
    }
}
