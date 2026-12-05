package com.gora.mobile.widgets

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.gora.mobile.AssistantActivity
import com.gora.mobile.MainActivity
import com.gora.mobile.NativeEvents
import com.gora.mobile.R
import com.gora.mobile.native.OwnerRuntime
import com.gora.mobile.native.ReminderNotifications
import kotlinx.serialization.json.*
import java.time.ZoneId
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** The widget kinds, their provider classes and the size used before the launcher reports one. */
enum class WidgetKind(val provider: Class<out AppWidgetProvider>, val defaultBox: Box) {
    RUNS(RunsWidget::class.java, Box(250, 180)),
    TODAY(TodayWidget::class.java, Box(250, 180)),
    MIC(MicWidget::class.java, Box(57, 57)),
    BAR(AssistBarWidget::class.java, Box(250, 57)),
    REMINDERS(RemindersWidget::class.java, Box(180, 180)),
    NOTE(NoteWidget::class.java, Box(130, 57)),
}

/** Re-renders widgets from the local cache. Safe from any thread; never touches the network. */
object Widgets {
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "gora-widgets").apply { isDaemon = true } }

    /** The Gora session is unlocked (live client in this process). A process started by a widget broadcast is always locked. */
    fun unlocked(): Boolean = OwnerRuntime.peek()?.session?.client != null

    private fun input(context: Context) = RenderInput(
        WidgetStore.snapshot(context), WidgetStore.pending(context), WidgetStore.reminderOverrides(context),
        hidden = !WidgetStore.showContent(context) && !unlocked(), now = System.currentTimeMillis(), zone = ZoneId.systemDefault(),
    )
    private fun box(manager: AppWidgetManager, id: Int, kind: WidgetKind): Box {
        val o = try { manager.getAppWidgetOptions(id) } catch (_: Exception) { null }
        val w = o?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)?.takeIf { it > 0 } ?: kind.defaultBox.width
        val h = o?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)?.takeIf { it > 0 } ?: kind.defaultBox.height
        return Box(w, h)
    }

    fun render(context: Context, manager: AppWidgetManager, kind: WidgetKind, ids: IntArray) {
        if (ids.isEmpty()) return
        val data = if (kind == WidgetKind.MIC || kind == WidgetKind.BAR || kind == WidgetKind.NOTE) null else input(context)
        for (id in ids) {
            val box = box(manager, id, kind)
            val views = try {
                when (kind) {
                    WidgetKind.RUNS -> WidgetRender.runs(context, box, data!!)
                    WidgetKind.TODAY -> WidgetRender.today(context, box, data!!)
                    WidgetKind.REMINDERS -> WidgetRender.reminders(context, box, data!!)
                    WidgetKind.MIC -> WidgetRender.mic(context)
                    WidgetKind.BAR -> WidgetRender.bar(context, box)
                    WidgetKind.NOTE -> WidgetRender.note(context)
                }
            } catch (_: Exception) { continue }
            try { manager.updateAppWidget(id, views) } catch (_: Exception) {}
        }
    }
    fun ids(context: Context, kind: WidgetKind): IntArray =
        try { AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, kind.provider)) } catch (_: Exception) { IntArray(0) }
    fun refresh(context: Context, vararg kinds: WidgetKind) {
        val app = context.applicationContext
        val manager = try { AppWidgetManager.getInstance(app) } catch (_: Exception) { return }
        for (kind in kinds) render(app, manager, kind, ids(app, kind))
    }
    /** Every data widget (the assistant/note widgets have nothing to refresh). */
    fun refreshAll(context: Context) = refresh(context, WidgetKind.RUNS, WidgetKind.TODAY, WidgetKind.REMINDERS)
    fun refreshAsync(context: Context) { val app = context.applicationContext; io.execute { try { refreshAll(app) } catch (_: Exception) {} } }
    fun async(block: () -> Unit) { io.execute { try { block() } catch (_: Exception) {} } }
}

/** Shared provider: the system's own update (updatePeriodMillis, boot, resize) re-reads the cache. */
abstract class GoraWidgetProvider(private val kind: WidgetKind) : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        Widgets.render(context, manager, kind, ids)
        // A widget just added (or a stale cache) while the app runs connected: ask JS for a fresh snapshot. No-op without JS.
        if (kind != WidgetKind.MIC && kind != WidgetKind.BAR && kind != WidgetKind.NOTE &&
            (WidgetStore.snapshot(context)?.at ?: 0L) < System.currentTimeMillis() - WidgetModel.STALE_MS) NativeEvents.emit("widgetsPending", "{}")
    }
    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) = Widgets.render(context, manager, kind, intArrayOf(id))
}
class RunsWidget : GoraWidgetProvider(WidgetKind.RUNS)
class TodayWidget : GoraWidgetProvider(WidgetKind.TODAY)
class MicWidget : GoraWidgetProvider(WidgetKind.MIC)
class AssistBarWidget : GoraWidgetProvider(WidgetKind.BAR)
class RemindersWidget : GoraWidgetProvider(WidgetKind.REMINDERS)
class NoteWidget : GoraWidgetProvider(WidgetKind.NOTE)

