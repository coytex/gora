package com.gora.mobile.live

import kotlinx.serialization.json.*
import java.util.UUID

interface TurnInputAdapter {
    fun supports(providerId:String):Boolean
    fun prepare(selection:ChatSelection,subChat:ServerSubChat,message:String):JsonObject
}
/** Minimal text turn matching exported server v1 Claude/Codex/ACP input schemas.
 * Provider names discriminate real server schemas; model IDs only come from the live catalog.
 */
object VerifiedProviderTurnAdapter:TurnInputAdapter {
    override fun supports(providerId:String)=providerId in setOf("codex","claude-code","opencode","qwen","cursor","kimi") ||
        providerId.matches(Regex("acp:[a-z0-9][a-z0-9-]{0,62}")) ||
        providerId.matches(Regex("openai:[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}"))
    fun prepareDocument(selection:ChatSelection,subChat:ServerSubChat,message:String,page:DocumentPage?,hasImages:Boolean=false):JsonObject {
        val kind=subChat.context?.chatKind
        if(kind=="document") {
            if(page==null || page.spaceId!=subChat.context.documentSpaceId) throw ProtocolFailure("DOCUMENT_CONTEXT_REQUIRED")
            val input=prepareText(selection,subChat,message,hasImages)
            return JsonObject(input+("documentContext" to JsonObject(page.contextSnapshot(UUID.randomUUID().toString())+("includeConversationHistory" to JsonPrimitive(true)))))
        }
        if(page!=null) throw ProtocolFailure("DOCUMENT_CONVERSATION_REQUIRED")
        return prepareText(selection,subChat,message,hasImages)
    }
    override fun prepare(selection:ChatSelection,subChat:ServerSubChat,message:String)=prepareText(selection,subChat,message,false)
    private fun prepareText(selection:ChatSelection,subChat:ServerSubChat,message:String,hasImages:Boolean):JsonObject {
        if(!supports(selection.providerId)) throw ProtocolFailure("INPUT_SCHEMA_UNAVAILABLE")
        if(subChat.id!=selection.subChatId || subChat.chatId!=selection.chatId) throw ProtocolFailure("CHAT_IDENTITY_MISMATCH")
        if(message.isBlank() && !hasImages) throw ProtocolFailure("EMPTY_TURN")
        val context=subChat.context ?: throw ProtocolFailure("SERVER_WORKING_PATH_REQUIRED")
        if(selection.providerId.startsWith("openai:")) {
            // .78 resolves and revalidates cwd against DB. Never copy coding session/path fields.
            if(selection.modelId.isBlank() || selection.modelId.length>500 || selection.modelId!=selection.modelId.trim()) throw ProtocolFailure("MODEL_REQUIRED")
            if(context.mode !in setOf("plan","agent")) throw ProtocolFailure("SERVER_TURN_CONTEXT_INVALID")
            return obj("chatId" to text(selection.chatId),"subChatId" to text(selection.subChatId),
                "runId" to text(UUID.randomUUID().toString()),"model" to text(selection.modelId),"prompt" to text(message),"mode" to text(context.mode))
        }
        // Do not guess desktop workingDir resolution or silently execute in the wrong server folder.
        if(!context.workingDir.isNullOrBlank()) throw ProtocolFailure("SUBCHAT_WORKING_DIRECTORY_UNSUPPORTED")
        if(!context.cwd.startsWith("/") || context.mode !in setOf("plan","agent")) throw ProtocolFailure("SERVER_TURN_CONTEXT_INVALID")
        val fields=linkedMapOf<String,JsonElement>("chatId" to text(selection.chatId),"subChatId" to text(selection.subChatId),
            "prompt" to text(message),"cwd" to text(context.cwd),"mode" to text(context.mode))
        // Empty local selection means catalog-advertised provider default, never a fabricated wire model.
        if(selection.modelId.isNotEmpty()) fields["model"]=text(selection.modelId)
        context.projectPath?.takeIf { it.isNotBlank() }?.let { fields["projectPath"]=text(it) }
        if(selection.providerId!="claude-code") fields["runId"]=text(UUID.randomUUID().toString())
        // 2.0.0-beta.9: keep the conversation. Only a real switch from another provider starts a fresh session; a sub-chat
        // with no recorded provider (the hub, desktop-made chats) or a model change within the same provider resumes, and the
        // server hands the transcript over when it cannot resume (forceNewSession would drop the whole history: «да» → «какое да?»).
        val recorded=context.provider?.takeIf { it.isNotBlank() }
        if(recorded!=null && recorded!=selection.providerId) fields["forceNewSession"]=JsonPrimitive(true)
        else if(recorded==selection.providerId && !context.sessionId.isNullOrBlank()) fields["sessionId"]=text(context.sessionId)
        return JsonObject(fields)
    }
}
