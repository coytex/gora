package com.gora.mobile.native.calendarsync

import kotlinx.serialization.json.*
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset

/**
 * «Синхронизировать напоминания с телефоном»: the pure part of the two-way sync (no android.* — covered by JVM tests).
 * Gora reminders ⇄ events of one phone calendar. The phone side is read through CalendarContract (PhoneCalendar.kt), the Gora side through
 * `reminders.*` over the owner session; this file only decides what to change.
 */

/** One open Gora reminder (`reminders.list`). [dueAt] is used, not the snooze time: snoozing must not move the calendar event. */
data class GoraReminder(val id: String, val title: String, val notes: String, val dueAt: Long, val rrule: String?)

/** One row of CalendarContract.Events as far as the sync cares. [start] is DTSTART (UTC midnight for all-day events). */
data class PhoneEvent(val id: Long, val calendarId: Long, val title: String, val start: Long, val allDay: Boolean, val rrule: String?,
                      val deleted: Boolean = false, val description: String? = null, val syncData1: String? = null) {
    /** The Gora reminder id this event carries (SYNC_DATA1 in our own calendar, else the `gora:reminder:<id>` tag in the description). */
    val taggedReminder: String? get() = syncData1?.takeIf { it.isNotBlank() } ?: Tags.find(description)
}

/** The phone-side state last written or seen for a linked pair (what «unchanged» means on the phone). */
data class PhoneSnapshot(val title: String, val start: Long, val allDay: Boolean, val rrule: String?) {
    companion object { fun of(e: PhoneEvent) = PhoneSnapshot(e.title, e.start, e.allDay, Rrules.canonical(e.rrule)) }
}

/** reminderId ↔ eventId with the hashes of both sides at the last sync. */
data class Link(val reminderId: String, val eventId: Long, val goraHash: String, val phone: PhoneSnapshot) {
    val phoneHash: String get() = Hashes.phone(phone)
}

/**
 * A phone→Gora change waiting for a live session. kind: "create" (new event in the «Gora» calendar), "update" (only the non-null fields
 * changed), "complete" (the event was deleted; [stopRepeat] first turns a recurring reminder into a one-off so it ends up done).
 * [recurrence] is the server's `recurrence` value: "none" or an RRULE.
 */
data class ServerOp(val kind: String, val eventId: Long, val reminderId: String? = null, val title: String? = null, val dueAt: Long? = null,
                    val recurrence: String? = null, val stopRepeat: Boolean = false, val queuedAt: Long = 0L, val snapshot: PhoneSnapshot? = null)

/** What to write into the phone calendar for a reminder (30-minute event, no alarms: Gora notifies itself). */
data class EventSpec(val title: String, val description: String, val start: Long, val end: Long, val rrule: String?, val reminderId: String) {
    val duration: String get() = "PT${(end - start) / 60_000L}M"
    val snapshot: PhoneSnapshot get() = PhoneSnapshot(title, start, false, Rrules.canonical(rrule))
}

object Tags {
    const val PREFIX = "gora:reminder:"
    private val pattern = Regex("""gora:reminder:([A-Za-z0-9_\-]{1,200})""")
    fun find(text: String?): String? = text?.let { pattern.find(it)?.groupValues?.get(1) }
    fun description(notes: String, id: String): String = notes.trim().let { if (it.isEmpty()) "$PREFIX$id" else "$it\n\n$PREFIX$id" }
}

object Hashes {
    private fun sha(vararg parts: Any?): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(parts.joinToString("\u0001") { it?.toString() ?: "\u0000" }.toByteArray())
        return digest.take(12).joinToString("") { "%02x".format(it) }
    }
    fun gora(r: GoraReminder) = sha(r.title, r.notes, r.dueAt, Rrules.canonical(Rrules.fromGora(r.rrule)))
    fun phone(s: PhoneSnapshot) = sha(s.title, s.start, s.allDay, s.rrule)
}

/**
 * Gora stores RFC 5545 rules (the server accepts `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY;INTERVAL;BYDAY;COUNT;UNTIL` or the shorthands
 * none|daily|weekdays|weekly|monthly|yearly). The phone calendar keeps RRULE strings as written, but sync adapters (Google) may rewrite
 * them (WKST, BYMONTHDAY, key order), so comparisons go through [canonical].
 */
