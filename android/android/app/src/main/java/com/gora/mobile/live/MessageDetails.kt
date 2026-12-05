package com.gora.mobile.live

import kotlinx.serialization.json.*

/** Display-only progress. No tool chunk is ever an Android action. */
/** [part] is the index of the part in its message (what `chats.getSubChatToolPart` wants), -1 while streaming. */
data class MessageDetail(val id:String,val kind:String,val label:String,val text:String="",val state:String="",val part:Int=-1,val parent:String="")
object MessageDetails {
    fun encode(items:List<MessageDetail>)=JsonArray(items.map { obj("id" to text(it.id),"kind" to text(it.kind),"label" to text(it.label),"text" to text(it.text),"state" to text(it.state),"part" to JsonPrimitive(it.part),"parent" to text(it.parent)) })
    fun decode(value:JsonElement?)=value?.arrayValue()?.map { it.objectValue().let { d-> MessageDetail(d.string("id"),d.string("kind"),d.string("label"),d.optionalString("text") ?: "",d.optionalString("state") ?: "",((d["part"] as? JsonPrimitive)?.takeIf { p-> !p.isString }?.intOrNull) ?: -1,d.optionalStringOrNull("parent") ?: "") } } ?: emptyList()
    fun history(parts:JsonArray):List<MessageDetail> = parts.mapIndexedNotNull { index,element ->
        val d=element as? JsonObject ?: return@mapIndexedNotNull null;val type=d.optionalStringOrNull("type") ?: return@mapIndexedNotNull null
        when {
            type=="reasoning"->MessageDetail("reasoning-$index","reasoning","Рассуждение",(d.optionalStringOrNull("text") ?: "")+(if(d["goraTruncated"] is JsonObject) "\n[…текст обрезан на сервере]" else ""),"complete",index)
            type.startsWith("tool-") || type=="dynamic-tool"->tool(d.optionalStringOrNull("toolCallId") ?: "tool-$index",d,d.optionalStringOrNull("toolName") ?: type.removePrefix("tool-"),d.optionalStringOrNull("state") ?: "received",null,index)
            type=="file" || type=="data-image"->MessageDetail("file-$index","file",d.optionalStringOrNull("filename") ?: "Вложение",state="received")
            type in SILENT_PARTS->null
            // A part type this phone does not know (a newer engine: data-*, source-url, a new tool family): a quiet generic row, never an error.
            else->note(type,d,index)
        }
    }
    /** Parts that carry text or bookkeeping only: the message text is read elsewhere, boundaries and ids are not shown. */
    private val SILENT_PARTS=setOf("text","step-start","start-step","finish-step","finish","start","message-metadata","source")
    /** The generic row of an unknown part: its type as the label («data-routing» → «routing») and one short line of what it carries, if anything. */
    private fun note(type:String,d:JsonObject,index:Int):MessageDetail {
        val line=listOf("title","text","name","filename","url","label","summary").firstNotNullOfOrNull {d.optionalStringOrNull(it)?.trim()?.takeIf {value->value.isNotEmpty()}} ?: ""
        return MessageDetail("part-$index","note",type.removePrefix("data-").ifEmpty {type}.take(80),line.take(300),"complete",index)
    }
    /** One tool part with the full caps (`chats.getSubChatToolPart`): same text layout as in history. */
    fun toolDetail(d:JsonObject,index:Int):MessageDetail=tool(d.optionalStringOrNull("toolCallId") ?: "tool-$index",d,d.optionalStringOrNull("toolName") ?: (d.optionalStringOrNull("type") ?: "tool").removePrefix("tool-"),d.optionalStringOrNull("state") ?: "received",null,index,DisplayMetadata.FULL)
    private fun tool(id:String,d:JsonObject,name:String,state:String,previous:MessageDetail?,part:Int=-1,limits:DisplayMetadata.Limits=DisplayMetadata.INLINE):MessageDetail {
        val sections=mutableListOf<String>()
        val input=d["input"]?.let {"Вход: ${DisplayMetadata.safe(it,limits)}"} ?: previous?.text?.lineSequence()?.firstOrNull {it.startsWith("Вход:")}
        if(input!=null) sections+=input
        // Codex stores its result in `result`, Claude in `output`.
        (d["output"]?.takeIf {it!=JsonNull} ?: d["result"]?.takeIf {it!=JsonNull})?.let {sections+="Результат: ${DisplayMetadata.safe(it,limits)}"}
        d["errorText"]?.let {sections+="Ошибка: ${DisplayMetadata.safe(it,limits)}"}
        if(state.contains("approval")) sections+="Ожидается подтверждение на поддерживаемом серверном клиенте. Телефон не отправлял approval."
        val detail=if(sections.isNotEmpty()) sections.joinToString("\n") else previous?.text.orEmpty()
        // A tool a subagent ran carries its parent's tool call id. Server: the stored part has `parentToolCallId` itself, a live
        // `tool-input-available` chunk has it in `providerMetadata.custom` (`tool-input-start` has none: the id is kept from `previous`).
        val parent=listOf("parentToolCallId","parentToolUseId","parent_tool_use_id").firstNotNullOfOrNull {d.optionalStringOrNull(it)}
            ?: listOf("providerMetadata","callProviderMetadata").firstNotNullOfOrNull {(((d[it] as? JsonObject)?.get("custom")) as? JsonObject)?.optionalStringOrNull("parentToolCallId")}
            ?: previous?.parent ?: ""
        return MessageDetail(id,"tool",name.take(160),detail,state,part,parent.take(160))
    }
    /** A tool that has its result (or failed or is waiting on a person) is never taken back to «input» by a late input chunk. */
    private fun settled(state:String)=state.startsWith("output") || state.contains("error") || state.contains("denied") || state.contains("approval")
    private fun sameGroup(item:MessageDetail,kind:String,base:String)=item.kind==kind && (item.id==base || (item.id.startsWith("$base#") && item.id.substring(base.length+1).all(Char::isDigit)))
    /** The server reuses `reasoning-0` in every step of an API run: a start after a finished block opens the next block under "id#n". */
    private fun nextKey(items:List<MessageDetail>,kind:String,base:String)=items.count { sameGroup(it,kind,base) }.let { if(it==0) base else "$base#$it" }
    private fun replaceAt(items:List<MessageDetail>,index:Int,item:MessageDetail)=items.mapIndexed { i,old -> if(i==index) item else old }
    /** Never throws (2.0.0-beta.62): a chunk it cannot read is skipped, an unknown id is opened. */
    fun apply(items:List<MessageDetail>,chunk:JsonObject):List<MessageDetail> {
        val type=chunk.optionalStringOrNull("type") ?: return items
        if(type==FRAME_TOO_LARGE_CHUNK) {
            val seq=(chunk["seq"] as? JsonPrimitive)?.longOrNull ?: items.size.toLong()
            return items+MessageDetail("too-large-$seq","tool","Шаг пропущен","Шаг слишком большой, чтобы показать его здесь. Полный ответ появится в беседе, когда запуск закончится.","complete")
        }
        if(type.startsWith("reasoning-")) {
            val base=chunk.optionalStringOrNull("id")?.takeIf { it.isNotBlank() } ?: "reasoning"
            val last=items.indexOfLast { sameGroup(it,"reasoning",base) }
            val open=last>=0 && items[last].state!="complete"
            return when(type) {
                "reasoning-start"->if(open) items else items+MessageDetail(nextKey(items,"reasoning",base),"reasoning","Рассуждение",state="streaming")
                "reasoning-delta"->{
                    val delta=chunk.optionalStringOrNull("delta") ?: return items
                    if(!open) items+MessageDetail(nextKey(items,"reasoning",base),"reasoning","Рассуждение",delta.limited(),"streaming")
                    else replaceAt(items,last,items[last].let { it.copy(text=(it.text+delta).limited()) })
                }
                "reasoning-end"->if(last<0) items else replaceAt(items,last,items[last].copy(state="complete"))
                else->items
            }
        }
        if(type.startsWith("tool-")) {
            val id=chunk.optionalStringOrNull("toolCallId")?.takeIf { it.isNotBlank() } ?: return items
            val index=items.indexOfFirst { it.id==id && it.kind=="tool" }
            val previous=items.getOrNull(index)
            val state=type.removePrefix("tool-")
            // A late input chunk for a tool that already has its result changes nothing (it would take the result away).
            if(previous!=null && settled(previous.state) && !settled(state)) return items
            val next=tool(id,chunk,chunk.optionalStringOrNull("toolName") ?: previous?.label ?: "Инструмент",state,previous,limits=DisplayMetadata.LIVE)
            return if(index<0) items+next else replaceAt(items,index,next)
        }
        return items
    }
    private fun String.limited()=if(length>65536) take(65536)+"\n[дальнейшие детали рассуждения ограничены]" else this
    /** The type of the synthetic chunk the socket layer hands over for a live frame above the size cap (ContractV1.oversizeEvent). */
    const val FRAME_TOO_LARGE_CHUNK="gora-frame-too-large"
}
