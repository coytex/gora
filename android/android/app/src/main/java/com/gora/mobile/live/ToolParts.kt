package com.gora.mobile.live

import kotlinx.serialization.json.*

/** [truncated]: the server cut a field of this part at its own limit (262144 bytes of text). */
data class ToolPartResult(val detail:MessageDetail,val truncated:Boolean)

/** `chats.getSubChatToolPart` answer → one tool detail with the full redaction caps. Display only. */
object ToolParts {
    fun parse(value:JsonElement,partIndex:Int):ToolPartResult {
        if(value==JsonNull) throw ProtocolFailure("TOOL_PART_NOT_FOUND")
        val d=value.objectValue()
        val part=(d["part"] as? JsonObject) ?: throw ProtocolFailure("TOOL_PART_NOT_FOUND")
        val type=part.optionalString("type") ?: ""
        if(!(type.startsWith("tool-") || type=="dynamic-tool")) throw ProtocolFailure("TOOL_PART_NOT_FOUND")
        val truncated=(d["truncated"] as? JsonPrimitive)?.booleanOrNull ?: false
        return ToolPartResult(MessageDetails.toolDetail(part,partIndex),truncated)
    }
}
