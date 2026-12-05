package com.gora.mobile.live

import kotlinx.serialization.json.*

/** Private editor fields only. Same noBackup encrypted store as chat drafts, never SavedState. */
data class FormDraft(val title:String,val body:String,val fields:Map<String,String> = emptyMap(),val intent:String?=null)
interface FormDraftAccess {fun read(key:String):FormDraft?;fun write(key:String,value:FormDraft);fun erase(key:String)}
class FormDraftBook(private val storage:DraftStorage,private val identity:BoundIdentity):FormDraftAccess {
    private fun binding(key:String):String {
        require(key.isNotBlank() && key.length<=600)
        return "gora-draft-v1:form:"+JsonArray(listOf(identity.serverId,identity.profileId,identity.deviceId,key).map(::text)).toString()
    }
    override fun read(key:String):FormDraft?=storage.readDraft(binding(key))?.let {encoded->
        val d=ContractV1.parse(encoded).objectValue()
        if(d.string("server")!=identity.serverId || d.string("profile")!=identity.profileId || d.string("device")!=identity.deviceId || d.string("key")!=key) throw ProtocolFailure("DRAFT_TARGET_MISMATCH")
        FormDraft(privateText(d,"title"),privateText(d,"body"),d.getValue("fields").objectValue().mapValues {(_,v)->(v as? JsonPrimitive)?.takeIf {it.isString}?.content ?: throw ProtocolFailure("DRAFT_INVALID")},d.optionalString("intent"))
    }
    override fun write(key:String,value:FormDraft) {
        if(value.title.length>4096 || value.body.length>262144 || value.fields.size>40 || value.fields.any {it.key.length>100 || it.value.length>32768}) throw ProtocolFailure("FORM_LIMIT")
        storage.writeDraft(binding(key),obj("server" to text(identity.serverId),"profile" to text(identity.profileId),"device" to text(identity.deviceId),"key" to text(key),"title" to text(value.title),"body" to text(value.body),"fields" to JsonObject(value.fields.mapValues {text(it.value)}),"intent" to (value.intent?.let(::text) ?: JsonNull)).toString())
    }
    private fun privateText(d:JsonObject,key:String)=(d[key] as? JsonPrimitive)?.takeIf {it.isString}?.content ?: throw ProtocolFailure("DRAFT_INVALID")
    override fun erase(key:String)=storage.eraseDraft(binding(key))
}
