package com.gora.mobile.native.locked

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.gora.mobile.live.BoundIdentity
import com.gora.mobile.live.DeviceCredential
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.live.TurnContext
import com.gora.mobile.platform.PhoneKeystoreKey
import com.gora.mobile.security.AndroidRecordFiles
import com.gora.mobile.security.ProtectedRecords
import com.gora.mobile.security.RecordKeys
import com.gora.mobile.transport.ExternalRsaSigner
import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import java.io.File
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * The lock-screen credential (add-locked-assistant-token): the `gla_` token, what it is bound to, the tunnel it is used over and the
 * Keystore alias of the second (non-auth-bound) tunnel key. Never logged; [toString] is redacted.
 *
 * [keyCreatedAt] is local epoch ms (the host key expires 90 days after authorization); [createdAt] is the server's token timestamp.
 * [stale]: the server refused the token (UNAUTHORIZED/FORBIDDEN) — re-issued on the next unlocked connect.
 * [tunnelFailures]: consecutive lock-screen tunnel failures — the key is rotated on the next unlocked connect after two.
 */
class LockedRecord(
    val token:String, val tokenId:String, val chatId:String, val subChatId:String, val createdAt:String,
    val deviceKeyId:String, val keyAlias:String, val keyCreatedAt:Long,
    val serverId:String, val profileId:String, val deviceId:String,
    val host:String, val port:Int, val user:String, val fingerprint:String,
    val cwd:String?, val projectPath:String?, val mode:String,
    val stale:Boolean=false, val tunnelFailures:Int=0,
) {
    init {
        require(token.matches(TOKEN)) {"locked token format"}
        require(listOf(tokenId,chatId,subChatId,deviceKeyId,keyAlias,serverId,profileId,deviceId).all {it.isNotBlank()})
    }
    val identity get()=BoundIdentity(serverId,profileId,deviceId)
    val tunnelConfig get()=OwnerServerConfig(host,port,user,fingerprint,serverId,profileId)
    fun credential()=DeviceCredential(identity,token)
    /** The sub-chat context saved at provisioning (fallback when `chats.getSubChat` is unavailable over the locked token). */
    fun context():TurnContext?=cwd?.let {TurnContext(it,projectPath,mode,null,null,null,null,"hub",null)}
    fun copy(token:String=this.token,tokenId:String=this.tokenId,chatId:String=this.chatId,subChatId:String=this.subChatId,createdAt:String=this.createdAt,
             cwd:String?=this.cwd,projectPath:String?=this.projectPath,mode:String=this.mode,stale:Boolean=this.stale,tunnelFailures:Int=this.tunnelFailures)=
        LockedRecord(token,tokenId,chatId,subChatId,createdAt,deviceKeyId,keyAlias,keyCreatedAt,serverId,profileId,deviceId,host,port,user,fingerprint,cwd,projectPath,mode,stale,tunnelFailures)
    override fun toString()="LockedRecord(<redacted>)"

    fun encode():String=buildJsonObject {
        put("v",1);put("token",token);put("tokenId",tokenId);put("chatId",chatId);put("subChatId",subChatId);put("createdAt",createdAt)
        put("deviceKeyId",deviceKeyId);put("keyAlias",keyAlias);put("keyCreatedAt",keyCreatedAt)
        put("serverId",serverId);put("profileId",profileId);put("deviceId",deviceId)
        put("host",host);put("port",port);put("user",user);put("fingerprint",fingerprint)
        cwd?.let {put("cwd",it)};projectPath?.let {put("projectPath",it)};put("mode",mode)
        put("stale",stale);put("tunnelFailures",tunnelFailures)
    }.toString()

    companion object {
        /** `gla_` + base64url (43 characters today, server locked-assistant-tokens.ts; a little slack for a longer secret). */
        val TOKEN=Regex("gla_[A-Za-z0-9_-]{32,128}")
        fun decode(text:String):LockedRecord {
            val d=try {Json.parseToJsonElement(text).jsonObject} catch(_:Exception) {throw ProtocolFailure("LOCKED_RECORD_INVALID")}
            fun s(name:String)=(d[name] as? JsonPrimitive)?.takeIf {it.isString}?.content ?: throw ProtocolFailure("LOCKED_RECORD_INVALID")
            fun o(name:String)=(d[name] as? JsonPrimitive)?.takeIf {it.isString}?.content
            if((d["v"] as? JsonPrimitive)?.intOrNull!=1) throw ProtocolFailure("LOCKED_RECORD_INVALID")
            return try {
                LockedRecord(s("token"),s("tokenId"),s("chatId"),s("subChatId"),s("createdAt"),s("deviceKeyId"),s("keyAlias"),
                    (d["keyCreatedAt"] as? JsonPrimitive)?.longOrNull ?: 0L,s("serverId"),s("profileId"),s("deviceId"),
                    s("host"),(d["port"] as? JsonPrimitive)?.intOrNull ?: throw ProtocolFailure("LOCKED_RECORD_INVALID"),s("user"),s("fingerprint"),
                    o("cwd"),o("projectPath"),o("mode") ?: "agent",(d["stale"] as? JsonPrimitive)?.booleanOrNull ?: false,(d["tunnelFailures"] as? JsonPrimitive)?.intOrNull ?: 0)
            } catch(failure:ProtocolFailure) {throw failure} catch(_:Exception) {throw ProtocolFailure("LOCKED_RECORD_INVALID")}
        }
    }
}

