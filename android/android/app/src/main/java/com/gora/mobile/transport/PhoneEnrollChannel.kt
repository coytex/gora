package com.gora.mobile.transport

import com.gora.mobile.live.ProtocolFailure
import com.jcraft.jsch.*
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Decoded `gora-pair:` access key fields the native side needs (src/shared/phone-pairing.ts). Never persisted or logged. */
data class PhonePairing(val host:String,val sshPort:Int,val serverId:String,val profileId:String,val hostFingerprint:String,val bootstrapCode:String,val pairCode:String) {
    init {
        require(host.matches(Regex("[A-Za-z0-9.:-]{1,253}")) && sshPort in 1..65535 && serverId.isNotBlank() && profileId.isNotBlank())
        require(bootstrapCode.isNotBlank() && pairCode.isNotBlank())
        HostPin.parse(hostFingerprint)
    }
    /** The real tunnel: same host/port/pin as the enroll channel, fixed tunnel account. */
    fun tunnelConfig()=OwnerServerConfig(host,sshPort,PhoneEnrollChannel.TUNNEL_USER,hostFingerprint,serverId,profileId)
}

/**
 * Ed25519 (enroll key, ed25519 host keys, curve25519 kex) is not in Android's JCA, and JSch picks its JCE classes only on Java 15+.
 * Route those algorithms to JSch's Bouncy Castle implementations when BC is on the classpath (it is in the app).
 */
object JschCrypto {
    @Volatile private var installed=false
    fun install() {
        if(installed) return
        synchronized(this) {
            if(installed) return
            val bc=try {Class.forName("org.bouncycastle.math.ec.rfc8032.Ed25519");true} catch(_:Throwable) {false}
            if(bc) {
                JSch.setConfig("ssh-ed25519","com.jcraft.jsch.bc.SignatureEd25519")
                JSch.setConfig("keypairgen.eddsa","com.jcraft.jsch.bc.KeyPairGenEdDSA")
                JSch.setConfig("xdh","com.jcraft.jsch.bc.XDH")
            }
            installed=true
        }
    }
}

/**
 * One-shot enrollment (mobile-handoff.md §2 step 2): SSH as `gora-enroll` with the app-embedded enrollment key, host key pinned to the
 * payload fingerprint before authentication, one JSON line written, one JSON line read, then closed. The host's forced command ignores the
 * requested command and exposes only `authorize`. Opens no shell/pty/forwarding/agent.
 */
object PhoneEnrollChannel {
    const val ENROLL_USER="gora-enroll"
    const val TUNNEL_USER="gora-tunnel"
    private const val MAX_LINE=4096
    private val DEVICE_KEY_ID=Regex("[0-9a-f]{32}")

    /** Returns `deviceKeyId`. Failures are ProtocolFailure codes only (no server text, no key material). */
    fun authorize(pairing:PhonePairing,enrollKey:ByteArray,phonePublicKey:String,deviceLabel:String,timeoutMs:Int=15_000):String {
        if(enrollKey.isEmpty()) throw ProtocolFailure("PAIR_ENROLL_KEY_MISSING")
        require(phonePublicKey.matches(Regex("[a-z0-9-]+ [A-Za-z0-9+/=]+( [ -~]{0,64})?")))
        JschCrypto.install()
        val jsch=JSch()
        val alias="gora-pinned-endpoint"
        jsch.setHostKeyRepository(PinnedHostKeys(alias,HostPin.parse(pairing.hostFingerprint)))
        try {jsch.addIdentity("gora-enroll",enrollKey.copyOf(),null,null)} catch(_:Exception) {throw ProtocolFailure("PAIR_ENROLL_KEY_MISSING")}
        val session=jsch.getSession(ENROLL_USER,pairing.host,pairing.sshPort)
        session.setHostKeyAlias(alias)
        session.setConfig("StrictHostKeyChecking","yes")
        session.setConfig("PreferredAuthentications","publickey")
        session.setConfig("ForwardAgent","no")
        session.setDaemonThread(true)
        try {
            try {session.connect(timeoutMs)} catch(failure:JSchException) {throw ProtocolFailure(connectFailure(failure))}
            session.timeout=timeoutMs
            val channel=session.openChannel("exec") as ChannelExec
            channel.setCommand("authorize") // ignored by the forced command
            channel.setPty(false)
            val input=channel.inputStream;val output=channel.outputStream
            channel.connect(timeoutMs)
            val request=buildJsonObject {
                put("op","authorize");put("pairCode",pairing.pairCode);put("phonePublicKey",phonePublicKey);put("deviceLabel",deviceLabel)
            }
            output.write((request.toString()+"\n").toByteArray(Charsets.UTF_8));output.flush()
            val line=readLine(input,channel,System.currentTimeMillis()+timeoutMs)
            channel.disconnect()
            return parseReply(line,pairing.serverId)
        } catch(failure:ProtocolFailure) {throw failure} catch(_:Exception) {throw ProtocolFailure("PAIR_HOST_UNREACHABLE")}
        finally {session.disconnect()}
    }

