package com.gora.mobile.native.actions

import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.provider.AlarmClock
import kotlinx.serialization.json.*
import java.util.Calendar
import java.util.UUID

/**
 * alarms.* and timers.*. Android has no API to read or edit another app's alarms, so Gora keeps its own registry of what IT set
 * (label marker «· Gora») and the answers say plainly what is known and what is only requested from the clock app.
 */
internal object Clock {
    private val weekDays = intArrayOf(Calendar.MONDAY, Calendar.TUESDAY, Calendar.WEDNESDAY, Calendar.THURSDAY, Calendar.FRIDAY, Calendar.SATURDAY, Calendar.SUNDAY)
    private val dayNames = arrayOf("Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс")
    private const val MARKER = "Gora"
    // API 31 constants as literals: minSdk is 29.
    private const val ACTION_DELETE_ALARM = "android.intent.action.DELETE_ALARM"
    private const val ACTION_DISMISS_TIMER = "android.intent.action.DISMISS_TIMER"

    private class Alarm(val id: String, val hour: Int, val minute: Int, val label: String?, val days: List<Int>, val createdAt: Long)
    private class Timer(val id: String, val endsAt: Long, val seconds: Int, val label: String?)

    private fun prefs(context: Context) = context.getSharedPreferences("gora_device_clock", Context.MODE_PRIVATE)
    private fun nextFire(hour: Int, minute: Int, after: Long): Long {
        val c = Calendar.getInstance().apply { timeInMillis = after; set(Calendar.HOUR_OF_DAY, hour); set(Calendar.MINUTE, minute); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }
        if (c.timeInMillis <= after) c.add(Calendar.DAY_OF_YEAR, 1)
        return c.timeInMillis
    }
    @Synchronized private fun alarms(context: Context): MutableList<Alarm> {
        val now = System.currentTimeMillis()
        val list = ArrayList<Alarm>()
        try {
            for (e in Json.parseToJsonElement(prefs(context).getString("alarms", "[]")!!).jsonArray) {
                val o = e.jsonObject
                val a = Alarm(o["id"]!!.jsonPrimitive.content, o["hour"]!!.jsonPrimitive.int, o["minute"]!!.jsonPrimitive.int, o["label"]?.jsonPrimitive?.contentOrNull,
                    o["days"]?.jsonArray?.map { it.jsonPrimitive.int }.orEmpty(), o["createdAt"]!!.jsonPrimitive.long)
                if (a.days.isNotEmpty() || nextFire(a.hour, a.minute, a.createdAt) > now) list.add(a) // a one-shot alarm that already rang is gone
            }
        } catch (_: Exception) {}
        return list
    }
    @Synchronized private fun saveAlarms(context: Context, list: List<Alarm>) {
        val arr = JsonArray(list.map { obj("id" to it.id, "hour" to it.hour, "minute" to it.minute, "label" to it.label, "days" to JsonArray(it.days.map(::JsonPrimitive)), "createdAt" to it.createdAt) })
        prefs(context).edit().putString("alarms", arr.toString()).apply()
    }
    @Synchronized private fun timers(context: Context): MutableList<Timer> {
        val now = System.currentTimeMillis(); val list = ArrayList<Timer>()
        try { for (e in Json.parseToJsonElement(prefs(context).getString("timers", "[]")!!).jsonArray) { val o = e.jsonObject
            val t = Timer(o["id"]!!.jsonPrimitive.content, o["endsAt"]!!.jsonPrimitive.long, o["seconds"]!!.jsonPrimitive.int, o["label"]?.jsonPrimitive?.contentOrNull); if (t.endsAt > now) list.add(t) } } catch (_: Exception) {}
        return list
    }
    @Synchronized private fun saveTimers(context: Context, list: List<Timer>) {
        prefs(context).edit().putString("timers", JsonArray(list.map { obj("id" to it.id, "endsAt" to it.endsAt, "seconds" to it.seconds, "label" to it.label) }).toString()).apply()
    }

    private fun clockPackage(context: Context) = Ui.resolvePackage(context, Intent(AlarmClock.ACTION_SHOW_ALARMS))
    private fun clockLabel(context: Context) = "Часы"
    private fun fullLabel(user: String?) = if (user.isNullOrBlank()) MARKER else "${user.trim()} · $MARKER"
    private fun userLabel(stored: String?) = stored?.removeSuffix(" · $MARKER")?.takeIf { it != MARKER && it.isNotBlank() }