/** Persistence of the one [LockedRecord]; JVM tests use an in-memory store. */
interface LockedStore {
    fun load():LockedRecord?
    fun save(record:LockedRecord)
    /** Cryptographic local erase (the AES key and the file). */
    fun erase()
}

/** Second tunnel key in AndroidKeyStore; JVM tests substitute software keys. */
interface LockedKeys {
    fun create(alias:String):ExternalRsaSigner
    fun existing(alias:String):ExternalRsaSigner
    fun erase(alias:String)
}

/** Not secret: "the server still holds a token we could not revoke" (setting turned off while disconnected). */
interface LockedPrefs {
    var pendingRevoke:Boolean
}

/**
 * The `gla_` token at rest: AES-256-GCM under its own Keystore key that is NOT user-auth bound (it must decrypt over the keyguard),
 * in noBackupFilesDir/locked-v1 via the vault's [ProtectedRecords] (AAD-bound record, atomic file, no plaintext fallback).
 */
class AndroidLockedStore(context:Context):LockedStore {
    private val app=context.applicationContext
    private val records by lazy {ProtectedRecords(LockedRecordKeys(),AndroidRecordFiles(File(app.noBackupFilesDir,"locked-v1")))}
    @Synchronized override fun load():LockedRecord?=try {
        records.read(BINDING)?.let {bytes->try {LockedRecord.decode(String(bytes,Charsets.UTF_8))} finally {bytes.fill(0)}}
    } catch(_:Exception) {null}   // unreadable (key lost / tampered): treated as not provisioned; the next unlocked connect re-provisions
    @Synchronized override fun save(record:LockedRecord) {
        val bytes=record.encode().toByteArray(Charsets.UTF_8)
        try {
            try {records.write(BINDING,bytes)} catch(_:IllegalStateException) {records.eraseAllLocally();records.write(BINDING,bytes)}
        } finally {bytes.fill(0)}
    }
    @Synchronized override fun erase() {try {records.eraseAllLocally()} catch(_:Exception) {try {records.erase(BINDING)} catch(_:Exception) {}}}
    private companion object {const val BINDING="gora.locked.credential.v1"}
}

private class LockedRecordKeys:RecordKeys {
    private val store=KeyStore.getInstance("AndroidKeyStore").apply {load(null)}
    private val alias="gora.locked.records.v1"
    override fun find():SecretKey?=store.getKey(alias,null) as? SecretKey
    override fun delete() {store.deleteEntry(alias)}
    /** Deliberately without user authentication and without unlocked-device requirement (usable while locked); non-exportable. */
    override fun create():SecretKey {
        val spec=KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).setUserAuthenticationRequired(false)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {init(spec.build());generateKey()}
    }
}

class AndroidLockedKeys:LockedKeys {
    override fun create(alias:String):ExternalRsaSigner=PhoneKeystoreKey.createLockScreen(alias)
    override fun existing(alias:String):ExternalRsaSigner=PhoneKeystoreKey.existing(alias)
    override fun erase(alias:String) {try {PhoneKeystoreKey.eraseLocally(alias)} catch(_:Exception) {}}
}

class AndroidLockedPrefs(context:Context):LockedPrefs {
    private val prefs=context.applicationContext.getSharedPreferences("gora_locked",Context.MODE_PRIVATE)
    override var pendingRevoke:Boolean
        get()=prefs.getBoolean("pendingRevoke",false)
        set(value) {prefs.edit().putBoolean("pendingRevoke",value).apply()}
}
