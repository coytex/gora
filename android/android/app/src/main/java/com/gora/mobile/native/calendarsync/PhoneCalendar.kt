package com.gora.mobile.native.calendarsync

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import java.util.TimeZone

/**
 * CalendarContract access for the reminder sync. Our own calendar («Gora», ACCOUNT_TYPE_LOCAL) is written as its sync adapter
 * (CALLER_IS_SYNCADAPTER): that is the only way to create a local calendar, to set SYNC_DATA1 and to purge rows the calendar app marked
 * DELETED (a local account has no real sync adapter that would ever remove them). Events never get Reminders rows (HAS_ALARM=0).
 */
internal class PhoneCalendar(private val context: Context) {
    data class Info(val id: Long, val name: String, val account: String, val accountType: String, val primary: Boolean, val writable: Boolean,
                    val own: Boolean, val color: Int?)

    private val resolver get() = context.contentResolver

    companion object {
        const val OWN_ACCOUNT = "Gora"
        const val OWN_NAME = "Gora"
        fun granted(context: Context) = listOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
            .all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
        private fun asAdapter(uri: Uri): Uri = uri.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(Calendars.ACCOUNT_NAME, OWN_ACCOUNT).appendQueryParameter(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build()
        private val EVENT_COLUMNS = arrayOf(Events._ID, Events.CALENDAR_ID, Events.TITLE, Events.DTSTART, Events.ALL_DAY, Events.RRULE, Events.DELETED, Events.DESCRIPTION, Events.SYNC_DATA1)
    }

    // ---- calendars ------------------------------------------------------------------------------------------------------------
    fun calendars(): List<Info> {
        val out = ArrayList<Info>()
        resolver.query(Calendars.CONTENT_URI, arrayOf(Calendars._ID, Calendars.CALENDAR_DISPLAY_NAME, Calendars.ACCOUNT_NAME, Calendars.ACCOUNT_TYPE,
            Calendars.IS_PRIMARY, Calendars.CALENDAR_ACCESS_LEVEL, Calendars.OWNER_ACCOUNT, Calendars.CALENDAR_COLOR), null, null, "${Calendars._ID} ASC")?.use { c ->
            while (c.moveToNext()) {
                val name = c.getString(1) ?: ""; val account = c.getString(2) ?: ""; val type = c.getString(3) ?: ""
                val primary = (!c.isNull(4) && c.getInt(4) == 1) || (type == "com.google" && (name == account || c.getString(6) == account))
                out.add(Info(c.getLong(0), name.ifBlank { account.ifBlank { "Календарь" } }, account, type, primary, c.getInt(5) >= Calendars.CAL_ACCESS_CONTRIBUTOR,
                    type == CalendarContract.ACCOUNT_TYPE_LOCAL && account == OWN_ACCOUNT, if (c.isNull(7)) null else c.getInt(7)))
            }
        }
        return out
    }
    fun calendar(id: Long): Info? = calendars().firstOrNull { it.id == id }

    /** Default choice: the primary Google calendar, else our own, else the first writable one. */
    fun defaultCalendar(list: List<Info> = calendars()): Info? {
        val writable = list.filter { it.writable }
        return writable.firstOrNull { it.accountType == "com.google" && it.primary } ?: writable.firstOrNull { it.own } ?: writable.firstOrNull()
    }

    /** Our local «Gora» calendar (created once, reused). */
    fun createOwn(): Long {
        calendars().firstOrNull { it.own }?.let { return it.id }
        val values = ContentValues().apply {
            put(Calendars.ACCOUNT_NAME, OWN_ACCOUNT); put(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
            put(Calendars.NAME, "gora"); put(Calendars.CALENDAR_DISPLAY_NAME, OWN_NAME); put(Calendars.CALENDAR_COLOR, 0xFF3D7BF7.toInt())
            put(Calendars.CALENDAR_ACCESS_LEVEL, Calendars.CAL_ACCESS_OWNER); put(Calendars.OWNER_ACCOUNT, OWN_ACCOUNT)
            put(Calendars.VISIBLE, 1); put(Calendars.SYNC_EVENTS, 1); put(Calendars.CALENDAR_TIME_ZONE, TimeZone.getDefault().id)
        }
        val uri = resolver.insert(asAdapter(Calendars.CONTENT_URI), values) ?: throw IllegalStateException("CALENDAR_CREATE_FAILED")
        return ContentUris.parseId(uri)
    }
    fun deleteOwnIfEmpty(calendarId: Long) {
        val info = calendar(calendarId) ?: return
        if (!info.own) return
        val left = resolver.query(Events.CONTENT_URI, arrayOf(Events._ID), "${Events.CALENDAR_ID}=? AND ${Events.DELETED}=0", arrayOf(calendarId.toString()), null)?.use { it.count } ?: 0
        if (left == 0) resolver.delete(ContentUris.withAppendedId(asAdapter(Calendars.CONTENT_URI), calendarId), null, null)
    }

    // ---- reading --------------------------------------------------------------------------------------------------------------
    private fun row(c: android.database.Cursor) = PhoneEvent(c.getLong(0), c.getLong(1), c.getString(2) ?: "", c.getLong(3), c.getInt(4) == 1,
        c.getString(5)?.takeIf { it.isNotBlank() }, c.getInt(6) == 1, c.getString(7), c.getString(8))

    /** Rows for these ids (deleted-marked ones included; ids missing from the result are gone). */
    fun events(ids: Collection<Long>): Map<Long, PhoneEvent> {
        val out = HashMap<Long, PhoneEvent>()
        for (chunk in ids.distinct().chunked(200)) {
            val selection = "${Events._ID} IN (${chunk.joinToString(",") { "?" }})"
            resolver.query(Events.CONTENT_URI, EVENT_COLUMNS, selection, chunk.map { it.toString() }.toTypedArray(), null)?.use { c -> while (c.moveToNext()) row(c).let { out[it.id] = it } }
        }
        return out
    }
    /** Series/one-off rows of [calendarId] (no single-instance exceptions). [all] false: only rows carrying a Gora tag. */
    fun calendarEvents(calendarId: Long, all: Boolean): List<PhoneEvent> {
        val out = ArrayList<PhoneEvent>()
        var selection = "${Events.CALENDAR_ID}=? AND ${Events.ORIGINAL_ID} IS NULL"
        val args = arrayListOf(calendarId.toString())
        if (!all) { selection += " AND (${Events.DESCRIPTION} LIKE ? OR ${Events.SYNC_DATA1} IS NOT NULL)"; args.add("%${Tags.PREFIX}%") }
        resolver.query(Events.CONTENT_URI, EVENT_COLUMNS, selection, args.toTypedArray(), null)?.use { c -> while (c.moveToNext() && out.size < 2000) out.add(row(c)) }
        return out
    }

    // ---- writing --------------------------------------------------------------------------------------------------------------
    private fun values(spec: EventSpec, own: Boolean, zone: String) = ContentValues().apply {
        put(Events.TITLE, spec.title); put(Events.DESCRIPTION, spec.description); put(Events.DTSTART, spec.start); put(Events.EVENT_TIMEZONE, zone)
        put(Events.ALL_DAY, 0); put(Events.HAS_ALARM, 0)
        if (spec.rrule != null) { put(Events.RRULE, spec.rrule); put(Events.DURATION, spec.duration); putNull(Events.DTEND) }
        else { putNull(Events.RRULE); putNull(Events.DURATION); put(Events.DTEND, spec.end) }
        if (own) put(Events.SYNC_DATA1, spec.reminderId)
    }
    fun insert(calendarId: Long, own: Boolean, spec: EventSpec): Long {
        val v = values(spec, own, TimeZone.getDefault().id).apply { put(Events.CALENDAR_ID, calendarId) }
        val uri = resolver.insert(if (own) asAdapter(Events.CONTENT_URI) else Events.CONTENT_URI, v) ?: throw IllegalStateException("EVENT_INSERT_FAILED")
        return ContentUris.parseId(uri)
    }
    /** false when the row no longer exists. */
    fun update(eventId: Long, own: Boolean, spec: EventSpec): Boolean {
        val base = ContentUris.withAppendedId(Events.CONTENT_URI, eventId)
        val ok = resolver.update(if (own) asAdapter(base) else base, values(spec, own, TimeZone.getDefault().id), null, null) > 0
        if (ok) dropAlarms(listOf(eventId))
        return ok
    }
    /** Writes the Gora tag (and SYNC_DATA1 in our calendar) into an event created on the phone, once Gora gave it an id. */
    fun tag(eventId: Long, own: Boolean, reminderId: String, description: String?) {
        val base = ContentUris.withAppendedId(Events.CONTENT_URI, eventId)
        val text = description?.trim().orEmpty()
        val v = ContentValues().apply { if (Tags.find(text) == null) put(Events.DESCRIPTION, if (text.isEmpty()) "${Tags.PREFIX}$reminderId" else "$text\n\n${Tags.PREFIX}$reminderId"); if (own) put(Events.SYNC_DATA1, reminderId) }
        if (v.size() > 0) resolver.update(if (own) asAdapter(base) else base, v, null, null)
    }
    /** Own calendar: removed at once (as its sync adapter). Others: the provider marks it DELETED and the account's adapter syncs that. */
    fun delete(eventId: Long, own: Boolean) {
        val base = ContentUris.withAppendedId(Events.CONTENT_URI, eventId)
        resolver.delete(if (own) asAdapter(base) else base, null, null)
    }
    /** Removes rows the calendar app marked DELETED in our local calendar (nobody else ever would). */
    fun purge(eventIds: Collection<Long>, own: Boolean) { if (own) eventIds.forEach { delete(it, true) } }

    /**
     * One notifier: Gora posts its own notification (with Готово / Отложить), so our events must not alert. Some accounts (Google) attach
     * the default notifications on sync; those rows are removed here on every pass.
     */
    fun dropAlarms(eventIds: Collection<Long>): Int {
        var removed = 0
        for (chunk in eventIds.distinct().chunked(200)) {
            val selection = "${CalendarContract.Reminders.EVENT_ID} IN (${chunk.joinToString(",") { "?" }})"
            removed += try { resolver.delete(CalendarContract.Reminders.CONTENT_URI, selection, chunk.map { it.toString() }.toTypedArray()) } catch (_: Exception) { 0 }
        }
        return removed
    }
}