    private fun daysText(days: List<Int>): String = when {
        days.isEmpty() -> ""
        days.size == 7 -> "Каждый день"
        days.sorted() == listOf(1, 2, 3, 4, 5) -> "По будням"
        days.sorted() == listOf(6, 7) -> "По выходным"
        else -> days.sorted().joinToString(", ") { dayNames[it - 1] }
    }
    private fun whenText(hour: Int, minute: Int, days: List<Int>): String {
        if (days.isNotEmpty()) return daysText(days)
        val now = System.currentTimeMillis(); val fire = nextFire(hour, minute, now)
        val today = Calendar.getInstance().apply { timeInMillis = now }; val target = Calendar.getInstance().apply { timeInMillis = fire }
        return if (today.get(Calendar.DAY_OF_YEAR) == target.get(Calendar.DAY_OF_YEAR) && today.get(Calendar.YEAR) == target.get(Calendar.YEAR)) "Сегодня" else "Завтра"
    }
    private fun nextClock(context: Context): AlarmManager.AlarmClockInfo? = try { context.getSystemService(AlarmManager::class.java).nextAlarmClock } catch (_: Exception) { null }
    private fun hm(millis: Long): Pair<Int, Int> { val c = Calendar.getInstance().apply { timeInMillis = millis }; return c.get(Calendar.HOUR_OF_DAY) to c.get(Calendar.MINUTE) }

    private fun parseDays(env: Env): List<Int> {
        val raw = env.args["days"] as? JsonArray ?: return emptyList()
        val days = raw.mapNotNull { (it as? JsonPrimitive)?.doubleOrNull?.takeIf { d -> d == Math.floor(d) && d in 1.0..7.0 }?.toInt() }.distinct()
        if (days.size != raw.size) throw Failure("дни недели должны быть числами от 1 (пн) до 7 (вс)")
        return days
    }

