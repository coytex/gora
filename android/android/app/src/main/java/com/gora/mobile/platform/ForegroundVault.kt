package com.gora.mobile.platform

import android.content.Context
import com.gora.mobile.live.*
import com.gora.mobile.security.*
import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import java.io.Closeable
import java.io.File
import java.security.SecureRandom
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec

/** What the session owner needs from the unlocked record store (ForegroundVault in production, a fake in JVM tests). */
interface Vault : ChatJournal, DraftStorage, Closeable {
    fun resumeSelection(selection: ChatSelection): ChatSelection
    fun saveEnrollment(config: OwnerServerConfig, credential: DeviceCredential, alias: String)
    fun activeEnrollment(): SavedEnrollment?
    fun enrollmentInfos(): List<EnrollmentInfo>
    fun selectEnrollment(id: String)
    fun removeEnrollment(id: String): String
    /** Switches an enrollment to another (already authorized) tunnel key; returns the previous alias. */
    fun replaceSshAlias(id: String, alias: String): String
    fun eraseEnrollmentLocally(): String
}
/** Authenticated Keystore wraps a random data key; RAM key lasts only this unlocked foreground session.
 * Avoids keeping Keystore's 30-second authorization open for every stream event. No plaintext key files.
 */
class ForegroundVault(context:Context):Vault {
    private val wrapper=EncryptedRecordStore(context)
    private val folder=File(context.noBackupFilesDir,"session-records-v1")
    private var key:SecretKey?
    private val records:ProtectedRecords
    init {
        val raw=wrapper.read("gora-foreground-data-key-v1") ?: run {
            check(!folder.exists() || folder.listFiles()?.isEmpty()==true) { "Data key missing; explicit recovery required" }
            ByteArray(32).also {
                SecureRandom().nextBytes(it)
                try { wrapper.write("gora-foreground-data-key-v1",it) } catch(failure:Exception) { it.fill(0);throw failure }
            }
        }
        try { check(raw.size==32);key=SecretKeySpec(raw,"AES") } finally { raw.fill(0) }
        records=ProtectedRecords(object:RecordKeys {
            override fun find()=key ?: error("Foreground vault locked")
            override fun create():SecretKey=error("Foreground vault locked")
            override fun delete() { key=null }
        },AndroidRecordFiles(folder))
    }
    private fun put(binding:String,value:String) {
        val bytes=value.toByteArray(Charsets.UTF_8)
        try { records.write(binding,bytes) } finally { bytes.fill(0) }
    }
    private fun get(binding:String):String?=records.read(binding)?.let { bytes ->
        try { bytes.toString(Charsets.UTF_8) } finally { bytes.fill(0) }
    }
    override fun readDraft(binding:String)=get(binding)
    override fun writeDraft(binding:String,value:String) {
        if(binding.startsWith("gora-draft-v1:")) register(activeEnrollment()?.credential?.identity ?: throw ProtocolFailure("NOT_ENROLLED"),binding)
        put(binding,value)
    }
    override fun eraseDraft(binding:String) { records.erase(binding) }
    override fun resumeSelection(selection:ChatSelection)=get(JournalCodec.binding(selection))?.let { JournalCodec.resumeSelection(selection,it) } ?: selection
    override fun load(selection:ChatSelection)=get(JournalCodec.binding(selection))?.let { JournalCodec.decode(selection,it) }
    override fun save(selection:ChatSelection,state:SavedConversation) {
        if(activeEnrollment()?.credential?.identity!=selection.identity) throw ProtocolFailure("SERVER_PROFILE_MISMATCH")
        register(selection.identity,JournalCodec.binding(selection));put(JournalCodec.binding(selection),JournalCodec.encode(selection,state))
    }
    @Synchronized private fun register(identity:BoundIdentity,binding:String) {
        val id="gora-owned-records-v1:"+SavedEnrollment.identityId(identity)
        val old=get(id)?.let {ContractV1.parse(it).arrayValue().map {item->(item as JsonPrimitive).content}} ?: emptyList()
        if(binding in old) return
        if(old.size>=512) throw ProtocolFailure("LOCAL_RECORD_LIMIT")
        put(id,JsonArray((old+binding).map(::text)).toString())
    }
    private fun profileBook():EnrollmentBook {
        val book=EnrollmentBook(this)
        if(get(EnrollmentBook.binding)==null) {
            val legacy=get("gora-active-enrollment-v1")?.let {ContractV1.parse(it).objectValue()}
            if(legacy!=null) {
                val config=OwnerServerConfig(legacy.string("host"),legacy.number("port").toInt(),legacy.string("user"),legacy.string("fingerprint"),legacy.string("serverId"),legacy.string("profileId"))
                book.add(SavedEnrollment(config,DeviceCredential(BoundIdentity(config.serverId,config.profileId,legacy.string("deviceId")),legacy.string("token")),PhoneKeystoreKey.LEGACY_ALIAS))
                records.erase("gora-active-enrollment-v1")
            }
        }
        return book
    }
    override fun saveEnrollment(config:OwnerServerConfig,credential:DeviceCredential,alias:String) {profileBook().add(SavedEnrollment(config,credential,alias))}
    override fun activeEnrollment()=profileBook().active()
    override fun enrollmentInfos()=profileBook().list()
    override fun selectEnrollment(id:String) {profileBook().select(id)}
    override fun removeEnrollment(id:String):String {
        val book=profileBook();val selected=book.list().find {it.id==id} ?: throw ProtocolFailure("ENROLLMENT_NOT_FOUND")
        val key="gora-owned-records-v1:"+selected.id
        get(key)?.let {encoded->ContractV1.parse(encoded).arrayValue().forEach {item->records.erase((item as JsonPrimitive).content)}}
        records.erase(key)
        return book.remove(id).sshAlias
    }
    override fun replaceSshAlias(id:String,alias:String):String=profileBook().replaceAlias(id,alias)
    override fun eraseEnrollmentLocally():String {
        val active=activeEnrollment() ?: throw ProtocolFailure("NOT_ENROLLED")
        return removeEnrollment(active.id)
    }
    override fun close() { key=null } // Drop session key references. JVM/OS cannot promise physical RAM erasure.
}
