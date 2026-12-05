package com.gora.mobile.update

import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** The server side the updater needs; production is [com.gora.mobile.live.OwnerClient] (tRPC `updates.latest` + the Range download route). */
interface UpdateSource {
    /** Null when nothing newer than [currentBuild] exists on [channel] for [product]. */
    fun latest(product: String, channel: String, currentVersion: String, currentBuild: Long): UpdateOffer?
    fun fetch(path: String, offset: Long, sink: (resumed: Boolean) -> OutputStream, cancelled: () -> Boolean, progress: (Long, Long) -> Unit): Long
}

interface UpdateInstaller {
    fun canInstall(): Boolean
    /** Hands the verified APK to the system installer; the result arrives later through [UpdateCoordinator.onInstallResult]. */
    fun install(file: File)
}

class UpdateEnv(
    val installedVersion: String,
    val installedBuild: Long,
    val abis: List<String>,
    val metered: () -> Boolean = { false },
    val now: () -> Long = System::currentTimeMillis,
    val freeSpace: (File) -> Long = { it.usableSpace },
)

/**
 * The updater's state machine: idle → checking → available → downloading → ready → installing, with one serialised worker.
 * Checks run only while a source (a live owner session) exists; a check that fails by itself (no network, locked phone) stays silent,
 * a manual one reports. Nothing here trusts the server: the manifest signature, the APK hash, size, package and signer are all verified
 * on the phone, and a build that is not newer than the installed one is never offered.
 */