object Rrules {
    private val FREQS = setOf("DAILY", "WEEKLY", "MONTHLY", "YEARLY")
    private val ORDER = listOf("FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "COUNT", "UNTIL")
    private val DAY_ORDER = listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU")
    private val SHORTHAND = mapOf("daily" to "FREQ=DAILY", "weekdays" to "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "weekly" to "FREQ=WEEKLY",
        "monthly" to "FREQ=MONTHLY", "yearly" to "FREQ=YEARLY")

    /** KEY=VALUE pairs of a rule (an optional `RRULE:` prefix is dropped); null for something that is not a rule. */
    fun parse(raw: String?): LinkedHashMap<String, String>? {
        val text = raw?.trim()?.removePrefix("RRULE:")?.removePrefix("rrule:")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val map = LinkedHashMap<String, String>()
        for (part in text.split(';')) {
            if (part.isBlank()) continue
            val eq = part.indexOf('=')
            if (eq <= 0) return null
            map[part.substring(0, eq).trim().uppercase()] = part.substring(eq + 1).trim().uppercase()
        }
        return if (map["FREQ"] != null) map else null
    }
    private fun render(map: Map<String, String>): String {
        val keys = ORDER.filter { it in map } + map.keys.filter { it !in ORDER }.sorted()
        return keys.joinToString(";") { "$it=${map[it]}" }
    }
    private fun sortDays(value: String) = value.split(',').map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        .sortedWith(compareBy({ DAY_ORDER.indexOf(it.takeLast(2)) }, { it })).joinToString(",")

    /** Stable form for comparing: no WKST, no INTERVAL=1, BYDAY in week order, fixed key order. null = no repetition. */
    fun canonical(raw: String?): String? {
        val map = parse(raw) ?: return null
        map.remove("WKST")
        if (map["INTERVAL"] == "1") map.remove("INTERVAL")
        map["BYDAY"]?.let { map["BYDAY"] = sortDays(it) }
        return render(map)
    }

    /** Gora rule or shorthand → RRULE for the phone event; null = one-off (no rule, «none», or a frequency the calendar should not get). */
    fun fromGora(raw: String?): String? {
        val text = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (text.equals("none", ignoreCase = true)) return null
        SHORTHAND[text.lowercase()]?.let { return it }
        val map = parse(text) ?: return null
        if (map["FREQ"] !in FREQS) return null
        return canonical(render(map))
    }

    /**
     * Phone RRULE → the `recurrence` to send to Gora: "none" when the event does not repeat, an RRULE in the server's subset, or null when
     * the phone rule cannot be expressed in Gora (HOURLY, BYSETPOS, «2nd Monday», …) — then the reminder's recurrence is left alone.
     * BYMONTHDAY/BYMONTH that Google adds to monthly/yearly rules are implied by the due date and dropped.
     */
    fun toGora(raw: String?): String? {
        if (raw.isNullOrBlank()) return "none"
        val map = parse(raw) ?: return null
        val freq = map["FREQ"]
        if (freq !in FREQS) return null
        map.remove("WKST")
        if (freq == "MONTHLY" || freq == "YEARLY") { if (map["BYMONTHDAY"]?.contains(',') == true) return null; map.remove("BYMONTHDAY"); map.remove("BYMONTH") }
        if (map.keys.any { it !in setOf("FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL") }) return null
        map["BYDAY"]?.let { days -> if (days.split(',').any { !Regex("^(MO|TU|WE|TH|FR|SA|SU)$").matches(it.trim()) }) return null }
        return canonical(render(map))
    }
}

object Wire {
    /** Unix ms from a number (seconds when small), a numeric/ISO string or a superjson-ish wrapper ({json|$date|value|iso}). */
    fun millis(el: JsonElement?): Long? = when (el) {
        null, is JsonNull -> null
        is JsonPrimitive -> (el.longOrNull ?: el.doubleOrNull?.toLong())?.let { if (it < 100_000_000_000L) it * 1000 else it }
            ?: el.contentOrNull?.let { s -> try { Instant.parse(s).toEpochMilli() } catch (_: Exception) { try { OffsetDateTime.parse(s).toInstant().toEpochMilli() } catch (_: Exception) { null } } }
        is JsonObject -> millis(el["json"] ?: el["\$date"] ?: el["value"] ?: el["iso"])
        else -> null
    }
    private fun str(o: JsonObject, key: String) = (o[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull

    fun reminder(el: JsonElement?): GoraReminder? {
        val o = el as? JsonObject ?: return null
        val id = str(o, "id")?.takeIf { it.isNotBlank() && it.length <= 200 } ?: return null
        if ((str(o, "status") ?: "open") == "done") return null
        val dueAt = millis(o["dueAt"]) ?: return null
        return GoraReminder(id, str(o, "title")?.takeIf { it.isNotBlank() } ?: "Без названия", str(o, "notes") ?: "", dueAt, str(o, "rrule")?.takeIf { it.isNotBlank() })
    }
    /** `reminders.list` result (an array, or wrapped in {items|json}) → open reminders. */
    fun reminders(json: String): List<GoraReminder> {
        val root = Json.parseToJsonElement(json)
        val array = (root as? JsonArray) ?: ((root as? JsonObject)?.let { it["items"] ?: it["json"] } as? JsonArray) ?: throw IllegalArgumentException("reminders.list")
        return array.mapNotNull { reminder(it) }
    }

    private fun snapshotJson(s: PhoneSnapshot) = buildJsonObject { put("title", s.title); put("start", s.start); put("allDay", s.allDay); s.rrule?.let { put("rrule", it) } }
    private fun snapshotOf(o: JsonObject?): PhoneSnapshot? {
        if (o == null) return null
        val start = (o["start"] as? JsonPrimitive)?.longOrNull ?: return null
        return PhoneSnapshot(str(o, "title") ?: "", start, (o["allDay"] as? JsonPrimitive)?.booleanOrNull == true, str(o, "rrule"))
    }
    fun links(value: List<Link>): String = JsonArray(value.map { l -> buildJsonObject { put("r", l.reminderId); put("e", l.eventId); put("g", l.goraHash); put("p", snapshotJson(l.phone)) } }).toString()
    fun links(json: String?): List<Link> = try {
        Json.parseToJsonElement(json ?: "[]").jsonArray.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            Link(str(o, "r") ?: return@mapNotNull null, (o["e"] as? JsonPrimitive)?.longOrNull ?: return@mapNotNull null, str(o, "g") ?: "", snapshotOf(o["p"] as? JsonObject) ?: return@mapNotNull null)
        }
    } catch (_: Exception) { emptyList() }
    fun ops(value: List<ServerOp>): String = JsonArray(value.map { op -> buildJsonObject {
        put("k", op.kind); put("e", op.eventId); op.reminderId?.let { put("r", it) }; op.title?.let { put("t", it) }; op.dueAt?.let { put("d", it) }
        op.recurrence?.let { put("rec", it) }; if (op.stopRepeat) put("stop", true); put("q", op.queuedAt); op.snapshot?.let { put("p", snapshotJson(it)) }
    } }).toString()
    fun ops(json: String?): List<ServerOp> = try {
        Json.parseToJsonElement(json ?: "[]").jsonArray.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            ServerOp(str(o, "k") ?: return@mapNotNull null, (o["e"] as? JsonPrimitive)?.longOrNull ?: return@mapNotNull null, str(o, "r"), str(o, "t"),
                (o["d"] as? JsonPrimitive)?.longOrNull, str(o, "rec"), (o["stop"] as? JsonPrimitive)?.booleanOrNull == true, (o["q"] as? JsonPrimitive)?.longOrNull ?: 0L, snapshotOf(o["p"] as? JsonObject))
        }
    } catch (_: Exception) { emptyList() }
}

object Planner {
    const val EVENT_MINUTES = 30L
    /** Events of the «Gora» calendar older than this (and not repeating) are history, never imported. */
    const val IMPORT_PAST_MS = 24 * 3_600_000L

