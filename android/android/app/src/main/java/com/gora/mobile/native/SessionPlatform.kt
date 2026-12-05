package com.gora.mobile.native

import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import com.gora.mobile.live.*
import com.gora.mobile.platform.ForegroundVault
import com.gora.mobile.platform.PhoneKeystoreKey
import com.gora.mobile.platform.Vault
import com.gora.mobile.transport.ExternalRsaSigner
import com.gora.mobile.transport.OwnerServerConfig
import com.gora.mobile.transport.PinnedSshTunnel
import com.gora.mobile.transport.PhoneEnrollChannel
import com.gora.mobile.transport.PhonePairing
import com.gora.mobile.BuildConfig
import kotlinx.serialization.json.*
import java.io.Closeable
import java.io.File

interface TunnelHandle:Closeable {
    val endpoint:LoopbackEndpoint
    /** False once the SSH session dropped (network change, server restart, frozen process). */
    val alive:Boolean get()=true
}

/** Everything Android-specific the owners need; JVM tests substitute fakes (no Keystore/SSH there). */
interface SessionPlatform {
    val deviceSecure:Boolean
    fun deviceLabel():String
    fun openVault():Vault
    fun createKey(alias:String):ExternalRsaSigner
    fun existingKey(alias:String):ExternalRsaSigner
    fun eraseKey(alias:String)
    fun connectTunnel(config:OwnerServerConfig,signer:ExternalRsaSigner):TunnelHandle
    fun newClient(endpoint:LoopbackEndpoint,credential:DeviceCredential):OwnerClient
    fun redeem(endpoint:LoopbackEndpoint,serverId:String,profileId:String,code:String,label:String):DeviceCredential
    /** A-08: a credential `/bootstrap` just issued that cannot be kept on this phone: best-effort revoke at the server (never throws). */
    fun discardCredential(endpoint:LoopbackEndpoint,credential:DeviceCredential) {}
    /** One-scan pairing: authorizes [phonePublicKey] for the tunnel user via the host's `gora-enroll` channel; returns deviceKeyId. */
    fun authorizePhoneKey(pairing:PhonePairing,phonePublicKey:String,label:String):String
    fun loadHint():SessionHint
    fun saveHint(hint:SessionHint)
}

class AndroidSessionPlatform(private val context:Context):SessionPlatform {
    private val hintFile get()=File(context.noBackupFilesDir,"gora-session-hint-v1.json")
    override val deviceSecure get()=context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure==true
    override fun deviceLabel()=(Build.MODEL ?: "Android").filter {it>=' '}.take(80).ifBlank {"Android"}
    /** Only a pre-beta.60 install can still hit this: its auth-bound records key lapsed (30 min without a strong unlock): LOCKED, so the UI asks for an unlock (e.g. «Показать подключения») instead of a storage error. */
    override fun openVault():Vault=try {ForegroundVault(context)} catch(failure:Exception) {
        if(generateSequence(failure as Throwable) {it.cause}.any {it is android.security.keystore.UserNotAuthenticatedException}) throw ProtocolFailure("LOCKED")
        throw failure
    }
    override fun createKey(alias:String):ExternalRsaSigner {
        if(!deviceSecure) throw ProtocolFailure("SECURITY_SETUP_REQUIRED")
        return PhoneKeystoreKey.create(context,alias)
    }
    override fun existingKey(alias:String):ExternalRsaSigner=PhoneKeystoreKey.existing(alias)
    override fun eraseKey(alias:String) {PhoneKeystoreKey.eraseLocally(alias)}
    override fun connectTunnel(config:OwnerServerConfig,signer:ExternalRsaSigner):TunnelHandle {
        val tunnel=PinnedSshTunnel.connect(config,signer)
        return object:TunnelHandle {
            override val endpoint get()=tunnel.endpoint
            override val alive get()=tunnel.endpoint.isLive
            override fun close() {tunnel.close()}
        }
    }
    override fun newClient(endpoint:LoopbackEndpoint,credential:DeviceCredential):OwnerClient=OkHttpGoraClient(endpoint,credential)
    override fun redeem(endpoint:LoopbackEndpoint,serverId:String,profileId:String,code:String,label:String)=OwnerEnrollment(endpoint).redeem(serverId,profileId,code,label)
    override fun discardCredential(endpoint:LoopbackEndpoint,credential:DeviceCredential) {OwnerEnrollment.discard(endpoint,credential)}
    override fun authorizePhoneKey(pairing:PhonePairing,phonePublicKey:String,label:String):String {
        // App-embedded enrollment key (build constant from .pairing/enroll_ed25519, see app/build.gradle): forced-command-only on the host.
        val key=try {android.util.Base64.decode(BuildConfig.GORA_ENROLL_KEY,android.util.Base64.DEFAULT)} catch(_:Exception) {ByteArray(0)}
        try {return PhoneEnrollChannel.authorize(pairing,key,phonePublicKey,label)} finally {key.fill(0)}
    }
    override fun loadHint():SessionHint=try {
        val d=Json.parseToJsonElement(hintFile.readText()).jsonObject
        SessionHint(d["enrollments"]?.jsonPrimitive?.intOrNull ?: 0,d["label"]?.jsonPrimitive?.contentOrNull.orEmpty(),d["activeId"]?.jsonPrimitive?.contentOrNull)
    } catch(_:Exception) {SessionHint()}
    override fun saveHint(hint:SessionHint) {
        try {
            hintFile.writeText(JsonObject(mapOf("enrollments" to JsonPrimitive(hint.enrollments),"label" to JsonPrimitive(hint.label),"activeId" to (hint.activeId?.let {JsonPrimitive(it)} ?: JsonNull))).toString())
        } catch(_:Exception) {}
    }
}
