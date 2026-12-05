package com.gora.mobile.widgets

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.content.res.Resources
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.ColorRes
import com.gora.mobile.R
import java.time.ZoneId

/** What every render needs: the cache, local overrides and the lock/privacy state, read once per update. */
class RenderInput(
    val snapshot: WidgetModel.Snapshot?, val pending: List<WidgetModel.PendingOp>, val reminders: WidgetModel.ReminderOverrides,
    /** «Скрыто — откройте Gora»: content switch off and the Gora session locked. */
    val hidden: Boolean, val now: Long, val zone: ZoneId,
)

/** Widget size in dp (portrait: min width × max height, as the launcher reports it). */
data class Box(val width: Int, val height: Int)

/**
 * RemoteViews for every widget. Lists are built from fixed row layouts added with [RemoteViews.addView] (the row count follows the
 * widget height), so each row/checkbox gets its own immutable PendingIntent: no mutable fill-in templates, no trampoline for toggles.
 * Taps that open UI go through [WidgetLaunchActivity]; taps that change data go to [WidgetActionReceiver] (both not exported).
 */
object WidgetRender {
    private const val HEADER_DP = 58
    private const val MORE_DP = 18

    // ---- intents ----------------------------------------------------------------------------------------------------------------------
    private const val FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    /** Opens Gora (or the overlay) through the trampoline; [uri] is a `gora-widget://` target (see WidgetLaunchActivity). */
    fun launch(context: Context, uri: String): PendingIntent =
        PendingIntent.getActivity(context, uri.hashCode(), Intent(context, WidgetLaunchActivity::class.java).setData(Uri.parse(uri))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION), FLAGS)
    fun openUri(target: String, vararg query: Pair<String, String?>): String {
        val b = Uri.Builder().scheme("gora-widget").authority("open").appendPath(target)
        for ((k, v) in query) if (!v.isNullOrEmpty()) b.appendQueryParameter(k, v)
        return b.build().toString()
    }
    fun assistantUri(prefill: String?): String = Uri.Builder().scheme("gora-widget").authority("assistant").apply { if (!prefill.isNullOrEmpty()) appendQueryParameter("prefill", prefill) }.build().toString()
    private fun action(context: Context, uri: String, fill: Intent.() -> Unit): PendingIntent =
        PendingIntent.getBroadcast(context, uri.hashCode(), Intent(context, WidgetActionReceiver::class.java).setAction(WidgetActionReceiver.ACTION).setData(Uri.parse(uri)).apply(fill), FLAGS)
    private fun toggle(context: Context, t: WidgetModel.Task): PendingIntent {
        val next = !t.done
        return action(context, "gora-widget://task/${t.kind}/${Uri.encode(t.id)}?done=$next") {
            putExtra("op", "task"); putExtra("kind", t.kind); putExtra("id", t.id); putExtra("done", next); t.date?.let { putExtra("date", it) }
        }
    }
    private fun reminderAct(context: Context, r: WidgetModel.Reminder, op: String, minutes: Int): PendingIntent =
        action(context, "gora-widget://reminder/$op/${Uri.encode(r.id)}?at=${r.at}") {
            putExtra("op", "reminder"); putExtra("act", op); putExtra("minutes", minutes)
            putExtra("id", r.id); putExtra("title", r.title); putExtra("notes", r.notes); putExtra("at", r.at)
        }

    // ---- colours: XML defaults follow the launcher's theme; per-row overrides set both variants on 31+ ------------------------------------
    private fun themed(context: Context, night: Boolean): Context {
        val config = Configuration(context.resources.configuration)
        config.uiMode = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or (if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        return context.createConfigurationContext(config)
    }
    private fun systemNight() = (Resources.getSystem().configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    private class Palette(context: Context) {
        private val light = themed(context, false)
        private val dark = themed(context, true)
        private val current = if (systemNight()) dark else light
        fun text(views: RemoteViews, id: Int, @ColorRes res: Int) {
            if (Build.VERSION.SDK_INT >= 31) views.setColorInt(id, "setTextColor", light.getColor(res), dark.getColor(res))
            else views.setTextColor(id, current.getColor(res))
        }
    }

    // ---- shared list frame ---------------------------------------------------------------------------------------------------------------
    private fun frame(context: Context, title: String, icon: Int, titleTap: PendingIntent): RemoteViews =
        RemoteViews(context.packageName, R.layout.widget_list).apply {
            setTextViewText(R.id.w_title, title)
            setImageViewResource(R.id.w_icon, icon)
            setOnClickPendingIntent(R.id.w_head, titleTap)
            removeAllViews(R.id.w_rows)
            // Launchers re-apply an update onto the existing views: undo what an earlier gate message hid.
            setViewVisibility(R.id.w_rows, View.VISIBLE)
            setViewVisibility(R.id.w_subtitle, View.GONE); setViewVisibility(R.id.w_action, View.GONE)
            setViewVisibility(R.id.w_message, View.GONE); setViewVisibility(R.id.w_more, View.GONE)
        }
    private fun RemoteViews.subtitle(text: String) { if (text.isNotBlank()) { setTextViewText(R.id.w_subtitle, text); setViewVisibility(R.id.w_subtitle, View.VISIBLE) } }
    private fun RemoteViews.message(text: String, tap: PendingIntent) {
        setTextViewText(R.id.w_message, text); setViewVisibility(R.id.w_message, View.VISIBLE); setViewVisibility(R.id.w_rows, View.GONE)
        setOnClickPendingIntent(R.id.w_message, tap)
    }
    private fun RemoteViews.more(count: Int) { if (count > 0) { setTextViewText(R.id.w_more, "и ещё $count"); setViewVisibility(R.id.w_more, View.VISIBLE) } }
    private fun RemoteViews.assistantButton(context: Context, prefill: String?, description: String) {
        setViewVisibility(R.id.w_action, View.VISIBLE)
        setOnClickPendingIntent(R.id.w_action, launch(context, assistantUri(prefill)))
        setContentDescription(R.id.w_action, description)
    }
    /** Not paired / never synced, or hidden by the privacy switch: one line, tap opens Gora. Returns true when it took over. */
    private fun RemoteViews.gate(context: Context, input: RenderInput): Boolean {
        val open = launch(context, openUri("app"))
        when {
            input.snapshot == null -> message("Не подключено — откройте Gora", open)
            input.hidden -> message("Скрыто — откройте Gora", open)
            else -> return false
        }
        return true
    }

    // ---- «Активные агенты» ------------------------------------------------------------------------------------------------------------
    fun runs(context: Context, box: Box, input: RenderInput): RemoteViews {
        val views = frame(context, "Агенты", R.drawable.widget_ic_agent, launch(context, openUri("projects")))
        if (views.gate(context, input)) return views
        val s = input.snapshot!!
        val all = WidgetModel.visibleRuns(s, input.now)
        val active = all.count { !it.finished }
        views.subtitle(listOf(if (active > 0) "в работе: $active" else "", WidgetModel.staleLabel(s.at, input.now, input.zone)).filter { it.isNotEmpty() }.joinToString(" · "))
        if (all.isEmpty()) { views.message("Агенты сейчас не работают", launch(context, openUri("projects"))); return views }
        val palette = Palette(context)
        val wide = box.width >= 220
        var budget = box.height - HEADER_DP
        var shown = 0
        for (run in all) {
            val rowHeight = if (run.step.isNotEmpty() && wide) 58 else 46
            val need = rowHeight + if (shown + 1 < all.size) MORE_DP else 0
            if (shown > 0 && budget < need) break
            views.addView(R.id.w_rows, runRow(context, run, input, palette, wide))
            budget -= rowHeight; shown++
        }
        views.more(all.size - shown)
        return views
    }
    private fun runRow(context: Context, run: WidgetModel.Run, input: RenderInput, palette: Palette, wide: Boolean): RemoteViews {
        val row = RemoteViews(context.packageName, R.layout.widget_row_run)
        val open = launch(context, openUri("task", "task" to run.id, "chat" to run.chatId))
        row.setOnClickPendingIntent(R.id.r_root, open)
        row.setImageViewResource(R.id.r_dot, when (run.status) {
            WidgetModel.RunState.WAITING, WidgetModel.RunState.STALLED -> R.drawable.widget_dot_wait
            WidgetModel.RunState.ERROR -> R.drawable.widget_dot_error
            WidgetModel.RunState.DONE -> R.drawable.widget_dot_done
            WidgetModel.RunState.CANCELLED, WidgetModel.RunState.QUEUED -> R.drawable.widget_dot_idle
            WidgetModel.RunState.WORKING -> R.drawable.widget_dot_work
        })
        val mark = when (run.status) { WidgetModel.RunState.DONE -> "✓ "; WidgetModel.RunState.ERROR -> "✗ "; else -> "" }
        row.setTextViewText(R.id.r_title, mark + run.title)
        row.setTextViewText(R.id.r_sub, WidgetModel.runSubtitle(run))
        if (run.status == WidgetModel.RunState.WAITING || run.status == WidgetModel.RunState.STALLED || run.status == WidgetModel.RunState.ERROR)
            palette.text(row, R.id.r_sub, if (run.status == WidgetModel.RunState.ERROR) R.color.widget_danger else R.color.widget_warning)
        if (run.step.isNotEmpty() && wide) { row.setTextViewText(R.id.r_step, run.step); row.setViewVisibility(R.id.r_step, View.VISIBLE) }
        when {
            run.status == WidgetModel.RunState.WAITING -> {
                row.setViewVisibility(R.id.r_open, View.VISIBLE); row.setOnClickPendingIntent(R.id.r_open, open)
            }
            !run.finished && run.startedAt != null -> {
                // Live elapsed time without updates: Chronometer counts from the run's start (elapsedRealtime base).
                val base = SystemClock.elapsedRealtime() - (System.currentTimeMillis() - run.startedAt).coerceAtLeast(0L)
                row.setChronometer(R.id.r_timer, base, null, run.status == WidgetModel.RunState.WORKING)
                row.setViewVisibility(R.id.r_timer, View.VISIBLE)
            }
            run.finished && run.finishedAt != null -> {
                row.setTextViewText(R.id.r_time, WidgetModel.clock(run.finishedAt, input.zone)); row.setViewVisibility(R.id.r_time, View.VISIBLE)
            }
        }
        return row
    }

    // ---- «Сегодня» ------------------------------------------------------------------------------------------------------------------
    private sealed class Line(val height: Int) {
        class Section(val title: String) : Line(24)
        class Item(val views: RemoteViews) : Line(44)
    }
    fun today(context: Context, box: Box, input: RenderInput): RemoteViews {
        val views = frame(context, WidgetModel.header(input.now, input.zone), R.drawable.widget_ic_calendar, launch(context, openUri("home")))
        views.assistantButton(context, null, "Спросить ассистента")
        if (views.gate(context, input)) return views
        val s = input.snapshot!!
        views.subtitle(WidgetModel.staleLabel(s.at, input.now, input.zone))
        val palette = Palette(context)
        val tasks = WidgetModel.tasks(s, input.pending)
        val reminders = WidgetModel.reminders(s, input.reminders, input.now, horizonMs = endOfDay(input) - input.now)
        val events = WidgetModel.events(s, input.now, input.zone)
        val groups = listOf(
            "Задачи" to tasks.map { taskRow(context, it, input, palette) },
            "Напоминания" to reminders.map { reminderLine(context, it, input, palette) },
            "Календарь" to events.map { eventRow(context, it, input) },
        ).filter { it.second.isNotEmpty() }
        val total = groups.sumOf { it.second.size }
        if (total == 0) { views.message("На сегодня всё", launch(context, openUri("home"))); return views }
        // Sections only when there is room for them (a 4×2 widget shows plain rows).
        val sections = box.height >= 230 && groups.size > 1
        val lines = groups.flatMap { (title, rows) -> (if (sections) listOf<Line>(Line.Section(title)) else emptyList<Line>()) + rows.map<RemoteViews, Line> { Line.Item(it) } }
        var budget = box.height - HEADER_DP
        var shownItems = 0
        var pendingSection: Line.Section? = null
        for ((index, line) in lines.withIndex()) {
            when (line) {
                is Line.Section -> pendingSection = line
                is Line.Item -> {
                    val need = line.height + (pendingSection?.height ?: 0) + (if (index < lines.lastIndex) MORE_DP else 0)
                    if (shownItems > 0 && budget < need) break
                    pendingSection?.let { views.addView(R.id.w_rows, section(context, it.title)); budget -= it.height; pendingSection = null }
                    views.addView(R.id.w_rows, line.views); budget -= line.height; shownItems++
                }
            }
        }
        views.more(total - shownItems)
        return views
    }
    private fun endOfDay(input: RenderInput): Long =
        java.time.Instant.ofEpochMilli(input.now).atZone(input.zone).toLocalDate().plusDays(1).atStartOfDay(input.zone).toInstant().toEpochMilli()
    private fun section(context: Context, title: String) = RemoteViews(context.packageName, R.layout.widget_row_section).apply { setTextViewText(R.id.s_text, title) }
    private fun item(context: Context, lead: Int, title: String, detail: String, time: String, tap: PendingIntent) =
        RemoteViews(context.packageName, R.layout.widget_row_item).apply {
            setImageViewResource(R.id.i_lead, lead)
            setTextViewText(R.id.i_title, title)
            if (detail.isNotEmpty()) { setTextViewText(R.id.i_detail, detail); setViewVisibility(R.id.i_detail, View.VISIBLE) }
            if (time.isNotEmpty()) { setTextViewText(R.id.i_time, time); setViewVisibility(R.id.i_time, View.VISIBLE) }
            setOnClickPendingIntent(R.id.i_root, tap)
        }
    private fun taskRow(context: Context, t: WidgetModel.Task, input: RenderInput, palette: Palette): RemoteViews {
        val detail = when {
            t.kind == "habit" -> "Привычка"
            t.overdue && t.due != null -> "Просрочено · " + WidgetModel.whenLabel(t.due, input.now, input.zone, allDay = true).removeSuffix(" весь день")
            else -> t.detail
        }
        val tap = if (t.kind == "card") launch(context, openUri("board", "board" to t.boardId)) else launch(context, openUri("home"))
        val row = item(context, if (t.done) R.drawable.widget_ic_check_on else R.drawable.widget_ic_check_off, t.title, detail, "", tap)
        row.setOnClickPendingIntent(R.id.i_lead, toggle(context, t))
        row.setContentDescription(R.id.i_lead, if (t.done) "${t.title}: выполнено, снять отметку" else "${t.title}: отметить выполненной")
        if (t.done) palette.text(row, R.id.i_title, R.color.widget_subtle)
        if (t.overdue && !t.done) palette.text(row, R.id.i_detail, R.color.widget_danger)
        return row
    }
    private fun reminderLine(context: Context, r: WidgetModel.Reminder, input: RenderInput, palette: Palette): RemoteViews {
        val row = item(context, R.drawable.widget_ic_bell, r.title, if (r.snoozed) "Отложено" else "", WidgetModel.whenLabel(r.at, input.now, input.zone), launch(context, openUri("reminders")))
        if (r.at < input.now) palette.text(row, R.id.i_time, R.color.widget_danger)
        return row
    }
    private fun eventRow(context: Context, e: WidgetModel.Event, input: RenderInput) =
        item(context, R.drawable.widget_ic_event, e.title, "", WidgetModel.whenLabel(e.start, input.now, input.zone, e.allDay), launch(context, openUri("calendar")))

    // ---- «Напоминания» -------------------------------------------------------------------------------------------------------------
    fun reminders(context: Context, box: Box, input: RenderInput): RemoteViews {
        val views = frame(context, "Напоминания", R.drawable.widget_ic_bell, launch(context, openUri("reminders")))
        views.assistantButton(context, "Напомни ", "Новое напоминание")
        if (views.gate(context, input)) return views
        val s = input.snapshot!!
        views.subtitle(WidgetModel.staleLabel(s.at, input.now, input.zone))
        val list = WidgetModel.reminders(s, input.reminders, input.now)
        if (list.isEmpty()) { views.message("Нет напоминаний", launch(context, openUri("reminders"))); return views }
        val palette = Palette(context)
        var budget = box.height - HEADER_DP
        var shown = 0
        for ((index, r) in list.withIndex()) {
            val need = (if (box.width < 220) 62 else 48) + if (index < list.lastIndex) MORE_DP else 0
            if (shown > 0 && budget < need) break
            val row = RemoteViews(context.packageName, R.layout.widget_row_reminder)
            row.setTextViewText(R.id.m_title, r.title)
            row.setTextViewText(R.id.m_when, (if (r.snoozed) "отложено · " else "") + WidgetModel.whenLabel(r.at, input.now, input.zone))
            if (r.at < input.now) palette.text(row, R.id.m_when, R.color.widget_danger)
            row.setOnClickPendingIntent(R.id.m_root, launch(context, openUri("reminders")))
            row.setOnClickPendingIntent(R.id.m_done, reminderAct(context, r, "done", 0))
            row.setOnClickPendingIntent(R.id.m_snooze, reminderAct(context, r, "snooze", 60))
            row.setContentDescription(R.id.m_done, "${r.title}: готово")
            row.setContentDescription(R.id.m_snooze, "${r.title}: отложить на час")
            // 2×2: the title needs the room — only «Готово» stays (snooze is in the notification and the app).
            if (box.width < 220) { row.setViewVisibility(R.id.m_snooze, View.GONE); row.setInt(R.id.m_title, "setMaxLines", 2) }
            views.addView(R.id.w_rows, row); budget -= if (box.width < 220) 62 else 48; shown++
        }
        views.more(list.size - shown)
        return views
    }

    // ---- «Ассистент Gora» and «Быстрая заметка» (no private content: never hidden) --------------------------------------------------
    fun mic(context: Context): RemoteViews = RemoteViews(context.packageName, R.layout.widget_mic).apply {
        setOnClickPendingIntent(android.R.id.background, launch(context, assistantUri(null)))
    }
    /** Chip prompts the overlay pre-fills (`assistTakePrefill`); the user dictates the rest. */
    val CHIPS = listOf("Напомнить" to "Напомни ", "Задача" to "Добавь задачу: ", "Позвонить" to "Позвони ")
    fun bar(context: Context, box: Box): RemoteViews = RemoteViews(context.packageName, R.layout.widget_bar).apply {
        setOnClickPendingIntent(R.id.b_mic, launch(context, assistantUri(null)))
        val ids = listOf(R.id.b_chip1, R.id.b_chip2, R.id.b_chip3)
        val room = when { box.width >= 250 -> 3; box.width >= 180 -> 2; box.width >= 120 -> 1; else -> 0 }
        for ((index, id) in ids.withIndex()) {
            val (label, prefill) = CHIPS[index]
            setTextViewText(id, label)
            setViewVisibility(id, if (index < room) View.VISIBLE else View.GONE)
            setOnClickPendingIntent(id, launch(context, assistantUri(prefill)))
        }
    }
    fun note(context: Context): RemoteViews = RemoteViews(context.packageName, R.layout.widget_note).apply {
        setOnClickPendingIntent(R.id.n_new, launch(context, openUri("note")))
        setOnClickPendingIntent(R.id.n_mic, launch(context, assistantUri("Заметка: ")))
    }
}
