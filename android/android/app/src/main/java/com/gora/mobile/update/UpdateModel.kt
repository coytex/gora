package com.gora.mobile.update

import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*

/**
 * 2.0.0-beta.39 auto-update, the part of the contract the phone reads (docs/auto-update.md).
 * The server keeps `manifest.json` + `manifest.sig` per release; `updates.latest` hands them over as the exact manifest text and a
 * detached Ed25519 signature, plus the path of the APK on the authenticated download route.
 */
data class UpdateManifest(
    val product: String,
    val channel: String,
    val version: String,
    /** Monotonic build number = Android versionCode. */
    val build: Long,
    val sha256: String,
    val size: Long,
    val minServerVersion: String?,
    val maxServerVersion: String?,
    val publishedAt: String?,
    val notesRu: List<String>,
    val notesEn: List<String>,
    /** File name of the APK inside the release directory (server manifest field `artifact`); the download path must end with it. */
    val artifact: String? = null,
)

/** What `updates.latest` returned for a newer release: the signed bytes and where to download the artifact from. */
class UpdateOffer(val manifestBytes: ByteArray, val signature: ByteArray, val downloadPath: String, val serverVersion: String? = null)

object UpdateManifestParser {
    const val MAX_SIZE = 400L * 1024 * 1024
    private val PRODUCT = Regex("[a-z0-9][a-z0-9-]{0,39}")
    private val CHANNEL = Regex("[a-z0-9][a-z0-9-]{0,19}")
    private val VERSION = Regex("[0-9A-Za-z][0-9A-Za-z._+-]{0,39}")
    private val SHA = Regex("[0-9a-f]{64}")
    private fun bad(): Nothing = throw ProtocolFailure("UPDATE_MANIFEST_INVALID")

    fun parse(bytes: ByteArray): UpdateManifest {
        if (bytes.isEmpty() || bytes.size > 64 * 1024) bad()
        val root = try { Json.parseToJsonElement(String(bytes, Charsets.UTF_8)) as? JsonObject } catch (_: Exception) { null } ?: bad()
        fun str(name: String): String? = (root[name] as? JsonPrimitive)?.takeIf { it.isString }?.content
        fun long(name: String): Long? = (root[name] as? JsonPrimitive)?.let { if (it.isString) it.content.takeIf { s -> s.matches(Regex("[0-9]{1,15}")) }?.toLongOrNull() else it.longOrNull }
        val product = str("product")?.takeIf { it.matches(PRODUCT) } ?: bad()
        val channel = str("channel")?.takeIf { it.matches(CHANNEL) } ?: bad()
        val version = str("version")?.takeIf { it.matches(VERSION) } ?: bad()
        val build = long("build")?.takeIf { it in 1..Int.MAX_VALUE } ?: bad()
        val sha = str("sha256")?.lowercase()?.takeIf { it.matches(SHA) } ?: bad()
        val size = long("size")?.takeIf { it in 1..MAX_SIZE } ?: bad()
        val notes = root["notes"] as? JsonObject
        return UpdateManifest(
            product, channel, version, build, sha, size,
            str("minServerVersion")?.take(40), str("maxServerVersion")?.take(40), str("publishedAt")?.take(40),
            notesOf(notes?.get("ru")), notesOf(notes?.get("en")),
            str("artifact")?.takeIf { it.matches(Regex("[A-Za-z0-9][A-Za-z0-9._+-]{0,199}")) },
        )
    }

    /** Notes arrive as one string or a list of strings; at most 12 lines of 240 characters. */
    internal fun notesOf(value: JsonElement?): List<String> = when (value) {
        is JsonPrimitive -> if (value.isString) value.content.lines() else emptyList()
        is JsonArray -> value.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
        else -> emptyList()
    }.map { it.trim().take(240) }.filter { it.isNotEmpty() }.take(12)

    /** The route the offer's artifact is fetched from: only the server's authenticated release prefixes, plain segments, no traversal. */
    fun checkedDownloadPath(path: String): String {
        val clean = path.trimStart('/')
        val segments = clean.split('/')
        if (clean.length > 240 || segments.size !in 2..10 || segments.any { !it.matches(Regex("[A-Za-z0-9._+-]{1,120}")) || it == "." || it == ".." }) throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
        if (segments[0] != "updates") throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
        return clean
    }

    /** The signed manifest names its release (a release is the pair version + build, directory `<version>-<build>`); the unsigned download path must point into exactly that release directory and file. */
    fun pathMatchesManifest(path: String, m: UpdateManifest): Boolean {
        val seg = path.trimStart('/').split('/')
        return seg.size == 5 && seg[1] == m.product && seg[2] == m.channel && seg[3] == "${m.version}-${m.build}" && (m.artifact == null || seg[4] == m.artifact)
    }
}

