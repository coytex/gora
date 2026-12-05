package com.gora.mobile.native

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.provider.Settings
import com.gora.mobile.MainActivity
import com.gora.mobile.NativeEvents
import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Exact local notifications for reminders and calendar alerts (contract §4). JS passes the `reminders.upcoming` feed (48 h window) to
 * [schedule]; it is persisted so BOOT_COMPLETED / TIME_SET / package replace can reschedule without the server, and each future item gets an
 * AlarmManager alarm (exact when allowed, else inexact while idle). Items up to 10 min late fire at once, older ones never.
 * Background refresh of the feed needs the unlocked owner session (the tunnel key is device-auth locked 5 min after the app leaves the
 * foreground, see OwnerRuntime), so there is no periodic job: JS refreshes on start/resume/after mutations and the stored feed covers the gap.
 * Готово / Отложить work offline: the notification is cancelled and a local re-fire is scheduled at once; the server call goes through the live
 * session when there is one, else a persisted queue applied on the next connect ([flushQueue]). `handled` keeps a resync from re-firing
 * an item before the server confirmed it. Notification texts are never logged.
 */
object ReminderNotifications {
    const val CHANNEL = "reminders"
    const val ACTION_FIRE = "com.gora.mobile.REMINDER_FIRE"
    const val ACTION_ACT = "com.gora.mobile.REMINDER_ACT"
    const val EXTRA_OPEN = "gora.open"
    private const val PREFS = "gora_reminders"
    private const val LATE_MS = 10 * 60_000L
    private const val FIRE_GRACE_MS = 15 * 60_000L
    private const val MAX_ITEMS = 200
    private const val QUEUE_TTL_MS = 3 * 24 * 3_600_000L
    private val lock = Any()
    private val io = Executors.newCachedThreadPool { r -> Thread(r, "gora-reminders").apply { isDaemon = true } }
    private val flushing = AtomicBoolean(false)
    @Volatile private var pendingOpen: String? = null

    /** kind: "reminder" | "event"; [at] fire time (ms); event extras: [startAt], [alertMinutes]. [local]: snooze/test items that are not part of the feed. */
    class Item(val kind: String, val id: String, val title: String, val notes: String, val at: Long, val startAt: Long? = null, val alertMinutes: Int? = null, val allDay: Boolean = false, val local: Boolean = false) {
        val code: Int get() = "$kind:$id:$at".hashCode().let { if (it == 0) 1 else it }
        val ref: String get() = "$kind:$id"
        fun json(): JsonObject {
            val f = linkedMapOf<String, JsonElement>("kind" to JsonPrimitive(kind), "id" to JsonPrimitive(id), "title" to JsonPrimitive(title), "notes" to JsonPrimitive(notes), "at" to JsonPrimitive(at), "allDay" to JsonPrimitive(allDay), "local" to JsonPrimitive(local))
            startAt?.let { f["startAt"] = JsonPrimitive(it) }; alertMinutes?.let { f["alertMinutes"] = JsonPrimitive(it) }
            return JsonObject(f)
        }
        companion object {
            fun of(o: JsonObject, local: Boolean = false): Item? {
                val kind = (o["kind"] as? JsonPrimitive)?.contentOrNull?.takeIf { it == "reminder" || it == "event" } ?: return null
                val id = (o["id"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() && it.length <= 200 } ?: return null
                val at = millis(o["at"]) ?: return null
                return Item(kind, id, ((o["title"] as? JsonPrimitive)?.contentOrNull ?: "").take(200).ifBlank { "Напоминание" }, ((o["notes"] as? JsonPrimitive)?.contentOrNull ?: "").take(500), at,
                    millis(o["startAt"]), (o["alertMinutes"] as? JsonPrimitive)?.doubleOrNull?.toInt()?.coerceIn(0, 20160),
                    (o["allDay"] as? JsonPrimitive)?.booleanOrNull == true, local || (o["local"] as? JsonPrimitive)?.booleanOrNull == true)
            }
        }
    }
    /** Unix ms from a number, a numeric/ISO string or a superjson-ish wrapper ({json|$date|value|iso}). */
    private fun millis(el: JsonElement?): Long? = when (el) {
        is JsonPrimitive -> if (el is JsonNull) null else el.longOrNull ?: el.doubleOrNull?.toLong() ?: el.contentOrNull?.let { s -> try { Instant.parse(s).toEpochMilli() } catch (_: Exception) { try { OffsetDateTime.parse(s).toInstant().toEpochMilli() } catch (_: Exception) { null } } }
        is JsonObject -> millis(el["json"] ?: el["\$date"] ?: el["value"] ?: el["iso"])
        else -> null
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun items(context: Context, key: String, local: Boolean = false): List<Item> =
        try { Json.parseToJsonElement(prefs(context).getString(key, null) ?: "[]").jsonArray.mapNotNull { Item.of(it.jsonObject, local) } } catch (_: Exception) { emptyList() }
    private fun saveItems(context: Context, key: String, value: List<Item>) { prefs(context).edit().putString(key, JsonArray(value.map { it.json() }).toString()).apply() }
    private fun longMap(context: Context, key: String): MutableMap<String, Long> =
        try { Json.parseToJsonElement(prefs(context).getString(key, null) ?: "{}").jsonObject.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.longOrNull?.let { k to it } }.toMap(HashMap()) } catch (_: Exception) { HashMap() }
    private fun saveLongMap(context: Context, key: String, value: Map<String, Long>) { prefs(context).edit().putString(key, JsonObject(value.mapValues { JsonPrimitive(it.value) }).toString()).apply() }
    private fun codes(context: Context): Set<Int> = prefs(context).getStringSet("scheduled", emptySet())!!.mapNotNull { it.toIntOrNull() }.toSet()

