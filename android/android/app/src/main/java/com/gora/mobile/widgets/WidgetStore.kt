package com.gora.mobile.widgets

import android.content.Context
import kotlinx.serialization.json.*

/**
 * Local widget cache (SharedPreferences `gora_widgets`, app-private, excluded from backups like every pref of the app):
 * the last snapshot published by JS, checkbox taps waiting for the server, the privacy switch and dedupe keys for agent
 * notifications. Widgets never touch the network; everything they show comes from here.
 */
object WidgetStore {
    private const val PREFS = "gora_widgets"
    private const val SNAPSHOT = "snapshot"
    private const val PENDING = "pending"
    private const val SHOW_CONTENT = "showContent"
    private const val NOTIFIED = "notified"
    private const val OWNER = "account"
    private val lock = Any()

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun snapshotJson(context: Context): String? = prefs(context).getString(SNAPSHOT, null)
    fun snapshot(context: Context): WidgetModel.Snapshot? = WidgetModel.parse(snapshotJson(context))
    /** Validates before storing: a snapshot the widgets cannot read is rejected (IllegalArgumentException → INVALID_INPUT). */
    fun saveSnapshot(context: Context, json: String) = synchronized(lock) {
        require(json.length <= 256_000 && WidgetModel.parse(json) != null)
        val account = WidgetModel.accountOf(json)
        val edit = prefs(context).edit().putString(SNAPSHOT, json)
        // B-03: the snapshot changes hands (another server/account): taps queued for the old one and its notification keys do not follow.
        if (account != null && account != owner(context)) {
            edit.putString(OWNER, account).remove(NOTIFIED)
            edit.putString(PENDING, WidgetModel.pendingJson(WidgetModel.pendingFor(pending(context), account)))
        } else if (account == null) edit.remove(OWNER)
        edit.apply()
    }
    /** The account the stored snapshot belongs to (null: unknown / nothing stored). */
    fun owner(context: Context): String? = prefs(context).getString(OWNER, null)
    /** Unpaired / revoked: nothing private may stay on the home screen. */
    fun clear(context: Context) = synchronized(lock) { prefs(context).edit().remove(SNAPSHOT).remove(PENDING).remove(NOTIFIED).remove(OWNER).apply() }

    // ---- queued checkbox taps -------------------------------------------------------------------------------------------------------
    fun pending(context: Context): List<WidgetModel.PendingOp> = WidgetModel.parsePending(prefs(context).getString(PENDING, null))
    fun addPending(context: Context, ops: List<WidgetModel.PendingOp>) = synchronized(lock) {
        prefs(context).edit().putString(PENDING, WidgetModel.pendingJson(WidgetModel.mergePending(pending(context), ops))).apply()
    }
    /** Returns every queued op and empties the queue (JS applies them, failures come back through [addPending] keeping their age). */
    fun takePending(context: Context): String = synchronized(lock) {
        val ops = pending(context)
        prefs(context).edit().remove(PENDING).apply()
        WidgetModel.pendingJson(ops)
    }

    // ---- privacy ------------------------------------------------------------------------------------------------------------------
    /** «Показывать содержимое на виджетах» (default on). Off: widgets show «Скрыто» while the Gora session is locked. */
    fun showContent(context: Context) = prefs(context).getBoolean(SHOW_CONTENT, true)
    fun setShowContent(context: Context, on: Boolean) { prefs(context).edit().putBoolean(SHOW_CONTENT, on).apply() }

    // ---- agent notification dedupe -------------------------------------------------------------------------------------------------
    /** true the first time [key] is seen (kept: the last 200 keys). */
    fun markNotified(context: Context, key: String): Boolean = synchronized(lock) {
        val seen = try { Json.parseToJsonElement(prefs(context).getString(NOTIFIED, null) ?: "[]").jsonArray.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } } catch (_: Exception) { emptyList() }
        if (key in seen) return false
        prefs(context).edit().putString(NOTIFIED, JsonArray((seen + key).takeLast(200).map { JsonPrimitive(it) }).toString()).apply()
        true
    }

    // ---- reminder state written by ReminderNotifications (Готово / Отложить from a notification or a widget) ----------------------------
    /** Reads ReminderNotifications' `handled` map and its local snoozed items (prefs `gora_reminders`, keys `handled` / `local`). */
    fun reminderOverrides(context: Context): WidgetModel.ReminderOverrides {
        val p = context.getSharedPreferences("gora_reminders", Context.MODE_PRIVATE)
        return overridesOf(p.getString("handled", null), p.getString("local", null))
    }
    internal fun overridesOf(handledJson: String?, localJson: String?): WidgetModel.ReminderOverrides {
        val handled = try { Json.parseToJsonElement(handledJson ?: "{}").jsonObject.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.longOrNull?.let { k to it } }.toMap() } catch (_: Exception) { emptyMap() }
        val snoozed = HashMap<String, Long>()
        try {
            for (el in Json.parseToJsonElement(localJson ?: "[]").jsonArray) {
                val o = el as? JsonObject ?: continue
                val kind = (o["kind"] as? JsonPrimitive)?.contentOrNull ?: continue
                val id = (o["id"] as? JsonPrimitive)?.contentOrNull ?: continue
                val at = (o["at"] as? JsonPrimitive)?.longOrNull ?: continue
                val ref = "$kind:$id"
                snoozed[ref] = maxOf(snoozed[ref] ?: 0L, at)
            }
        } catch (_: Exception) {}
        return WidgetModel.ReminderOverrides(handled, snoozed)
    }
}
