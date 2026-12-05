package com.gora.mobile.native.waiting

import android.content.Context
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** What survives a restart: ids already announced / held for the morning, and the quiet-hours setting (default on, 23:00–08:00). */
object WaitingStore {
    private const val PREFS = "gora_waiting"
    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun set(context: Context, key: String): Set<String> = HashSet(prefs(context).getStringSet(key, emptySet()) ?: emptySet())

    fun notified(context: Context) = set(context, "notified")
    fun held(context: Context) = set(context, "held")
    fun save(context: Context, notified: Set<String>, held: Set<String>) {
        prefs(context).edit().putStringSet("notified", HashSet(notified)).putStringSet("held", HashSet(held)).apply()
    }
    fun clear(context: Context) { prefs(context).edit().remove("notified").remove("held").apply() }

    fun quiet(context: Context): QuietHours {
        val p = prefs(context); val d = QuietHours()
        return QuietHours(p.getBoolean("quietEnabled", d.enabled), p.getInt("quietStart", d.startMinute), p.getInt("quietEnd", d.endMinute)).normalized()
    }
    fun setQuiet(context: Context, quiet: QuietHours) {
        val q = quiet.normalized()
        prefs(context).edit().putBoolean("quietEnabled", q.enabled).putInt("quietStart", q.startMinute).putInt("quietEnd", q.endMinute).apply()
    }
    fun quietJson(context: Context): String {
        val q = quiet(context)
        return JsonObject(mapOf("enabled" to JsonPrimitive(q.enabled), "startMinute" to JsonPrimitive(q.startMinute), "endMinute" to JsonPrimitive(q.endMinute))).toString()
    }
}
