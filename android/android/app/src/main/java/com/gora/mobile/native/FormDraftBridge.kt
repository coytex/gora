package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*

/** Encrypted form drafts bound to the verified identity (FormDrafts.kt). Readable only while the session is connected and in foreground. */
class FormDraftBridge(private val session:SessionOwner) {
    private fun book():FormDraftAccess {
        val state=session.current;val bound=state.identity
        if(bound==null || !session.foreground || !state.connected) throw ProtocolFailure("LOCKED")
        return FormDraftBook(session.vault ?: throw ProtocolFailure("LOCKED"),bound)
    }
    fun read(key:String):String? = book().read(key)?.let {d->
        obj("title" to text(d.title),"body" to text(d.body),"fields" to JsonObject(d.fields.mapValues {text(it.value)}),"intent" to (d.intent?.let(::text) ?: JsonNull)).toString()
    }
    fun write(key:String,json:String) {
        val d=ContractV1.parse(json).objectValue()
        fun str(name:String)=(d[name] as? JsonPrimitive)?.takeIf {it.isString}?.content ?: throw ProtocolFailure("DRAFT_INVALID")
        val fields=(d["fields"] as? JsonObject ?: JsonObject(emptyMap())).mapValues {(_,v)->(v as? JsonPrimitive)?.takeIf {it.isString}?.content ?: throw ProtocolFailure("DRAFT_INVALID")}
        book().write(key,FormDraft(str("title"),str("body"),fields,d.optionalString("intent")))
    }
    fun erase(key:String) {book().erase(key)}
}
