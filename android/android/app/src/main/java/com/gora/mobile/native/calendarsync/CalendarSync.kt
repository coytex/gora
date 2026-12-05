package com.gora.mobile.native.calendarsync

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.database.ContentObserver
import android.os.Handler
import android.os.HandlerThread
import android.provider.CalendarContract
import android.util.Log
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.native.OwnerRuntime
import com.gora.mobile.native.SessionOwner
import kotlinx.serialization.json.*
import java.time.ZoneId
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * «Синхронизировать напоминания с телефоном» (off by default). Two-way sync between open Gora reminders and one phone calendar.
 *
 *  - Gora → phone needs the owner session (reminders.list over the tunnel): runs when JS resyncs notifications (connect, resume, hourly,
 *    after any reminder change and after an assistant reminders/gora tool call), when the session (re)connects, and from the jobs while
 *    the session happens to be alive.
 *  - Phone → Gora reads CalendarContract only: a ContentObserver while the process lives, a content-trigger job and a 15-minute periodic
 *    job (JobScheduler, no WorkManager dependency). Changes are queued here (SharedPreferences) and sent when a session is connected.
 *
 * Mapping eventId ↔ reminderId with the last-synced hashes lives in SharedPreferences `gora_calendar_sync` (Planner decides, this applies).
 * Texts of reminders are never logged.
 */
