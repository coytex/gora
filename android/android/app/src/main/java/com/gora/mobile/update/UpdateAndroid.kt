package com.gora.mobile.update

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.gora.mobile.BuildConfig
import com.gora.mobile.NativeEvents
import com.gora.mobile.native.OwnerRuntime
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** PackageInstaller session in MODE_FULL_INSTALL for this package; the system confirmation arrives at [UpdateInstallReceiver]. */
class PackageUpdateInstaller(private val context: Context) : UpdateInstaller {
    override fun canInstall(): Boolean = context.packageManager.canRequestPackageInstalls()
    override fun install(file: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName); setSize(file.length())
            // Best effort: from Android 12 an update by the installer of record may skip the confirmation when the app is idle; OEMs differ.
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                file.inputStream().use { input -> session.openWrite("gora-update.apk", 0, file.length()).use { out -> input.copyTo(out, 64 * 1024); session.fsync(out) } }
                val intent = Intent(context, UpdateInstallReceiver::class.java).setAction(UpdateInstallReceiver.ACTION)
                // Mutable: the system adds the status extras to this intent.
                val pending = PendingIntent.getBroadcast(context, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
                session.commit(pending.intentSender)
            }
        } catch (failure: Exception) { try { installer.abandonSession(id) } catch (_: Exception) {}; throw failure }
    }
}

/** Receives the installer's status: shows the system confirmation, reports a cancel/failure back to the updater. */
class UpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION") val confirm = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) else intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            try { if (confirm != null) context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) else Updates.get(context).onInstallResult(PackageInstaller.STATUS_FAILURE_BLOCKED) }
            catch (_: Exception) { Updates.get(context).onInstallResult(PackageInstaller.STATUS_FAILURE_BLOCKED) }
            return
        }
        Updates.get(context).onInstallResult(status)
    }
    companion object { const val ACTION = "com.gora.mobile.UPDATE_INSTALL_RESULT" }
}

/** Process-wide updater: built once, hooked to the owner session (check on connect), to app resume, and to a 6 h timer while connected. */
object Updates {
    @Volatile private var instance: UpdateCoordinator? = null
    private var hooked = false
    private val timer by lazy { Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "gora-update-timer").apply { isDaemon = true } } }

    fun get(context: Context): UpdateCoordinator {
        instance?.let { return it }
        synchronized(this) {
            instance?.let { return it }
            val app = context.applicationContext
            val info = app.packageManager.getPackageInfo(app.packageName, 0)
            val env = UpdateEnv(info.versionName ?: "", info.longVersionCode, Build.SUPPORTED_ABIS.toList(),
                metered = { app.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered ?: true })
            val store = UpdateStore(File(app.noBackupFilesDir, "updates"), PrefsKv(app.getSharedPreferences("gora_update", Context.MODE_PRIVATE)))
            val coordinator = UpdateCoordinator(store, ManifestVerifier.fromBuildConfig(BuildConfig.GORA_UPDATE_PUBKEY), AndroidApkInspector(app), PackageUpdateInstaller(app), env,
                source = { try { ClientUpdateSource(OwnerRuntime.get(app).session.live()) } catch (_: Exception) { null } },
                emit = { json -> NativeEvents.emit("updateState", json) })
            instance = coordinator
            return coordinator
        }
    }

    /** Called when the native module starts. Idempotent. */
    fun attach(context: Context) {
        val app = context.applicationContext
        val coordinator = get(app)
        synchronized(this) {
            if (hooked) return
            hooked = true
        }
        coordinator.afterStart()
        try { OwnerRuntime.get(app).session.onConnect { coordinator.check("connect") } } catch (_: Exception) {}
        // The session is live only while the phone is unlocked and Gora was used recently; the timer just re-checks when it is.
        timer.scheduleWithFixedDelay({ try { coordinator.check("timer") } catch (_: Exception) {} }, 6, 6, TimeUnit.HOURS)
    }

    fun onResume(context: Context) { try { get(context).check("resume") } catch (_: Exception) {} }

    fun canInstall(context: Context): Boolean = context.packageManager.canRequestPackageInstalls()

    fun installSettingsIntent(context: Context): Intent =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

}
