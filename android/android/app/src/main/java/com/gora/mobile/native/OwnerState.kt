package com.gora.mobile.native

import com.gora.mobile.live.*

/** Authoritative RAM state of the foreground owner. Split into SessionView/ChatView projections for JS; never contains secrets in views. */
data class OwnerState(
    val connected:Boolean=false,val problem:String?=null,val notice:String?=null,val locked:Boolean=false,
    val publicKey:String="",val pendingEnrollmentKey:PendingEnrollmentKey?=null,
    val identity:BoundIdentity?=null,val serverLabel:String="",val enrollments:List<EnrollmentInfo> = emptyList(),
    val providers:List<DynamicProvider> = emptyList(),
    /** The catalog was read (2026-12-02: it loads next to the conversation, never in front of it); [providersProblem] is the code of the last failed read. */
    val providersLoaded:Boolean=false,val providersProblem:String?=null,
    val isHub:Boolean=false,val projectId:String?=null,
    val selectedChat:String?=null,val selectedChatName:String="",val selectedChatKind:String?=null,
    val subChats:List<ServerSubChat> = emptyList(),val selectedSubChat:String?=null,
    val selectedProvider:String?=null,val selectedModel:String?=null,
    /** The reasoning level and «Ультракод» picked with the model (sent as `reasoning` in the turn; a level inside the model id needs neither). */
    val selectedLevel:String?=null,val selectedUltra:Boolean=false,
    val chat:ChatState=ChatState(),val canSend:Boolean=false,
    val documentContext:DocumentPage?=null,val draft:ComposerDraft?=null,val draftTarget:DraftTarget?=null,
    val confirmedCreation:ConfirmedConversation?=null,val transferActive:Boolean=false,
)

/** Non-secret hint kept outside the vault so `getSession` can answer without a device-credential prompt. */
data class SessionHint(val enrollments:Int=0,val label:String="",val activeId:String?=null)

/**
 * Failures that end the session (the server refuses THIS DEVICE or is not the paired one). A plain 403 `FORBIDDEN` is not here (2026-12-02):
 * it is a refusal of ONE call (a project the role may not see, «Only the owner may do this», EACCES in the files) with the server's own
 * Russian text, and the sign-in stays. A revoked device is answered 401 (`UNAUTHORIZED`).
 */
val authFailures=setOf("UNAUTHORIZED","PROTOCOL_VERSION","SERVER_PROFILE_MISMATCH","DEVICE_MISMATCH","IDENTITY_UNVERIFIED")