    fun set(env: Env): Outcome {
        val hour = env.int("hour", 0..23)!!; val minute = env.int("minute", 0..59)!!
        val label = env.str("label", 100)
        val days = parseDays(env)
        val intent = Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, hour).putExtra(AlarmClock.EXTRA_MINUTES, minute).putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            .putExtra(AlarmClock.EXTRA_MESSAGE, fullLabel(label))
        if (days.isNotEmpty()) intent.putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, ArrayList(days.map { weekDays[it - 1] }))
        env.bool("vibrate")?.let { intent.putExtra(AlarmClock.EXTRA_VIBRATE, it) }
        Ui.start(env, intent, "на телефоне нет приложения «Часы» для будильников")
        val id = UUID.randomUUID().toString().take(8)
        val list = alarms(env.app).filterNot { it.hour == hour && it.minute == minute && it.days == days }.toMutableList()
        list.add(Alarm(id, hour, minute, fullLabel(label), days, System.currentTimeMillis())); saveAlarms(env.app, list)
        // The clock app does not answer: the next-alarm API tells at least whether this one became the next one.
        var verified = false
        for (i in 0 until 4) { Thread.sleep(250); if (nextClock(env.app)?.let { hm(it.triggerTime) } == hour to minute) { verified = true; break } }
        val time = hhmm(hour, minute)
        val input = obj("action" to "alarms.delete", "hour" to hour, "minute" to minute, "label" to label)
        return Outcome("Будильник на $time поставлен" + (if (days.isNotEmpty()) " (${daysText(days).lowercase()})" else "") + (if (verified) "" else " (приложение «Часы» не подтверждает установку — это стандартное поведение Android)"),
            "⏰ Будильник на $time поставлен",
            obj("set" to true, "hour" to hour, "minute" to minute, "id" to id, "verified" to verified),
            card("alarm", clockLabel(env.app), time, title = label, subtitle = whenText(hour, minute, days), appPackage = clockPackage(env.app), toggle = toggle(true, input)))
    }

    fun list(env: Env): Outcome {
        val mine = alarms(env.app)
        val out = ArrayList<JsonObject>()
        val next = nextClock(env.app)
        val nextHm = next?.let { hm(it.triggerTime) }
        for (a in mine.sortedWith(compareBy({ it.hour }, { it.minute }))) out.add(obj("id" to a.id, "hour" to a.hour, "minute" to a.minute, "label" to userLabel(a.label), "days" to a.days.takeIf { it.isNotEmpty() }?.let { d -> JsonArray(d.map(::JsonPrimitive)) }, "enabled" to true, "source" to "gora"))
        if (next != null && nextHm != null && mine.none { it.hour == nextHm.first && it.minute == nextHm.second })
            out.add(obj("id" to "next", "hour" to nextHm.first, "minute" to nextHm.second, "enabled" to true, "source" to "system-next"))
        val detail = if (out.isEmpty()) "Будильников не видно. Android не отдаёт приложению полный список будильников из «Часов»: известны только поставленные через Gora и ближайший системный"
            else "${out.size} шт. Это поставленные через Gora и ближайший системный будильник; Android не отдаёт полный список из приложения «Часов», остальные могут существовать"
        val first = out.firstOrNull()
        val firstTime = first?.let { hhmm(it["hour"]!!.jsonPrimitive.int, it["minute"]!!.jsonPrimitive.int) }
        return Outcome(detail, if (out.isEmpty()) "⏰ Будильников не видно" else "⏰ Будильников: ${out.size}",
            obj("alarms" to JsonArray(out), "complete" to false),
            card("alarm", clockLabel(env.app), firstTime ?: "Нет", title = "Будильники", subtitle = if (out.isEmpty()) "список из «Часов» недоступен" else "${out.size} шт. · ближайший ${firstTime}", appPackage = clockPackage(env.app)))
    }

    /** dismiss/delete share the lookup: by label, by time, or (dismiss only) the next alarm. */
    private fun remove(env: Env, delete: Boolean): Outcome {
        val label = env.str("label", 100)
        val hour = env.int("hour", 0..23, required = false); val minute = env.int("minute", 0..59, required = false)
        if ((hour == null) != (minute == null)) throw Failure("нужны оба параметра hour и minute")
        if (delete && label == null && hour == null) throw Failure("для удаления укажите label или hour и minute")
        val mine = alarms(env.app)
        val byLabel = label?.let { l -> mine.filter { userLabel(it.label)?.equals(l, true) == true || it.label.equals(l, true) } }.orEmpty()
        val useDelete = delete && Build.VERSION.SDK_INT >= 31 && env.context.packageManager.queryIntentActivities(Intent(ACTION_DELETE_ALARM), 0).isNotEmpty()
        val intent = Intent(if (useDelete) ACTION_DELETE_ALARM else AlarmClock.ACTION_DISMISS_ALARM).putExtra(AlarmClock.EXTRA_SKIP_UI, true)
        var targetHm: Pair<Int, Int>? = null
        when {
            hour != null && minute != null -> { intent.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_TIME).putExtra(AlarmClock.EXTRA_HOUR, hour).putExtra(AlarmClock.EXTRA_MINUTES, minute); targetHm = hour to minute }
            byLabel.isNotEmpty() -> { val a = byLabel.first(); intent.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_TIME).putExtra(AlarmClock.EXTRA_HOUR, a.hour).putExtra(AlarmClock.EXTRA_MINUTES, a.minute); targetHm = a.hour to a.minute }
            label != null -> intent.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_LABEL).putExtra(AlarmClock.EXTRA_MESSAGE, label)
            else -> { intent.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_NEXT); targetHm = nextClock(env.app)?.let { hm(it.triggerTime) } }
        }
        val noApp = Failure(if (delete) "приложение «Часы» не поддерживает удаление будильников из других приложений — откройте будильник и удалите его вручную" else "приложение «Часы» не поддерживает отключение будильников из других приложений — откройте будильник и отключите его вручную")
        if (env.context.packageManager.queryIntentActivities(intent, 0).isEmpty()) {
            throw noApp
        }
        val before = nextClock(env.app)?.triggerTime
        val wasNext = targetHm != null && before != null && hm(before) == targetHm
        Ui.start(env, intent, noApp.reason)
        var confirmed = false
        if (wasNext) for (i in 0 until 8) { Thread.sleep(300); if (nextClock(env.app)?.triggerTime != before) { confirmed = true; break } }
        // forget ours that match
        val removed = mine.filter { a -> (targetHm != null && a.hour == targetHm.first && a.minute == targetHm.second) || byLabel.any { it.id == a.id } }
        if (removed.isNotEmpty()) saveAlarms(env.app, mine.filterNot { a -> removed.any { it.id == a.id } })
        val what = targetHm?.let { hhmm(it.first, it.second) } ?: label ?: "ближайший"
        val verb = if (delete) "удалить" else "отключить"; val done = if (delete) "удалён" else "отключён"
        val detail = if (confirmed) "Будильник ($what) $done — подтверждено: ближайший будильник сменился"
            else "Часам отправлен запрос $verb будильник ($what). Подтвердить, что он $done, Android не позволяет — при сомнении проверьте в приложении «Часы»" + (if (!useDelete && delete) " (удаление может только отключить будильник)" else "")
        val res = if (delete) obj("deleted" to if (confirmed) 1 else removed.size.takeIf { it > 0 }, "requested" to true, "verified" to confirmed) else obj("dismissed" to true, "requested" to true, "verified" to confirmed)
        return Outcome(detail, if (confirmed) "⏰ Будильник $what $done" else "⏰ Запрос ${if (delete) "на удаление" else "на отключение"} будильника $what отправлен", res,
            card("alarm", clockLabel(env.app), what.takeIf { targetHm != null } ?: "—", title = label, subtitle = if (confirmed) (if (delete) "Удалён" else "Отключён") else "Запрос отправлен", appPackage = clockPackage(env.app), toggle = toggle(false, obj("action" to "alarms.set", "hour" to targetHm?.first, "minute" to targetHm?.second, "label" to label))))
    }
    fun dismiss(env: Env) = remove(env, false)
    fun delete(env: Env) = remove(env, true)

    // ---- timers --------------------------------------------------------------------------------------------------------------
    private fun duration(seconds: Int): String {
        val h = seconds / 3600; val m = seconds % 3600 / 60; val s = seconds % 60
        return listOfNotNull(h.takeIf { it > 0 }?.let { "$it ч" }, m.takeIf { it > 0 }?.let { "$it мин" }, s.takeIf { it > 0 }?.let { "$it сек" }).joinToString(" ")
    }
    private fun clockFace(seconds: Int): String { val h = seconds / 3600; val m = seconds % 3600 / 60; val s = seconds % 60; return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s) }

    fun timerSet(env: Env): Outcome {
        val seconds = env.int("seconds", 1..86_400)!!
        val label = env.str("label", 100)
        val intent = Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, seconds).putExtra(AlarmClock.EXTRA_SKIP_UI, true)
        label?.let { intent.putExtra(AlarmClock.EXTRA_MESSAGE, it) }
        Ui.start(env, intent, "на телефоне нет приложения «Часы» для таймеров")
        val list = timers(env.app); list.add(Timer(UUID.randomUUID().toString().take(8), System.currentTimeMillis() + seconds * 1000L, seconds, label)); saveTimers(env.app, list)
        return Outcome("Таймер на ${duration(seconds)} запущен", "⏱ Таймер на ${duration(seconds)} запущен", obj("set" to true, "seconds" to seconds),
            card("timer", clockLabel(env.app), clockFace(seconds), title = label, subtitle = "Таймер · ${duration(seconds)}", appPackage = clockPackage(env.app), toggle = toggle(true, obj("action" to "timers.cancel", "label" to label))))
    }

    fun timerCancel(env: Env): Outcome {
        val label = env.str("label", 100)
        val mine = timers(env.app)
        val known = if (label == null) mine else mine.filter { it.label.equals(label, true) }
        val intent = Intent(ACTION_DISMISS_TIMER).putExtra(AlarmClock.EXTRA_SKIP_UI, true)
        label?.let { intent.putExtra(AlarmClock.EXTRA_MESSAGE, it) }
        if (Build.VERSION.SDK_INT < 31 || env.context.packageManager.queryIntentActivities(intent, 0).isEmpty()) {
            if (known.isNotEmpty()) saveTimers(env.app, mine.filterNot { t -> known.any { it.id == t.id } })
            throw Failure("приложение «Часы» не умеет отменять таймеры по запросу из других приложений — отмените таймер в «Часах» вручную")
        }
        Ui.start(env, intent, "не удалось обратиться к приложению «Часы»")
        saveTimers(env.app, mine.filterNot { t -> known.any { it.id == t.id } })
        return Outcome("Запрос отменить таймер${label?.let { " «$it»" } ?: ""} отправлен приложению «Часы». Подтвердить отмену Android не позволяет",
            "⏱ Запрос на отмену таймера отправлен", obj("cancelled" to known.size, "requested" to true, "verified" to false),
            card("timer", clockLabel(env.app), "—", title = label ?: "Таймер", subtitle = "Запрос на отмену отправлен", appPackage = clockPackage(env.app), toggle = toggle(false, obj("action" to "timers.set", "seconds" to known.firstOrNull()?.seconds, "label" to label))))
    }
}
