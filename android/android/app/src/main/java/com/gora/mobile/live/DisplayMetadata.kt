package com.gora.mobile.live

import kotlinx.serialization.json.*

/** Redacting renderer for tool input/output shown in message details (secrets never reach JS). Split out of SafeMarkdown. */
object DisplayMetadata {
    /** Caps of one rendered value; all four move together (a bigger string cap alone is cut again by [total]). */
    data class Limits(val string:Int,val total:Int,val keys:Int,val items:Int)
    /** Inline in the chat stream and history pages: the sheet shows what fits, «Загрузить полностью» fetches the rest. */
    val INLINE=Limits(string=16384,total=32768,keys=64,items=64)
    /** The live stream (not compacted, a detail is re-sent on every bridge event, and a streamed step has no part index to load in full): the old 8 KB per field. History reload then shows [INLINE]. */
    val LIVE=Limits(string=8192,total=16384,keys=64,items=32)
    /** One tool part fetched on demand (the server already cuts each field at 256 KiB). */
    val FULL=Limits(string=262144,total=786432,keys=64,items=256)
    private val secretKey=Regex("(?i).*(token|secret|password|authorization|cookie|api.?key|base64|credential|private|path|cwd).* ".trim())
    /** A file path the agent works on is what the action log is about; host paths in a command line are shown anyway. */
    private val fileKey=Regex("(?i)^(file_?path|path|notebook_?path)$")
    fun safe(value:JsonElement,limits:Limits=INLINE):String {
        fun redact(d:JsonElement,depth:Int):JsonElement {
            if(depth>6) return text("[ограничена глубина]")
            return when(d) {
                is JsonObject->JsonObject(d.entries.take(limits.keys).associate {(k,v)->k to if(secretKey.matches(k) && !fileKey.matches(k)) text("[скрыто]") else redact(v,depth+1)})
                is JsonArray->JsonArray(d.take(limits.items).map {redact(it,depth+1)})
                is JsonPrimitive->if(d.isString) {
                    val encoded=d.content
                    val nested=if(encoded.length<=limits.string && (encoded.startsWith("{") || encoded.startsWith("["))) try{Json.parseToJsonElement(encoded)}catch(_:Exception){null} else null
                    if(nested is JsonObject || nested is JsonArray) redact(nested,depth+1) else text(encoded.replace(Regex("""(?i)Bearer\s+[^\s"']+"""),"Bearer [скрыто]")
                        .replace(Regex("""(?im)\b(Authorization|Proxy-Authorization|Cookie|Set-Cookie)\s*:[^\r\n]+"""),"$1: [скрыто]")
                        .replace(Regex("""(?i)((?:token|api[_-]?key|password|secret)["']?\s*[:=]\s*["']?)[^"'\s,;}]+"""),"$1[скрыто]").take(limits.string))
                } else d
            }
        }
        val out=redact(value,0).toString()
        return if(out.length>limits.total) out.take(limits.total)+"\n[детали ограничены]" else out
    }
}