/**
 * Data-changing widget taps (not exported). `op=task`: a checkbox — queued for JS (`widgetsTakePending`) and shown checked at once.
 * `op=reminder`: Готово / Отложить through ReminderNotifications.act, which already works offline (local re-schedule + its own queue
 * flushed on connect).
 */
class WidgetActionReceiver : BroadcastReceiver() {
    companion object { const val ACTION = "com.gora.mobile.WIDGET_ACTION" }
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext
        when (intent.getStringExtra("op")) {
            "task" -> {
                val kind = intent.getStringExtra("kind")?.takeIf { it == "card" || it == "habit" } ?: return
                val id = intent.getStringExtra("id")?.takeIf { it.isNotEmpty() } ?: return
                val pending = goAsync()
                Widgets.async {
                    try {
                        WidgetStore.addPending(app, listOf(WidgetModel.PendingOp(kind, id, intent.getBooleanExtra("done", true), intent.getStringExtra("date"), System.currentTimeMillis(), WidgetStore.owner(app))))
                        Widgets.refresh(app, WidgetKind.TODAY)
                        NativeEvents.emit("widgetsPending", "{}")
                    } finally { pending.finish() }
                }
            }
            "reminder" -> {
                val id = intent.getStringExtra("id")?.takeIf { it.isNotEmpty() } ?: return
                val act = intent.getStringExtra("act")?.takeIf { it == "done" || it == "snooze" } ?: return
                val item = JsonObject(mapOf("kind" to JsonPrimitive("reminder"), "id" to JsonPrimitive(id), "title" to JsonPrimitive(intent.getStringExtra("title") ?: ""),
                    "notes" to JsonPrimitive(intent.getStringExtra("notes") ?: ""), "at" to JsonPrimitive(intent.getLongExtra("at", System.currentTimeMillis())))).toString()
                val minutes = intent.getIntExtra("minutes", 60)
                val pending = goAsync()
                val done = AtomicBoolean(false)
                val main = Handler(Looper.getMainLooper())
                // act() records the local state first and then may wait on the server: refresh optimistically and again when it returns.
                ReminderNotifications.runAsync {
                    try { ReminderNotifications.act(app, item, act, minutes) }
                    finally { Widgets.refreshAsync(app); NativeEvents.emit("widgetsPending", "{}"); if (done.compareAndSet(false, true)) pending.finish() }
                }
                main.postDelayed({ Widgets.refreshAsync(app) }, 400)
                // The broadcast must not outlive its budget even if the server call hangs; the work itself continues.
                main.postDelayed({ if (done.compareAndSet(false, true)) pending.finish() }, 8_000)
            }
        }
    }
}

/**
 * Trampoline for widget taps that open UI (not exported, no display). `gora-widget://assistant[?prefill=…]` opens the overlay already
 * listening (same intent as the wake word: extra wake=true) with an optional prompt prefix; `gora-widget://open/<target>?…` records the
 * target for JS (`widgetsTakeOpen` / event `widgetOpen`) and brings Gora to the front.
 */
class WidgetLaunchActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        try { WidgetsBridge.launch(this, intent?.data) } catch (_: Exception) {}
        finish()
        @Suppress("DEPRECATION") overridePendingTransition(0, 0)
    }
}

/** JS-facing operations (GoraNativeModule `widgets*`, `assistTakePrefill`) and the launch/prefill hand-off. */
object WidgetsBridge {
    private const val PREFILL_TTL_MS = 60_000L
    @Volatile private var prefill: Pair<String, Long>? = null
    @Volatile private var open: String? = null
    private val attached = AtomicBoolean(false)

    /** Session lock/unlock changes what a hidden widget may show: re-render on both (hooks run off the UI; rendering is cheap). */
    fun attach(context: Context) {
        if (!attached.compareAndSet(false, true)) return
        val app = context.applicationContext
        val session = OwnerRuntime.get(app).session
        session.onConnect { Widgets.refreshAsync(app) }
        session.onDisconnect { Widgets.refreshAsync(app) }
    }
    fun publish(context: Context, json: String) { attach(context); WidgetStore.saveSnapshot(context, json); Widgets.refreshAll(context) }
    fun clear(context: Context) { WidgetStore.clear(context); Widgets.refreshAll(context) }
    fun takePending(context: Context): String = WidgetStore.takePending(context)
    /** Puts ops JS could not apply yet back into the queue (newer taps on the same item win). */
    fun restorePending(context: Context, json: String) { WidgetStore.addPending(context, WidgetModel.parsePending(json)); Widgets.refresh(context, WidgetKind.TODAY) }
    fun setShowContent(context: Context, on: Boolean): String { WidgetStore.setShowContent(context, on); Widgets.refreshAll(context); return status(context) }
    fun status(context: Context): String {
        val installed = JsonObject(WidgetKind.values().associate { it.name.lowercase() to JsonPrimitive(Widgets.ids(context, it).size) })
        val at = WidgetStore.snapshot(context)?.at
        return JsonObject(mapOf("account" to (WidgetStore.owner(context)?.let { JsonPrimitive(it) } ?: JsonNull), "installed" to installed, "showContent" to JsonPrimitive(WidgetStore.showContent(context)),
            "publishedAt" to (at?.let { JsonPrimitive(it) } ?: JsonNull), "pending" to JsonPrimitive(WidgetStore.pending(context).size))).toString()
    }