object CalendarSync {
    const val SCOPE_PHONE = 1
    const val SCOPE_FULL = 2
    private const val PREFS = "gora_calendar_sync"
    private const val JOB_PERIODIC = 0x6A61
    private const val JOB_CONTENT = 0x6A62
    private const val TAG = "GoraCalendarSync"
    private val lock = Any()
    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "gora-calendar-sync").apply { isDaemon = true } }
    private var pending: Future<*>? = null
    private var pendingScope = 0
    private var pendingReason = ""
    private val hooked = AtomicBoolean(false)
    private var observer: ContentObserver? = null
    private val observerThread by lazy { HandlerThread("gora-calendar-observer").apply { start() } }
    private val observerHandler by lazy { Handler(observerThread.looper) }
    private val observerRun = Runnable { appContext?.let { request(it, SCOPE_PHONE, "observer") } }
    @Volatile private var appContext: Context? = null
    /** Changes Gora refused in the current pass (their error must survive the end of the pass). */
    private var refused = 0

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun enabled(context: Context) = prefs(context).getBoolean("enabled", false)

    // ---- lifecycle ------------------------------------------------------------------------------------------------------------
    /** Called when the native module starts: observer + jobs when enabled, and a run on every session connect. Idempotent. */
    fun attach(context: Context) {
        val app = context.applicationContext
        appContext = app
        if (hooked.compareAndSet(false, true)) {
            try { OwnerRuntime.get(app).session.onConnect { if (enabled(app)) request(app, SCOPE_FULL, "connect") } } catch (failure: Exception) { Log.w(TAG, "connect hook: ${failure.javaClass.simpleName}") }
        }
        if (enabled(app)) { startWatching(app); request(app, SCOPE_PHONE, "attach") }
    }

    private fun startWatching(context: Context) {
        val app = context.applicationContext
        appContext = app
        synchronized(lock) {
            if (observer == null && PhoneCalendar.granted(app)) {
                val created = object : ContentObserver(observerHandler) {
                    override fun onChange(selfChange: Boolean) { observerHandler.removeCallbacks(observerRun); observerHandler.postDelayed(observerRun, 4_000L) }
                }
                try { app.contentResolver.registerContentObserver(CalendarContract.Events.CONTENT_URI, true, created); observer = created } catch (_: SecurityException) {}
            }
        }
        scheduleJobs(app)
    }
    private fun stopWatching(context: Context) {
        synchronized(lock) { observer?.let { try { context.contentResolver.unregisterContentObserver(it) } catch (_: Exception) {} }; observer = null }
        context.getSystemService(JobScheduler::class.java)?.let { it.cancel(JOB_PERIODIC); it.cancel(JOB_CONTENT) }
    }
    internal fun scheduleJobs(context: Context) {
        val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
        val component = ComponentName(context, CalendarSyncJobService::class.java)
        try {
            if (scheduler.getPendingJob(JOB_PERIODIC) == null)
                scheduler.schedule(JobInfo.Builder(JOB_PERIODIC, component).setPeriodic(15 * 60_000L).setPersisted(true).build())
            scheduleContentJob(context)
        } catch (failure: Exception) { Log.w(TAG, "jobs: ${failure.javaClass.simpleName}") }
    }
    /** Content-trigger jobs fire once; the job service re-arms it after every run. */
    internal fun scheduleContentJob(context: Context) {
        val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
        if (!enabled(context)) return
        try {
            scheduler.schedule(JobInfo.Builder(JOB_CONTENT, ComponentName(context, CalendarSyncJobService::class.java))
                .addTriggerContentUri(JobInfo.TriggerContentUri(CalendarContract.Events.CONTENT_URI, JobInfo.TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS))
                .setTriggerContentUpdateDelay(10_000L).setTriggerContentMaxDelay(120_000L).build())
        } catch (failure: Exception) { Log.w(TAG, "content job: ${failure.javaClass.simpleName}") }
    }
    internal fun isContentJob(id: Int) = id == JOB_CONTENT

    // ---- requests -------------------------------------------------------------------------------------------------------------
    /** Queues a run (coalesced with one not started yet; the wider scope wins). */
    fun request(context: Context, scope: Int, reason: String): Future<*> {
        val app = context.applicationContext
        return synchronized(lock) {
            if (scope > pendingScope) pendingScope = scope
            pendingReason = reason
            pending ?: executor.submit(Runnable {
                val (s, r) = synchronized(lock) { val taken = pendingScope to pendingReason; pending = null; pendingScope = 0; taken }
                try { runNow(app, s, r) } catch (failure: Throwable) { Log.w(TAG, "run failed: ${failure.javaClass.simpleName}"); setError(app, "Сбой синхронизации (${failure.javaClass.simpleName})") }
            }).also { pending = it }
        }
    }
    /** Runs [block] on the sync thread (after the pass in progress) and waits for it. */
    private fun serial(block: () -> Unit) { executor.submit(java.util.concurrent.Callable { block() }).get(60, TimeUnit.SECONDS) }
    /** Runs and waits (≤ 60 s) — for the settings screen and the native module. Returns the status JSON. */
    fun runAndWait(context: Context, scope: Int, reason: String): String {
        try { request(context, scope, reason).get(60, TimeUnit.SECONDS) } catch (_: Exception) {}
        return statusJson(context)
    }

    // ---- settings -------------------------------------------------------------------------------------------------------------
    fun calendarsJson(context: Context): String {
        if (!PhoneCalendar.granted(context)) return "[]"
        val phone = PhoneCalendar(context)
        val list = phone.calendars()
        val chosen = prefs(context).getLong("calendarId", -1L).takeIf { it >= 0 && enabled(context) }
        val default = chosen ?: phone.defaultCalendar(list)?.id
        return JsonArray(list.filter { it.writable }.map { c -> buildJsonObject {
            put("id", c.id); put("name", c.name); put("account", c.account); put("accountType", c.accountType); put("primary", c.primary); put("own", c.own)
            put("default", c.id == default); c.color?.let { put("color", "#%06X".format(it and 0xFFFFFF)) }
        } }).toString()
    }
    /** Creates (or finds) the local «Gora» calendar; returns its id. */
    fun createOwnCalendar(context: Context): Long = PhoneCalendar(context).createOwn()

    /** Turns the sync on for [calendarId] (moving our events out of a previously chosen calendar) and runs the first full sync. */
    fun enable(context: Context, calendarId: Long): String {
        if (!PhoneCalendar.granted(context)) { setError(context, "Нет доступа к календарю"); return statusJson(context) }
        val phone = PhoneCalendar(context)
        val info = phone.calendar(calendarId) ?: run { setError(context, "Календарь не найден"); return statusJson(context) }
        // On the sync thread, so no pass runs while the calendar changes.
        serial {
            val p = prefs(context)
            val previous = p.getLong("calendarId", -1L)
            if (p.getBoolean("enabled", false) && previous >= 0 && previous != calendarId) removeEvents(context, previous)
            p.edit().putBoolean("enabled", true).putLong("calendarId", info.id).putString("calendarName", info.name).remove("lastError").apply()
        }
        startWatching(context)
        return runAndWait(context, SCOPE_FULL, "enable")
    }

    /** Turns the sync off; [removeEvents]: also deletes the events it created (and our empty «Gora» calendar). Queued changes are sent first when possible. */
    fun disable(context: Context, removeEvents: Boolean): String {
        try { request(context, SCOPE_FULL, "disable").get(30, TimeUnit.SECONDS) } catch (_: Exception) {}
        stopWatching(context)
        serial {
            val p = prefs(context)
            val calendarId = p.getLong("calendarId", -1L)
            if (removeEvents && calendarId >= 0 && PhoneCalendar.granted(context)) removeEvents(context, calendarId)
            p.edit().clear().apply()
        }
        return statusJson(context)
    }
    private fun removeEvents(context: Context, calendarId: Long) {
        val phone = PhoneCalendar(context)
        val own = phone.calendar(calendarId)?.own == true
        val ids = Wire.links(prefs(context).getString("links", null)).map { it.eventId }.toMutableSet()
        try { phone.calendarEvents(calendarId, all = false).filter { it.taggedReminder != null && !it.deleted }.forEach { ids.add(it.id) } } catch (_: Exception) {}
        ids.forEach { try { phone.delete(it, own) } catch (_: Exception) {} }
        prefs(context).edit().remove("links").apply()
        if (own) try { phone.deleteOwnIfEmpty(calendarId) } catch (_: Exception) {}
    }

    // ---- status -----------------------------------------------------------------------------------------------------------------
    fun statusJson(context: Context): String {
        val p = prefs(context)
        val enabled = p.getBoolean("enabled", false)
        return buildJsonObject {
            put("enabled", enabled)
            val calendarId = p.getLong("calendarId", -1L)
            if (calendarId >= 0) put("calendarId", calendarId) else put("calendarId", JsonNull)
            put("calendarName", p.getString("calendarName", null)?.let { JsonPrimitive(it) } ?: JsonNull)
            put("mapped", Wire.links(p.getString("links", null)).size)
            put("lastSync", p.getLong("lastSync", 0L).takeIf { it > 0 }?.let { JsonPrimitive(it) } ?: JsonNull)
            put("lastPhoneScan", p.getLong("lastPhoneScan", 0L).takeIf { it > 0 }?.let { JsonPrimitive(it) } ?: JsonNull)
            put("lastError", p.getString("lastError", null)?.let { JsonPrimitive(it) } ?: JsonNull)
            put("pendingToServer", Wire.ops(p.getString("queue", null)).size)
            put("permission", PhoneCalendar.granted(context))
            put("watching", observer != null)
        }.toString()
    }
    private fun setError(context: Context, text: String?) {
        val e = prefs(context).edit()
        if (text == null) e.remove("lastError") else e.putString("lastError", text)
        e.apply()
    }

    // ---- the pass -----------------------------------------------------------------------------------------------------------------
    private fun liveSession(): SessionOwner? = OwnerRuntime.peek()?.session?.takeIf { it.client != null }

    private fun runNow(context: Context, scope: Int, reason: String) {
        if (scope <= 0) return
        val p = prefs(context)
        if (!p.getBoolean("enabled", false)) return
        if (!PhoneCalendar.granted(context)) { setError(context, "Нет доступа к календарю — разрешите его в настройках Android"); return }
        val phone = PhoneCalendar(context)
        val calendarId = p.getLong("calendarId", -1L)
        val info = phone.calendar(calendarId) ?: run { setError(context, "Выбранный календарь больше не найден на телефоне"); return }
        val own = info.own
        val importAllowed = info.name.trim().equals(PhoneCalendar.OWN_NAME, ignoreCase = true)
        val zone = ZoneId.systemDefault()
        val now = System.currentTimeMillis()

        // 1. phone → queue
        var links = Wire.links(p.getString("links", null))
        val queue0 = Wire.ops(p.getString("queue", null))
        val linkedEvents = phone.events(links.map { it.eventId })
        val candidates = phone.calendarEvents(info.id, all = importAllowed)
        val plan = Planner.phone(links, linkedEvents, candidates, queue0, importAllowed, zone, now)
        links = plan.links
        var queue = plan.queue
        phone.purge(plan.purge, own)
        save(context, links, queue)
        p.edit().putLong("lastPhoneScan", now).apply()

        val session = liveSession()
        if (session == null) {
            if (queue.isNotEmpty()) Log.i(TAG, "pass($reason): ${queue.size} change(s) wait for a connected session")
            return
        }
        // 2. queue → Gora
        refused = 0
        val flushed = flush(context, session, phone, own, links, queue)
        links = flushed.first; queue = flushed.second
        save(context, links, queue)
        // Phone edits changed Gora reminders: JS re-feeds the local notifications (moved/finished reminders must not ring at the old time).
        if (flushed.third > 0) com.gora.mobile.NativeEvents.emit("calendarSyncApplied", "{\"applied\":${flushed.third}}")
        if (scope < SCOPE_FULL && flushed.third == 0) return

        // 3. Gora → phone
        val reminders = try { Wire.reminders(session.rpc("reminders.list", "{}", false)) } catch (failure: Exception) {
            if (failure !is ProtocolFailure || failure.code !in listOf("TUNNEL_CLOSED", "LOCKED", "NETWORK_UNCERTAIN")) setError(context, "Не удалось получить напоминания (${(failure as? ProtocolFailure)?.code ?: failure.javaClass.simpleName})")
            return
        }
        val tagged = HashMap<String, Long>()
        val linkedIds = links.map { it.eventId }.toHashSet()
        for (e in candidates) {
            if (e.deleted || e.id in linkedIds) continue
            e.taggedReminder?.let { tagged.putIfAbsent(it, e.id) }
        }
        val goraPlan = Planner.gora(links, reminders, tagged, Planner.pendingIds(queue))
        val next = ArrayList(goraPlan.keep)
        var failures = 0
        for (link in goraPlan.delete) try { phone.delete(link.eventId, own) } catch (_: Exception) { failures++ }
        for ((link, spec) in goraPlan.update) {
            try {
                if (phone.update(link.eventId, own, spec)) next.add(Link(spec.reminderId, link.eventId, hashOf(reminders, spec.reminderId), spec.snapshot))
                else next.add(Link(spec.reminderId, phone.insert(info.id, own, spec), hashOf(reminders, spec.reminderId), spec.snapshot)) // row vanished: recreate
            } catch (_: Exception) { failures++; next.add(link) }
        }
        for ((eventId, spec) in goraPlan.adopt) {
            try { if (phone.update(eventId, own, spec)) next.add(Link(spec.reminderId, eventId, hashOf(reminders, spec.reminderId), spec.snapshot)) } catch (_: Exception) { failures++ }
        }
        for (spec in goraPlan.create) {
            try { next.add(Link(spec.reminderId, phone.insert(info.id, own, spec), hashOf(reminders, spec.reminderId), spec.snapshot)) } catch (_: Exception) { failures++ }
        }
        phone.dropAlarms(next.map { it.eventId })
        save(context, next, queue)
        val edit = p.edit().putLong("lastSync", System.currentTimeMillis())
        if (failures > 0) edit.putString("lastError", "Не удалось записать в календарь: $failures") else if (refused == 0) edit.remove("lastError")
        edit.apply()
        Log.i(TAG, "pass($reason): +${goraPlan.create.size} ~${goraPlan.update.size + goraPlan.adopt.size} -${goraPlan.delete.size}, links ${next.size}, queue ${queue.size}")
    }
    private fun hashOf(reminders: List<GoraReminder>, id: String) = reminders.firstOrNull { it.id == id }?.let { Hashes.gora(it) } ?: ""
    private fun save(context: Context, links: List<Link>, queue: List<ServerOp>) {
        prefs(context).edit().putString("links", Wire.links(links)).putString("queue", Wire.ops(queue.takeLast(500))).apply()
    }

    /** Applies queued phone changes in order; stops at the first transient failure. Returns (links, remaining queue, applied count). */
    private fun flush(context: Context, session: SessionOwner, phone: PhoneCalendar, own: Boolean, start: List<Link>, queue: List<ServerOp>): Triple<List<Link>, List<ServerOp>, Int> {
        val links = ArrayList(start)
        val remaining = ArrayList<ServerOp>()
        var applied = 0
        var blocked = false
        val zone = ZoneId.systemDefault().id
        for (op in queue) {
            if (blocked) { remaining.add(op); continue }
            try {
                when (op.kind) {
                    "complete" -> {
                        val id = op.reminderId ?: continue
                        if (op.stopRepeat) session.rpc("reminders.update", buildJsonObject { put("id", id); put("recurrence", "none") }.toString(), true)
                        session.rpc("reminders.complete", buildJsonObject { put("id", id) }.toString(), true)
                    }
                    "update" -> {
                        val id = op.reminderId ?: continue
                        val input = buildJsonObject { put("id", id); op.title?.let { put("title", it) }; op.dueAt?.let { put("dueAt", it) }; op.recurrence?.let { put("recurrence", it) } }
                        val result = Wire.reminder(Json.parseToJsonElement(session.rpc("reminders.update", input.toString(), true)))
                        val index = links.indexOfFirst { it.reminderId == id }
                        if (index >= 0 && result != null) links[index] = links[index].copy(goraHash = Hashes.gora(result))
                    }
                    "create" -> {
                        val input = buildJsonObject {
                            put("title", op.title ?: "Без названия"); put("dueAt", op.dueAt ?: System.currentTimeMillis()); put("timeZone", zone)
                            put("recurrence", op.recurrence ?: "none"); put("source", "device")
                        }
                        val result = Wire.reminder(Json.parseToJsonElement(session.rpc("reminders.create", input.toString(), true)))
                        if (result != null) {
                            val row = phone.events(listOf(op.eventId))[op.eventId]
                            if (row != null && !row.deleted) {
                                phone.tag(op.eventId, own, result.id, row.description)
                                links.add(Link(result.id, op.eventId, Hashes.gora(result), op.snapshot ?: PhoneSnapshot.of(row)))
                            }
                        }
                    }
                }
                applied++
            } catch (failure: ProtocolFailure) {
                val code = failure.code
                if (code.contains("NOT_FOUND") || code.contains("BAD_REQUEST") || code.contains("INVALID")) {
                    applied++; refused++ // permanently refused: drop, so the queue never sticks
                    if (op.kind == "update") links.removeAll { it.reminderId == op.reminderId && code.contains("NOT_FOUND") }
                    setError(context, "Gora отклонила изменение из календаря ($code)")
                } else { blocked = true; remaining.add(op) }
            } catch (_: Exception) { blocked = true; remaining.add(op) }
        }
        return Triple(links, remaining, applied)
    }
}
