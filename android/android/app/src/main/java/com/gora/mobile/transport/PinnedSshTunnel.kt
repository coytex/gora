package com.gora.mobile.transport

import com.gora.mobile.live.LoopbackEndpoint
import com.jcraft.jsch.*
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.DataOutputStream
import java.security.MessageDigest
import java.security.interfaces.RSAPublicKey
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean

class HostPin private constructor(private val sha256:ByteArray) {
    fun matches(wireBlob:ByteArray)=MessageDigest.isEqual(sha256,MessageDigest.getInstance("SHA-256").digest(wireBlob))
    override fun toString()="SHA256:"+Base64.getEncoder().withoutPadding().encodeToString(sha256)
    companion object {
        fun fromWireBlob(wireBlob:ByteArray)=HostPin(MessageDigest.getInstance("SHA-256").digest(wireBlob))
        fun parse(value:String):HostPin {
            require(value.matches(Regex("SHA256:[A-Za-z0-9+/]{43}"))) { "Expected externally verified OpenSSH SHA256 fingerprint" }
            val decoded=Base64.getDecoder().decode(value.removePrefix("SHA256:"));require(decoded.size==32)
            return HostPin(decoded)
        }
    }
}
class PinnedHostKeys(private val authority:String,private val pin:HostPin):HostKeyRepository {
    override fun check(host:String,key:ByteArray)=if(host==authority && pin.matches(key)) HostKeyRepository.OK else HostKeyRepository.CHANGED
    override fun add(hostkey:HostKey,ui:UserInfo?) { throw IllegalStateException("Pin replacement requires owner enrollment") }
    override fun remove(host:String,type:String?) { throw UnsupportedOperationException("Immutable host pin") }
    override fun remove(host:String,type:String?,key:ByteArray?) { throw UnsupportedOperationException("Immutable host pin") }
    override fun getKnownHostsRepositoryID()="Gora immutable owner-verified pin"
    override fun getHostKey():Array<HostKey> = emptyArray()
    override fun getHostKey(host:String?,type:String?):Array<HostKey> = emptyArray()
}
interface ExternalRsaSigner {
    val publicKey:RSAPublicKey
    /** JCA SHA256withRSA/SHA512withRSA only. No private key bytes cross this interface. */
    fun sign(algorithm:String,data:ByteArray):ByteArray
}
private fun sshFields(vararg fields:ByteArray):ByteArray=ByteArrayOutputStream().use { bytes ->
    DataOutputStream(bytes).use { output -> fields.forEach { output.writeInt(it.size);output.write(it) } };bytes.toByteArray()
}
class PhoneSshIdentity(private val signer:ExternalRsaSigner):Identity {
    override fun setPassphrase(passphrase:ByteArray?)=passphrase==null || passphrase.isEmpty()
    override fun getPublicKeyBlob()=sshFields("ssh-rsa".toByteArray(),signer.publicKey.publicExponent.toByteArray(),signer.publicKey.modulus.toByteArray())
    override fun getSignature(data:ByteArray)=getSignature(data,"rsa-sha2-512")
    override fun getSignature(data:ByteArray,algorithm:String):ByteArray {
        val jca=when(algorithm) { "rsa-sha2-256"->"SHA256withRSA";"rsa-sha2-512"->"SHA512withRSA";else->throw IllegalArgumentException("RSA SHA2 required") }
        return sshFields(algorithm.toByteArray(),signer.sign(jca,data))
    }
    override fun getAlgName()="ssh-rsa"
    override fun getName()="gora-phone-keystore"
    override fun isEncrypted()=false // Not a passphrase-encrypted key file; actual signing can require device unlock.
    override fun clear()=Unit // Never deletes the Android Keystore identity on ordinary detach.
    fun authorizedKey()="ssh-rsa "+Base64.getEncoder().encodeToString(publicKeyBlob)+" gora-android"
}
data class OwnerServerConfig(val host:String,val port:Int,val user:String,val fingerprint:String,val serverId:String,val profileId:String) {
    init {
        require(host.matches(Regex("[A-Za-z0-9.:-]{1,253}")))
        require(user.matches(Regex("[A-Za-z0-9._-]{1,64}")))
        require(port in 1..65535 && serverId.isNotBlank() && profileId.isNotBlank())
        HostPin.parse(fingerprint)
    }
}
/** Foreground owner only. This opens no shell/SFTP/agent channel and reads no key/password files. */
class PinnedSshTunnel private constructor(private val session:Session,val endpoint:LoopbackEndpoint):Closeable {
    override fun close() { session.disconnect() }
    companion object {
        fun connect(config:OwnerServerConfig,signer:ExternalRsaSigner):PinnedSshTunnel {
            val jsch=JSch()
            val alias="gora-pinned-endpoint"
            jsch.setHostKeyRepository(PinnedHostKeys(alias,HostPin.parse(config.fingerprint)))
            jsch.addIdentity(PhoneSshIdentity(signer),null)
            val session=jsch.getSession(config.user,config.host,config.port)
            session.setHostKeyAlias(alias)
            session.setConfig("StrictHostKeyChecking","yes")
            session.setConfig("PreferredAuthentications","publickey")
            session.setConfig("PubkeyAcceptedAlgorithms","rsa-sha2-512,rsa-sha2-256")
            session.setConfig("ForwardAgent","no")
            session.setDaemonThread(true)
            // 2.0: keepalives so an idle tunnel is not silently dropped by NAT/sshd (every new connection costs a device unlock).
            session.setServerAliveInterval(15_000);session.setServerAliveCountMax(4)
            try {
                session.connect(15_000) // HostKeyRepository is consulted by JSch before public-key authentication.
                val port=session.setPortForwardingL("127.0.0.1",0,"127.0.0.1",4820)
                return PinnedSshTunnel(session,LoopbackEndpoint(port) { session.isConnected })
            } catch(failure:Exception) { session.disconnect();throw IllegalStateException("SSH connection or pin/signing verification failed",failure) }
        }
    }
}