    // ---- scheduling ----------------------------------------------------------------------------------------------------------
    /** Stores [feedJson] (the `reminders.upcoming` array) and reschedules everything. */
    fun schedule(context: Context, feedJson: String) {
        val root = Json.parseToJsonElement(feedJson)
        val array = (root as? JsonArray) ?: ((root as? JsonObject)?.let { it["items"] ?: it["json"] } as? JsonArray) ?: throw IllegalArgumentException()
        val fresh = array.mapNotNull { (it as? JsonObject)?.let { o -> Item.of(o) } }.sortedBy { it.at }.take(MAX_ITEMS)
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val old = items(context, "feed")
            val gone = old.map { it.code }.toSet() - fresh.map { it.code }.toSet()
            old.filter { it.code in gone && it.at >= now - LATE_MS }.forEach { dropped(context, it.code) }
            saveItems(context, "feed", fresh)
            reschedule(context)
        }
    }
    /** A-11: the connection was forgotten/revoked or another identity connected: its reminders must not fire or be flushed anywhere. */
    fun forgetAll(context: Context) = synchronized(lock) {
        val all = codes(context) + (items(context, "feed") + items(context, "local", true)).map { it.code }
        for (code in all) dropped(context, code)
        prefs(context).edit().clear().apply()
    }
    private fun dropped(context: Context, code: Int) { cancelAlarm(context, code); notifications(context).cancel(code) }

