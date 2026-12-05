package com.gora.mobile.security

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.AEADBadTagException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

class ProtectedRecordsTest {
    @get:Rule val temporary = TemporaryFolder()
    private class Keys : RecordKeys {
        @Volatile var key: SecretKey? = null
        val creates = AtomicInteger()
        var beforeFirstCreate: (() -> Unit)? = null
        override fun find() = key
        override fun create(): SecretKey {
            if (creates.incrementAndGet() == 1) beforeFirstCreate?.invoke()
            return KeyGenerator.getInstance("AES").run { init(256); generateKey() }.also { key = it }
        }
        override fun delete() { key = null }
    }
    // Real disk/JCE. Android AtomicFile and Keystore hardware/auth are not simulated as proven.
    private class Disk(private val folder: File) : RecordFiles {
        override fun hasRecords() = folder.listFiles()!!.isNotEmpty()
        override fun open(name: String) = File(folder, name).takeIf { it.exists() }?.inputStream()
        override fun replace(name: String, bytes: ByteArray) { File(folder, name).writeBytes(bytes) }
        override fun delete(name: String) { File(folder, name).delete() }
        override fun deleteAll() { folder.listFiles()!!.forEach { it.delete() } }
    }

    @Test fun roundTripSurvivesNewStoreInstanceAndDoesNotPersistPlaintext() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val keys = Keys()
        ProtectedRecords(keys, disk).write("owner/device/draft", "private draft".toByteArray())
        assertArrayEquals("private draft".toByteArray(), ProtectedRecords(keys, disk).read("owner/device/draft"))
        assertFalse(folder.listFiles()!!.single().readBytes().toString(Charsets.UTF_8).contains("private draft"))
    }

    @Test fun missingAliasBlocksWriteAndPreservesExistingCiphertext() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val keys = Keys()
        val records = ProtectedRecords(keys, disk)
        records.write("draft-a", "private a".toByteArray())
        val oldBytes = folder.listFiles()!!.single().readBytes()
        keys.delete()
        assertThrows(IllegalStateException::class.java) { records.write("draft-a", "replacement".toByteArray()) }
        assertArrayEquals(oldBytes, folder.listFiles()!!.single().readBytes())
    }

    @Test fun concurrentFirstWritesFromTwoInstancesRemainReadableAfterRestore() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val keys = Keys()
        val firstCreating = CountDownLatch(1); val releaseFirst = CountDownLatch(1); val secondStarted = CountDownLatch(1)
        keys.beforeFirstCreate = { firstCreating.countDown(); check(releaseFirst.await(5, TimeUnit.SECONDS)) }
        val threads = Executors.newFixedThreadPool(2)
        try {
            val a = threads.submit { ProtectedRecords(keys, disk).write("a", "one".toByteArray()) }
            check(firstCreating.await(5, TimeUnit.SECONDS))
            val b = threads.submit { secondStarted.countDown(); ProtectedRecords(keys, disk).write("b", "two".toByteArray()) }
            check(secondStarted.await(5, TimeUnit.SECONDS))
            // Allow old per-instance locking to replace the alias before releasing first creation.
            try { b.get(300, TimeUnit.MILLISECONDS) } catch (_: java.util.concurrent.TimeoutException) { }
            releaseFirst.countDown(); a.get(5, TimeUnit.SECONDS); b.get(5, TimeUnit.SECONDS)
            val restored = ProtectedRecords(keys, disk)
            assertArrayEquals("one".toByteArray(), restored.read("a"))
            assertArrayEquals("two".toByteArray(), restored.read("b"))
            assertEquals(1, keys.creates.get())
        } finally { releaseFirst.countDown(); threads.shutdownNow() }
    }

    @Test fun ciphertextCannotBeMovedToAnotherBinding() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val keys = Keys(); val records = ProtectedRecords(keys, disk)
        records.write("a", "private".toByteArray())
        val ciphertext = folder.listFiles()!!.single().readBytes()
        records.write("b", "other".toByteArray())
        val b = folder.listFiles()!!.first { !it.readBytes().contentEquals(ciphertext) }
        b.writeBytes(ciphertext)
        assertThrows(AEADBadTagException::class.java) { records.read("b") }
    }

    @Test fun corruptedCiphertextIsRejected() {
        val folder = temporary.newFolder(); val records = ProtectedRecords(Keys(), Disk(folder))
        records.write("a", "private".toByteArray())
        val file = folder.listFiles()!!.single(); val bytes = file.readBytes(); bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte(); file.writeBytes(bytes)
        assertThrows(AEADBadTagException::class.java) { records.read("a") }
    }

    @Test fun oversizeRecordIsRejectedBeforeEncryptionOrAllocation() {
        val folder = temporary.newFolder(); val records = ProtectedRecords(Keys(), Disk(folder))
        assertThrows(IllegalArgumentException::class.java) { records.write("a", ByteArray(1024 * 1024 + 1)) }
        assertTrue(folder.listFiles()!!.isEmpty())
    }

    @Test fun explicitLocalEraseAllowsFreshKeyAndCannotReadOldData() {
        val folder = temporary.newFolder(); val keys = Keys(); val records = ProtectedRecords(keys, Disk(folder))
        records.write("a", "old".toByteArray()); records.eraseAllLocally()
        assertNull(records.read("a")); records.write("b", "fresh".toByteArray())
        assertArrayEquals("fresh".toByteArray(), records.read("b"))
    }

    // ---- legacy (user-auth bound) key -> current key migration ----------------------------------------------------------
    /** [authLapsed] simulates Keystore's UserNotAuthenticatedException on every use of the legacy key. */
    private class LegacyKeys(var authLapsed: Boolean) : RecordKeys {
        var key: SecretKey? = KeyGenerator.getInstance("AES").run { init(256); generateKey() }
        override fun find(): SecretKey? = key?.let { if (authLapsed) throw IllegalStateException("UserNotAuthenticated") else it }
        override fun create(): SecretKey = error("legacy key is never created again")
        override fun delete() { key = null }
    }

    @Test fun migrationMovesRecordsToTheCurrentKeyDeletesTheLegacyKeyAndNeedsNoAuthAfterwards() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val legacy = LegacyKeys(false); val current = Keys()
        ProtectedRecords(legacy, disk).write("data-key", "32 secret bytes".toByteArray())
        RecordKeyMigration(legacy, current, disk, listOf("data-key")).ensure()
        assertNull(legacy.key); assertNotNull(current.key)
        assertArrayEquals("32 secret bytes".toByteArray(), ProtectedRecords(current, disk).read("data-key"))
        RecordKeyMigration(legacy, current, disk, listOf("data-key")).ensure() // later starts: nothing to do, no legacy key touched
    }

    @Test fun lapsedAuthLeavesEverythingUntouchedSoThePromptCanRetry() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val legacy = LegacyKeys(false); val current = Keys()
        ProtectedRecords(legacy, disk).write("data-key", "keep me".toByteArray())
        val before = folder.listFiles()!!.single().readBytes()
        legacy.authLapsed = true
        assertThrows(IllegalStateException::class.java) { RecordKeyMigration(legacy, current, disk, listOf("data-key")).ensure() }
        assertNull(current.key); assertArrayEquals(before, folder.listFiles()!!.single().readBytes())
        legacy.authLapsed = false // the owner confirmed the screen lock
        RecordKeyMigration(legacy, current, disk, listOf("data-key")).ensure()
        assertArrayEquals("keep me".toByteArray(), ProtectedRecords(current, disk).read("data-key"))
    }

    @Test fun halfDoneMigrationAfterACrashIsRepeatedFromTheLegacyKey() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val legacy = LegacyKeys(false); val current = Keys()
        ProtectedRecords(legacy, disk).write("data-key", "survive crash".toByteArray())
        current.create() // crash right after the current key was generated, record file still under the legacy key
        RecordKeyMigration(legacy, current, disk, listOf("data-key")).ensure()
        assertNull(legacy.key)
        assertArrayEquals("survive crash".toByteArray(), ProtectedRecords(current, disk).read("data-key"))
    }

    @Test fun freshInstallWithoutLegacyKeyIsNotTouched() {
        val folder = temporary.newFolder(); val disk = Disk(folder); val legacy = LegacyKeys(false).also { it.key = null }; val current = Keys()
        RecordKeyMigration(legacy, current, disk, listOf("data-key")).ensure()
        assertNull(current.key)
    }
}
