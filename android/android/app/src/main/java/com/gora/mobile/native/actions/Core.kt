package com.gora.mobile.native.actions

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.modules.core.PermissionAwareActivity
import com.gora.mobile.native.ActivityResultRouter
import kotlinx.serialization.json.*
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock

/**
 * Shared plumbing for the phone actions (contract-v2): a failure with a Russian reason, the outcome of one action, the per-call
 * environment (activity, arguments, deadline), runtime-permission requests, the confirmation dialog for ⚠ actions and DeviceCard builders.
 */
internal class Failure(val reason: String, val chip: String? = null, val permission: String? = null, val needsSettings: Boolean = false) : Exception(reason)

/** [ok] false is used for honest "could not do it" answers that still carry a result/card (e.g. DND needs access). */
internal class Outcome(val detail: String, val chip: String, val result: JsonObject? = null, val card: JsonObject? = null, val ok: Boolean = true,
                       val permission: String? = null, val needsSettings: Boolean = false)

internal class Env(val context: Context, val activity: Activity?, val args: JsonObject, private val deadline: Long, val router: ActivityResultRouter?) {
    val app: Context get() = context.applicationContext
    val main = Handler(Looper.getMainLooper())
    fun remainingMs(): Long = deadline - SystemClock.elapsedRealtime()
    fun str(key: String, max: Int = 200): String? = ((args[key] as? JsonPrimitive)?.takeIf { it.isString }?.content)?.trim()?.takeIf { it.isNotEmpty() }?.take(max)
    /** A string or a number rendered as text (ids, phone numbers sent as numbers). */
    fun text(key: String, max: Int = 200): String? = (args[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content?.trim()?.takeIf { it.isNotEmpty() }?.take(max)
    fun bool(key: String): Boolean? = (args[key] as? JsonPrimitive)?.let { it.booleanOrNull ?: it.contentOrNull?.lowercase()?.let { s -> when (s) { "true", "on", "1" -> true; "false", "off", "0" -> false; else -> null } } }
    fun double(key: String): Double? = (args[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.let { it.doubleOrNull ?: it.contentOrNull?.toDoubleOrNull() }
    fun int(key: String, range: IntRange, required: Boolean = true): Int? {
        val d = double(key)
        if (d == null) { if (required) throw Failure("нет параметра $key"); return null }
        if (d != Math.floor(d) || d.toInt() !in range) throw Failure("параметр $key вне диапазона")
        return d.toInt()
    }
    fun requireTime(what: String) { if (remainingMs() < 1500) throw Failure("не хватило времени: $what") }
}

internal fun obj(vararg pairs: Pair<String, Any?>): JsonObject = buildJsonObject {
    for ((k, v) in pairs) when (v) {
        null -> {}
        is JsonElement -> put(k, v)
        is Boolean -> put(k, v)
        is Int -> put(k, v)
        is Long -> put(k, v)
        is Double -> put(k, v)
        is Float -> put(k, v.toDouble())
        else -> put(k, v.toString())
    }
}

/** DeviceCard from ROOT/src/gora/voice.ts. */
internal fun card(kind: String, appLabel: String, value: String, title: String? = null, subtitle: String? = null, appPackage: String? = null, toggle: JsonObject? = null): JsonObject =
    obj("kind" to kind, "appPackage" to appPackage, "appLabel" to appLabel, "title" to title?.take(120), "value" to value.take(160), "subtitle" to subtitle?.take(160), "toggle" to toggle)

internal fun toggle(on: Boolean, input: JsonObject): JsonObject = obj("on" to on, "input" to input)

internal object Ui {
    /** Starts [intent] from the activity if there is one, else from the app context. Never pretends: no handler -> Failure([missing]). */
    fun start(env: Env, intent: Intent, missing: String) {
        if (intent.component == null && intent.action != Intent.ACTION_CHOOSER && env.context.packageManager.queryIntentActivities(intent, 0).isEmpty()) throw Failure(missing)
        try {
            if (env.activity != null) env.activity.startActivity(intent) else env.context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) { throw Failure(missing) }
    }
    fun resolvePackage(context: Context, intent: Intent): String? = try { context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName?.takeIf { it != "android" } } catch (_: Exception) { null }
    fun label(context: Context, pkg: String?): String? = pkg?.let { try { context.packageManager.getApplicationInfo(it, 0).loadLabel(context.packageManager).toString() } catch (_: Exception) { null } }
    fun installed(context: Context, pkg: String) = try { context.packageManager.getLaunchIntentForPackage(pkg) != null } catch (_: Exception) { false }

    /** Modal Russian confirmation for ⚠ actions. Returns normally on «yes»; Failure("пользователь отменил") otherwise. */
    fun confirm(env: Env, title: String, message: String, positive: String) {
        val activity = env.activity ?: throw Failure("нужно открыть Gora, чтобы подтвердить действие")
        val answer = AtomicInteger(0) // 1 yes, 2 no
        val latch = CountDownLatch(1)
        val dialog = AtomicReference<AlertDialog?>(null)
        env.main.post {
            try {
                if (activity.isFinishing) { answer.set(2); latch.countDown(); return@post }
                val built = AlertDialog.Builder(activity).setTitle(title).setMessage(message)
                    .setPositiveButton(positive) { _, _ -> answer.set(1); latch.countDown() }
                    .setNegativeButton("Отмена") { _, _ -> answer.set(2); latch.countDown() }
                    .setOnCancelListener { answer.compareAndSet(0, 2); latch.countDown() }
                    .create()
                dialog.set(built); built.show()
            } catch (_: Exception) { answer.set(2); latch.countDown() }
        }
        val wait = (env.remainingMs() - 1000).coerceAtLeast(500)
        if (!latch.await(wait, TimeUnit.MILLISECONDS)) {
            env.main.post { try { dialog.get()?.dismiss() } catch (_: Exception) {} }
            throw Failure("пользователь не ответил на подтверждение")
        }
        if (answer.get() != 1) throw Failure("пользователь отменил")
    }
}

internal enum class Grant { GRANTED, DENIED, PERMANENT, UNAVAILABLE, TIMEOUT }

internal object Permissions {
    private const val REQUEST = 0x6D21
    private val lock = ReentrantLock()
    private fun prefs(context: Context) = context.getSharedPreferences("gora_device_perms", Context.MODE_PRIVATE)
    fun granted(context: Context, permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** Asks (system dialog) for what is missing and waits. One dialog at a time; a permission refused with «don't ask again» is not asked again. */
    fun request(env: Env, permissions: List<String>): Grant {
        val missing = permissions.filter { !granted(env.context, it) }
        if (missing.isEmpty()) return Grant.GRANTED
        val activity = env.activity
        val aware = activity as? PermissionAwareActivity
        if (activity == null || aware == null || activity.isFinishing) return Grant.UNAVAILABLE
        val prefs = prefs(env.context)
        val askedBefore = missing.any { prefs.getBoolean("asked_$it", false) }
        if (askedBefore && missing.none { activity.shouldShowRequestPermissionRationale(it) }) return Grant.PERMANENT
        if (!lock.tryLock(maxOf(env.remainingMs() - 2000, 0), TimeUnit.MILLISECONDS)) return Grant.TIMEOUT
        try {
            val latch = CountDownLatch(1)
            missing.forEach { prefs.edit().putBoolean("asked_$it", true).apply() }
            env.main.post {
                try {
                    aware.requestPermissions(missing.toTypedArray(), REQUEST) { code, _, _ ->
                        if (code != REQUEST) return@requestPermissions false
                        latch.countDown(); true
                    }
                } catch (_: Exception) { latch.countDown() }
            }
            if (!latch.await(maxOf(env.remainingMs() - 1000, 500), TimeUnit.MILLISECONDS)) return Grant.TIMEOUT
            if (missing.all { granted(env.context, it) }) return Grant.GRANTED
            return if (missing.none { activity.shouldShowRequestPermissionRationale(it) }) Grant.PERMANENT else Grant.DENIED
        } finally { lock.unlock() }
    }

    /** [what] in the dative: «контактам», «календарю»; [why] a short purpose. Throws Failure with the right Russian detail. */
    fun require(env: Env, permissions: List<String>, what: String, why: String, tag: String) {
        when (request(env, permissions)) {
            Grant.GRANTED -> return
            Grant.PERMANENT -> throw Failure("Разрешите доступ к $what в настройках Android (Приложения -> Gora -> Разрешения)", "Нет доступа к $what", tag, needsSettings = true)
            Grant.DENIED -> throw Failure("Доступ к $what не разрешён — он нужен, $why. Пользователь отказал в системном окне; спросим ещё раз при следующей попытке", "Нет доступа к $what", tag)
            Grant.UNAVAILABLE -> throw Failure("Нет доступа к $what. Откройте Gora на экране телефона и повторите — нужно показать системный запрос", "Нет доступа к $what", tag)
            Grant.TIMEOUT -> throw Failure("Пользователь не ответил на запрос доступа к $what", "Нет ответа на запрос доступа", tag)
        }
    }
}

internal fun trimText(s: String, max: Int) = if (s.length <= max) s else s.take(max - 1).trimEnd() + "…"

/** "07:30" */
internal fun hhmm(hour: Int, minute: Int) = "%02d:%02d".format(hour, minute)