class UpdateCoordinator(
    private val store: UpdateStore,
    private val verifier: ManifestVerifier,
    private val inspector: ApkInspector,
    private val installer: UpdateInstaller,
    private val env: UpdateEnv,
    private val source: () -> UpdateSource?,
    private val emit: (String) -> Unit = {},
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r -> Thread(r, "gora-update").apply { isDaemon = true } },
    private val log: (String) -> Unit = {},
) {
    enum class Kind(val wire: String) { IDLE("idle"), CHECKING("checking"), UP_TO_DATE("upToDate"), AVAILABLE("available"), DOWNLOADING("downloading"), READY("ready"), INSTALLING("installing"), UNSUPPORTED("unsupported") }

    private val busy = AtomicBoolean(false)
    private val cancelFlag = AtomicBoolean(false)
    private val product: String? = UpdateRules.productFor(env.abis)
    @Volatile private var kind = Kind.IDLE
    @Volatile private var manifest: UpdateManifest? = null
    @Volatile private var progress = 0f
    @Volatile private var error: String? = null
    private var lastEmit = 0L

    init { restore() }

    val channel: String get() = UpdateRules.validChannel(store.channel) ?: UpdateRules.defaultChannel(env.installedVersion)

    // ---- state -----------------------------------------------------------------------------------------------------------------
    /** What is on disk after a restart: a still-valid signed offer and, if its APK is already complete, READY. */
    private fun restore() {
        if (product == null) { kind = Kind.UNSUPPORTED; return }
        if (!verifier.configured) { kind = Kind.UNSUPPORTED; error = "UPDATE_KEY_MISSING"; return }
        val pending = store.pending() ?: return
        try {
            verifier.verify(pending.manifest, pending.signature)
            val m = UpdateManifestParser.parse(pending.manifest)
            if (UpdateRules.judge(m, env.installedVersion, env.installedBuild, product, channel) == UpdateRules.Verdict.UP_TO_DATE) { store.wipeFiles(); store.clearPending(); return }
            manifest = m; store.dropFilesNotFor(m.build)
            kind = if (store.fileBuild == m.build && store.hasApk(m.size)) Kind.READY else Kind.AVAILABLE
        } catch (_: ProtocolFailure) { store.wipeFiles(); store.clearPending(); manifest = null }
    }

    fun statusJson(canInstall: Boolean = false): String {
        val m = manifest
        val available = if (m != null && kind in setOf(Kind.AVAILABLE, Kind.DOWNLOADING, Kind.READY, Kind.INSTALLING)) buildJsonObject {
            put("version", m.version); put("build", m.build); put("size", m.size); put("publishedAt", m.publishedAt?.let { JsonPrimitive(it) } ?: JsonNull)
            put("notesRu", JsonArray(m.notesRu.map { JsonPrimitive(it) })); put("notesEn", JsonArray(m.notesEn.map { JsonPrimitive(it) }))
        } else JsonNull
        return buildJsonObject {
            put("state", kind.wire); put("progress", progress.toDouble()); put("error", error?.let { JsonPrimitive(it) } ?: JsonNull)
            put("currentVersion", env.installedVersion); put("currentBuild", env.installedBuild); put("product", product?.let { JsonPrimitive(it) } ?: JsonNull)
            put("available", available); put("skipped", m != null && store.skippedBuild == m.build)
            put("lastCheck", store.lastCheckMs.let { if (it > 0) JsonPrimitive(it) else JsonNull })
            put("auto", store.auto); put("wifiOnly", store.wifiOnly); put("channel", channel)
            put("justUpdated", store.justUpdated?.let { JsonPrimitive(it) } ?: JsonNull)
            put("canInstall", canInstall)
        }.toString()
    }

    private fun set(next: Kind, err: String? = null, force: Boolean = true) {
        kind = next; error = err
        if (next != Kind.DOWNLOADING) progress = if (next == Kind.READY) 1f else 0f
        if (force) emit(statusJson())
    }

    // ---- settings -------------------------------------------------------------------------------------------------------------
    fun setPrefs(auto: Boolean?, wifiOnly: Boolean?, channel: String?) {
        auto?.let { store.auto = it }; wifiOnly?.let { store.wifiOnly = it }
        UpdateRules.validChannel(channel)?.takeIf { it != this.channel }?.let {
            store.channel = it
            // Another channel means another stream of builds: what was fetched for the old one is dropped.
            if (kind != Kind.DOWNLOADING && kind != Kind.INSTALLING) { store.wipeAll(); manifest = null; if (kind != Kind.UNSUPPORTED) kind = Kind.IDLE; error = null }
        }
        emit(statusJson())
    }
    fun skip(build: Long) { store.skippedBuild = build; emit(statusJson()) }
    fun ackUpdated() { if (store.justUpdated != null) { store.justUpdated = null; emit(statusJson()) } }

    /** First start of a new version: forget the update that brought it here, remember its name for the one-time «Обновлено до …». */
    fun afterStart() {
        val building = store.installingBuild
        if (building > 0L) {
            if (env.installedBuild >= building) {
                store.justUpdated = store.installingVersion
                store.wipeAll(); manifest = null; if (kind != Kind.UNSUPPORTED) kind = Kind.IDLE
            } else { store.installingBuild = 0L; store.installingVersion = null }      // the installer never ran (cancelled, killed): keep the download
        } else if (manifest == null && store.pending() == null && (store.apk.exists() || store.part.exists())) store.wipeFiles()
    }

    // ---- check / download -----------------------------------------------------------------------------------------------------
    /** Queues a check unless one is due-throttled or another operation runs. [reason]: connect | resume | timer | manual. */
    fun check(reason: String, done: (String?) -> Unit = {}) {
        val manual = reason == "manual"
        if (product == null || !verifier.configured) { done(error); return }
        if (!UpdateRules.due(reason, store.lastCheckMs, env.now())) { done(null); return }
        if (!busy.compareAndSet(false, true)) { done(if (manual) "BUSY" else null); return }
        cancelFlag.set(false)
        executor.execute {
            var code: String? = null
            try { doCheck(manual) } catch (failure: ProtocolFailure) { code = failure.code; onFailure(failure.code, manual) } catch (failure: Exception) { code = "UPDATE_FAILED"; onFailure(code, manual) } finally { busy.set(false) }
            done(code)
        }
    }

    /** Downloads the offered build now (the «Скачать» button, also for a metered network the owner chose to use). */
    fun download(done: (String?) -> Unit = {}) {
        val m = manifest
        if (m == null || (kind != Kind.AVAILABLE && kind != Kind.READY)) { done("UPDATE_NOTHING_TO_DOWNLOAD"); return }
        if (kind == Kind.READY) { done(null); return }
        if (!busy.compareAndSet(false, true)) { done("BUSY"); return }
        cancelFlag.set(false)
        executor.execute {
            var code: String? = null
            try { doDownload(m) } catch (failure: ProtocolFailure) { code = failure.code; onFailure(failure.code, true) } catch (failure: Exception) { code = "UPDATE_FAILED"; onFailure(code, true) } finally { busy.set(false) }
            done(code)
        }
    }

    fun cancel() { cancelFlag.set(true) }

    private fun onFailure(code: String, loud: Boolean) {
        log("update failure $code loud=$loud")
        if (code == "DOWNLOAD_CANCELLED") { set(if (manifest != null) Kind.AVAILABLE else Kind.IDLE); return }
        val silent = !loud && code in setOf("NETWORK_UNCERTAIN", "NOT_CONNECTED", "LOCKED", "TUNNEL_CLOSED", "CLIENT_CLOSED", "IDENTITY_UNVERIFIED", "UPDATE_UNAVAILABLE")
        val back = if (manifest != null) (if (store.fileBuild == manifest?.build && store.hasApk(manifest!!.size)) Kind.READY else Kind.AVAILABLE) else if (kind == Kind.CHECKING) Kind.IDLE else kind
        if (silent) set(back) else set(back, code)
    }

    private fun doCheck(manual: Boolean) {
        val product = product ?: return
        val src = source() ?: throw ProtocolFailure("NOT_CONNECTED")
        val keep = kind
        if (keep != Kind.AVAILABLE && keep != Kind.READY) set(Kind.CHECKING) else emit(statusJson())
        val offer = src.latest(product, channel, env.installedVersion, env.installedBuild)
        store.lastCheckMs = env.now()
        if (offer == null) { upToDate(); return }
        verifier.verify(offer.manifestBytes, offer.signature)
        val m = UpdateManifestParser.parse(offer.manifestBytes)
        if (!UpdateManifestParser.pathMatchesManifest(UpdateManifestParser.checkedDownloadPath(offer.downloadPath), m)) throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
        if (!UpdateRules.serverCompatible(m, offer.serverVersion)) throw ProtocolFailure("UPDATE_SERVER_INCOMPATIBLE")
        if (UpdateRules.judge(m, env.installedVersion, env.installedBuild, product, channel) == UpdateRules.Verdict.UP_TO_DATE) { upToDate(); return }
        store.dropFilesNotFor(m.build)
        store.savePending(UpdateOffer(offer.manifestBytes, offer.signature, UpdateManifestParser.checkedDownloadPath(offer.downloadPath)))
        manifest = m
        if (store.fileBuild == m.build && store.hasApk(m.size)) { set(Kind.READY); return }
        set(Kind.AVAILABLE)
        if (UpdateRules.autoDownload(store.auto, store.wifiOnly, env.metered())) doDownload(m)
    }

    private fun upToDate() { store.wipeFiles(); store.clearPending(); manifest = null; set(Kind.UP_TO_DATE) }

    private fun doDownload(m: UpdateManifest) {
        val pending = store.pending() ?: throw ProtocolFailure("UPDATE_NOTHING_TO_DOWNLOAD")
        val src = source() ?: throw ProtocolFailure("NOT_CONNECTED")
        val path = UpdateManifestParser.checkedDownloadPath(pending.downloadPath)
        store.dropFilesNotFor(m.build)
        store.fileBuild = m.build
        var have = if (store.part.exists()) store.part.length() else 0L
        if (have > m.size) { store.part.delete(); have = 0L }
        if (env.freeSpace(store.dir) < m.size - have + 64L * 1024 * 1024) throw ProtocolFailure("UPDATE_NO_SPACE")
        progress = if (m.size > 0) have.toFloat() / m.size else 0f
        set(Kind.DOWNLOADING)
        if (have < m.size) {
            try {
                src.fetch(path, have, { resumed -> FileOutputStream(store.part, resumed).buffered() }, { cancelFlag.get() }) { done, total ->
                    val size = if (total > 0) total else m.size
                    progress = (done.toFloat() / size).coerceIn(0f, 1f)
                    val t = env.now()
                    if (t - lastEmit >= 400L) { lastEmit = t; emit(statusJson()) }
                }
            } catch (failure: ProtocolFailure) {
                if (failure.code == "UPDATE_RANGE") store.part.delete()      // stale partial: the next attempt starts over
                throw failure
            }
        }
        if (store.part.length() != m.size) { store.part.delete(); throw ProtocolFailure("UPDATE_CORRUPT") }
        if (!store.part.renameTo(store.apk)) { store.part.delete(); throw ProtocolFailure("UPDATE_CORRUPT") }
        try { ApkChecks.verify(store.apk, m, inspector) } catch (failure: ProtocolFailure) { store.wipeFiles(); throw failure }
        set(Kind.READY)
    }

    // ---- install --------------------------------------------------------------------------------------------------------------
    /** Verifies the APK once more (it sat on disk) and starts the system installer. Returns an error code or null. */
    fun install(): String? {
        val m = manifest
        if (m == null || kind != Kind.READY) return "UPDATE_NOTHING_TO_INSTALL"
        if (!busy.compareAndSet(false, true)) return "BUSY"
        try {
            if (!installer.canInstall()) return "UPDATE_NEEDS_PERMISSION"
            try { ApkChecks.verify(store.apk, m, inspector) } catch (failure: ProtocolFailure) { store.wipeFiles(); set(Kind.AVAILABLE, failure.code); return failure.code }
            store.installingBuild = m.build; store.installingVersion = m.version
            set(Kind.INSTALLING)
            try { installer.install(store.apk) } catch (failure: Exception) {
                store.installingBuild = 0L; store.installingVersion = null
                val code = (failure as? ProtocolFailure)?.code ?: "UPDATE_INSTALL_FAILED"
                set(Kind.READY, code); return code
            }
            return null
        } finally { busy.set(false) }
    }

    /** From the package installer's callback (any process state): back to READY on a cancel or failure, the rest is the restart. */
    fun onInstallResult(status: Int) {
        val code = UpdateRules.installError(status)
        if (status == 0) return          // the new version replaces this process; afterStart() cleans up
        store.installingBuild = 0L; store.installingVersion = null
        if (manifest != null && store.hasApk(manifest!!.size)) set(Kind.READY, code) else set(Kind.AVAILABLE, code)
    }

    fun shutdown() { executor.shutdownNow() }
}
