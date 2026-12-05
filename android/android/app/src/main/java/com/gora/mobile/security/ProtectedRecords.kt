package com.gora.mobile.security

import java.io.InputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal interface RecordKeys {
    fun find(): SecretKey?
    fun create(): SecretKey
    fun delete()
}
internal interface RecordFiles {
    fun hasRecords(): Boolean
    fun open(name: String): InputStream?
    fun replace(name: String, bytes: ByteArray)
    fun delete(name: String)
    fun deleteAll()
}

/** Cipher/restore policy shared by Android storage and JVM regression tests.
 * Android Keystore authentication and AtomicFile itself remain platform boundaries.
 */
internal class ProtectedRecords(private val keys: RecordKeys, private val files: RecordFiles) {

    fun write(binding: String, plaintext: ByteArray): Unit = synchronized(lock) {
        require(binding.isNotBlank() && plaintext.size <= MAX_BYTES)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(allowCreate = true))
        cipher.updateAAD(binding.toByteArray(Charsets.UTF_8))
        check(cipher.iv.size == 12) { "Unsupported GCM IV length" }
        val encrypted = cipher.doFinal(plaintext)
        val encoded = ByteBuffer.allocate(1 + cipher.iv.size + encrypted.size)
            .put(1.toByte()).put(cipher.iv).put(encrypted).array()
        try { files.replace(name(binding), encoded) } finally { encoded.fill(0) }
    }

    fun read(binding: String): ByteArray? = synchronized(lock) {
        require(binding.isNotBlank())
        val encoded = files.open(name(binding))?.use { input ->
            val output = java.io.ByteArrayOutputStream()
            val chunk = ByteArray(8192)
            try {
                while (output.size() <= MAX_BYTES + 29) {
                    val count = input.read(chunk, 0, minOf(chunk.size, MAX_BYTES + 30 - output.size()))
                    if (count < 0) break
                    output.write(chunk, 0, count)
                }
                output.toByteArray()
            } finally { chunk.fill(0) }
        } ?: return@synchronized null
        try {
            require(encoded.size in 29..(MAX_BYTES + 29) && encoded[0] == 1.toByte()) { "Invalid encrypted record" }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(allowCreate = false), GCMParameterSpec(128, encoded.copyOfRange(1, 13)))
            cipher.updateAAD(binding.toByteArray(Charsets.UTF_8))
            cipher.doFinal(encoded, 13, encoded.size - 13)
        } finally { encoded.fill(0) }
    }

    fun erase(binding: String): Unit = synchronized(lock) { require(binding.isNotBlank()); files.delete(name(binding)) }
    fun eraseAllLocally(): Unit = synchronized(lock) { keys.delete(); files.deleteAll() }

    private fun key(allowCreate: Boolean): SecretKey {
        keys.find()?.let { return it }
        check(allowCreate && !files.hasRecords()) { "Key unavailable; re-enrollment required" }
        return keys.create()
    }
    private fun name(binding: String): String = MessageDigest.getInstance("SHA-256")
        .digest(binding.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 0xff) }
    companion object {
        private const val MAX_BYTES = 1024 * 1024
        // One lock for the shared alias and all record files, across facade instances.
        // Android facade restricts use to the main app process.
        private val lock = Any()
    }
}

/**
 * One-time move of the wrapped records from the legacy (user-auth bound) key to the current key.
 * Idempotent and crash-safe: the legacy key is deleted only after every record decrypts under the current key, and a half-done run
 * (current key created, record file still under the legacy key) is detected by trying to read and simply repeated.
 * [ensure] throws what the legacy key throws (UserNotAuthenticatedException when its validity window lapsed) and then changes nothing.
 */
internal class RecordKeyMigration(
    private val legacy: RecordKeys, private val current: RecordKeys, private val files: RecordFiles, private val bindings: List<String>,
) {
    fun ensure() {
        if (legacy.find() == null) return
        val done = current.find()
        if (done != null && bindings.all { readable(it) }) { legacy.delete(); return }
        val plain = ArrayList<Pair<String, ByteArray>>()
        try {
            val old = ProtectedRecords(legacy, files)
            for (binding in bindings) old.read(binding)?.let { plain.add(binding to it) }
            if (current.find() == null) current.create()
            val fresh = ProtectedRecords(current, files)
            for ((binding, bytes) in plain) fresh.write(binding, bytes)
        } finally { plain.forEach { it.second.fill(0) } }
        legacy.delete()
    }
    private fun readable(binding: String): Boolean = try {
        ProtectedRecords(current, files).read(binding)?.also { it.fill(0) }; true
    } catch (_: java.security.GeneralSecurityException) { false }
}
