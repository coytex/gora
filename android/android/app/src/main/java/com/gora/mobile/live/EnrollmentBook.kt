package com.gora.mobile.live

import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import java.security.MessageDigest

class SavedEnrollment(val config:OwnerServerConfig,val credential:DeviceCredential,val sshAlias:String) {
    val id=identityId(credential.identity)
    init {
        if(config.serverId!=credential.identity.serverId || config.profileId!=credential.identity.profileId) throw ProtocolFailure("SERVER_PROFILE_MISMATCH")
        if(sshAlias!="gora.phone.ssh.rsa.v1" && !sshAlias.matches(Regex("gora\\.phone\\.ssh\\.v[12]\\.[0-9a-f-]{36}"))) throw ProtocolFailure("INVALID_KEY_ALIAS")
    }
    override fun toString()="SavedEnrollment(<redacted>)"
    companion object {
        fun identityId(identity:BoundIdentity)=MessageDigest.getInstance("SHA-256").digest(JsonArray(listOf(identity.serverId,identity.profileId,identity.deviceId).map(::text)).toString().toByteArray()).joinToString(""){"%02x".format(it.toInt() and 255)}
    }
}
/** [host] is the address of the server (not a secret): the Настройки page of the server shows it. */
data class EnrollmentInfo(val id:String,val server:String,val profile:String,val device:String,val active:Boolean,val host:String="")
/** This facade requires encrypted noBackup storage. No public export/import or server grant/revoke. */
class EnrollmentBook(private val storage:DraftStorage) {
    private data class Index(val items:List<SavedEnrollment>,val active:String?)
    private fun read():Index {
        val encoded=storage.readDraft(binding) ?: return Index(emptyList(),null)
        val d=ContractV1.parse(encoded).objectValue();if(d.number("version")!=2L) throw ProtocolFailure("ENROLLMENT_VERSION")
        val items=d.getValue("items").arrayValue().map {element->
            val v=element.objectValue();val c=v.getValue("config").objectValue();val i=v.getValue("identity").objectValue()
            SavedEnrollment(OwnerServerConfig(c.string("host"),c.number("port").toInt(),c.string("user"),c.string("fingerprint"),i.string("server"),i.string("profile")),DeviceCredential(BoundIdentity(i.string("server"),i.string("profile"),i.string("device")),v.string("token")),v.string("sshAlias"))
        }
        if(items.size>8 || items.distinctBy {it.id}.size!=items.size || items.distinctBy {it.sshAlias}.size!=items.size) throw ProtocolFailure("ENROLLMENT_INDEX_INVALID")
        val active=d.optionalString("active")
        if(active!=null && items.none {it.id==active}) throw ProtocolFailure("ENROLLMENT_INDEX_INVALID")
        return Index(items,active)
    }
    private fun write(index:Index) {
        storage.writeDraft(binding,obj("version" to JsonPrimitive(2),"active" to (index.active?.let(::text) ?: JsonNull),"items" to JsonArray(index.items.map {item->
            val c=item.config;val i=item.credential.identity
            obj("config" to obj("host" to text(c.host),"port" to JsonPrimitive(c.port),"user" to text(c.user),"fingerprint" to text(c.fingerprint)),"identity" to obj("server" to text(i.serverId),"profile" to text(i.profileId),"device" to text(i.deviceId)),"token" to text(item.credential.token),"sshAlias" to text(item.sshAlias))
        })).toString())
    }
    fun list():List<EnrollmentInfo> {val index=read();return index.items.map {EnrollmentInfo(it.id,it.config.serverId,it.config.profileId,it.credential.identity.deviceId,it.id==index.active,it.config.host)}}
    fun active():SavedEnrollment? {val index=read();return index.items.find {it.id==index.active}}
    fun add(item:SavedEnrollment) {
        val index=read()
        if(index.items.any {it.sshAlias==item.sshAlias && it.id!=item.id}) throw ProtocolFailure("ENROLLMENT_KEY_TARGET_MISMATCH")
        if(index.items.any {it.id==item.id}) throw ProtocolFailure("ENROLLMENT_ALREADY_SAVED")
        if(index.items.size>=8) throw ProtocolFailure("ENROLLMENT_LIMIT")
        write(Index(index.items+item,item.id))
    }
    /** Points an enrollment at another tunnel key (the key upgrade); the id, token and server stay. */
    fun replaceAlias(id:String,alias:String):String {
        val index=read();val old=index.items.find {it.id==id} ?: throw ProtocolFailure("ENROLLMENT_NOT_FOUND")
        if(index.items.any {it.sshAlias==alias && it.id!=id}) throw ProtocolFailure("ENROLLMENT_KEY_TARGET_MISMATCH")
        val next=SavedEnrollment(old.config,old.credential,alias)
        write(index.copy(items=index.items.map {if(it.id==id) next else it}));return old.sshAlias
    }
    fun select(id:String) {val index=read();if(index.items.none {it.id==id}) throw ProtocolFailure("ENROLLMENT_NOT_FOUND");write(index.copy(active=id))}
    fun remove(id:String):SavedEnrollment {
        val index=read();val removed=index.items.find {it.id==id} ?: throw ProtocolFailure("ENROLLMENT_NOT_FOUND")
        write(Index(index.items.filterNot {it.id==id},index.active?.takeUnless {it==id}));return removed
    }
    companion object {const val binding="gora-enrollments-v2"}
}
