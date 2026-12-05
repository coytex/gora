package com.gora.mobile.widgets

import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/**
 * Home-screen widget data (pure JVM, unit-tested). The JS app publishes a [Snapshot] (src/gora/widgets.ts `WidgetSnapshot`, v1) into
 * the local cache while it is connected; widgets render only this cache plus locally queued actions — never the network.
 *
 * Snapshot v1: {v:1, at, runs:[{id,title,project,provider,status,startedAt?,finishedAt?,updatedAt?,step?,chatId?}],
 *   tasks:[{id,kind:"card"|"habit",title,detail?,due?,overdue?,done?,boardId?,date?}], reminders:[{id,title,notes?,at,recurring?}],
 *   events:[{id,title,start,allDay?}]}. Unknown fields are ignored; malformed rows are dropped, never fatal.
 */
object WidgetModel {
    const val VERSION = 1
    /** Finished runs stay on the widget this long (✓ / ✗ rows). */
    const val FINISHED_KEEP_MS = 30 * 60_000L
    /** Older snapshots get a «данные от …» hint. */
    const val STALE_MS = 15 * 60_000L

    enum class RunState { WAITING, STALLED, WORKING, QUEUED, ERROR, DONE, CANCELLED }

    data class Run(val id: String, val title: String, val project: String, val provider: String, val status: RunState,
                   val startedAt: Long?, val finishedAt: Long?, val step: String, val chatId: String?) {
        val finished get() = status == RunState.DONE || status == RunState.ERROR || status == RunState.CANCELLED
    }
    data class Task(val id: String, val kind: String, val title: String, val detail: String, val due: Long?, val overdue: Boolean,
                    val done: Boolean, val boardId: String?, val date: String?) {
        val key get() = "$kind:$id"
    }
    data class Reminder(val id: String, val title: String, val notes: String, val at: Long, val recurring: Boolean, val snoozed: Boolean = false)
    data class Event(val id: String, val title: String, val start: Long, val allDay: Boolean)
    data class Snapshot(val at: Long, val runs: List<Run>, val tasks: List<Task>, val reminders: List<Reminder>, val events: List<Event>)

    /** A widget tap that must reach the server: applied by JS (`widgetsTakePending`) once the app is connected. */
    data class PendingOp(val kind: String, val id: String, val done: Boolean, val date: String?, val queuedAt: Long, val account: String? = null) {
        val key get() = "$kind:$id"
        fun json() = JsonObject(buildMap {
            put("type", JsonPrimitive("task")); put("kind", JsonPrimitive(kind)); put("id", JsonPrimitive(id)); put("done", JsonPrimitive(done))
            date?.let { put("date", JsonPrimitive(it)) }; put("queuedAt", JsonPrimitive(queuedAt)); account?.let { put("account", JsonPrimitive(it)) }
        })
    }

