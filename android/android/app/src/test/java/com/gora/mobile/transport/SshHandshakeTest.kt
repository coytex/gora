package com.gora.mobile.transport

import org.apache.sshd.common.keyprovider.KeyPairProvider
import org.apache.sshd.server.SshServer
import org.junit.Assert.*
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.util.concurrent.atomic.AtomicInteger

/** Real JVM SSH handshakes against an ephemeral loopback-only peer, never the deployed SSH/runtime. */
class SshHandshakeTest {
    @Test fun wrongPinFailsBeforeAuthenticationAndExternalSignerCanAuthenticateWithCorrectPin() {
        val generator=KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }
        val hostKey=generator.generateKeyPair();val phoneKey=generator.generateKeyPair()
        val authCalls=AtomicInteger();val signCalls=AtomicInteger()
        fun signer(pair:java.security.KeyPair)=object:ExternalRsaSigner {
            override val publicKey=pair.public as RSAPublicKey
            override fun sign(algorithm:String,data:ByteArray):ByteArray {
                signCalls.incrementAndGet()
                return Signature.getInstance(algorithm).run {initSign(pair.private);update(data);sign()}
            }
        }
        val peer=SshServer.setUpDefaultServer()
        peer.host="127.0.0.1";peer.port=0;peer.keyPairProvider=KeyPairProvider.wrap(hostKey)
        peer.setPublickeyAuthenticator { username,key,_ -> authCalls.incrementAndGet();username=="phone" && key==phoneKey.public }
        try {
            peer.start()
            val hostBlob=PhoneSshIdentity(signer(hostKey)).publicKeyBlob
            val config=OwnerServerConfig("127.0.0.1",peer.port,"phone",HostPin.fromWireBlob("wrong".toByteArray()).toString(),"s","p")
            assertThrows(IllegalStateException::class.java) { PinnedSshTunnel.connect(config,signer(phoneKey)) }
            assertEquals(0,authCalls.get());assertEquals(0,signCalls.get())
            PinnedSshTunnel.connect(config.copy(fingerprint=HostPin.fromWireBlob(hostBlob).toString()),signer(phoneKey)).use { tunnel ->
                assertTrue(tunnel.endpoint.port in 1..65535)
                assertTrue(authCalls.get()>0);assertTrue(signCalls.get()>0)
            }
            // No HTTP request is made: no destination on port4820 is contacted by this test.
        } finally { peer.stop(true);peer.close() }
    }
}