    fun spec(r: GoraReminder): EventSpec = EventSpec(r.title, Tags.description(r.notes, r.id), r.dueAt, r.dueAt + EVENT_MINUTES * 60_000L, Rrules.fromGora(r.rrule), r.id)

    /** Due time Gora gets for a phone event: all-day events (UTC midnight) become 09:00 local on that date. */
    fun dueAt(e: PhoneSnapshot, zone: ZoneId): Long =
        if (!e.allDay) e.start else Instant.ofEpochMilli(e.start).atZone(ZoneOffset.UTC).toLocalDate().atTime(LocalTime.of(9, 0)).atZone(zone).toInstant().toEpochMilli()

    // ---- phone → Gora --------------------------------------------------------------------------------------------------------
    class PhonePlan(val links: List<Link>, val queue: List<ServerOp>, val purge: List<Long>)

    /**
     * Compares the phone with the links and folds the differences into the server queue.
     * [events]: current rows for linked event ids (missing = gone); [candidates]: unlinked rows of the chosen calendar (with tags, for the
     * «Gora» calendar all of them); [importAllowed]: the chosen calendar is named «Gora», so new untagged events become reminders.
     * Returns the new links (deleted pairs removed, phone snapshots advanced), the merged queue and event ids to purge (deleted rows).
     */
    fun phone(links: List<Link>, events: Map<Long, PhoneEvent>, candidates: List<PhoneEvent>, queue: List<ServerOp>, importAllowed: Boolean,
              zone: ZoneId, now: Long): PhonePlan {
        val ops = ArrayList(queue)
        val out = ArrayList<Link>()
        val purge = ArrayList<Long>()
        for (link in links) {
            val e = events[link.eventId]
            if (e == null || e.deleted) {
                // A deleted event marks its reminder done (a recurring one stops repeating first). An update still queued is pointless now.
                ops.removeAll { it.kind == "update" && it.reminderId == link.reminderId }
                if (ops.none { it.kind == "complete" && it.reminderId == link.reminderId })
                    ops.add(ServerOp("complete", link.eventId, link.reminderId, stopRepeat = link.phone.rrule != null, queuedAt = now))
                if (e != null) purge.add(e.id)
                continue
            }
            val current = PhoneSnapshot.of(e)
            if (current == link.phone) { out.add(link); continue }
            val title = current.title.trim().takeIf { it.isNotEmpty() && it != link.phone.title }
            val due = if (current.start != link.phone.start || current.allDay != link.phone.allDay) dueAt(current, zone) else null
            val recurrence = if (current.rrule != link.phone.rrule) Rrules.toGora(e.rrule) else null
            if (title != null || due != null || recurrence != null) {
                val previous = ops.indexOfFirst { it.kind == "update" && it.reminderId == link.reminderId }
                if (previous >= 0) {
                    val p = ops[previous]
                    ops[previous] = p.copy(title = title ?: p.title, dueAt = due ?: p.dueAt, recurrence = recurrence ?: p.recurrence, queuedAt = now)
                } else ops.add(ServerOp("update", link.eventId, link.reminderId, title, due, recurrence, queuedAt = now))
            }
            out.add(link.copy(phone = current))
        }
        // Creates still waiting: follow the event (edited → new values, deleted → never sent).
        val byId = candidates.associateBy { it.id }
        val pendingCreates = HashSet<Long>()
        val iterator = ops.listIterator()
        while (iterator.hasNext()) {
            val op = iterator.next()
            if (op.kind != "create") continue
            val e = byId[op.eventId]
            if (e == null || e.deleted) { iterator.remove(); if (e != null) purge.add(e.id); continue }
            pendingCreates.add(op.eventId)
            val s = PhoneSnapshot.of(e)
            if (s != op.snapshot) iterator.set(op.copy(title = s.title.ifBlank { "Без названия" }, dueAt = dueAt(s, zone), recurrence = Rrules.toGora(e.rrule) ?: "none", snapshot = s))
        }
        if (importAllowed) {
            val linked = out.map { it.eventId }.toHashSet()
            for (e in candidates) {
                if (e.deleted || e.id in linked || e.id in pendingCreates || e.taggedReminder != null) continue
                if (e.rrule == null && e.start < now - IMPORT_PAST_MS) continue
                val s = PhoneSnapshot.of(e)
                ops.add(ServerOp("create", e.id, null, s.title.ifBlank { "Без названия" }, dueAt(s, zone), Rrules.toGora(e.rrule) ?: "none", queuedAt = now, snapshot = s))
            }
        }
        return PhonePlan(out, ops, purge.distinct())
    }