    // ---- parsing ---------------------------------------------------------------------------------------------------------------
    private fun JsonObject.str(name: String, max: Int = 300): String? =
        (this[name] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content?.trim()?.take(max)
    private fun JsonObject.bool(name: String) = (this[name] as? JsonPrimitive)?.booleanOrNull == true
    /** Unix ms from a number or an ISO string. */
    fun millis(el: JsonElement?): Long? = when (el) {
        is JsonPrimitive -> if (el is JsonNull) null else el.longOrNull ?: el.doubleOrNull?.toLong()
            ?: el.contentOrNull?.let { s -> try { Instant.parse(s).toEpochMilli() } catch (_: Exception) { null } }
        else -> null
    }
    fun state(raw: String?): RunState = when (raw) {
        "needs_input", "waiting", "approval" -> RunState.WAITING
        "stalled" -> RunState.STALLED
        "queued" -> RunState.QUEUED
        "failed", "error" -> RunState.ERROR
        "done", "completed" -> RunState.DONE
        "cancelled", "canceled" -> RunState.CANCELLED
        else -> RunState.WORKING
    }

    /** B-03: the server identity a published snapshot belongs to (null: an older JS or no field). */
    fun accountOf(json: String?): String? = try {
        ((Json.parseToJsonElement(json ?: "") as? JsonObject)?.get("account") as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content?.takeIf { it.isNotEmpty() && it.length <= 400 }
    } catch (_: Exception) { null }
    /** Taps queued for [account] only: another account's taps (and unstamped ones) are dropped when the snapshot changes hands. */
    fun pendingFor(ops: List<PendingOp>, account: String): List<PendingOp> = ops.filter { it.account == account }

    fun parse(json: String?): Snapshot? {
        if (json.isNullOrBlank()) return null
        val root = try { Json.parseToJsonElement(json) as? JsonObject } catch (_: Exception) { null } ?: return null
        if (((root["v"] as? JsonPrimitive)?.intOrNull ?: return null) > VERSION) return null
        val at = millis(root["at"]) ?: return null
        fun rows(name: String) = (root[name] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty().take(60)
        val runs = rows("runs").mapNotNull { o ->
            val id = o.str("id", 120)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            Run(id, o.str("title")?.ifBlank { null } ?: "Задача", o.str("project", 120).orEmpty(), o.str("provider", 40).orEmpty(), state(o.str("status", 40)),
                millis(o["startedAt"]), millis(o["finishedAt"]) ?: millis(o["updatedAt"]), o.str("step", 200).orEmpty(), o.str("chatId", 120))
        }
        val tasks = rows("tasks").mapNotNull { o ->
            val id = o.str("id", 120)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val kind = o.str("kind", 20)?.takeIf { it == "card" || it == "habit" } ?: return@mapNotNull null
            Task(id, kind, o.str("title")?.ifBlank { null } ?: "Без названия", o.str("detail", 120).orEmpty(), millis(o["due"]), o.bool("overdue"), o.bool("done"),
                o.str("boardId", 120), o.str("date", 10)?.takeIf { Regex("\\d{4}-\\d{2}-\\d{2}").matches(it) })
        }
        val reminders = rows("reminders").mapNotNull { o ->
            val id = o.str("id", 120)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            Reminder(id, o.str("title")?.ifBlank { null } ?: "Напоминание", o.str("notes", 300).orEmpty(), millis(o["at"]) ?: return@mapNotNull null, o.bool("recurring"))
        }
        val events = rows("events").mapNotNull { o ->
            val id = o.str("id", 120)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            Event(id, o.str("title")?.ifBlank { null } ?: "Событие", millis(o["start"]) ?: return@mapNotNull null, o.bool("allDay"))
        }
        return Snapshot(at, runs, tasks, reminders, events)
    }

    fun parsePending(json: String?): List<PendingOp> = try {
        (Json.parseToJsonElement(json ?: "[]") as? JsonArray).orEmpty().mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val kind = o.str("kind", 20)?.takeIf { it == "card" || it == "habit" } ?: return@mapNotNull null
            val id = o.str("id", 120)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            PendingOp(kind, id, o.bool("done"), o.str("date", 10), millis(o["queuedAt"]) ?: 0L, o.str("account", 400)?.takeIf { it.isNotEmpty() })
        }
    } catch (_: Exception) { emptyList() }
    fun pendingJson(ops: List<PendingOp>) = JsonArray(ops.map { it.json() }).toString()
    /** Newest op per item wins; at most 100 kept. */
    fun mergePending(existing: List<PendingOp>, added: List<PendingOp>): List<PendingOp> {
        val map = LinkedHashMap<String, PendingOp>()
        // The same item of another account is another tap: the key carries the account.
        for (op in existing + added) { val k = "${op.account}|${op.key}"; val old = map[k]; if (old == null || op.queuedAt >= old.queuedAt) { map.remove(k); map[k] = op } }
        return map.values.toList().takeLast(100)
    }

    // ---- what the widgets show ---------------------------------------------------------------------------------------------------
    private val RUN_ORDER = listOf(RunState.WAITING, RunState.STALLED, RunState.WORKING, RunState.QUEUED, RunState.ERROR, RunState.DONE, RunState.CANCELLED)
    /** Active runs first (waiting → stalled → working → queued), then runs finished within [FINISHED_KEEP_MS], newest first. */
    fun visibleRuns(s: Snapshot, now: Long): List<Run> =
        s.runs.filter { !it.finished || (it.finishedAt ?: s.at) >= now - FINISHED_KEEP_MS }
            .sortedWith(compareBy<Run> { RUN_ORDER.indexOf(it.status).let { i -> if (it.finished) 10 else i } }.thenByDescending { if (it.finished) it.finishedAt ?: 0L else -(it.startedAt ?: 0L) })

    /** Snapshot tasks with locally queued checkbox taps applied (optimistic), open ones first. */
    fun tasks(s: Snapshot, pending: List<PendingOp>): List<Task> {
        val byKey = pending.associateBy { it.key }
        return s.tasks.map { t -> byKey[t.key]?.let { t.copy(done = it.done) } ?: t }.sortedBy { it.done }
    }

    /**
     * Reminder Готово/Отложить made on the phone (widget or notification) before the server confirmed it, read from ReminderNotifications'
     * own store: [handled] ref → max fire time already dealt with, [snoozed] ref → new local fire time.
     */
    data class ReminderOverrides(val handled: Map<String, Long>, val snoozed: Map<String, Long>)
    fun reminders(s: Snapshot, o: ReminderOverrides, now: Long, horizonMs: Long = 7 * 86_400_000L): List<Reminder> =
        s.reminders.mapNotNull { r ->
            val ref = "reminder:${r.id}"
            val h = o.handled[ref]
            if (h != null && r.at <= h) o.snoozed[ref]?.takeIf { it > r.at }?.let { r.copy(at = it, snoozed = true) } else r
        }.filter { it.at < now + horizonMs }.sortedBy { it.at }

    /** Upcoming events: not yet over today (all-day ones of today included), then the next days. */
    fun events(s: Snapshot, now: Long, zone: ZoneId): List<Event> {
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        return s.events.filter { e ->
            if (e.allDay) !Instant.ofEpochMilli(e.start).atZone(zone).toLocalDate().isBefore(today) else e.start >= now - 30 * 60_000L
        }.sortedWith(compareBy<Event> { Instant.ofEpochMilli(it.start).atZone(zone).toLocalDate() }.thenBy { !it.allDay }.thenBy { it.start })
    }

    // ---- formatting -----------------------------------------------------------------------------------------------------------------
    private val RU = Locale.forLanguageTag("ru")
    private val CLOCK = DateTimeFormatter.ofPattern("HH:mm", RU)
    private val DAY = DateTimeFormatter.ofPattern("d MMM", RU)
    private val WEEKDAY = DateTimeFormatter.ofPattern("EE, d MMMM", RU)
    fun clock(ms: Long, zone: ZoneId): String = CLOCK.format(Instant.ofEpochMilli(ms).atZone(zone))
    /** «сегодня 09:00», «завтра 09:00», «вчера 18:30», «12 нояб. 09:00». */
    fun whenLabel(ms: Long, now: Long, zone: ZoneId, allDay: Boolean = false): String {
        val day = ChronoUnit.DAYS.between(Instant.ofEpochMilli(now).atZone(zone).toLocalDate(), Instant.ofEpochMilli(ms).atZone(zone).toLocalDate())
        val time = if (allDay) "весь день" else clock(ms, zone)
        return when (day) {
            0L -> if (allDay) "Весь день" else time
            1L -> "завтра $time"
            -1L -> "вчера $time"
            else -> "${DAY.format(Instant.ofEpochMilli(ms).atZone(zone)).replace(".", "")} $time"
        }
    }
    fun header(now: Long, zone: ZoneId): String = WEEKDAY.format(Instant.ofEpochMilli(now).atZone(zone)).replaceFirstChar { it.uppercase(RU) }
    /** Duration in Russian short units: «45 с», «12 мин», «1 ч 05 мин». */
    fun duration(ms: Long): String {
        val s = (ms / 1000).coerceAtLeast(0)
        return when { s < 60 -> "$s с"; s < 3600 -> "${s / 60} мин"; else -> "${s / 3600} ч %02d мин".format(s % 3600 / 60) }
    }
    /** «» when fresh, else «данные от 14:05» / «данные от вчера 14:05» / «данные от 12 окт 14:05». */
    fun staleLabel(at: Long, now: Long, zone: ZoneId): String =
        if (now - at < STALE_MS) "" else "данные от " + whenLabel(at, now, zone)

    fun statusLabel(state: RunState): String = when (state) {
        RunState.WAITING -> "ждёт подтверждения"; RunState.STALLED -> "застряла"; RunState.WORKING -> "работает"; RunState.QUEUED -> "в очереди"
        RunState.ERROR -> "ошибка"; RunState.DONE -> "готово"; RunState.CANCELLED -> "отменена"
    }
    /** Second line of a run row: «Проект · Claude · ждёт подтверждения». */
    fun runSubtitle(r: Run): String = listOf(r.project, r.provider, statusLabel(r.status)).filter { it.isNotBlank() }.joinToString(" · ")
}
