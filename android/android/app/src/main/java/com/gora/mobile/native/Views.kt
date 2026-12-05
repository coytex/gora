package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*

/** JSON projections matching src/contracts/types.ts (SessionView, ChatView, DraftView). Strings only; no tokens, keys, journals or file bytes. */
object Views {
    const val maxHistory=200
    private fun str(v:String?):JsonElement=v?.let(::JsonPrimitive) ?: JsonNull
    fun enrollment(e:EnrollmentInfo)=obj("id" to text(e.id),"server" to text(e.server),"profile" to text(e.profile),"device" to text(e.device),"active" to JsonPrimitive(e.active),"host" to text(e.host))
    fun enrollments(list:List<EnrollmentInfo>)=JsonArray(list.map(::enrollment))
    fun pendingKey(k:PendingEnrollmentKey)=obj("wizardId" to text(k.wizardId),"keyId" to text(k.keyId),"publicKey" to text(k.publicKey))
    fun phase(s:OwnerState,connecting:Boolean,knownEnrollments:Int):String = when {
        s.connected->"connected"
        s.problem in authFailures->"denied"
        s.problem?.startsWith("DEVICE_REVOKED")==true->"notEnrolled"
        connecting->"connecting"
        knownEnrollments>0->"locked"
        else->"notEnrolled"
    }
    fun session(s:OwnerState,busy:Boolean,connecting:Boolean,restoring:Boolean,deviceSecure:Boolean,hint:SessionHint,offline:Boolean=false):JsonObject {
        val count=if(s.enrollments.isNotEmpty()) s.enrollments.size else hint.enrollments
        return obj(
            "phase" to text(phase(s,connecting,count)),"busy" to JsonPrimitive(busy),
            "problem" to str(if(s.connected) null else s.problem),"notice" to str(s.notice),
            "identity" to (s.identity?.let {obj("serverId" to text(it.serverId),"profileId" to text(it.profileId),"deviceId" to text(it.deviceId))} ?: JsonNull),
            "serverLabel" to text(s.serverLabel.ifEmpty {hint.label}),
            "enrollmentsCount" to JsonPrimitive(count),
            "activeEnrollmentId" to str(s.enrollments.find {it.active}?.id ?: hint.activeId),
            "publicKey" to (if(s.connected) str(s.publicKey.ifEmpty {null}) else JsonNull),
            "pendingEnrollmentKey" to (s.pendingEnrollmentKey?.let(::pendingKey) ?: JsonNull),
            "deviceSecure" to JsonPrimitive(deviceSecure),"restoring" to JsonPrimitive(restoring),"offline" to JsonPrimitive(offline),
        )
    }
    fun detail(d:MessageDetail)=obj("id" to text(d.id),"kind" to text(d.kind),"label" to text(d.label),"text" to text(d.text),"state" to text(d.state),"part" to JsonPrimitive(d.part),"parent" to text(d.parent))
    fun message(m:TranscriptMessage)=obj("id" to text(m.id),"role" to text(m.role),"text" to text(m.text),"details" to JsonArray(m.details.map(::detail)),"at" to text(m.at))
        .let { base -> m.metadata?.let { JsonObject(base+("metadata" to it)) } ?: base }
    fun context(p:DocumentPage)=obj("id" to text(p.id),"spaceId" to text(p.spaceId),"title" to text(p.title),"revision" to JsonPrimitive(p.revision))
    fun draft(d:ComposerDraft):JsonObject=obj("revision" to text(d.revision),"message" to text(d.message),"context" to (d.context?.let(::context) ?: JsonNull),
        "images" to JsonArray(d.images.map {obj("name" to text(it.name),"mime" to text(it.mime),"size" to JsonPrimitive(it.size),"sha256" to text(it.sha256))}))
    fun role(s:OwnerState)=when {
        s.isHub->"hub"
        s.selectedChatKind=="document"->"document"
        s.selectedChatKind=="project"->"orchestrator"
        s.selectedChatKind=="task"->"task"
        // A Gora agent's own conversation (`chats.kind = "agent"`): an ordinary workspace chat for the phone (the server adds the agent's brief to the turn).
        else->"workspace"
    }
    /** Why Send is unavailable, as an ErrorCode the JS dictionary can render; null when sending is possible or merely busy. */
    fun unavailableReason(s:OwnerState,adapter:TurnInputAdapter=VerifiedProviderTurnAdapter):String? {
        if(s.canSend) return null
        if(!s.connected) return "LOCKED"
        // An opened chat the server holds without any sub-chat (a task, a project or a document chat never started): an explicit empty state, never a composer stuck on «Открываем…».
        if(s.selectedChat!=null && s.selectedSubChat==null && s.subChats.isEmpty()) return "SUBCHAT_EMPTY"
        if(s.selectedChat==null || s.selectedSubChat==null) return null
        if(s.chat.pending || s.chat.runId!=null || s.confirmedCreation?.chatId==s.selectedChat) return null
        // The model list is still being read (or could not be): not «model gone» — the screen must not pick another model meanwhile.
        if(!s.providersLoaded) return if(s.providersProblem!=null) "PROVIDERS_FAILED" else "PROVIDERS_LOADING"
        val p=s.selectedProvider;val m=s.selectedModel
        if(p==null || m==null) return "MODEL_UNAVAILABLE"
        if(!adapter.supports(p)) return "WORKSPACE_PROVIDER_UNSUPPORTED"
        val option=s.providers.find {it.id==p && it.available && !it.stale} ?: return "PROVIDER_UNAVAILABLE"
        if(!option.durable) return "COMPATIBLE_DURABLE_UNAVAILABLE"
        return "MODEL_UNAVAILABLE"
    }
    fun chat(s:OwnerState):JsonObject {
        val history=s.chat.history
        val shown=if(history.size>maxHistory) history.takeLast(maxHistory) else history
        return obj(
            "chatId" to str(s.selectedChat),"subChatId" to str(s.selectedSubChat),"chatName" to text(s.selectedChatName),"chatKind" to str(s.selectedChatKind),
            "projectId" to str(s.projectId),"role" to text(role(s)),
            "subChats" to JsonArray(s.subChats.map {obj("id" to text(it.id),"name" to text(it.name))}),
            "provider" to str(s.selectedProvider),"model" to str(s.selectedModel),"level" to str(s.selectedLevel),"ultra" to JsonPrimitive(s.selectedUltra),"canSend" to JsonPrimitive(s.canSend),"unavailableReason" to str(unavailableReason(s)),
            "phase" to text(s.chat.phase),"pending" to JsonPrimitive(s.chat.pending),"runId" to str(s.chat.runId),"streamText" to text(s.chat.streamText),
            "history" to JsonArray(shown.map(::message)),"historyTruncated" to JsonPrimitive(history.size>maxHistory),
            "historyStart" to JsonPrimitive(s.chat.page.start+(history.size-shown.size)),"hasOlder" to JsonPrimitive(s.chat.page.hasMore || history.size>shown.size),"historyRevision" to JsonPrimitive(s.chat.page.revision),
            "pendingMessage" to (s.chat.pendingMessage?.let(::message) ?: JsonNull),"details" to JsonArray(s.chat.details.map(::detail)),
            "problem" to str(s.chat.problem ?: if(s.connected) s.problem else null),
            "draft" to (s.draft?.let(::draft) ?: JsonNull),"transferActive" to JsonPrimitive(s.transferActive),
            "confirmedCreation" to (s.confirmedCreation?.let {obj("chatId" to text(it.chatId),"subChatId" to str(it.subChatId),"document" to (it.document?.let(::context) ?: JsonNull))} ?: JsonNull),
        )
    }
}