    // ---- Gora → phone --------------------------------------------------------------------------------------------------------
    class GoraPlan(val create: List<EventSpec>, val update: List<Pair<Link, EventSpec>>, val delete: List<Link>, val adopt: List<Pair<Long, EventSpec>>, val keep: List<Link>)

    /**
     * Compares the open reminders with the links. Reminders with a phone change still queued ([pending]) are left alone, so a stale
     * server copy never overwrites what the owner just edited on the phone. [tagged]: unlinked events of the chosen calendar that carry a
     * reminder tag (reinstall / lost links): re-adopted instead of duplicated.
     */
    fun gora(links: List<Link>, reminders: List<GoraReminder>, tagged: Map<String, Long>, pending: Set<String>): GoraPlan {
        val byId = reminders.associateBy { it.id }
        val create = ArrayList<EventSpec>(); val update = ArrayList<Pair<Link, EventSpec>>(); val delete = ArrayList<Link>()
        val adopt = ArrayList<Pair<Long, EventSpec>>(); val keep = ArrayList<Link>()
        val linked = HashSet<String>()
        for (link in links) {
            if (!linked.add(link.reminderId)) { delete.add(link); continue } // duplicate pair: drop the extra event
            if (link.reminderId in pending) { keep.add(link); continue }
            val r = byId[link.reminderId]
            when {
                r == null -> delete.add(link)
                Hashes.gora(r) != link.goraHash -> update.add(link to spec(r))
                else -> keep.add(link)
            }
        }
        for (r in reminders) {
            if (r.id in linked || r.id in pending) continue
            val event = tagged[r.id]
            if (event != null) adopt.add(event to spec(r)) else create.add(spec(r))
        }
        return GoraPlan(create, update, delete, adopt, keep)
    }

    /** Reminder ids the Gora pass must not touch while their queued phone change is not applied. */
    fun pendingIds(queue: List<ServerOp>): Set<String> = queue.mapNotNull { it.reminderId }.toSet()
}
