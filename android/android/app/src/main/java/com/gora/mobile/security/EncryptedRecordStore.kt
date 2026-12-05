package com.gora.mobile.security

import android.app.Application
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** Storage primitive only. Caller enforces app lock and explicit credential unlock.
 * Use off main thread, in the main app process only. No plaintext/re-key fallback.
 * Binding includes unambiguously encoded server/profile/device/kind/record identity.
 */
class EncryptedRecordStore(context: Context) {
    init {
        check(Application.getProcessName() == context.applicationContext.packageName) {
            "Vault must be owned by the main app process"
        }
    }
    private val legacyKeys = AndroidRecordKeys(context.applicationContext, AndroidRecordKeys.LEGACY_ALIAS, userAuthRequired = true)
    private val currentKeys = AndroidRecordKeys(context.applicationContext, AndroidRecordKeys.ALIAS, userAuthRequired = false)
    private val files = AndroidRecordFiles(File(context.applicationContext.noBackupFilesDir, "vault-v1"))
    private val records = ProtectedRecords(currentKeys, files)
    init {
        // A pre-beta.60 install still has the auth-bound key: re-encrypt once. If its 30-minute window lapsed this throws
        // UserNotAuthenticatedException (-> LOCKED -> one device-credential prompt, then the retry migrates). Afterwards no prompt.
        RecordKeyMigration(legacyKeys, currentKeys, files, listOf(WRAPPED_DATA_KEY)).ensure()
    }
    fun write(recordBinding: String, plaintext: ByteArray) = records.write(recordBinding, plaintext)
    fun read(recordBinding: String): ByteArray? = records.read(recordBinding)
    fun erase(recordBinding: String) = records.erase(recordBinding)
    /** Local cryptographic erase; never reports remote revoke. */
    fun eraseAllLocally() { records.eraseAllLocally(); legacyKeys.delete() }
    companion object {
        /** The only record this store holds: the random data key of [com.gora.mobile.platform.ForegroundVault]. */
        const val WRAPPED_DATA_KEY = "gora-foreground-data-key-v1"
    }
}

internal class AndroidRecordFiles(private val directory: File) : RecordFiles {
    init { check(directory.mkdirs() || directory.isDirectory) }
    private fun entries(): Array<File> = directory.listFiles() ?: throw IOException("Vault directory unavailable")
    override fun hasRecords(): Boolean = entries().isNotEmpty()
    override fun open(name: String): InputStream? = try { AtomicFile(File(directory, name)).openRead() }
        catch (failure: FileNotFoundException) {
            // An existing unreadable record is a failure, never an absent draft.
            if (listOf(name, "$name.bak", "$name.new").any { File(directory, it).exists() }) throw failure
            null
        }
    override fun replace(name: String, bytes: ByteArray) {
        val file = AtomicFile(File(directory, name))
        val stream = file.startWrite()
        try { stream.write(bytes); file.finishWrite(stream) }
        catch (failure: Exception) { file.failWrite(stream); throw failure }
    }
    override fun delete(name: String) {
        AtomicFile(File(directory, name)).delete()
        check(listOf(name, "$name.bak", "$name.new").none { File(directory, it).exists() }) { "Record erase failed" }
    }
    override fun deleteAll() { entries().forEach { check(it.delete()) } }
}

/**
 * Keystore keys of the record store. Two generations, because Android counts only a STRONG unlock (PIN, password, class-3 biometric)
 * toward a user-authentication validity window; face unlock, Smart Lock and a long-lived unlocked session never refresh it:
 *  - [LEGACY_ALIAS] (<= 2.0.0-beta.59): `setUserAuthenticationRequired(true)` + 30 min window -> the owner was asked for the screen lock
 *    again and again (every app start / device lock once the last PIN entry was older than 30 min). Kept only to migrate off it.
 *  - [ALIAS] (v2): NO user-auth requirement, but `setUnlockedDeviceRequired(true)` (API 28+, minSdk is 29): the key can be used only
 *    while the device is unlocked, so the records stay undecryptable on a locked phone (and the app locks its session on every device
 *    lock anyway). Trade-off: while the phone is unlocked (by any method, including face/Smart Lock) any code running as this app
 *    uid can use the key, which is the same exposure the RAM data key of a connected session already has; what is given up is a fresh
 *    PIN confirmation per 30 min on an already unlocked phone. Explicit confirmations remain where they matter: pairing a phone
 *    (PairingScreen) and revealing/removing connections (UnlockBridge via JS `requestUnlock`).
 */
internal class AndroidRecordKeys(private val app: Context, private val alias: String, private val userAuthRequired: Boolean) : RecordKeys {
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override fun find(): SecretKey? = store.getKey(alias, null) as? SecretKey
    override fun delete() = store.deleteEntry(alias)
    override fun create(): SecretKey {
        check(!userAuthRequired) { "Legacy records key is never created again" }
        check(app.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true) { "Device lock required" }
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(false)
            .setUnlockedDeviceRequired(true)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec.build()); generateKey()
        }
    }
    companion object {
        const val LEGACY_ALIAS = "gora.records.v1"
        const val ALIAS = "gora.records.v2"
    }
}
