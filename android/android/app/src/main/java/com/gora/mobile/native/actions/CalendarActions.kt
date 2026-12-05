package com.gora.mobile.native.actions

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.provider.CalendarContract
import kotlinx.serialization.json.*
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale

/** calendar.device.list / calendar.device.create ⚠ over CalendarContract. */
internal object CalendarActions {
    private val dayFmt = DateTimeFormatter.ofPattern("d MMM, HH:mm", Locale("ru"))
    private val dateFmt = DateTimeFormatter.ofPattern("d MMMM", Locale("ru"))

    /** ISO instant/offset/local datetime/date -> (millis, allDay). */
    private fun parse(raw: String, zone: ZoneId): Pair<Long, Boolean> {
        val s = raw.trim()
        try { return OffsetDateTime.parse(s).toInstant().toEpochMilli() to false } catch (_: Exception) {}
        try { return Instant.parse(s).toEpochMilli() to false } catch (_: Exception) {}
        try { return LocalDateTime.parse(s).atZone(zone).toInstant().toEpochMilli() to false } catch (_: Exception) {}
        try { return LocalDate.parse(s).atStartOfDay(zone).toInstant().toEpochMilli() to true } catch (_: Exception) {}
        throw Failure("не удалось разобрать дату «$raw» (нужен ISO, например 2026-10-25T18:00)")
    }
    private fun iso(millis: Long, zone: ZoneId) = OffsetDateTime.ofInstant(Instant.ofEpochMilli(millis), zone).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)

    fun list(env: Env): Outcome {
        val zone = ZoneId.systemDefault()
        val from = env.str("from", 40)?.let { parse(it, zone).first } ?: System.currentTimeMillis()
        var until = env.str("until", 40)?.let { parse(it, zone).first } ?: (from + 7 * 24 * 3600_000L)
        if (until <= from) throw Failure("until должен быть позже from")
        until = minOf(until, from + 92L * 24 * 3600_000L)
        // Over the keyguard (lock-screen turn) only today is read, whatever was asked (add-locked-assistant-token; the server cuts it too).
        val keyguardLocked = env.context.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked == true
        val (fromMs, untilMs) = if (keyguardLocked) com.gora.mobile.native.locked.LockedPolicy.todayWindow(System.currentTimeMillis(), zone) else from to until
        Permissions.require(env, listOf(Manifest.permission.READ_CALENDAR), "календарю", "чтобы прочитать события", "READ_CALENDAR")
        val uri = CalendarContract.Instances.CONTENT_URI.buildUpon().appendPath(fromMs.toString()).appendPath(untilMs.toString()).build()
        val events = ArrayList<JsonObject>(); var firstTitle: String? = null; var firstStart: Long? = null
        env.context.contentResolver.query(uri, arrayOf(CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.EVENT_LOCATION, CalendarContract.Instances.CALENDAR_DISPLAY_NAME), null, null, "${CalendarContract.Instances.BEGIN} ASC")?.use { c ->
            while (c.moveToNext() && events.size < 100) {
                val allDay = c.getInt(4) == 1
                val b = c.getLong(2); val e = c.getLong(3)
                fun fmt(ms: Long) = if (allDay) Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate().toString() else iso(ms, zone)
                val title = c.getString(1)?.takeIf { it.isNotBlank() } ?: "(без названия)"
                if (firstTitle == null) { firstTitle = title; firstStart = b }
                events.add(obj("id" to c.getLong(0).toString(), "title" to title, "start" to fmt(b), "end" to fmt(if (allDay) e - 1 else e), "allDay" to allDay,
                    "location" to c.getString(5)?.takeIf { it.isNotBlank() }, "calendar" to (c.getString(6) ?: "")))
            }
        }
        val clock = firstStart?.let { LocalDateTime.ofInstant(Instant.ofEpochMilli(it), zone).format(dayFmt) }
        return Outcome(if (events.isEmpty()) "В календаре телефона событий в этом интервале нет" else "Событий: ${events.size}", if (events.isEmpty()) "📅 Событий нет" else "📅 Событий: ${events.size}",
            obj("events" to JsonArray(events)),
            card("event", "Календарь", firstTitle ?: "Нет событий", title = "События", subtitle = if (events.isEmpty()) null else "${events.size} шт. · ближайшее $clock",
                appPackage = Ui.resolvePackage(env.context, Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_CALENDAR))))
    }

    private fun targetCalendar(env: Env): Long? {
        var best: Long? = null; var bestScore = -1
        env.context.contentResolver.query(CalendarContract.Calendars.CONTENT_URI, arrayOf(CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.VISIBLE,
            CalendarContract.Calendars.IS_PRIMARY, CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.Calendars.SYNC_EVENTS), null, null, null)?.use { c ->
            while (c.moveToNext()) {
                if (c.getInt(1) < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR) continue
                var score = 1
                if (c.getInt(2) == 1) score += 4
                if (c.getInt(3) == 1) score += 8
                if (c.getInt(5) == 1) score += 2
                if (c.getString(4) == "com.google") score += 1
                if (c.getString(4) == CalendarContract.ACCOUNT_TYPE_LOCAL) score -= 0
                if (score > bestScore) { bestScore = score; best = c.getLong(0) }
            }
        }
        return best
    }

    fun create(env: Env): Outcome {
        val zone = ZoneId.systemDefault()
        val title = env.str("title", 200) ?: throw Failure("нет названия события title")
        val (start, allDay) = parse(env.str("start", 40) ?: throw Failure("нет времени начала start"), zone)
        val end = env.str("end", 40)?.let { parse(it, zone).first } ?: if (allDay) start + 24 * 3600_000L else start + 3600_000L
        if (end <= start) throw Failure("end должен быть позже start")
        val location = env.str("location", 300); val description = env.str("description", 2000)
        val startLocal = LocalDateTime.ofInstant(Instant.ofEpochMilli(start), zone)
        val whenText = if (allDay) startLocal.format(dateFmt) + ", весь день" else startLocal.format(dayFmt)
        Ui.confirm(env, "Добавить событие в календарь?", buildString { append(title).append("\n").append(whenText); location?.let { append("\n").append(it) } }, "Добавить")
        val evCard = card("event", "Календарь", if (allDay) "Весь день" else "%02d:%02d".format(startLocal.hour, startLocal.minute), title = title, subtitle = listOfNotNull(startLocal.format(dateFmt), location).joinToString(" · "),
            appPackage = Ui.resolvePackage(env.context, Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_CALENDAR)))
        val grant = Permissions.request(env, listOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR))
        val calendar = if (grant == Grant.GRANTED) targetCalendar(env) else null
        if (calendar == null) {
            val why = when { grant == Grant.GRANTED -> "в телефоне нет календаря с правом записи"; grant == Grant.PERMANENT -> "нет разрешения на календарь (Разрешите его в настройках Android)"; grant == Grant.DENIED -> "пользователь не разрешил доступ к календарю"; else -> "не удалось получить доступ к календарю" }
            val intent = Intent(Intent.ACTION_INSERT).setData(CalendarContract.Events.CONTENT_URI).putExtra(CalendarContract.Events.TITLE, title)
                .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start).putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end).putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, allDay)
            location?.let { intent.putExtra(CalendarContract.Events.EVENT_LOCATION, it) }; description?.let { intent.putExtra(CalendarContract.Events.DESCRIPTION, it) }
            Ui.start(env, intent, "$why, а приложения календаря для создания события нет")
            return Outcome("Открыто окно создания события: $why. Событие НЕ сохранено — нужно нажать «Сохранить»", "📅 Открыто для сохранения · $title", obj("created" to false, "opened" to true), evCard,
                permission = if (grant != Grant.GRANTED) "WRITE_CALENDAR" else null, needsSettings = grant == Grant.PERMANENT)
        }
        val values = ContentValues().apply {
            put(CalendarContract.Events.CALENDAR_ID, calendar); put(CalendarContract.Events.TITLE, title)
            put(CalendarContract.Events.DTSTART, start); put(CalendarContract.Events.DTEND, end)
            put(CalendarContract.Events.EVENT_TIMEZONE, if (allDay) "UTC" else zone.id)
            if (allDay) put(CalendarContract.Events.ALL_DAY, 1)
            location?.let { put(CalendarContract.Events.EVENT_LOCATION, it) }; description?.let { put(CalendarContract.Events.DESCRIPTION, it) }
        }
        if (allDay) { // all-day events are stored in UTC midnight
            val d = LocalDate.from(startLocal); val utcStart = d.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            values.put(CalendarContract.Events.DTSTART, utcStart); values.put(CalendarContract.Events.DTEND, maxOf(end - start, 24 * 3600_000L) + utcStart)
        }
        val uri = env.context.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values) ?: throw Failure("календарь отклонил запись события")
        val id = ContentUris.parseId(uri)
        return Outcome("Событие «$title» добавлено в календарь ($whenText)", "📅 Событие добавлено · $title", obj("created" to true, "id" to id.toString()), evCard)
    }
}