    /** Prompt prefix from a chip («Напомни », «Добавь задачу: », «Позвони », «Заметка: »); read once, expires after a minute. */
    /** The overlay intent's `prefill` extra (widget trampoline, QA): only pre-types the input, never sends. */
    fun offerPrefill(text: String?) { text?.take(200)?.takeIf { it.isNotBlank() }?.let { prefill = it to System.currentTimeMillis() } }
    fun takePrefill(): String? = prefill?.takeIf { System.currentTimeMillis() - it.second < PREFILL_TTL_MS }?.first.also { prefill = null }
    /** What a widget asked the main app to show (JSON {target,task?,chat?,board?}); read once. */
    fun takeOpen(): String? = open.also { open = null }

    fun launch(activity: Activity, data: Uri?) {
        if (data == null || data.scheme != "gora-widget") return
        when (data.authority) {
            "assistant" -> {
                val text = data.getQueryParameter("prefill")?.take(200)?.takeIf { it.isNotBlank() }
                prefill = text?.let { it to System.currentTimeMillis() }
                com.gora.mobile.assistant.AssistFiles.clear(activity)
                activity.startActivity(Intent(activity, AssistantActivity::class.java).putExtra("wake", true).apply { text?.let { putExtra("prefill", it) } }
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
            }
            "open" -> {
                val target = data.pathSegments.firstOrNull()?.takeIf { it in setOf("app", "home", "projects", "task", "board", "reminders", "calendar", "note") } ?: "app"
                val fields = linkedMapOf<String, JsonElement>("target" to JsonPrimitive(target))
                for (key in listOf("task", "chat", "board")) data.getQueryParameter(key)?.take(120)?.let { fields[key] = JsonPrimitive(it) }
                val json = JsonObject(fields).toString()
                open = json
                NativeEvents.emit("widgetOpen", json)
                activity.startActivity(Intent(activity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            }
        }
    }
}

/**
 * «Агент закончил» / «Нужно подтверждение» notifications, posted only from JS live data while the app is connected
 * (`widgetsNotify`). Channel `agents` (default importance, silent); each key is posted once.
 */
object AgentNotifications {
    const val CHANNEL = "agents"
    fun post(context: Context, json: String): Int {
        val items = (Json.parseToJsonElement(json) as? JsonArray ?: throw IllegalArgumentException()).mapNotNull { it as? JsonObject }.take(10)
        val manager = context.getSystemService(NotificationManager::class.java) ?: return 0
        if (!manager.areNotificationsEnabled()) return 0
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Агенты", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Агент закончил работу или ждёт подтверждения"; setSound(null, null); enableVibration(false)
        })
        var posted = 0
        for (o in items) {
            fun s(name: String) = (o[name] as? JsonPrimitive)?.takeIf { it.isString }?.content?.take(200)
            val key = s("key") ?: continue
            val id = s("id") ?: continue
            val status = WidgetModel.state(s("status"))
            if (!WidgetStore.markNotified(context, key)) continue
            val title = when (status) {
                WidgetModel.RunState.WAITING -> "Нужно подтверждение"
                WidgetModel.RunState.ERROR -> "Агент завершился с ошибкой"
                WidgetModel.RunState.DONE -> "Агент закончил"
                else -> continue
            }
            val text = listOfNotNull(s("title"), s("project")?.takeIf { it.isNotBlank() }).joinToString(" · ")
            val open = WidgetRender.launch(context, WidgetRender.openUri("task", "task" to id, "chat" to s("chatId")))
            val redacted = Notification.Builder(context, CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle(title).setContentText("Gora").build()
            val note = Notification.Builder(context, CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle(title).setContentText(text)
                .setContentIntent(open).setAutoCancel(true).setCategory(if (status == WidgetModel.RunState.WAITING) Notification.CATEGORY_REMINDER else Notification.CATEGORY_STATUS)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(redacted).setGroup("gora-agents").build()
            try { manager.notify("agent:$id".hashCode(), note); posted++ } catch (_: SecurityException) {}
        }
        return posted
    }
}
