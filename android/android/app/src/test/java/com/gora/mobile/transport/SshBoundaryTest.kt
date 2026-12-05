package com.gora.mobile.transport

import com.jcraft.jsch.HostKeyRepository
import org.junit.Assert.*
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.nio.ByteBuffer

class SshBoundaryTest {
    @Test fun hostPinUsesSshWireBlobAndRejectsWrongAuthorityOrKey() {
        val wire="source-derived test host public blob".toByteArray()
        val keys=PinnedHostKeys("bound-host",HostPin.fromWireBlob(wire))
        assertEquals(HostKeyRepository.OK,keys.check("bound-host",wire))
        assertEquals(HostKeyRepository.CHANGED,keys.check("wrong-host",wire))
        assertEquals(HostKeyRepository.CHANGED,keys.check("bound-host","other".toByteArray()))
    }
    @Test fun invalidOrEmptyPinCannotBecomeTrustOnFirstUse() {
        for(pin in listOf("", "SHA256:abc", "MD5:00:11")) assertThrows(IllegalArgumentException::class.java) { HostPin.parse(pin) }
    }
    @Test fun jschIdentitySignsViaExternalBoundaryWithSshRsaSha2Encoding() {
        val pair=KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        var calls=0
        val signer=object:ExternalRsaSigner {
            override val publicKey=pair.public as RSAPublicKey
            override fun sign(algorithm:String,data:ByteArray):ByteArray {
                calls++
                return Signature.getInstance(algorithm).run { initSign(pair.private);update(data);sign() }
            }
        }
        val identity=PhoneSshIdentity(signer)
        val data="ssh challenge".toByteArray()
        val signature=ByteBuffer.wrap(identity.getSignature(data,"rsa-sha2-256"))
        fun field():ByteArray=ByteArray(signature.int).also { signature.get(it) }
        assertEquals("rsa-sha2-256",field().toString(Charsets.UTF_8))
        assertTrue(Signature.getInstance("SHA256withRSA").run { initVerify(pair.public);update(data);verify(field()) })
        assertEquals(1,calls)
        assertThrows(IllegalArgumentException::class.java) { identity.getSignature(data,"ssh-rsa") }
        assertFalse(identity.isEncrypted)
    }
}