    private fun connectFailure(failure:JSchException):String {
        if(failure is JSchChangedHostKeyException || failure is JSchUnknownHostKeyException) return "PAIR_HOST_KEY_MISMATCH"
        val text=failure.message.orEmpty()
        return when {
            text.contains("HostKey",ignoreCase=true) -> "PAIR_HOST_KEY_MISMATCH"
            text.contains("Auth",ignoreCase=true) -> "PAIR_ENROLL_REJECTED"
            else -> "PAIR_HOST_UNREACHABLE"
        }
    }

    private fun readLine(input:InputStream,channel:Channel,deadline:Long):String {
        val bytes=ByteArrayOutputStream()
        while(true) {
            if(input.available()>0) {
                val next=input.read()
                if(next<0) break
                if(next=='\n'.code) return bytes.toString(Charsets.UTF_8.name())
                bytes.write(next)
                if(bytes.size()>MAX_LINE) throw ProtocolFailure("PAIR_ENROLL_FAILED")
                continue
            }
            if(channel.isClosed && input.available()<=0) break
            if(System.currentTimeMillis()>deadline) throw ProtocolFailure("PAIR_HOST_UNREACHABLE")
            Thread.sleep(25)
        }
        if(bytes.size()==0) throw ProtocolFailure("PAIR_ENROLL_FAILED")
        return bytes.toString(Charsets.UTF_8.name())
    }

    internal fun parseReply(line:String,serverId:String):String {
        val reply=try {Json.parseToJsonElement(line.trim()).jsonObject} catch(_:Exception) {throw ProtocolFailure("PAIR_ENROLL_FAILED")}
        val ok=(reply["ok"] as? JsonPrimitive)?.booleanOrNull
        if(ok!=true) {
            // Reasons come from gora-server (/internal/pair/consume) via the host helper; only these map to user-facing codes.
            val reason=(reply["reason"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            throw ProtocolFailure(when {
                reason=="invalid_pair_code" || reason=="no_pair_code" || reason=="http_401" || reason=="http_409" -> "PAIR_CODE_DECLINED"
                reason=="locked" || reason=="http_429" -> "PAIR_LOCKED"
                else -> "PAIR_ENROLL_FAILED"
            })
        }
        val deviceKeyId=(reply["deviceKeyId"] as? JsonPrimitive)?.contentOrNull ?: throw ProtocolFailure("PAIR_ENROLL_FAILED")
        if(!deviceKeyId.matches(DEVICE_KEY_ID)) throw ProtocolFailure("PAIR_ENROLL_FAILED")
        val replied=(reply["serverId"] as? JsonPrimitive)?.contentOrNull
        if(replied!=null && replied!=serverId) throw ProtocolFailure("ENROLLMENT_IDENTITY_MISMATCH")
        return deviceKeyId
    }
}
