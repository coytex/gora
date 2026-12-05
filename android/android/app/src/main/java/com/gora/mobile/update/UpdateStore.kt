package com.gora.mobile.update

import android.content.SharedPreferences
import java.io.File
import java.util.Base64

/** Tiny key-value seam so the updater's state logic runs on the JVM without Android. */
interface UpdateKv {
    fun get(key: String): String?
    fun put(key: String, value: String?)
}

class PrefsKv(private val prefs: SharedPreferences) : UpdateKv {
    override fun get(key: String): String? = prefs.getString(key, null)
    override fun put(key: String, value: String?) { prefs.edit().apply { if (value == null) remove(key) else putString(key, value) }.apply() }
}

/**
 * Updater state in no-backup app storage: the downloaded APK (`update.apk`, size+hash+signer verified before it is READY, verified again
 * right before install), the resumable `update.apk.part`, the last signed offer (so READY survives a restart) and the owner's settings.
 * Everything is deleted once the new version runs, and a part/APK that belongs to another build is deleted as soon as a newer one shows up.
 */
class UpdateStore(val dir: File, private val kv: UpdateKv) {
    init { dir.mkdirs() }
    val apk get() = File(dir, "update.apk")
    val part get() = File(dir, "update.apk.part")

    var auto: Boolean get() = kv.get("auto") != "0"; set(value) = kv.put("auto", if (value) "1" else "0")
    var wifiOnly: Boolean get() = kv.get("wifiOnly") != "0"; set(value) = kv.put("wifiOnly", if (value) "1" else "0")
    var channel: String? get() = kv.get("channel"); set(value) = kv.put("channel", value)
    var skippedBuild: Long get() = kv.get("skipped")?.toLongOrNull() ?: 0L; set(value) = kv.put("skipped", value.toString())
    var lastCheckMs: Long get() = kv.get("lastCheck")?.toLongOrNull() ?: 0L; set(value) = kv.put("lastCheck", value.toString())
    /** Build the `.part` / `update.apk` files belong to (0 = none). */
    var fileBuild: Long get() = kv.get("fileBuild")?.toLongOrNull() ?: 0L; set(value) = kv.put("fileBuild", value.toString())
    /** Set when the installer was started: the next start compares it with the running build. */
    var installingBuild: Long get() = kv.get("installingBuild")?.toLongOrNull() ?: 0L; set(value) = kv.put("installingBuild", value.toString())
    var installingVersion: String? get() = kv.get("installingVersion"); set(value) = kv.put("installingVersion", value)
    /** Version name to show «Обновлено до …» for, once. */
    var justUpdated: String? get() = kv.get("justUpdated"); set(value) = kv.put("justUpdated", value)

    class Pending(val manifest: ByteArray, val signature: ByteArray, val downloadPath: String)
    fun pending(): Pending? {
        val m = kv.get("pendingManifest") ?: return null; val s = kv.get("pendingSig") ?: return null; val p = kv.get("pendingPath") ?: return null
        return try { Pending(Base64.getDecoder().decode(m), Base64.getDecoder().decode(s), p) } catch (_: Exception) { null }
    }
    fun savePending(offer: UpdateOffer) {
        kv.put("pendingManifest", Base64.getEncoder().encodeToString(offer.manifestBytes))
        kv.put("pendingSig", Base64.getEncoder().encodeToString(offer.signature))
        kv.put("pendingPath", offer.downloadPath)
    }
    fun clearPending() { kv.put("pendingManifest", null); kv.put("pendingSig", null); kv.put("pendingPath", null) }

    /** Deletes the part and the APK when they belong to a build other than [build]. */
    fun dropFilesNotFor(build: Long) { if (fileBuild != build) wipeFiles() }
    fun wipeFiles() { apk.delete(); part.delete(); fileBuild = 0L }
    /** After the new version runs: nothing of the update stays on the phone. */
    fun wipeAll() { wipeFiles(); clearPending(); installingBuild = 0L; installingVersion = null }
    fun hasApk(size: Long) = apk.isFile && apk.length() == size
}
