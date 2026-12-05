package com.gora.mobile.update

import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.OutputStream
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit

private class InlineExecutor : AbstractExecutorService() {
    override fun execute(command: Runnable) { command.run() }
    override fun shutdown() {}
    override fun shutdownNow(): MutableList<Runnable> = mutableListOf()
    override fun isShutdown() = false
    override fun isTerminated() = false
    override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
}

private class MemoryKv : UpdateKv {
    val map = HashMap<String, String>()
    override fun get(key: String) = map[key]
    override fun put(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
}

class UpdateCoordinatorTest {
    @get:Rule val tmp = TemporaryFolder()
    private val priv = Ed25519PrivateKeyParameters(SecureRandom())
    private val verifier = ManifestVerifier(priv.generatePublicKey().encoded)
    private val cert = "ab".repeat(32)
    private val own = ApkFacts("com.gora.mobile", 2000039, listOf(cert), false)
    private val payload = ByteArray(300_000) { (it * 31).toByte() }
    private val payloadSha = MessageDigest.getInstance("SHA-256").digest(payload).joinToString("") { "%02x".format(it) }

    private lateinit var kv: MemoryKv
    private lateinit var store: UpdateStore
    private lateinit var inspector: FakeInspector
    private val events = ArrayList<JsonObject>()
    private var now = 1_000_000_000L
    private var metered = false
    private var connected = true

    private inner class Source : UpdateSource {
        var offer: UpdateOffer? = null
        var latestCalls = 0
        var fetchOffsets = ArrayList<Long>()
        var body: ByteArray = payload
        var cancelAfter = -1
        var failWith: String? = null
        override fun latest(product: String, channel: String, currentVersion: String, currentBuild: Long): UpdateOffer? { latestCalls++; failWith?.let { throw ProtocolFailure(it) }; return offer }
        override fun fetch(path: String, offset: Long, sink: (Boolean) -> OutputStream, cancelled: () -> Boolean, progress: (Long, Long) -> Unit): Long {
            fetchOffsets.add(offset)
            val resumed = offset > 0
            sink(resumed).use { out ->
                var done = offset
                while (done < body.size) {
                    if (cancelAfter >= 0 && done >= cancelAfter) { while (!cancelled()) Thread.sleep(1); throw ProtocolFailure("DOWNLOAD_CANCELLED") }
                    val n = minOf(10_000L, body.size - done).toInt(); out.write(body, done.toInt(), n); done += n; progress(done, body.size.toLong())
                }
            }
            return body.size.toLong()
        }
    }
    private class Installer(var allowed: Boolean = true) : UpdateInstaller {
        var installed = ArrayList<File>(); var failWith: Exception? = null
        override fun canInstall() = allowed
        override fun install(file: File) { failWith?.let { throw it }; installed.add(file) }
    }
    private lateinit var source: Source
    private lateinit var installer: Installer

    @Before fun setUp() {
        kv = MemoryKv(); store = UpdateStore(File(tmp.root, "updates"), kv)
        inspector = FakeInspector(ApkFacts("com.gora.mobile", 2000040, listOf(cert), false), own)
        source = Source(); installer = Installer()
        source.offer = signed()
    }

