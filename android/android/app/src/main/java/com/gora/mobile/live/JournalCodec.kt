package com.gora.mobile.live

import kotlinx.serialization.json.*

object JournalCodec {
    fun selection(value:ChatSelection)=obj("identity" to obj("serverId" to text(value.identity.serverId),"profileId" to text(value.identity.profileId),"deviceId" to text(value.identity.deviceId)),
        "chatId" to text(value.chatId),"subChatId" to text(value.subChatId),"providerId" to text(value.providerId),"modelId" to text(value.modelId))
    fun selection(value:JsonElement):ChatSelection {
        val d=value.objectValue();val identity=d.getValue("identity").objectValue()
        return ChatSelection(BoundIdentity(identity.string("serverId"),identity.string("profileId"),identity.string("deviceId")),d.string("chatId"),d.string("subChatId"),d.string("providerId"),d.optionalString("modelId") ?: throw ProtocolFailure("MISSING_MODEL_SELECTION"))
    }
    fun encode(scope:ChatSelection,value:SavedConversation):String = obj(
        "formatVersion" to JsonPrimitive(1),"selection" to selection(scope),
        "pending" to (value.pending?.let { p -> obj("selection" to selection(p.selection),"clientMessageId" to text(p.clientMessageId),"wirePayload" to text(p.wirePayload),"digest" to text(p.digest),"runId" to (p.runId?.let(::text) ?: JsonNull),"draftRevision" to (p.draftRevision?.let(::text) ?: JsonNull)) } ?: JsonNull),
        "projection" to (value.projection?.let { p -> obj("runId" to text(p.runId),"cursor" to JsonPrimitive(p.cursor),"finished" to JsonPrimitive(p.finished),
            "details" to MessageDetails.encode(p.details),"parts" to JsonArray(p.parts.map { obj("id" to text(it.id),"value" to text(it.value),"closed" to JsonPrimitive(it.closed)) })) } ?: JsonNull)
    ).toString()
    fun resumeSelection(proposed:ChatSelection,body:String):ChatSelection {
        val d=ContractV1.parse(body).objectValue()
        if(d.number("formatVersion")!=1L) throw ProtocolFailure("JOURNAL_VERSION")
        val stored=selection(d.getValue("selection"))
        if(stored.identity!=proposed.identity || stored.chatId!=proposed.chatId || stored.subChatId!=proposed.subChatId) throw ProtocolFailure("JOURNAL_SCOPE")
        return if(d["pending"]!=null && d["pending"]!=JsonNull) stored else proposed
    }
    fun decode(scope:ChatSelection,body:String):SavedConversation {
        val d=ContractV1.parse(body).objectValue()
        if(d.number("formatVersion")!=1L) throw ProtocolFailure("JOURNAL_VERSION")
        val stored=selection(d.getValue("selection"))
        if(stored.identity!=scope.identity || stored.chatId!=scope.chatId || stored.subChatId!=scope.subChatId) throw ProtocolFailure("JOURNAL_SCOPE")
        if(stored!=scope) {
            if(d["pending"]==null || d["pending"]==JsonNull) return SavedConversation()
            throw ProtocolFailure("JOURNAL_SCOPE")
        }
        val pending=d["pending"]?.takeIf { it!=JsonNull }?.objectValue()?.let { p ->
            val selected=selection(p.getValue("selection"));if(selected!=scope) throw ProtocolFailure("JOURNAL_SCOPE")
            PendingTurn.restore(selected,p.string("clientMessageId"),p.string("wirePayload"),p.string("digest"),p.optionalString("runId"),p.optionalString("draftRevision"))
        }
        val projection=d["projection"]?.takeIf { it!=JsonNull }?.objectValue()?.let { p ->
            StreamProjection(p.string("runId"),p.number("cursor"),p.getValue("parts").arrayValue().map {
                val part=it.objectValue();TextPart(part.string("id"),part.optionalString("value") ?: "",part.flag("closed"))
            },p.flag("finished"),MessageDetails.decode(p["details"]))
        }
        if(pending?.runId!=null && pending.runId!=projection?.runId) throw ProtocolFailure("JOURNAL_RUN_MISMATCH")
        return SavedConversation(pending,projection)
    }
    fun binding(scope:ChatSelection)=JsonArray(listOf("gora-chat-journal-v1",scope.identity.serverId,scope.identity.profileId,scope.identity.deviceId,scope.chatId,scope.subChatId).map(::text)).toString()
}
