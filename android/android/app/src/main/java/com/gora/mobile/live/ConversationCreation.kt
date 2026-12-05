package com.gora.mobile.live

/** Foreground receipt of an actual server ACK. Never a new create request or backend idempotency key. */
data class ConfirmedConversation(val identity:BoundIdentity,val chatId:String,val subChatId:String?=null,val document:DocumentPage?=null)

/** The production create paths retain exact ACK identity before attempting any history readback. */
class ConversationCreation(private val api:MobileApi,private val identity:BoundIdentity) {
    fun subChat(parent:String,name:String,retain:(ConfirmedConversation)->Unit):ConfirmedConversation {
        val sub=api.createSubChat(parent,name)
        if(sub.chatId!=parent) throw ProtocolFailure("CHAT_IDENTITY_MISMATCH")
        return ConfirmedConversation(identity,parent,sub.id).also(retain)
    }
    fun document(page:DocumentPage,retain:(ConfirmedConversation)->Unit):ConfirmedConversation =
        ConfirmedConversation(identity,api.createDocumentConversation(page.spaceId),document=page).also(retain)
    fun read(receipt:ConfirmedConversation,open:(ConfirmedConversation)->Unit) {
        if(receipt.identity!=identity) throw ProtocolFailure("SERVER_PROFILE_MISMATCH")
        open(receipt)
    }
}
/** A confirmed mutation never becomes a failed mutation merely because its readback failed. */
fun <T> confirmedWriteReadback(write:()->Unit,read:()->T,onReadFailure:(Exception)->T):T {
    write()
    return try {read()} catch(f:Exception){onReadFailure(f)}
}
