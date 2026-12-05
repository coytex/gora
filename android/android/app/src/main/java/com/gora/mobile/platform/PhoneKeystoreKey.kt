package com.gora.mobile.platform

import android.app.KeyguardManager
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.gora.mobile.transport.ExternalRsaSigner
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.RSAPublicKey

/** Private handle never serialized/exported. Device tests must prove SHA2 signing on each API/OEM. */
class PhoneKeystoreKey private constructor(private val alias:String):ExternalRsaSigner {
    private val store=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override val publicKey get()=store.getCertificate(alias)?.publicKey as? RSAPublicKey ?: error("Phone key is unavailable")
    override fun sign(algorithm:String,data:ByteArray):ByteArray {
        require(algorithm=="SHA256withRSA" || algorithm=="SHA512withRSA")
        val handle=store.getKey(alias,null) as? PrivateKey ?: error("Phone key is unavailable")
        return Signature.getInstance(algorithm).run { initSign(handle);update(data);sign() }
    }
    companion object {
        const val LEGACY_ALIAS="gora.phone.ssh.rsa.v1"
        fun existing(alias:String=LEGACY_ALIAS):PhoneKeystoreKey=PhoneKeystoreKey(alias).also { it.publicKey }
        /** Alias prefix of tunnel keys that need no user authentication (v2); older aliases are auth-bound and get upgraded. */
        const val UNLOCKED_PREFIX="gora.phone.ssh.v2."
        fun isUserAuthBound(alias:String)=!alias.startsWith(UNLOCKED_PREFIX)
        /**
         * Creates a NEW key (existing keys are never altered; their public key is enrolled on servers). Up to beta.59 the key was
         * `setUserAuthenticationRequired(true)` with a 30-minute window, and Android counts only a STRONG unlock (PIN/password/class-3
         * biometric) toward it: with face unlock or Smart Lock the owner was asked for the PIN again and again to reconnect. The v2 key
         * has no user-auth requirement; [setUnlockedDeviceRequired] makes it unusable while the device is locked (a stolen locked phone
         * cannot sign, and [OwnerRuntime] locks the session as soon as the keyguard engages). While the phone is unlocked, code running as
         * this app can sign: the same exposure as the open tunnel itself. The key is still non-exportable (never leaves the Keystore).
         */
        fun create(context:Context,alias:String=LEGACY_ALIAS):PhoneKeystoreKey {
            val store=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if(store.containsAlias(alias)) return existing(alias)
            check(context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure==true) { "Device screen lock required" }
            val spec=KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                .setKeySize(3072).setDigests(KeyProperties.DIGEST_SHA256,KeyProperties.DIGEST_SHA512)
                .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1).setUserAuthenticationRequired(false)
            spec.setUnlockedDeviceRequired(true) // API 28+; minSdk is 29
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA,"AndroidKeyStore").run { initialize(spec.build());generateKeyPair() }
            return existing(alias)
        }
        /**
         * The lock-screen tunnel key (native/locked/LockedRunner.kt): same algorithm/size/digests/padding as [create] so the host
         * helper and [com.gora.mobile.transport.PhoneSshIdentity] accept it, but deliberately NOT user-auth bound and WITHOUT
         * [KeyGenParameterSpec.Builder.setUnlockedDeviceRequired], so it signs while the keyguard is up. Still a non-exportable Keystore
         * key; on the host it only reaches 127.0.0.1:4820, where the only credential the phone can present while locked is the
         * sub-chat-bound `gla_` token.
         */
        fun createLockScreen(alias:String):PhoneKeystoreKey {
            val store=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if(store.containsAlias(alias)) return existing(alias)
            val spec=KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                .setKeySize(3072).setDigests(KeyProperties.DIGEST_SHA256,KeyProperties.DIGEST_SHA512)
                .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1).setUserAuthenticationRequired(false)
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA,"AndroidKeyStore").run { initialize(spec.build());generateKeyPair() }
            return existing(alias)
        }
        fun eraseLocally(alias:String=LEGACY_ALIAS) { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias) }
    }
}
