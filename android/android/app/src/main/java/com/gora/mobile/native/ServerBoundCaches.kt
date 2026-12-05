package com.gora.mobile.native

import android.app.Application
import android.content.Context
import com.gora.mobile.live.BoundIdentity
import com.gora.mobile.native.media.GoraMedia
import java.io.File

/**
 * A-10/A-11: the plaintext media cache (+ offline pins and resume positions) and the files cache belong to the server identity that filled
 * them. A connect as another identity (switched server/account, re-pair) or an unknown owner empties them, and forget/revoke empties
 * them for good, so cached bytes of server A are never served for the same path on B and nothing outlives a revoked device.
 */
object ServerBoundCaches {
    private fun prefs(context: Context) = context.getSharedPreferences("gora_cache_owner", Context.MODE_PRIVATE)
    private fun owned(app: Application) = IdentityOwned(
        read = { prefs(app).getString("owner", null) },
        write = { value -> prefs(app).edit().apply { if (value == null) remove("owner") else putString("owner", value) }.commit() },
        wipe = { wipe(app) },
    )
    fun bind(app: Application, identity: BoundIdentity) { owned(app).bind(identity) }
    fun forget(app: Application) { owned(app).clear() }

    /** Media cache + pins/positions + the files viewer cache + reminders. Each part is attempted even if another fails. */
    fun wipe(app: Application) {
        try { GoraMedia.wipe(app) } catch (_: Exception) {}
        try { File(app.cacheDir, "files-cache").deleteRecursively() } catch (_: Exception) {}
        // A-11: reminder alarms, notifications and the queued Готово/Отложить of the previous identity.
        try { ReminderNotifications.forgetAll(app) } catch (_: Exception) {}
    }
}