    /** Recomputes the alarm set from the stored feed + local items. Safe to call from receivers (off the main thread). */
    fun reschedule(context: Context) = synchronized(lock) {
        val now = System.currentTimeMillis()
        val p = prefs(context)
        val handled = longMap(context, "handled").filter { it.value > now - 2 * 24 * 3_600_000L }
        val locals = items(context, "local", true).filter { it.at >= now - LATE_MS }
        val fired = longMap(context, "fired").filter { it.value > now - 2 * 24 * 3_600_000L }
        saveLongMap(context, "handled", handled); saveLongMap(context, "fired", fired); saveItems(context, "local", locals)
        val feed = items(context, "feed").filter { handled[it.ref]?.let { max -> it.at > max } ?: true }
        val wanted = LinkedHashMap<Int, Item>()
        for (item in feed + locals) if (item.at >= now - LATE_MS && item.code.toString() !in fired) wanted[item.code] = item
        for (code in codes(context) - wanted.keys) cancelAlarm(context, code)
        val manager = context.getSystemService(AlarmManager::class.java)
        val exact = canExact(manager)
        for ((_, item) in wanted) {
            val trigger = maxOf(item.at, now + 800)
            val pending = firePending(context, item)
            try {
                if (exact) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pending) else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pending)
            } catch (_: SecurityException) { manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pending) }
        }
        p.edit().putStringSet("scheduled", wanted.keys.map { it.toString() }.toSet()).apply()
    }
    private fun canExact(manager: AlarmManager) = android.os.Build.VERSION.SDK_INT < 31 || manager.canScheduleExactAlarms()
    private fun fireIntent(context: Context, code: Int) = Intent(context, ReminderAlarmReceiver::class.java).setAction(ACTION_FIRE).setData(Uri.parse("gora-reminder://fire/$code"))
    private fun firePending(context: Context, item: Item): PendingIntent =
        PendingIntent.getBroadcast(context, item.code, fireIntent(context, item.code).putExtra("item", item.json().toString()), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    private fun cancelAlarm(context: Context, code: Int) {
        PendingIntent.getBroadcast(context, code, fireIntent(context, code), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE)?.let {
            context.getSystemService(AlarmManager::class.java).cancel(it); it.cancel()
        }
    }
    private fun notifications(context: Context) = context.getSystemService(NotificationManager::class.java)

    // ---- firing ------------------------------------------------------------------------------------------------------------------
    /** Called by the alarm receiver. */
    fun fire(context: Context, itemJson: String) {
        val item = try { Item.of(Json.parseToJsonElement(itemJson).jsonObject) } catch (_: Exception) { null } ?: return
        val now = System.currentTimeMillis()
        synchronized(lock) {
            val fired = longMap(context, "fired")
            if (fired.containsKey(item.code.toString())) return
            val local = item.local
            val stale = now - item.at > FIRE_GRACE_MS
            val suppressed = !local && longMap(context, "handled")[item.ref]?.let { item.at <= it } == true
            prefs(context).edit().putStringSet("scheduled", codes(context).filter { it != item.code }.map { it.toString() }.toSet()).apply()
            if (stale || suppressed) return
            fired[item.code.toString()] = now; saveLongMap(context, "fired", fired)
        }
        post(context, item)
    }
    private fun ensureChannel(context: Context) {
        val channel = NotificationChannel(CHANNEL, "Напоминания", NotificationManager.IMPORTANCE_HIGH).apply {
            enableVibration(true); setSound(Settings.System.DEFAULT_NOTIFICATION_URI, android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION).setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        }
        notifications(context).createNotificationChannel(channel)
    }
    private fun clock(ms: Long) = DateTimeFormatter.ofPattern("HH:mm").format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
    private fun eventText(item: Item): String {
        val start = item.startAt ?: item.at + (item.alertMinutes ?: 0) * 60_000L
        if (item.allDay) return "Весь день"
        val minutes = maxOf(0L, (start - System.currentTimeMillis() + 30_000L) / 60_000L)
        val ahead = when { minutes <= 0L -> "Сейчас"; minutes < 60 -> "через $minutes мин"; minutes % 60 == 0L -> "через ${minutes / 60} ч"; else -> "через ${minutes / 60} ч ${minutes % 60} мин" }
        return "$ahead · ${clock(start)}"
    }
    private fun post(context: Context, item: Item) {
        ensureChannel(context)
        val event = item.kind == "event"
        val open = PendingIntent.getActivity(context, item.code, Intent(context, MainActivity::class.java).putExtra(EXTRA_OPEN, if (event) "calendar" else "reminders")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP).setData(Uri.parse("gora-reminder://open/${item.code}")), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val text = if (event) eventText(item) else item.notes.ifBlank { null }
        val builder = Notification.Builder(context, CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle(item.title).setAutoCancel(true)
            .setCategory(if (event) Notification.CATEGORY_EVENT else Notification.CATEGORY_REMINDER).setWhen(item.startAt ?: item.at).setShowWhen(true).setContentIntent(open)
        text?.let { builder.setContentText(it) }
        if (!event) {
            if (!item.notes.isBlank()) builder.setStyle(Notification.BigTextStyle().bigText(item.notes))
            for ((op, minutes, label) in listOf(Triple("done", 0, "Готово"), Triple("snooze", 10, "Отложить 10 мин"), Triple("snooze", 60, "Отложить на час"))) {
                val intent = Intent(context, ReminderActionReceiver::class.java).setAction(ACTION_ACT).setData(Uri.parse("gora-reminder://act/${item.code}/$op/$minutes"))
                    .putExtra("item", item.json().toString()).putExtra("op", op).putExtra("minutes", minutes)
                val pending = PendingIntent.getBroadcast(context, item.code xor (op.hashCode() + minutes), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                builder.addAction(Notification.Action.Builder(Icon.createWithResource(context, if (op == "done") android.R.drawable.ic_menu_agenda else android.R.drawable.ic_menu_recent_history), label, pending).build())
            }
        }
        try { notifications(context).notify(item.code, builder.build()) } catch (_: SecurityException) {}
    }

    // ---- actions (Готово / Отложить) ------------------------------------------------------------------------------------------
    /** [op] "done" | "snooze" for the notification described by [itemJson]; cancels it, updates the local schedule at once, then tells the server (or queues). */
    fun act(context: Context, itemJson: String, op: String, minutes: Int) {
        val item = try { Item.of(Json.parseToJsonElement(itemJson).jsonObject) } catch (_: Exception) { null } ?: return
        notifications(context).cancel(item.code)
        val now = System.currentTimeMillis()
        val snooze = op == "snooze"
        val until = now + minutes.coerceIn(1, 7 * 24 * 60) * 60_000L
        synchronized(lock) {
            val handled = longMap(context, "handled")
            handled[item.ref] = maxOf(handled[item.ref] ?: 0L, if (snooze) until + 90_000L else item.at)
            saveLongMap(context, "handled", handled)
            if (snooze) saveItems(context, "local", items(context, "local", true).filterNot { it.ref == item.ref } + Item(item.kind, item.id, item.title, item.notes, until, local = true))
            reschedule(context)
        }
        if (item.id == "test") return
        val entry = JsonObject(mapOf("op" to JsonPrimitive(op), "id" to JsonPrimitive(item.id), "minutes" to JsonPrimitive(minutes), "until" to JsonPrimitive(until), "queuedAt" to JsonPrimitive(now)))
        if (!deliver(entry)) enqueue(context, entry)
    }
    /** true: applied or permanently pointless; false: keep for later (no live session or a transient failure). */
    private fun deliver(entry: JsonObject): Boolean {
        val session = OwnerRuntime.peek()?.session ?: return false
        if (session.client == null) return false
        val id = (entry["id"] as? JsonPrimitive)?.contentOrNull ?: return true
        val snooze = (entry["op"] as? JsonPrimitive)?.contentOrNull == "snooze"
        val input = if (snooze) {
            val until = (entry["until"] as? JsonPrimitive)?.longOrNull ?: 0L
            val minutes = (entry["minutes"] as? JsonPrimitive)?.intOrNull ?: 10
            val queuedFor = (entry["queuedAt"] as? JsonPrimitive)?.longOrNull ?: 0L
            if (until < System.currentTimeMillis()) return true
            if (System.currentTimeMillis() - queuedFor < 30_000L) JsonObject(mapOf("id" to JsonPrimitive(id), "minutes" to JsonPrimitive(minutes))) else JsonObject(mapOf("id" to JsonPrimitive(id), "until" to JsonPrimitive(until)))
        } else JsonObject(mapOf("id" to JsonPrimitive(id)))
        return try { session.rpc(if (snooze) "reminders.snooze" else "reminders.complete", input.toString(), true); true }
        catch (failure: ProtocolFailure) { failure.code.contains("NOT_FOUND") || failure.code.contains("BAD_REQUEST") || failure.code.contains("INVALID") }
        catch (_: Exception) { false }
    }
    private fun enqueue(context: Context, entry: JsonObject) = synchronized(lock) {
        val queue = queue(context) + entry
        prefs(context).edit().putString("queue", JsonArray(queue.takeLast(100)).toString()).apply()
    }
    private fun queue(context: Context): List<JsonObject> = try { Json.parseToJsonElement(prefs(context).getString("queue", null) ?: "[]").jsonArray.map { it.jsonObject } } catch (_: Exception) { emptyList() }
    /** Applies queued Готово/Отложить once the session is live; stops at the first transient failure. Returns how many were applied or dropped. */
    fun flushQueue(context: Context): Int {
        if (!flushing.compareAndSet(false, true)) return 0
        try {
            val now = System.currentTimeMillis()
            var done = 0
            val remaining = ArrayList<JsonObject>()
            var blocked = false
            val snapshot = synchronized(lock) { queue(context) }
            for (entry in snapshot) {
                val age = now - ((entry["queuedAt"] as? JsonPrimitive)?.longOrNull ?: 0L)
                if (age > QUEUE_TTL_MS) { done++; continue }
                if (!blocked && deliver(entry)) done++ else { blocked = true; remaining.add(entry) }
            }
            synchronized(lock) {
                // entries queued while flushing stay behind the ones that remain
                prefs(context).edit().putString("queue", JsonArray(remaining + queue(context).drop(snapshot.size)).toString()).apply()
            }
            return done
        } finally { flushing.set(false) }
    }
    /** Fire-and-forget flush (session connected hook). */
    fun flushQueueAsync(context: Context) { io.execute { try { flushQueue(context) } catch (_: Exception) {} } }
    fun runAsync(block: () -> Unit) { io.execute { try { block() } catch (_: Exception) {} } }

    // ---- status / settings / QA -------------------------------------------------------------------------------------------------
    fun statusJson(context: Context): String {
        val manager = context.getSystemService(AlarmManager::class.java)
        val enabled = notifications(context).areNotificationsEnabled() && notifications(context).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
        return JsonObject(mapOf("notifications" to JsonPrimitive(enabled), "exact" to JsonPrimitive(canExact(manager)), "scheduled" to JsonPrimitive(codes(context).size))).toString()
    }
    fun exactSettingsIntent(context: Context): Intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}"))
    /** A one-off local test notification after [seconds] (1..3600). */
    fun test(context: Context, seconds: Int) {
        val at = System.currentTimeMillis() + seconds.coerceIn(1, 3600) * 1000L
        synchronized(lock) {
            saveItems(context, "local", items(context, "local", true).filterNot { it.id == "test" } + Item("reminder", "test", "Проверка напоминаний", "Если вы это видите, напоминания работают", at, local = true))
            reschedule(context)
        }
    }

    /**
     * A reminder made while the server could not be reached (area D ОП-9, «Не синхронизировано»): it is kept as a local item so it still
     * fires on time. [itemJson] is one feed item (kind reminder, id, title, notes, at). Returns false for a malformed one.
     */
    fun addLocal(context: Context, itemJson: String): Boolean {
        val item = try { Item.of(Json.parseToJsonElement(itemJson).jsonObject, local = true) } catch (_: Exception) { null } ?: return false
        if (item.kind != "reminder") return false
        synchronized(lock) {
            saveItems(context, "local", items(context, "local", true).filterNot { it.ref == item.ref } + item)
            reschedule(context)
        }
        return true
    }
    /** Takes a local reminder away (the server has the real one now, or the owner deleted the draft); its alarm is cancelled by the reschedule. */
    fun removeLocal(context: Context, id: String) {
        synchronized(lock) {
            saveItems(context, "local", items(context, "local", true).filterNot { it.kind == "reminder" && it.id == id })
            reschedule(context)
        }
    }

    // ---- opening from a notification ----------------------------------------------------------------------------------------------
    /** MainActivity forwards its intent here; the target is kept for [takeOpen] and emitted as `notificationOpen` when JS is running. */
    fun handleLaunch(intent: Intent?) {
        val target = intent?.getStringExtra(EXTRA_OPEN)?.takeIf { it == "reminders" || it == "calendar" } ?: return
        intent.removeExtra(EXTRA_OPEN)
        pendingOpen = target
        NativeEvents.emit("notificationOpen", JsonObject(mapOf("target" to JsonPrimitive(target))).toString())
    }
    fun takeOpen(): String? = pendingOpen.also { pendingOpen = null }
}
