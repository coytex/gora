package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*
import java.io.InputStream

data class ChatImageBinding(val target:DraftTarget,val revision:String,val provider:String,val model:String)

/** Decoded pixel size of PNG/JPEG bytes, or null when undecodable (android.graphics in production, a stub in JVM tests). */
fun interface ImageBounds { fun of(bytes:ByteArray):Pair<Int,Int>? }
/** Re-encodes any decodable photo as a JPEG of at most [budget] bytes (null: cannot). JVM tests use the identity stub. */
fun interface ImageShrinker { fun shrink(bytes:ByteArray,budget:Int):ByteArray? }

/**
 * Chat part of the old LiveClientOwner (open/model/send/draft/images), running on [SessionOwner]'s queue and gate.
 * Domain lists (projects, chats, spaces...) are JS-side; this class only manages the one open conversation.
 */
/** Name of the hub sub-chat the lock-screen assistant uses (2.0.0-beta.10). */
internal const val LOCKED_SUBCHAT="Экран блокировки"
/** Chat kinds the phone gives a first sub-chat when the server has none (`chats.kind`; a server that does not name the kind means a plain workspace chat). */
private val FIRST_SUBCHAT_KINDS=setOf<String?>(null,"workspace","agent")
private const val FIRST_SUBCHAT_NAME="Беседа"

/**
 * The hub's «Экран блокировки» sub-chat (created once, never selected here): the only sub-chat the lock-screen `gla_` token is bound
 * to, so a locked turn never has the owner's hub history in its session. Returns (hubChatId, sub-chat). Device token only (unlocked).
 */
internal fun ensureLockedSubChat(client:OwnerClient,qaSubChatId:String?=null):Pair<String,ServerSubChat> {
    val hubId=HubIds.of(client).id
    val detail=client.chat(hubId) ?: throw ProtocolFailure("CHAT_NOT_FOUND")
    val subs=detail["subChats"]?.arrayValue()?.map(ContractV1::subChat) ?: throw ProtocolFailure("SUBCHATS_MISSING")
    // QA builds bind the lock-screen runner to a QA hub sub-chat, never the owner's «Экран блокировки» (2.0.0-beta.28).
    if(qaSubChatId!=null) return hubId to (subs.firstOrNull {it.id==qaSubChatId} ?: throw ProtocolFailure("QA_LOCKED_MISSING"))
    return hubId to (subs.firstOrNull {it.name==LOCKED_SUBCHAT} ?: MobileApi(client).createSubChat(hubId,LOCKED_SUBCHAT))
}

