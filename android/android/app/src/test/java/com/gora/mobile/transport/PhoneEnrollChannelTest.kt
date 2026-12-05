package com.gora.mobile.transport

import com.gora.mobile.live.ProtocolFailure
import org.apache.sshd.common.keyprovider.KeyPairProvider
import org.apache.sshd.server.SshServer
import org.apache.sshd.server.command.Command
import org.apache.sshd.server.command.CommandFactory
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.security.KeyPairGenerator
import java.util.Base64
import java.util.concurrent.atomic.AtomicReference

/** The enroll channel against an ephemeral loopback SSH peer that behaves like the host's gora-enroll forced command. */
class PhoneEnrollChannelTest {
    private fun hostBlob(key:java.security.PublicKey)=org.apache.sshd.common.util.buffer.ByteArrayBuffer().apply {putRawPublicKey(key)}.compactData

    /** A throwaway OpenSSH-format ed25519 key generated for each call (test only, never written to disk, unrelated to any real enrollment key). */
    private fun enrollKey():Pair<ByteArray,ByteArray> {
        JschCrypto.install()
        val pair=KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val seed=pair.private.encoded.takeLast(32).toByteArray();val pub=pair.public.encoded.takeLast(32).toByteArray()
        fun str(b:ByteArray)=java.nio.ByteBuffer.allocate(4+b.size).putInt(b.size).put(b).array()
        fun u32(v:Int)=java.nio.ByteBuffer.allocate(4).putInt(v).array()
        val type="ssh-ed25519".toByteArray()
        val pubBlob=str(type)+str(pub)
        val check=u32(0x1badc0de)
        var priv=check+check+str(type)+str(pub)+str(seed+pub)+str("test-only".toByteArray())
        var pad=1;while(priv.size%8!=0) {priv+=byteArrayOf(pad.toByte());pad++}
        val body="openssh-key-v1".toByteArray()+byteArrayOf(0)+str("none".toByteArray())+str("none".toByteArray())+str(ByteArray(0))+u32(1)+str(pubBlob)+str(priv)
        val pem="-----BEGIN OPENSSH PRIVATE KEY-----\n"+Base64.getMimeEncoder(70,"\n".toByteArray()).encodeToString(body)+"\n-----END OPENSSH PRIVATE KEY-----\n"
        return pem.toByteArray() to com.jcraft.jsch.KeyPair.load(com.jcraft.jsch.JSch(),pem.toByteArray(),null).publicKeyBlob
    }

    private fun peer(reply:String,received:AtomicReference<String>,acceptKey:(java.security.PublicKey)->Boolean):Pair<SshServer,java.security.KeyPair> {
        val hostKey=KeyPairGenerator.getInstance("EC").apply {initialize(256)}.generateKeyPair()
        val server=SshServer.setUpDefaultServer()
        server.host="127.0.0.1";server.port=0;server.keyPairProvider=KeyPairProvider.wrap(hostKey)
        server.setPublickeyAuthenticator {user,key,_->user=="gora-enroll" && acceptKey(key)}
        server.commandFactory=CommandFactory {_,_->object:Command {
            private var input:InputStream?=null;private var output:OutputStream?=null;private var exit:org.apache.sshd.server.ExitCallback?=null
            override fun setInputStream(value:InputStream) {input=value}
            override fun setOutputStream(value:OutputStream) {output=value}
            override fun setErrorStream(value:OutputStream) {}
            override fun setExitCallback(value:org.apache.sshd.server.ExitCallback) {exit=value}
            override fun start(channel:org.apache.sshd.server.channel.ChannelSession,env:org.apache.sshd.server.Environment) {
                Thread {
                    received.set(input!!.bufferedReader().readLine())
                    output!!.write((reply+"\n").toByteArray());output!!.flush();exit!!.onExit(0)
                }.start()
            }
            override fun destroy(channel:org.apache.sshd.server.channel.ChannelSession) {}
        }}
        server.start()
        return server to hostKey
    }

    @Test fun authorizesWithThePinnedHostAndReturnsTheDeviceKeyId() {
        val (priv,pubBlob)=enrollKey();val received=AtomicReference<String>()
        val (server,hostKey)=peer("""{"ok":true,"deviceKeyId":"0123456789abcdef0123456789abcdef","serverId":"srv"}""",received) {hostBlob(it).contentEquals(pubBlob)}
        try {
            val pairing=PhonePairing("127.0.0.1",server.port,"srv","prof",HostPin.fromWireBlob(hostBlob(hostKey.public)).toString(),"boot","pair-1")
            val id=PhoneEnrollChannel.authorize(pairing,priv,"ssh-rsa AAAAB3Nza gora-android","Pixel 8")
            assertEquals("0123456789abcdef0123456789abcdef",id)
            val sent=kotlinx.serialization.json.Json.parseToJsonElement(received.get()).toString()
            assertEquals("""{"op":"authorize","pairCode":"pair-1","phonePublicKey":"ssh-rsa AAAAB3Nza gora-android","deviceLabel":"Pixel 8"}""",sent)
        } finally {server.stop(true)}
    }

    @Test fun wrongPinFailsBeforeAuthenticationAndDeclinedCodesMapToStableCodes() {
        val (priv,pubBlob)=enrollKey();val received=AtomicReference<String>()
        val (server,hostKey)=peer("""{"ok":false,"reason":"invalid_pair_code"}""",received) {hostBlob(it).contentEquals(pubBlob)}
        try {
            val wrong=PhonePairing("127.0.0.1",server.port,"srv","prof",HostPin.fromWireBlob("x".toByteArray()).toString(),"boot","pair-1")
            assertEquals("PAIR_HOST_KEY_MISMATCH",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.authorize(wrong,priv,"ssh-rsa AAAA","p")}.code)
            assertNull(received.get())
            val right=wrong.copy(hostFingerprint=HostPin.fromWireBlob(hostBlob(hostKey.public)).toString())
            assertEquals("PAIR_CODE_DECLINED",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.authorize(right,priv,"ssh-rsa AAAA","p")}.code)
            assertEquals("PAIR_ENROLL_KEY_MISSING",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.authorize(right,ByteArray(0),"ssh-rsa AAAA","p")}.code)
        } finally {server.stop(true)}
    }

    @Test fun repliesAreValidated() {
        assertEquals("PAIR_LOCKED",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.parseReply("""{"ok":false,"reason":"locked"}""","s")}.code)
        assertEquals("PAIR_ENROLL_FAILED",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.parseReply("""{"ok":true,"deviceKeyId":"nothex"}""","s")}.code)
        assertEquals("ENROLLMENT_IDENTITY_MISMATCH",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.parseReply("""{"ok":true,"deviceKeyId":"0123456789abcdef0123456789abcdef","serverId":"other"}""","s")}.code)
        assertEquals("PAIR_ENROLL_FAILED",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.parseReply("garbage","s")}.code)
        assertEquals("PAIR_ENROLL_FAILED",assertThrows(ProtocolFailure::class.java) {PhoneEnrollChannel.parseReply("""{"ok":false,"reason":"phonePublicKey is invalid"}""","s")}.code)
    }
}
