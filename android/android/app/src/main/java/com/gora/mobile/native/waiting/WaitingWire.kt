package com.gora.mobile.native.waiting

import kotlinx.serialization.json.*

/** Parsing of what the server sends (pure, JVM-tested). Tolerant: a malformed item is skipped, a malformed snapshot is null. */
object WaitingWire {
    private fun JsonObject.text(name: String) = (get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content ?: ""
    private fun JsonObject.long(name: String) = (get(name) as? JsonPrimitive)?.takeIf { !it.isString }?.let { it.longOrNull ?: it.doubleOrNull?.toLong() } ?: 0L

    /** `waiting.onChange` event: `{seq, blocked, items:[{kind,id,chatId,projectName,title,summary,madeUpPending,blocks,createdAt}]}`. */
    fun snapshot(data: JsonElement?): WaitingSnapshot? {
        val root = data as? JsonObject ?: return null
        val array = root["items"] as? JsonArray ?: return null
        val items = array.mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val kind = o.text("kind").takeIf { it == "result" || it == "question" } ?: return@mapNotNull null
            val id = o.text("id").takeIf { it.isNotEmpty() && it.length <= 200 } ?: return@mapNotNull null
            WaitingEntry(kind, id, o.text("chatId"), o.text("projectName"), o.text("title"), o.text("summary"),
                o.long("madeUpPending").toInt(), o.long("blocks").toInt(), o.long("createdAt"))
        }
        return WaitingSnapshot(root.long("seq"), root.long("blocked").toInt(), items)
    }

    /** A decision's answer: `{ok:true}` / `{ok:false, code}`; anything without `ok:false` counts as done. Returns (ok, code). */
    fun decision(result: JsonElement?): Pair<Boolean, String?> {
        val o = result as? JsonObject ?: return true to null
        val ok = (o["ok"] as? JsonPrimitive)?.booleanOrNull
        return if (ok == false) false to o.text("code").ifEmpty { null } else true to null
    }
}