/** The decisions of the updater that need no Android: which product this phone takes, newer or not, when to download. */
object UpdateRules {
    enum class Verdict { UP_TO_DATE, AVAILABLE }

    /** Only 64-bit ARM phones get a published APK; an emulator (x86_64) or an old 32-bit phone has nothing to update to. */
    fun productFor(abis: List<String>): String? = if (abis.firstOrNull() == "arm64-v8a") "android-arm64" else null

    fun defaultChannel(versionName: String): String = if (versionName.contains("beta", ignoreCase = true) || versionName.contains("alpha", ignoreCase = true)) "beta" else "stable"

    fun validChannel(channel: String?): String? = channel?.takeIf { it == "stable" || it == "beta" }

    /**
     * Signed manifest versus this phone. A manifest for another product or channel than the one asked is refused (a valid signature on
     * the wrong release must not install); a build that is not strictly newer is never offered (no downgrade, no reinstall).
     */
    fun judge(manifest: UpdateManifest, installedVersion: String, installedBuild: Long, product: String, channel: String): Verdict {
        if (manifest.product != product || manifest.channel != channel) throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
        // The server's order (compareReleases): version first, then build. Android adds its own rule: the versionCode must rise.
        val byVersion = compareVersions(manifest.version, installedVersion)
        if (byVersion != null && byVersion < 0) return Verdict.UP_TO_DATE
        return if (manifest.build > installedBuild) Verdict.AVAILABLE else Verdict.UP_TO_DATE
    }

    /** Semver precedence (prerelease aware: beta.9 < beta.10 < release); null when either side is not semver. */
    fun compareVersions(a: String, b: String): Int? {
        val re = Regex("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$")
        val x = re.find(a) ?: return null
        val y = re.find(b) ?: return null
        for (i in 1..3) { val c = (x.groupValues[i].toLongOrNull() ?: return null).compareTo(y.groupValues[i].toLongOrNull() ?: return null); if (c != 0) return c }
        val p = x.groupValues[4]; val q = y.groupValues[4]
        if (p.isEmpty() || q.isEmpty()) return if (p.isEmpty() && q.isEmpty()) 0 else if (p.isEmpty()) 1 else -1
        val pp = p.split('.'); val qq = q.split('.')
        for (i in 0 until maxOf(pp.size, qq.size)) {
            val l = pp.getOrNull(i) ?: return -1; val r = qq.getOrNull(i) ?: return 1
            val ln = l.toLongOrNull(); val rn = r.toLongOrNull()
            val c = when { ln != null && rn != null -> ln.compareTo(rn); ln != null -> -1; rn != null -> 1; else -> l.compareTo(r) }
            if (c != 0) return if (c < 0) -1 else 1
        }
        return 0
    }

    /**
     * The signed server range against the server that answered (`serverVersion` in the reply). Unknown server version (an older reply) = not checked;
     * a manifest whose range excludes this server is refused even though its signature is valid.
     */
    fun serverCompatible(m: UpdateManifest, serverVersion: String?): Boolean {
        if (serverVersion == null) return true
        m.minServerVersion?.let { min -> val c = compareVersions(serverVersion, min) ?: return false; if (c < 0) return false }
        m.maxServerVersion?.let { max -> val c = compareVersions(serverVersion, max) ?: return false; if (c > 0) return false }
        return true
    }

    /** A version the owner skipped is not announced again (banner), but a manual check still shows it. */
    fun announce(build: Long, skippedBuild: Long, manual: Boolean): Boolean = manual || build != skippedBuild

    fun autoDownload(auto: Boolean, wifiOnly: Boolean, metered: Boolean): Boolean = auto && !(wifiOnly && metered)

    /** Minimum interval between checks per trigger (ms). Manual is never throttled. */
    fun minInterval(reason: String): Long = when (reason) {
        "manual" -> 0L
        "timer" -> 5 * 3_600_000L + 50 * 60_000L
        "resume" -> 3_600_000L
        else -> 30 * 60_000L    // connect
    }

    fun due(reason: String, lastCheckMs: Long, now: Long): Boolean = lastCheckMs <= 0L || now < lastCheckMs || now - lastCheckMs >= minInterval(reason)

    /** PackageInstaller status codes → the updater's error code (null = nothing to report). */
    fun installError(status: Int): String? = when (status) {
        0, -1, 3 -> null            // success, pending user action, user aborted
        2 -> "UPDATE_INSTALL_BLOCKED"
        6 -> "UPDATE_NO_SPACE"
        7 -> "UPDATE_DOWNGRADE"     // INSTALL_FAILED_INCOMPATIBLE: older version or other signer; the pre-checks make older the likely cause
        else -> "UPDATE_INSTALL_FAILED"
    }
}
