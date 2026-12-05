package com.gora.mobile.update

import com.gora.mobile.live.ProtocolFailure
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.junit.Assert.*
import org.junit.Test
import java.security.SecureRandom
import java.util.Base64

class ManifestVerifierTest {
    private val priv = Ed25519PrivateKeyParameters(SecureRandom())
    private val pub = priv.generatePublicKey().encoded
    private fun sign(bytes: ByteArray, key: Ed25519PrivateKeyParameters = priv) = Ed25519Signer().run { init(true, key); update(bytes, 0, bytes.size); generateSignature() }
    private fun code(block: () -> Unit): String? = try { block(); null } catch (f: ProtocolFailure) { f.code }
    private val manifest = """{"product":"android-arm64","build":2000040}""".toByteArray()

    @Test fun acceptsAGoodSignature() { ManifestVerifier(pub).verify(manifest, sign(manifest)) }
    @Test fun rejectsATamperedManifest() {
        val sig = sign(manifest); val changed = manifest.copyOf().also { it[it.size - 3] = '9'.code.toByte() }
        assertEquals("UPDATE_SIGNATURE_BAD", code { ManifestVerifier(pub).verify(changed, sig) })
    }
    @Test fun rejectsAnotherKeyAndMalformedSignatures() {
        val other = Ed25519PrivateKeyParameters(SecureRandom())
        assertEquals("UPDATE_SIGNATURE_BAD", code { ManifestVerifier(pub).verify(manifest, sign(manifest, other)) })
        assertEquals("UPDATE_SIGNATURE_BAD", code { ManifestVerifier(pub).verify(manifest, ByteArray(10)) })
        assertEquals("UPDATE_SIGNATURE_BAD", code { ManifestVerifier(pub).verify(manifest, ByteArray(64)) })
        assertEquals("UPDATE_SIGNATURE_BAD", code { ManifestVerifier(pub).verify(manifest, ByteArray(0)) })
    }
    @Test fun withoutAPinnedKeyNothingIsTrusted() {
        assertFalse(ManifestVerifier(null).configured); assertFalse(ManifestVerifier(ByteArray(5)).configured); assertFalse(ManifestVerifier.fromBuildConfig("").configured)
        assertEquals("UPDATE_KEY_MISSING", code { ManifestVerifier(null).verify(manifest, sign(manifest)) })
    }
    @Test fun decodesKeysAndSignatureEncodings() {
        assertArrayEquals(pub, ManifestVerifier.decodeKey(Base64.getEncoder().encodeToString(pub)))
        assertNull(ManifestVerifier.decodeKey("not base64!")); assertNull(ManifestVerifier.decodeKey(Base64.getEncoder().encodeToString(ByteArray(31))))
        val sig = sign(manifest)
        assertArrayEquals(sig, ManifestVerifier.decodeSignature(Base64.getEncoder().encodeToString(sig)))
        assertArrayEquals(sig, ManifestVerifier.decodeSignature(Base64.getUrlEncoder().encodeToString(sig)))
        assertArrayEquals(sig, ManifestVerifier.decodeSignature(sig.joinToString("") { "%02x".format(it) }))
        assertEquals("UPDATE_SIGNATURE_BAD", code { ManifestVerifier.decodeSignature("***") })
    }
}
