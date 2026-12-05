package com.gora.mobile.live

import kotlinx.serialization.json.*
import java.util.UUID

interface DraftStorage {
    fun readDraft(binding:String):String?
    fun writeDraft(binding:String,value:String)
    fun eraseDraft(binding:String)
}
data class DraftTarget(val identity:BoundIdentity,val chatId:String,val subChatId:String)
class ComposerDraft(val revision:String,val message:String="",val context:DocumentPage?=null,val images:List<InlineImage> = emptyList()) {
    override fun toString()="ComposerDraft(<redacted>)"
}
object DraftCodec {
    private fun target(t:DraftTarget)=obj("server" to text(t.identity.serverId),"profile" to text(t.identity.profileId),"device" to text(t.identity.deviceId),"chat" to text(t.chatId),"subchat" to text(t.subChatId))
    fun binding(target:DraftTarget)="gora-draft-v1:"+target(target).toString()
    fun encode(t:DraftTarget,draft:ComposerDraft):String {
        if(draft.message.toByteArray().size>65536 || (draft.context?.markdown?.toByteArray()?.size ?: 0)>131072) throw ProtocolFailure("DRAFT_LIMIT")
        val page=draft.context?.let {obj("id" to text(it.id),"spaceId" to text(it.spaceId),"title" to text(it.title),"contentMarkdown" to text(it.markdown),"revision" to JsonPrimitive(it.revision))} ?: JsonNull
        return obj("version" to JsonPrimitive(1),"target" to target(t),"revision" to text(draft.revision),"message" to text(draft.message),"context" to page,"images" to InlineImages.encode(draft.images)).toString().also {if(it.toByteArray().size>768*1024) throw ProtocolFailure("DRAFT_LIMIT")}
    }
    fun decode(t:DraftTarget,encoded:String):ComposerDraft {
        val d=ContractV1.parse(encoded).objectValue()
        if(d.number("version")!=1L || d["target"]!=target(t)) throw ProtocolFailure("DRAFT_TARGET_MISMATCH")
        val revision=d.string("revision");UUID.fromString(revision)
        val context=d["context"]?.takeIf {it!=JsonNull}?.let(MobileContract::page)
        return ComposerDraft(revision,d.optionalString("message") ?: "",context,InlineImages.decode(d.getValue("images"))).also {encode(t,it)}
    }
}
/** Caller serializes with the foreground generation gate. Write succeeds before UI publication. */
class DraftBook(private val storage:DraftStorage,private val target:DraftTarget) {
    fun load():ComposerDraft=storage.readDraft(DraftCodec.binding(target))?.let {DraftCodec.decode(target,it)} ?: fresh().also(::save)
    fun restore(explicitContext:DocumentPage?=null,pending:PendingTurn?=null):ComposerDraft {
        var draft=load()
        pending?.let {turn->
            val selection=turn.selection
            if(DraftTarget(selection.identity,selection.chatId,selection.subChatId)!=target) throw ProtocolFailure("DRAFT_TARGET_MISMATCH")
            if(turn.draftRevision==draft.revision) draft=consume(draft.revision)
        }
        if(explicitContext!=null && explicitContext!=draft.context) draft=replace(draft.revision,draft.message,explicitContext,draft.images)
        return draft
    }
    private fun fresh(context:DocumentPage?=null)=ComposerDraft(UUID.randomUUID().toString(),context=context)
    private fun save(value:ComposerDraft) {storage.writeDraft(DraftCodec.binding(target),DraftCodec.encode(target,value))}
    fun replace(expected:String,message:String,context:DocumentPage?,images:List<InlineImage>):ComposerDraft {
        if(load().revision!=expected) throw ProtocolFailure("DRAFT_CHANGED")
        return ComposerDraft(UUID.randomUUID().toString(),message,context,images.toList()).also(::save)
    }
    fun consume(sentRevision:String):ComposerDraft {
        val current=load()
        return if(current.revision!=sentRevision) current else fresh(current.context).also(::save)
    }
    fun delete():ComposerDraft {storage.eraseDraft(DraftCodec.binding(target));return fresh().also(::save)}
}