class ChatSessionOwner(private val session:SessionOwner,private val inputAdapter:TurnInputAdapter=VerifiedProviderTurnAdapter,
                       private val imageBounds:ImageBounds=ImageBounds {null},private val imageShrinker:ImageShrinker=ImageShrinker {_,_->null},
                       /** Strict `deviceContext` for hub turns (add-assistant-device-actions §1); built once per send and frozen into the PendingTurn, so retries resend the same object. */
                       private val deviceContext:()->JsonObject?={null},
                       /** The same context for a resend of an unacknowledged turn (never consumes the voice flag; the frozen `voice` is kept). */
                       private val freshDeviceContext:()->JsonObject?={null},
                       /** How long opening a conversation waits for the model catalog it started (tests shorten it). */
                       private val providersWaitMs:Long=PROVIDERS_WAIT_MS,
                       /** How long a read catalog is used as it is before the next open reads it again in the background (JS keeps its own copy for the same 120 s). */
                       private val providersTtlMs:Long=PROVIDERS_TTL_MS) {
    private var coordinator:ChatCoordinator?=null
    init {session.onDisconnect {coordinator?.detach();coordinator=null}}
    private val current get()=session.current
    private fun live()=session.live()
    private fun ensureNoPending() {if(current.chat.pending) throw ProtocolFailure("PENDING_TURN_EXISTS")}

    // ---- open ---------------------------------------------------------------------------------------------------------------
    // 2.0: opening another conversation while a turn is pending is allowed — the turn and its stream projection are
    // journaled per selection in the vault, the run keeps going on the server, and reopening that chat restores and reattaches it.
    /** [cancelled]: true once a newer open replaced this one ([SessionOwner.openTask]); every wait below looks at it and ends with OPEN_SUPERSEDED. */
    fun openHub(owner:Long,cancelled:()->Boolean={false}) {
        // The light route (id + the sub-chat to open, no transcripts, cached per account): never the whole 4 MB hub.
        val hub=HubIds.of(live())
        loadChat(owner,hub.id,null,null,hub=true,cancelled=cancelled,hint=hub.canonicalSubChatId)
    }
    fun openChat(owner:Long,chatId:String,subChatId:String?,context:DraftContext?,cancelled:()->Boolean={false}) {
        // The document page is read next to the chat, not before it.
        val document=context?.let {Parallel.async {fetchPage(it)}}
        loadChat(owner,chatId,document,subChatId,cancelled=cancelled)
    }
    /** DraftContext carries identifiers only; the page text stays native (fetched here, kept in the encrypted draft). */
    private fun fetchPage(context:DraftContext):DocumentPage {
        val page=MobileContract.page(live().featureCall("diary.entriesGet",obj("id" to text(context.id))))
        if(page.id!=context.id || page.spaceId!=context.spaceId) throw ProtocolFailure("DOCUMENT_SCOPE_MISMATCH")
        return page
    }
    // ---- the model catalog -----------------------------------------------------------------------------------------------------
    // 2026-12-02: the catalog (`subagents.catalog` spawns the CLIs to list their models, `openaiCompatible.models` asks the providers' own hosts)
    // used to be read IN FRONT of every first open, one call after another: a slow provider meant a conversation that never opened. It now loads
    // NEXT TO the conversation reads; the transcript paints without it, sending waits for it (`unavailableReason` PROVIDERS_LOADING / PROVIDERS_FAILED).
    private val providersLock=Any()
    private var providersJob:java.util.concurrent.Future<*>?=null
    @Volatile private var providersAt=0L
    private fun providersReady(s:OwnerState)=s.providersLoaded && s.providers.isNotEmpty() && s.providersProblem==null
    private fun providersFresh()=providersReady(current) && System.currentTimeMillis()-providersAt<providersTtlMs
    /**
     * Starts the catalog read unless a catalog read less than [providersTtlMs] ago is held or one is already running ([force]: read again, also with the
     * providers' live model lists). A held catalog older than that is read again in the background; it stays in use meanwhile (nothing waits for it).
     */
    private fun startProviders(owner:Long,force:Boolean=false):java.util.concurrent.Future<*>? {
        synchronized(providersLock) {
            if(!force && providersFresh()) return null
            providersJob?.let {if(!it.isDone && !force) return it}
            val client=live()
            return Parallel.async {loadProviders(owner,client,force)}.also {providersJob=it}
        }
    }
    private fun loadProviders(owner:Long,client:OwnerClient,discover:Boolean) {
        // The saved compatible providers are read next to the catalog; they only add models, a failure there never hides the catalog.
        val extraJob=Parallel.async {MobileApi(client).compatible(discover)}
        var problem:String?=null
        val coding=try {client.catalog()} catch(f:Exception) {problem=FailureCodes.codeOf(f);null}
        if(problem in authFailures) {session.deny(owner,problem!!);return}
        val extra=try {Parallel.await(extraJob,if(discover) PROVIDERS_BUDGET_MS*2 else PROVIDERS_BUDGET_MS)} catch(f:Exception) {if(f is ProtocolFailure && f.code in authFailures) {session.deny(owner,f.code);return};emptyList()}
        if(coding!=null) providersAt=System.currentTimeMillis()
        session.update(owner) {value->
            // A failed read keeps the catalog the screen already has (a blip must not take the models away).
            val merged=if(coding!=null) coding+extra else value.providers
            val next=value.copy(providers=merged,providersLoaded=coding!=null || value.providersLoaded,providersProblem=if(coding!=null) null else problem)
            next.copy(canSend=readyToSend(next) && next.chat.phase!="paused")
        }
    }
    /**
     * Waits (bounded) for a running catalog read when the screen has no catalog yet: opening a conversation gives it a moment to finish so the composer
     * is usually ready when the screen shows. With a catalog already held (even an old one) nothing waits. Stops at once when the open is replaced.
     */
    private fun awaitProviders(job:java.util.concurrent.Future<*>?,budgetMs:Long,cancelled:()->Boolean) {
        if(job==null || providersReady(current)) return
        try {Parallel.awaitUnless(job,budgetMs,cancelled,cancelRead=false)} catch(f:ProtocolFailure) {if(f.code==OPEN_SUPERSEDED) throw f} catch(_:Exception) {}
    }
    /** The synchronous variant (the model sheet's pick): reads the catalog now, with live model lists, and fails with the real code. */
    private fun ensureProviders(owner:Long) {
        val client=live()
        val coding=client.catalog()
        val extra=try {MobileApi(client).compatible(true)} catch(f:ProtocolFailure) {if(f.code in authFailures) throw f;emptyList()}
        providersAt=System.currentTimeMillis()
        session.update(owner) {value->
            val next=value.copy(providers=coding+extra,providersLoaded=true,providersProblem=null)
            next.copy(canSend=readyToSend(next) && next.chat.phase!="paused")
        }
    }
    /** The two reads a sub-chat needs, started side by side: its newest transcript page (what the screen shows) and its head (mode, engine, working folder: what SENDING needs). */
    private class SubChatReads(val id:String,val page:java.util.concurrent.Future<OlderMessages>,val head:java.util.concurrent.Future<ServerSubChat>) {
        fun cancel() {page.cancel(true);head.cancel(true)}
    }
    private fun startReads(client:OwnerClient,id:String)=SubChatReads(id,Parallel.async {client.newestMessages(id)},Parallel.async {client.subChatHead(id)})
    private fun checkOpen(cancelled:()->Boolean) {if(cancelled()) throw ProtocolFailure(OPEN_SUPERSEDED)}
    /**
     * 2026-12-02: everything an open needs is read side by side. `chats.get` (lean: no transcripts), the sub-chat's page and head all start together
     * when the sub-chat is known up front (a task chat, a branch, the hub's canonical one); the catalog and the saved providers load next to them in the
     * background. Nothing but the chat row and the page gates the transcript: the catalog, the compatible providers and their models never do.
     * [hint]: the sub-chat a server names as the one to open; its reads start early and are dropped when the chat turns out to open another.
     */
    private fun loadChat(owner:Long,id:String,documentJob:java.util.concurrent.Future<DocumentPage>?,preferredSubChat:String?=null,hub:Boolean=false,cancelled:()->Boolean={false},hint:String?=null) {
        coordinator?.detach();coordinator=null
        val client=live()
        checkOpen(cancelled)
        val providers=startProviders(owner)
        val early=(preferredSubChat ?: hint)?.let {startReads(client,it)}
        val detailJob=Parallel.async {client.chat(id)}
        val (detail,listed,document)=try {
            val found=Parallel.awaitUnless(detailJob,READ_BUDGET_MS,cancelled) ?: throw ProtocolFailure("CHAT_NOT_FOUND")
            if(found.string("id")!=id) throw ProtocolFailure("CHAT_IDENTITY_MISMATCH")
            val list=found["subChats"]?.arrayValue()?.mapNotNull {item->try {ContractV1.subChat(item)} catch(f:ProtocolFailure) {null}} ?: throw ProtocolFailure("SUBCHATS_MISSING")
            Triple(found,list,documentJob?.let {Parallel.awaitUnless(it,READ_BUDGET_MS,cancelled)})
        } catch(failure:Exception) {early?.cancel();documentJob?.cancel(true);throw failure}
        checkOpen(cancelled)
        // 2026-12-02 (D1): a free chat or an agent's chat the server holds without any sub-chat row (most never-started ones) got a composer on «Открываем…» for good.
        // The first sub-chat is created here, once (opens run one at a time on the session's queue, so a second open sees the row). Task, project and document
        // chats are not started from the phone: they show the explicit «В беседе пока нет сообщений» state (Views.unavailableReason SUBCHAT_EMPTY).
        val subs=if(listed.isEmpty() && !hub && preferredSubChat==null && detail.optionalStringOrNull("kind") in FIRST_SUBCHAT_KINDS) {
            try {listOf(firstSubChat(client,id))} catch(failure:Exception) {early?.cancel();documentJob?.cancel(true);throw failure}
        } else listed
        checkOpen(cancelled)
        session.publish(owner,current.copy(isHub=hub,projectId=detail.optionalStringOrNull("projectId"),selectedChat=id,selectedChatName=detail.optionalStringOrNull("name") ?: "",selectedChatKind=detail.optionalStringOrNull("kind"),
            selectedSubChat=null,subChats=subs,chat=ChatState(),canSend=false,documentContext=document,draft=null,draftTarget=null,
            // 2.0: a new chat starts from its own saved engine, never the previously open chat's.
            selectedProvider=if(id==current.selectedChat) current.selectedProvider else null,selectedModel=if(id==current.selectedChat) current.selectedModel else null,
            selectedLevel=if(id==current.selectedChat) current.selectedLevel else null,selectedUltra=id==current.selectedChat && current.selectedUltra))
        // The lock-screen sub-chat is never the default one, whatever order the server lists sub-chats in.
        val selected=try {
            if(preferredSubChat!=null) subs.singleOrNull {it.id==preferredSubChat} ?: throw ProtocolFailure("SUBCHAT_NOT_FOUND") else subs.firstOrNull {it.name!=LOCKED_SUBCHAT} ?: subs.firstOrNull()
        } catch(failure:Exception) {early?.cancel();throw failure}
        if(early!=null && early.id!=selected?.id) early.cancel()
        selected?.let {loadSubChat(owner,it.id,document,early?.takeIf {reads->reads.id==it.id},cancelled)}
        awaitProviders(providers,providersWaitMs,cancelled)
        checkOpen(cancelled)
        session.publish(owner,current.copy(canSend=readyToSend()))
    }
    /** The server's own `chats.createSubChat` (the route every other client uses); the answer must belong to this chat. */
    private fun firstSubChat(client:OwnerClient,chatId:String):ServerSubChat {
        val made=MobileApi(client).createSubChat(chatId,FIRST_SUBCHAT_NAME)
        if(made.chatId!=chatId) throw ProtocolFailure("CHAT_IDENTITY_MISMATCH")
        return made
    }
    private fun loadSubChat(owner:Long,id:String,explicitContext:DocumentPage?=null,started:SubChatReads?=null,cancelled:()->Boolean={false}) {
        coordinator?.detach();coordinator=null
        // 2.0.0-beta.40: a chat opened before shows its cached newest page at once while the server's page (with the revision) is read.
        val shown=TranscriptCache.peek(id)
        shown?.let {session.publish(owner,current.copy(selectedSubChat=id,chat=ChatState(history=it.messages,page=it.page),canSend=false))}
        // The page and the head are independent reads, made side by side (already running when the open knew the sub-chat before the chat row came
        // back). A head that fails leaves the transcript readable (sending stays off with the real reason); a page that fails leaves the cached one
        // (or an error with «Повторить»).
        val client=live()
        val reads=started ?: startReads(client,id)
        var headFailure:ProtocolFailure?=null
        val head=try {Parallel.awaitUnless(reads.head,READ_BUDGET_MS,cancelled)} catch(failure:Exception) {
            if(failure is ProtocolFailure && failure.code==OPEN_SUPERSEDED) {reads.cancel();throw failure}
            headFailure=if(failure is ProtocolFailure) failure else ProtocolFailure(FailureCodes.codeOf(failure));null
        }
        val page=try {Parallel.awaitUnless(reads.page,READ_BUDGET_MS,cancelled)} catch(failure:Exception) {
            val code=if(failure is ProtocolFailure) failure.code else FailureCodes.codeOf(failure)
            if(code==OPEN_SUPERSEDED) {reads.cancel();throw failure}
            if(shown!=null) session.publish(owner,current.copy(chat=current.chat.copy(problem=code),canSend=false))
            throw if(failure is ProtocolFailure) failure else ProtocolFailure(code)
        }
        if(head==null && headFailure!=null && headFailure.code in authFailures) throw headFailure
        checkOpen(cancelled)
        val chatId=head?.chatId ?: current.selectedChat ?: throw ProtocolFailure("CHAT_REQUIRED")
        if(head!=null && (head.id!=id || head.chatId!=current.selectedChat)) throw ProtocolFailure("CHAT_IDENTITY_MISMATCH")
        val sub=head?.copy(messages=page.messages,page=page.page) ?: ServerSubChat(id,chatId,current.subChats.firstOrNull {it.id==id}?.name ?: "Беседа",page.messages,null,page.page)
        val vault=session.vault ?: throw ProtocolFailure("LOCKED")
        val proposed=ChatSelection(client.identity,sub.chatId,id,current.selectedProvider ?: sub.context?.provider ?: "",current.selectedModel ?: sub.context?.model ?: "")
        val resumed=vault.resumeSelection(proposed);val stored=vault.load(resumed)
        val target=DraftTarget(client.identity,sub.chatId,id)
        val draft=DraftBook(vault,target).restore(explicitContext,stored?.pending)
        session.publish(owner,current.copy(draft=draft,draftTarget=target,documentContext=draft.context,selectedSubChat=id,selectedProvider=resumed.providerId.takeIf {it.isNotEmpty()},selectedModel=resumed.modelId.takeIf {resumed.providerId.isNotEmpty()},
            chat=ChatState(history=sub.messages,page=sub.page,pending=stored?.pending!=null,streamText=stored?.projection?.text ?: "",runId=stored?.projection?.runId,details=stored?.projection?.details ?: emptyList(),
                // The head failed: read-only, with the real reason on the screen (the header says «Проверить» / «Повторить»).
                problem=headFailure?.code),canSend=false))
    }
    /** `level`/`ultra`: the reasoning picked in the model sheet; the turn carries it as `reasoning` ({level, ultra}) like the desktop's. */
    fun selectModel(owner:Long,provider:String,model:String,level:String?=null,ultra:Boolean=false) {
        if(current.chat.pending || current.chat.runId!=null) throw ProtocolFailure("RUN_SELECTION_LOCKED")
        fun option()=current.providers.find {it.id==provider && it.available && !it.stale}
        // A model the held catalog does not know (a compatible provider's newer model, a catalog read that failed): read it again, with live lists.
        if(option()==null || (provider.startsWith("openai:") && model.isNotEmpty() && option()!!.models.none {it.id==model})) ensureProviders(owner)
        val chosen=option() ?: throw ProtocolFailure("PROVIDER_UNAVAILABLE")
        if(chosen.models.none {it.id==model} && !(model.isEmpty() && chosen.supportsProviderDefault)) throw ProtocolFailure("MODEL_UNAVAILABLE")
        coordinator?.detach();coordinator=null
        session.publish(owner,current.copy(selectedProvider=provider,selectedModel=model,selectedLevel=level?.takeIf {it.matches(Regex("[a-z]{2,10}"))},selectedUltra=ultra));session.publish(owner,current.copy(canSend=readyToSend()))
    }
    private fun readyToSend(state:OwnerState=current):Boolean {
        val p=state.selectedProvider;val m=state.selectedModel
        return state.connected && state.confirmedCreation?.chatId!=state.selectedChat && state.selectedSubChat!=null && p!=null && m!=null && inputAdapter.supports(p) && !state.chat.pending && state.chat.runId==null &&
            state.providers.any {it.id==p && it.available && !it.stale && it.durable && (it.models.any {model->model.id==m} || (m.isEmpty() && it.supportsProviderDefault))}
    }
    private fun selected()=ChatSelection(live().identity,current.selectedChat ?: throw ProtocolFailure("CHAT_REQUIRED"),current.selectedSubChat ?: throw ProtocolFailure("SUBCHAT_REQUIRED"),
        current.selectedProvider ?: throw ProtocolFailure("PROVIDER_REQUIRED"),current.selectedModel ?: throw ProtocolFailure("MODEL_REQUIRED"))
    private fun coordinator(owner:Long):ChatCoordinator {
        coordinator?.let {return it}
        val vault=session.vault ?: throw ProtocolFailure("LOCKED")
        return ChatCoordinator(selected(),live(),vault,dispatch={action->session.dispatch(owner,action)},initialHistory=current.chat.history,initialPage=current.chat.page,persisted={turn->
            val target=DraftTarget(turn.selection.identity,turn.selection.chatId,turn.selection.subChatId)
            session.gate.update(owner) {value->
                if(value.draftTarget!=target) value else {
                    val next=DraftBook(session.vault ?: throw ProtocolFailure("LOCKED"),target).restore(pending=turn)
                    value.copy(draft=next,documentContext=next.context)
                }
            }
            session.publish(owner,current)
        },rejectedInput={input->VoiceTurn.withoutMode(input)},refreshInput={input->
            val old=input["deviceContext"] as? JsonObject
            old?.let { freshDeviceContext()?.let { fresh -> JsonObject(input+("deviceContext" to JsonObject(fresh+listOfNotNull(old["voice"]?.let {"voice" to it})))) } }
        },changed={chat->
            if(chat.phase!=current.chat.phase || chat.problem!=current.chat.problem) session.log("chat phase=${chat.phase} problem=${chat.problem ?: "none"} pending=${chat.pending}")
            if(chat.problem in authFailures) {session.disconnectResources();session.publish(owner,OwnerState(problem=chat.problem,enrollments=current.enrollments))}
            else {session.publish(owner,current.copy(chat=chat));session.publish(owner,current.copy(canSend=readyToSend() && chat.phase!="paused"))}
        }).also {coordinator=it}
    }

    // ---- drafts (not queued: encrypted write succeeds before the view is published) ------------------------------------------
    private fun updateDraft(change:(DraftBook,ComposerDraft)->ComposerDraft):ComposerDraft {
        val owner=session.epoch;var result:ComposerDraft?=null
        val applied=session.gate.update(owner) {value->
            val target=value.draftTarget ?: throw ProtocolFailure("CHAT_REQUIRED")
            val draft=value.draft ?: throw ProtocolFailure("DRAFT_UNAVAILABLE")
            val next=try {change(DraftBook(session.vault ?: throw ProtocolFailure("LOCKED"),target),draft)} catch(f:ProtocolFailure) {throw f} catch(f:Exception) {throw ProtocolFailure("DRAFT_STORAGE_FAILED")}
            result=next
            value.copy(draft=next,documentContext=next.context,problem=null)
        }
        if(!applied) throw ProtocolFailure("LOCKED")
        session.emitViews()
        return result!!
    }
    fun draft():ComposerDraft=current.draft ?: throw ProtocolFailure("DRAFT_UNAVAILABLE")
    fun editDraft(message:String)=updateDraft {book,draft->book.replace(draft.revision,message,draft.context,draft.images)}
    fun deleteDraft()=updateDraft {book,_->book.delete()}
    fun removeImage(hash:String)=updateDraft {book,draft->book.replace(draft.revision,draft.message,draft.context,draft.images.filterNot {it.sha256==hash})}
    fun setDraftContext(context:DraftContext?):ComposerDraft {
        val page=context?.let {fetchPage(it)}
        return updateDraft {book,draft->book.replace(draft.revision,draft.message,page,draft.images)}
    }
    /** Voice dictation binds to a draft revision; a changed chat/draft invalidates the ticket. */
    fun draftInputTicket():Triple<Long,DraftTarget,String>? {
        val value=current;return value.draftTarget?.let {target->value.draft?.let {Triple(session.epoch,target,it.revision)}}
    }
    fun applyRecognizedText(ticket:Triple<Long,DraftTarget,String>,message:String) {
        if(!session.valid(ticket.first) || current.draftTarget!=ticket.second || current.draft?.revision!=ticket.third) return
        editDraft(message)
    }

    // ---- images --------------------------------------------------------------------------------------------------------------
    fun imageBinding(busy:Boolean):ChatImageBinding? {
        val value=current;val target=value.draftTarget ?: return null;val draft=value.draft ?: return null
        val provider=value.selectedProvider ?: return null;val model=value.selectedModel ?: return null
        if(!value.canSend || busy || !VerifiedProviderTurnAdapter.supports(provider)) return null
        return ChatImageBinding(target,draft.revision,provider,model)
    }
    fun attachImage(owner:Long,binding:ChatImageBinding,name:String,mime:String,open:()->InputStream) {
        // 2.0.0-beta.2: reuse a live connection to the same server (a restore needs a fresh Keystore authorisation) and the
        // already open chat (reloading would drop the hub role); 1.x always restored and reloaded after the system picker.
        val liveSame=current.connected && try {live().identity==binding.target.identity} catch(_:ProtocolFailure) {false}
        if(!liveSame) {session.restoreConnection(owner,binding.target.identity);if(!session.valid(owner)) return}
        if(current.selectedChat!=binding.target.chatId || current.selectedSubChat!=binding.target.subChatId) loadChat(owner,binding.target.chatId,null,binding.target.subChatId)
        ensureNoPending()
        if(current.draftTarget!=binding.target || current.draft?.revision!=binding.revision) throw ProtocolFailure("DRAFT_CHANGED")
        // 2.0: camera photos are megabytes; the turn API takes 256 KiB of images in total. Read up to 24 MiB and shrink to a fair share.
        val existing=current.draft?.images.orEmpty()
        val budget=((InlineImages.maxBytes-existing.sumOf {it.size})/maxOf(1,InlineImages.maxCount-existing.size)).coerceAtLeast(0)
        if(existing.size>=InlineImages.maxCount || budget<16*1024) throw ProtocolFailure("ATTACHMENT_LIMIT")
        val original=open().use {input->AssetBridge.readLimited(input,24*1024*1024)}
        val fits=original.size<=budget && (mime=="image/png" || mime=="image/jpeg")
        val shrunk=if(fits) null else imageShrinker.shrink(original,budget)
        if(!fits && shrunk==null) {original.fill(0);throw ProtocolFailure(if(original.size>24*1024*1024) "ATTACHMENT_LIMIT" else "ATTACHMENT_TYPE_UNSUPPORTED")}
        val bytes=shrunk ?: original
        if(shrunk!=null) original.fill(0)
        val finalMime=if(shrunk!=null) "image/jpeg" else mime
        val finalName=if(shrunk!=null) name.substringBeforeLast('.')+".jpg" else name
        try {
            val image=InlineImage.create(finalName,finalMime,bytes)
            val bounds=imageBounds.of(bytes) ?: throw ProtocolFailure("ATTACHMENT_TYPE_UNSUPPORTED")
            if(bounds.first<=0 || bounds.second<=0 || bounds.first.toLong()*bounds.second>4_000_000) throw ProtocolFailure("IMAGE_PREVIEW_LIMIT")
            session.gate.update(owner) {value->
                if(value.draftTarget!=binding.target) throw ProtocolFailure("DRAFT_TARGET_MISMATCH")
                val old=value.draft ?: throw ProtocolFailure("DRAFT_UNAVAILABLE")
                if(old.revision!=binding.revision) throw ProtocolFailure("DRAFT_CHANGED")
                val next=DraftBook(session.vault ?: throw ProtocolFailure("LOCKED"),binding.target).replace(old.revision,old.message,old.context,(old.images+image).distinctBy {it.sha256})
                value.copy(draft=next,selectedProvider=binding.provider,selectedModel=binding.model)
            }
            session.publish(owner,current.copy(canSend=readyToSend()))
        } finally {bytes.fill(0)}
    }

    // ---- turn control --------------------------------------------------------------------------------------------------------
    fun send(owner:Long) {
        com.gora.mobile.live.VoiceTiming.mark("turn-sent")
        val draft=current.draft ?: throw ProtocolFailure("DRAFT_UNAVAILABLE");val target=current.draftTarget ?: throw ProtocolFailure("CHAT_REQUIRED")
        if(!readyToSend() || current.draftTarget!=target) throw ProtocolFailure("CHAT_NOT_READY")
        val selection=selected();val sub=live().subChatHead(selection.subChatId)
        val plain=if(inputAdapter===VerifiedProviderTurnAdapter) VerifiedProviderTurnAdapter.prepareDocument(selection,sub,draft.message,draft.context,hasImages=draft.images.isNotEmpty()) else inputAdapter.prepare(selection,sub,draft.message)
        val reasoned=if(current.selectedLevel!=null || current.selectedUltra) JsonObject(plain+("reasoning" to JsonObject(mapOf("level" to (current.selectedLevel?.let {JsonPrimitive(it)} ?: JsonNull),"ultra" to JsonPrimitive(current.selectedUltra))))) else plain
        val withImages=InlineImages.attach(selection.providerId,reasoned,draft.images)
        val input=if(current.isHub) (try {deviceContext()} catch(_:Exception) {null})?.let {JsonObject(withImages+("deviceContext" to it))} ?: withImages else withImages
        // 2.0.0-beta.36: a hub turn is routed by the server (provider "auto", no model) — the owner's «Модели» settings always win.
        if(current.isHub && com.gora.mobile.live.ServerRouting.auto) coordinator(owner).send(PendingTurn.freeze(selection,com.gora.mobile.live.ServerRouting.autoInput(com.gora.mobile.live.ServerRouting.withCwd(input,sub.context)),draftRevision=draft.revision,wireProvider="auto"))
        else coordinator(owner).send(PendingTurn.freeze(selection,input,draftRevision=draft.revision))
    }
    fun reconnect(owner:Long) {if(!inputAdapter.supports(current.selectedProvider.orEmpty())) throw ProtocolFailure("COMPATIBLE_DURABLE_UNAVAILABLE");coordinator(owner).reconnect()}
    /**
     * 2.0.0-beta.60: reads the open sub-chat's newest page again and shows it when the transcript changed behind the phone's back (JS calls this when
     * `chats.getMeta` reports another `messageRevision`, and when the app comes back). A chat with its own turn or run is left alone: the run re-reads
     * history when it settles. Goes through the coordinator when there is one, so its next publish does not bring the stale page back.
     */
    fun refreshHistory(owner:Long) {
        val sub=current.selectedSubChat ?: return
        if(current.chat.pending || current.chat.runId!=null) return
        val slice=live().newestMessages(sub)
        if(current.selectedSubChat!=sub || current.chat.pending || current.chat.runId!=null) return
        val existing=coordinator
        if(existing!=null) existing.adoptHistory(slice)
        else if(slice.page.revision!=current.chat.page.revision || slice.messages!=current.chat.history) session.publish(owner,current.copy(chat=current.chat.withHistory(slice)))
    }
    fun pause(owner:Long) {coordinator(owner).pause()}
    fun cancel(owner:Long) {coordinator(owner).cancel()}
}

/** How long opening a conversation waits for the model catalog it started (the screen shows without it after that). */
internal const val PROVIDERS_WAIT_MS=2_000L
/** A read model catalog is used as it is for this long (the JS side keeps its own copy for the same time), then the next open reads it again in the background. */
internal const val PROVIDERS_TTL_MS=120_000L
/** Hard deadline of the catalog read and of the transcript page read of an opening conversation (the HTTP layer's own budget is the 25 s per call). */
private const val PROVIDERS_BUDGET_MS=20_000L
private const val READ_BUDGET_MS=40_000L

/** Identifier-only page reference crossing the bridge (types.ts DraftContext). */
data class DraftContext(val id:String,val spaceId:String)