    private fun manifestText(build: Long = 2000040, channel: String = "beta", product: String = "android-arm64", sha: String = payloadSha, size: Int = payload.size, range: String = "") =
        """{"product":"$product","channel":"$channel","version":"2.0.0-beta.${build - 2000000 - 1}","build":$build,$range"artifact":"gora.apk","sha256":"$sha","size":$size,"notes":{"ru":["Автообновление"],"en":["Auto-update"]}}"""
    private fun signed(text: String = manifestText(), key: Ed25519PrivateKeyParameters = priv, path: String? = null, serverVersion: String? = null): UpdateOffer {
        val bytes = text.toByteArray()
        fun field(n: String) = Regex("\"$n\":\"([^\"]+)\"").find(text)!!.groupValues[1]
        val route = path ?: "updates/${field("product")}/${field("channel")}/${field("version")}-${Regex("\"build\":(\\d+)").find(text)!!.groupValues[1]}/gora.apk"
        val sig = Ed25519Signer().run { init(true, key); update(bytes, 0, bytes.size); generateSignature() }
        return UpdateOffer(bytes, sig, route, serverVersion)
    }
    private fun coordinator(abis: List<String> = listOf("arm64-v8a"), src: UpdateSource? = null, version: String = "2.0.0-beta.38", installedBuild: Long = 2000039) =
        UpdateCoordinator(store, verifier, inspector, installer, UpdateEnv(version, installedBuild, abis, { metered }, { now }, { 10L * 1024 * 1024 * 1024 }),
            { if (connected) (src ?: source) else null }, { events.add(Json.parseToJsonElement(it).jsonObject) }, InlineExecutor())
    private fun JsonObject.s(name: String) = (this[name] as? JsonPrimitive)?.contentOrNull
    private fun state(c: UpdateCoordinator) = Json.parseToJsonElement(c.statusJson()).jsonObject
    private fun check(c: UpdateCoordinator, reason: String = "manual"): String? { var result: String? = "pending"; c.check(reason) { result = it }; return result }
    private fun download(c: UpdateCoordinator): String? { var result: String? = "pending"; c.download { result = it }; return result }

    @Test fun nothingNewMeansUpToDate() {
        source.offer = null; val c = coordinator()
        assertNull(check(c)); assertEquals("upToDate", state(c).s("state")); assertEquals(1, source.latestCalls)
    }
    @Test fun anOfferIsSignatureCheckedThenAvailableWithNotes() {
        store.auto = false; val c = coordinator()
        assertNull(check(c))
        val st = state(c); assertEquals("available", st.s("state"))
        val a = st["available"]!!.jsonObject; assertEquals("2.0.0-beta.39", a.s("version"))
        assertEquals(2000040L, (a["build"] as JsonPrimitive).long); assertEquals("Автообновление", a["notesRu"]!!.jsonArray[0].jsonPrimitive.content)
        assertTrue(source.fetchOffsets.isEmpty())
    }
    @Test fun manualDownloadVerifiesAndBecomesReady() {
        store.auto = false; val c = coordinator(); check(c)
        assertNull(download(c)); assertEquals("ready", state(c).s("state"))
        assertArrayEquals(payload, store.apk.readBytes()); assertFalse(store.part.exists())
    }
    @Test fun autoDownloadOnWifiGoesStraightToReady() { val c = coordinator(); check(c, "connect"); assertEquals("ready", state(c).s("state")) }
    @Test fun wifiOnlyKeepsAMeteredNetworkFromDownloading() {
        metered = true; val c = coordinator(); check(c); assertEquals("available", state(c).s("state")); assertTrue(source.fetchOffsets.isEmpty())
        store.wifiOnly = false; assertNull(download(c)); assertEquals("ready", state(c).s("state"))
    }
    @Test fun aBadSignatureIsRefusedAndReported() {
        source.offer = signed(key = Ed25519PrivateKeyParameters(SecureRandom())); val c = coordinator()
        assertEquals("UPDATE_SIGNATURE_BAD", check(c)); assertEquals("UPDATE_SIGNATURE_BAD", state(c).s("error")); assertNotEquals("available", state(c).s("state"))
        assertTrue(source.fetchOffsets.isEmpty())
    }
    @Test fun aSignedButNotNewerBuildIsNeverOffered() {
        source.offer = signed(manifestText(build = 2000039)); val c = coordinator(); assertNull(check(c)); assertEquals("upToDate", state(c).s("state"))
        source.offer = signed(manifestText(build = 1999000)); now += 3_600_000; assertNull(check(c)); assertEquals("upToDate", state(c).s("state")); assertTrue(source.fetchOffsets.isEmpty())
    }
    @Test fun aSignedManifestForAnotherChannelOrProductIsRefused() {
        source.offer = signed(manifestText(channel = "stable")); assertEquals("UPDATE_MANIFEST_INVALID", check(coordinator()))
        source.offer = signed(manifestText(product = "desktop-mac-arm64")); assertEquals("UPDATE_MANIFEST_INVALID", check(coordinator()))
    }
    @Test fun aValidSignatureWithADownloadPathOfAnotherReleaseIsRefused() {
        for (path in listOf("updates/android-arm64/beta/2.0.0-beta.38-2000039/gora.apk", "updates/android-arm64/beta/2.0.0-beta.39-2000039/gora.apk", "updates/android-arm64/beta/2.0.0-beta.39/gora.apk", "updates/android-arm64/stable/2.0.0-beta.39-2000040/gora.apk", "updates/android-arm64/beta/2.0.0-beta.39-2000040/other.apk", "updates/android-arm64/beta/gora.apk")) {
            source.offer = signed(path = path); now += 3_600_000
            assertEquals(path, "UPDATE_MANIFEST_INVALID", check(coordinator()))
        }
        assertTrue(source.fetchOffsets.isEmpty())
    }
    @Test fun aManifestSignedForAnotherServerRangeIsRefusedOnThePhone() {
        store.auto = false
        source.offer = signed(manifestText(range = """"minServerVersion":"1.0.0","""), serverVersion = "0.0.114"); assertEquals("UPDATE_SERVER_INCOMPATIBLE", check(coordinator()))
        source.offer = signed(manifestText(range = """"maxServerVersion":"0.0.100","""), serverVersion = "0.0.114"); now += 3_600_000; assertEquals("UPDATE_SERVER_INCOMPATIBLE", check(coordinator()))
        source.offer = signed(manifestText(range = """"minServerVersion":"0.0.114","maxServerVersion":"0.9.0","""), serverVersion = "0.0.114"); now += 3_600_000; assertNull(check(coordinator()))
        source.offer = signed(manifestText(range = """"minServerVersion":"1.0.0","""), serverVersion = null); now += 3_600_000; assertNull(check(coordinator()))   // an older reply without serverVersion: the server is the gate
        assertTrue(source.fetchOffsets.isEmpty())
    }
    @Test fun anEmulatorOrUnknownAbiNeverTouchesTheServer() {
        val c = coordinator(abis = listOf("x86_64")); check(c); assertEquals("unsupported", state(c).s("state")); assertEquals(0, source.latestCalls)
    }
    @Test fun withoutAPinnedKeyTheUpdaterStaysOff() {
        val c = UpdateCoordinator(store, ManifestVerifier(null), inspector, installer, UpdateEnv("2.0.0-beta.38", 2000039, listOf("arm64-v8a")), { source }, {}, InlineExecutor())
        check(c); assertEquals("unsupported", state(c).s("state")); assertEquals("UPDATE_KEY_MISSING", state(c).s("error")); assertEquals(0, source.latestCalls)
    }
    @Test fun aCorruptDownloadIsDeleted() {
        source.body = payload.copyOf().also { it[100] = 7 }; val c = coordinator()
        check(c); assertEquals("UPDATE_CORRUPT", state(c).s("error")); assertFalse(store.apk.exists()); assertFalse(store.part.exists()); assertEquals("available", state(c).s("state"))
    }
    @Test fun aTruncatedDownloadIsCorruptNotReady() {
        source.body = payload.copyOf(1000); val c = coordinator(); check(c)
        assertEquals("UPDATE_CORRUPT", state(c).s("error")); assertFalse(store.apk.exists())
    }
    @Test fun anApkSignedByAnotherKeyIsRefusedAndDeleted() {
        inspector.apk = ApkFacts("com.gora.mobile", 2000040, listOf("cd".repeat(32)), false); val c = coordinator(); check(c)
        assertEquals("UPDATE_CERT_MISMATCH", state(c).s("error")); assertFalse(store.apk.exists()); assertNotEquals("ready", state(c).s("state"))
    }
    @Test fun aPartialDownloadResumesFromItsLength() {
        store.auto = false; val c = coordinator(); check(c)
        store.fileBuild = 2000040; store.part.writeBytes(payload.copyOf(120_000))
        assertNull(download(c)); assertEquals(listOf(120_000L), source.fetchOffsets); assertEquals("ready", state(c).s("state")); assertArrayEquals(payload, store.apk.readBytes())
    }
    @Test fun aPartOfAnotherBuildIsDroppedNotResumed() {
        store.fileBuild = 2000035; store.part.writeBytes(ByteArray(5000)); val c = coordinator(); check(c)
        assertEquals(listOf(0L), source.fetchOffsets); assertEquals("ready", state(c).s("state"))
    }
    @Test fun anOversizedPartStartsOver() {
        store.auto = false; val c = coordinator(); check(c); store.fileBuild = 2000040; store.part.writeBytes(ByteArray(payload.size + 10))
        assertNull(download(c)); assertEquals(listOf(0L), source.fetchOffsets); assertEquals("ready", state(c).s("state"))
    }
    @Test fun cancelKeepsThePartForResume() {
        source.cancelAfter = 50_000; val c = coordinator()
        val worker = Thread { check(c, "connect") }
        // the flag is reset when a task starts, so cancel only after the download is under way
        worker.start(); Thread.sleep(150); c.cancel(); worker.join(3000)
        assertEquals("available", state(c).s("state")); assertTrue(store.part.length() in 1 until payload.size)
        assertNull(state(c).s("error"))
    }
    @Test fun noSpaceStopsBeforeDownloading() {
        val c = UpdateCoordinator(store, verifier, inspector, installer, UpdateEnv("2.0.0-beta.38", 2000039, listOf("arm64-v8a"), { false }, { now }, { 1_000L }), { source }, {}, InlineExecutor())
        check(c); assertEquals("UPDATE_NO_SPACE", state(c).s("error")); assertTrue(source.fetchOffsets.isEmpty())
    }
    @Test fun anAutomaticCheckWithoutAConnectionIsSilentButManualReports() {
        connected = false; val c = coordinator()
        assertEquals("NOT_CONNECTED", check(c, "connect")); assertNull(state(c).s("error")); assertEquals("idle", state(c).s("state"))
        assertEquals("NOT_CONNECTED", check(c)); assertEquals("NOT_CONNECTED", state(c).s("error"))
    }
    @Test fun anOldServerIsSilentOnAutoAndReportedOnManual() {
        source.failWith = "UPDATE_UNAVAILABLE"; val c = coordinator()
        check(c, "connect"); assertNull(state(c).s("error")); check(c); assertEquals("UPDATE_UNAVAILABLE", state(c).s("error"))
    }
    @Test fun checksAreThrottledButManualAlwaysRuns() {
        val c = coordinator(); check(c, "connect"); check(c, "connect"); check(c, "resume"); assertEquals(1, source.latestCalls)
        check(c); assertEquals(2, source.latestCalls); now += 31 * 60_000; check(c, "connect"); assertEquals(3, source.latestCalls)
    }

    @Test fun installNeedsThePermissionThenReverifiesTheFile() {
        val c = coordinator(); check(c)
        installer.allowed = false; assertEquals("UPDATE_NEEDS_PERMISSION", c.install()); assertTrue(installer.installed.isEmpty()); assertEquals("ready", state(c).s("state"))
        installer.allowed = true; assertNull(c.install()); assertEquals(1, installer.installed.size); assertEquals("installing", state(c).s("state"))
        assertEquals(2000040L, store.installingBuild)
    }
    @Test fun aFileChangedOnDiskIsCaughtRightBeforeInstall() {
        val c = coordinator(); check(c); store.apk.writeBytes(payload.copyOf().also { it[5] = 99 })
        assertEquals("UPDATE_CORRUPT", c.install()); assertTrue(installer.installed.isEmpty()); assertFalse(store.apk.exists()); assertEquals("available", state(c).s("state"))
    }
    @Test fun installOnlyWhenReady() { val c = coordinator(); source.offer = null; check(c); assertEquals("UPDATE_NOTHING_TO_INSTALL", c.install()) }
    @Test fun aCancelledInstallGoesBackToReadyWithoutAnError() {
        val c = coordinator(); check(c); c.install(); c.onInstallResult(3)
        assertEquals("ready", state(c).s("state")); assertNull(state(c).s("error")); assertEquals(0L, store.installingBuild)
    }
    @Test fun aBlockedInstallReportsTheReason() {
        val c = coordinator(); check(c); c.install(); c.onInstallResult(2)
        assertEquals("ready", state(c).s("state")); assertEquals("UPDATE_INSTALL_BLOCKED", state(c).s("error"))
    }
    @Test fun aThrowingInstallerIsReported() {
        val c = coordinator(); check(c); installer.failWith = java.io.IOException("x")
        assertEquals("UPDATE_INSTALL_FAILED", c.install()); assertEquals("ready", state(c).s("state"))
    }
    @Test fun readyAndOfferSurviveARestart() {
        val first = coordinator(); check(first)
        val second = coordinator(); assertEquals("ready", state(second).s("state")); assertEquals("2.0.0-beta.39", state(second)["available"]!!.jsonObject.s("version"))
    }
    @Test fun aStoredOfferThatIsNowInstalledIsDiscardedOnRestart() {
        val first = coordinator(); check(first)
        val second = coordinator(installedBuild = 2000040); assertEquals("idle", state(second).s("state")); assertFalse(store.apk.exists()); assertNull(store.pending())
    }
    @Test fun aTamperedStoredOfferIsDiscardedOnRestart() {
        val first = coordinator(); check(first); kv.map["pendingManifest"] = java.util.Base64.getEncoder().encodeToString(manifestText(build = 2000099).toByteArray())
        val second = coordinator(); assertEquals("idle", state(second).s("state")); assertNull(store.pending())
    }
    @Test fun afterTheUpdateRunsTheFilesAreGoneAndTheOwnerIsTold() {
        val c = coordinator(); check(c); c.install()
        val after = coordinator(version = "2.0.0-beta.39", installedBuild = 2000040); after.afterStart()
        assertEquals("2.0.0-beta.39", store.justUpdated); assertFalse(store.apk.exists()); assertNull(store.pending()); assertEquals(0L, store.installingBuild)
        after.ackUpdated(); assertNull(store.justUpdated)
    }
    @Test fun anInstallThatDidNotHappenKeepsNoStaleMarker() {
        val c = coordinator(); check(c); c.install(); val again = coordinator(); again.afterStart()
        assertNull(store.justUpdated); assertEquals(0L, store.installingBuild)
    }
    @Test fun skipRemembersTheBuildAndSwitchingChannelDropsTheOldOffer() {
        store.auto = false; val c = coordinator(); check(c)
        c.skip(2000040); assertEquals(true, (state(c)["skipped"] as JsonPrimitive).boolean)
        c.setPrefs(null, null, "stable"); assertEquals("stable", state(c).s("channel")); assertEquals("idle", state(c).s("state")); assertNull(store.pending())
        c.setPrefs(false, false, "nightly"); assertEquals("stable", state(c).s("channel")); assertFalse(store.auto); assertFalse(store.wifiOnly)
    }
    @Test fun channelDefaultsToTheInstalledVersionsStream() { assertEquals("beta", coordinator().channel); assertEquals("stable", coordinator(version = "2.0.0").channel) }
    @Test fun progressIsReportedThroughEvents() { val c = coordinator(); check(c); assertTrue(events.any { it.s("state") == "downloading" }); assertEquals("ready", events.last().s("state")) }
}
