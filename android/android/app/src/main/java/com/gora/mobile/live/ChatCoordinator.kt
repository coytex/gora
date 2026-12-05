package com.gora.mobile.live

import kotlinx.serialization.json.*
import java.io.Closeable
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Runs [action] after [delayMs]; closing cancels it. The coordinator dispatches the action itself, so this may fire on any thread. */
typealias Scheduler=(Long,()->Unit)->Closeable
private val timers by lazy { Executors.newSingleThreadScheduledExecutor { Thread(it,"gora-chat-retry").apply { isDaemon=true } } }
private val realScheduler:Scheduler={delay,action->
    val task=timers.schedule({ try {action()} catch(_:Exception) {} },delay,TimeUnit.MILLISECONDS)
    Closeable { task.cancel(false) }
}
/** Codes of a socket that went away under a run that is (most likely) still going: reattach quietly instead of showing a banner. */
val TRANSIENT_STREAM_CODES=setOf("STREAM_CLOSED","NETWORK_UNCERTAIN","RECONNECT_REQUIRED")
/**
 * Codes a replay cannot fix: the phone is not allowed, the link is gone, or the local store failed. Every OTHER failure of a run's stream is
 * treated like a part the projection could not apply: the run is asked for, a finished one is settled from history, a live one is replayed
 * from 0 once or twice and then also settled from history, instead of parking the chat with a code the owner cannot act on.
 */
val NO_REPLAY_CODES=setOf("UNAUTHORIZED","FORBIDDEN","PROTOCOL_VERSION","IDENTITY_UNVERIFIED","TUNNEL_CLOSED","CLIENT_CLOSED","SERVER_PROFILE_MISMATCH","LOCAL_STORAGE_OR_LOCK_REQUIRED","RUN_IDENTITY_MISMATCH","TURN_SELECTION_MISMATCH","OUTBOX_INTEGRITY","OUTBOX_IDENTITY")
/** Only a phone that is not allowed, or has no link, cannot read the transcript instead. */
private val NO_SETTLE_CODES=setOf("UNAUTHORIZED","FORBIDDEN","PROTOCOL_VERSION","IDENTITY_UNVERIFIED","TUNNEL_CLOSED","CLIENT_CLOSED","SERVER_PROFILE_MISMATCH")
private fun canSettle(code:String)=code !in NO_SETTLE_CODES && code !in TRANSIENT_STREAM_CODES && !code.startsWith("DEVICE_")
private fun replayable(code:String)=code !in NO_REPLAY_CODES && !code.startsWith("DEVICE_") && !code.startsWith("JOURNAL_") && code !in TRANSIENT_STREAM_CODES
/** How often a message held on the server (a busy project chat) is looked for. */
const val QUEUED_POLL_MS=3_000L
/** Pause before the 1st..5th reattach of a dropped stream. */
val RECONNECT_BACKOFF_MS=longArrayOf(500,1000,2000,4000,4000)

/** Local frozen selection; server model IDs are opaque and never normalized. */
data class ChatSelection(val identity:BoundIdentity,val chatId:String,val subChatId:String,val providerId:String,val modelId:String)
private fun canonical(value:JsonElement):JsonElement=when(value) {
    is JsonObject->JsonObject(value.toSortedMap().mapValues { canonical(it.value) })
    is JsonArray->JsonArray(value.map(::canonical))
    else->value
}
private fun sha256(value:String)=MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it.toInt() and 255) }
class PendingTurn private constructor(val selection:ChatSelection,val clientMessageId:String,val wirePayload:String,val digest:String,val runId:String?,val draftRevision:String?) {
    val envelope get()=ContractV1.parse(wirePayload).objectValue()
    fun accepted(runId:String)=restore(selection,clientMessageId,wirePayload,digest,runId,draftRevision)
    /** The same turn (same clientMessageId) with a new input; only for a turn the server has never accepted. */
    fun withInput(input:JsonObject):PendingTurn {
        check(runId==null)
        val provider=envelope["provider"]?.let { (it as? JsonPrimitive)?.contentOrNull } ?: selection.providerId
        val payload=canonical(obj("provider" to text(provider),"clientMessageId" to text(clientMessageId),"input" to input)).toString()
        return restore(selection,clientMessageId,payload,sha256(payload),null,draftRevision)
    }
    override fun toString()="PendingTurn(<redacted>)"
    companion object {
        /** Input must come from a verified provider schema adapter; this only freezes the outer v1 envelope. */
        fun freeze(selection:ChatSelection,input:JsonObject,draftRevision:String?=null,wireProvider:String=selection.providerId):PendingTurn {
            val id=UUID.randomUUID().toString()
            val payload=canonical(obj("provider" to text(wireProvider),"clientMessageId" to text(id),"input" to input)).toString()
            return restore(selection,id,payload,sha256(payload),null,draftRevision)
        }
        fun restore(selection:ChatSelection,id:String,payload:String,digest:String,runId:String?,draftRevision:String?=null):PendingTurn {
            if(sha256(payload)!=digest) throw ProtocolFailure("OUTBOX_INTEGRITY")
            val data=ContractV1.parse(payload).objectValue()
            // The wire provider is the chat's selection, or "auto" (2.0.0-beta.36: the server routes the hub turn by the owner's settings).
            if(data.string("clientMessageId")!=id || (data.string("provider")!=selection.providerId && data.string("provider")!="auto")) throw ProtocolFailure("OUTBOX_IDENTITY")
            require(UUID.fromString(id).toString()==id)
            draftRevision?.let {require(UUID.fromString(it).toString()==it)}
            return PendingTurn(selection,id,payload,digest,runId,draftRevision)
        }
    }
}
data class TextPart(val id:String,val value:String,val closed:Boolean=false)
/**
 * The answer text of a run. 2.0.0-beta.62: [apply] never throws on input that is merely odd. An API agent run sends text-start/-delta/-end with
 * the SAME id ("txt-0") in every step, so a start for a seen id opens a NEW part under the internal key "id#n" (stable in the journal);
 * a delta or end targets the LAST part of its id, and a delta for an id that never started opens it. A chunk after "finish" is data.
 */
data class StreamProjection(val runId:String,val cursor:Long=0,val parts:List<TextPart> = emptyList(),val finished:Boolean=false,val details:List<MessageDetail> = emptyList()) {
    /** Parts are separated by a blank line (a step's text must not run into the next one's); empty parts add nothing. */
    val text get()=parts.map { it.value }.filter { it.isNotEmpty() }.joinToString("\n\n")
    private fun lastOf(base:String)=parts.indexOfLast { it.id==base || (it.id.startsWith("$base#") && it.id.substring(base.length+1).all(Char::isDigit)) }
    private fun nextKey(base:String)=parts.count { it.id==base || it.id.startsWith("$base#") }.let { if(it==0) base else "$base#$it" }
    fun apply(event:ViewerFrame.Event):StreamProjection {
        if(event.seq<=cursor) return this
        // 2.0.0-beta.41: the server's replay is monotonic, not dense (it merges consecutive deltas into one event carrying the LAST row's
        // seq, and skips repeated message-metadata rows), so any seq > cursor is the next event; the cursor jumps to it.
        val chunk=event.chunk
        val type=chunk.optionalStringOrNull("type")?.takeIf { it.isNotBlank() } ?: return copy(cursor=event.seq)
        val id=chunk.optionalStringOrNull("id")?.takeIf { it.isNotBlank() } ?: "text"
        val next=when(type) {
            "text-start" -> { val last=lastOf(id);if(last>=0 && !parts[last].closed) parts else parts+TextPart(nextKey(id),"") }
            "text-delta" -> {
                VoiceTiming.mark("first-llm-token")
                val delta=chunk.optionalStringOrNull("delta")
                if(delta==null) parts else {
                    val last=lastOf(id)
                    if(last>=0 && !parts[last].closed) parts.mapIndexed { index,part -> if(index==last) part.copy(value=part.value+delta) else part }
                    else parts+TextPart(nextKey(id),delta)
                }
            }
            "text-end" -> { val last=lastOf(id);if(last<0) parts else parts.mapIndexed { index,part -> if(index==last) part.copy(closed=true) else part } }
            // A step or the whole message is over: nothing it left open stays open (a server that skips text-end must not glue the next step on).
            "finish-step","finish" -> parts.map { if(it.closed) it else it.copy(closed=true) }
            // Everything else is display metadata (tool-*, data-*, reasoning-*, provider extras such as "session-init"):
            // it never changes the text parts, so an unknown type must not stop the stream (2.0: 1.x paused on it).
            else -> parts
        }
        return copy(cursor=event.seq,parts=next,finished=type=="finish",details=MessageDetails.apply(details,chunk))
    }
}
data class SavedConversation(val pending:PendingTurn?=null,val projection:StreamProjection?=null)
interface ChatJournal {
    fun load(selection:ChatSelection):SavedConversation?
    /** Must atomically persist intent/projection/cursor, or throw before publishing state. */
    fun save(selection:ChatSelection,state:SavedConversation)
}
data class ChatState(val phase:String="ready",val streamText:String="",val history:List<TranscriptMessage> = emptyList(),
                     val problem:String?=null,val pending:Boolean=false,val pendingMessage:TranscriptMessage?=null,val runId:String?=null,val details:List<MessageDetail> = emptyList(),
                     val page:HistoryPage=HistoryPage()) {
    fun withHistory(sub:ServerSubChat)=copy(history=sub.messages,page=sub.page)
    fun withHistory(slice:OlderMessages)=copy(history=slice.messages,page=slice.page)
}

/** Caller serializes entrypoints and dispatches network callbacks on the same foreground owner. */
class ChatCoordinator(private val selection:ChatSelection,private val client:LiveGoraClient,private val journal:ChatJournal,
                      private val dispatch:((()->Unit)->Unit)={it()},initialHistory:List<TranscriptMessage> = emptyList(),initialPage:HistoryPage=HistoryPage(),private val persisted:(PendingTurn)->Unit={},private val changed:(ChatState)->Unit={},
                      /** 2.0.0-beta.12: rebuilds a turn input's `deviceContext` for a resend (null: keep the frozen input). */
                      private val refreshInput:(JsonObject)->JsonObject?={null},
                      /** 2.0.0-beta.13: the input without fields an older server rejects (BAD_REQUEST), or null — retried once, same id. */
                      private val rejectedInput:(JsonObject)->JsonObject?={null},
                      /** 2.0.0-beta.41: timer of the reattach backoff (tests pass a manual one). */
                      private val schedule:Scheduler=realScheduler) {
    private var saved:SavedConversation
    private var subscription:Closeable?=null
    private var generation=0
    private var gapRetries=0
    /** Reattach tries since the stream last made progress (reset only by an event that moves the cursor forward). */
    private var reconnectTries=0
    private var retryTimer:Closeable?=null
    /** The newest seq this coordinator has applied for the run: progress is a cursor above it (a fresh projection replays below it). */
    private var highWater=0L
    private var snapshot:WireRun?=null
    /** The run was just started by this send: its first snapshot restores nothing, so the phase stays "streaming" (not "replaying"). */
    private var justStarted=false
    private var attachPhase="streaming"
    var state=ChatState(history=initialHistory.toList(),page=initialPage);private set
    init {
        if(selection.identity!=client.identity) throw ProtocolFailure("SERVER_PROFILE_MISMATCH")
        saved=journal.load(selection) ?: SavedConversation()
        if(saved.pending?.selection?.let { it!=selection }==true) throw ProtocolFailure("JOURNAL_SELECTION_MISMATCH")
        publish()
    }
    private fun publish(phase:String=state.phase,problem:String?=null) {
        val pending=saved.pending
        val message=pending?.takeIf { turn -> state.history.none { it.id==turn.clientMessageId } }?.let { turn ->
            turn.envelope["input"]?.objectValue()?.optionalString("prompt")?.let { TranscriptMessage(turn.clientMessageId,"user",it,turn.envelope["input"]?.objectValue()?.get("images")?.arrayValue()?.mapIndexed {index,image->MessageDetail("pending-file-$index","file",image.objectValue().optionalString("filename") ?: "Изображение",state="sending")} ?: emptyList()) }
        }
        parkedOn=if(phase=="paused") problem else null
        state=state.copy(phase=phase,streamText=saved.projection?.text ?: "",problem=problem,pending=pending!=null,pendingMessage=message,runId=saved.projection?.runId,details=saved.projection?.details ?: emptyList())
        changed(state)
    }
    private fun commit(next:SavedConversation) { journal.save(selection,next);saved=next }
    /**
     * The per-event save of the projection. A failed write must not stop a live answer (and must never be shown as «разблокируйте телефон»):
     * the projection stays in memory and the next event saves it again; only the pending turn's intent (commit) has to be durable.
     */
    private fun commitProgress(next:SavedConversation) { try {journal.save(selection,next)} catch(_:Exception) {};saved=next }
    /** The failure code the chat is parked on right now (a run that stopped for a reason other than a lost connection); null otherwise. */
    private var parkedOn:String?=null
    fun send(turn:PendingTurn) {
        if(turn.selection!=selection) throw ProtocolFailure("TURN_SELECTION_MISMATCH")
        if(saved.pending!=null) throw ProtocolFailure("PENDING_TURN_EXISTS")
        if(saved.projection!=null) throw ProtocolFailure("ATTACHED_RUN_EXISTS")
        commit(SavedConversation(pending=turn));publish("sending")
        try {persisted(turn)} catch(f:Exception){publish("paused",safeCode(f));return}
        startPending()
    }
    private fun startPending(retried:Boolean=false) {
        val pending=saved.pending ?: return
        try {
            val ack=client.start(pending.envelope)
            val projection=saved.projection?.takeIf { it.runId==ack.runId } ?: StreamProjection(ack.runId)
            commit(saved.copy(pending=pending.accepted(ack.runId),projection=projection))
            gapRetries=0;reconnectTries=0;highWater=projection.cursor;justStarted=true;attach(ack.runId)
        } catch(failure:Exception) {
            // A validation refusal was never accepted, so the same clientMessageId may carry the reduced input.
            if(!retried && pending.runId==null && (failure as? ProtocolFailure)?.code in setOf("BAD_REQUEST","HTTP_400")) {
                val input=pending.envelope["input"]?.objectValue()
                val reduced=input?.let { try {rejectedInput(it)} catch(_:Exception) {null} }
                if(reduced!=null && reduced!=input) { commit(saved.copy(pending=pending.withInput(reduced)));startPending(retried=true);return }
            }
            // The request ran into its deadline, or the link dropped under it. A message held behind a busy project chat looks exactly like this
            // (the server keeps the request until the turn in flight ends): ask the server before calling it «no connection».
            if(pending.runId==null && (failure as? ProtocolFailure)?.code=="NETWORK_UNCERTAIN" && followHeldTurn(pending)) return
            publish("paused",safeCode(failure))
        }
    }
    /** The server accepted [pending] under [run] (its ack was lost, or it was held and started later): follow that run. */
    private fun adoptRun(pending:PendingTurn,run:WireRun) {
        verifyRun(run,expectedRunId=null)
        commit(saved.copy(pending=pending.accepted(run.id),projection=saved.projection?.takeIf { it.runId==run.id } ?: StreamProjection(run.id)))
        gapRetries=0;reconnectTries=0;highWater=saved.projection?.cursor ?: 0;attach(run.id)
    }
    /**
     * [pending] was sent but its answer never came. True when the server explains why: the turn already runs (adopted), or it waits behind the
     * turn in flight of a project's main chat (`runs.ownerQueue`; phase «queued», re-checked every few seconds, never «Нет связи»). False: nothing
     * known on the server, the caller parks the turn as unsent.
     */
    private fun followHeldTurn(pending:PendingTurn):Boolean {
        val sub=selection.subChatId
        return try {
            val active=client.active(sub)
            val known=(active+listOfNotNull(client.latest(sub))).firstOrNull { it.clientMessageId==pending.clientMessageId }
            if(known!=null) {adoptRun(pending,known);return true}
            if(active.isEmpty() && client.ownerQueue(sub).isEmpty()) return false
            holdQueued(pending);true
        } catch(_:Exception) {false}
    }
    private fun holdQueued(pending:PendingTurn) {
        publish("queued")
        val owner=generation
        retryTimer=schedule(QUEUED_POLL_MS) { dispatch { if(owner==generation) queuedPoll(pending.clientMessageId) } }
    }
    private fun queuedPoll(clientMessageId:String) {
        retryTimer=null
        val pending=saved.pending?.takeIf { it.clientMessageId==clientMessageId && it.runId==null } ?: return
        val sub=selection.subChatId
        try {
            val active=client.active(sub)
            val known=(active+listOfNotNull(client.latest(sub))).firstOrNull { it.clientMessageId==clientMessageId }
            when {
                known!=null -> adoptRun(pending,known)
                active.isNotEmpty() || client.ownerQueue(sub).isNotEmpty() -> holdQueued(pending)
                // The turn in flight is over and the server does not know this message (it was never queued, or the server restarted): send it again, same id.
                else -> startPending(retried=true)
            }
        } catch(failure:Exception) {
            val code=safeCode(failure)
            if(code in TRANSIENT_STREAM_CODES) holdQueued(pending) else publish("paused",code)
        }
    }
    /**
     * A turn that never got its ack (offline, app killed) is sent again on reconnect, possibly hours later. If the server did accept it
     * (the ack was lost), attach to that run: same id + another payload would be a CONFLICT. Otherwise the turn is resent with a
     * freshly built deviceContext (time, location fix, battery of the actual send), keeping its clientMessageId.
     */
    private fun resendPending(pending:PendingTurn) {
        val input=pending.envelope["input"]?.objectValue()
        val fresh=input?.let { try {refreshInput(it)} catch(_:Exception) {null} }
        if(fresh==null || fresh==input) { startPending();return }
        val known=(client.active(selection.subChatId)+listOfNotNull(client.latest(selection.subChatId))).firstOrNull { it.clientMessageId==pending.clientMessageId }
        if(known!=null) {
            verifyRun(known,expectedRunId=null)
            commit(saved.copy(pending=pending.accepted(known.id),projection=saved.projection?.takeIf { it.runId==known.id } ?: StreamProjection(known.id)))
            gapRetries=0;reconnectTries=0;highWater=saved.projection?.cursor ?: 0;attach(known.id);return
        }
        commit(saved.copy(pending=pending.withInput(fresh)))
        startPending()
    }
    fun reconnect() {
        var liveHere=false // a live run of THIS chat was confirmed: the transcript cannot stand in for it, the composer stays blocked
        val parked=parkedOn
        detach()
        try {
            client.connect()
            val pending=saved.pending
            if(pending!=null) {
                if(pending.runId==null) resendPending(pending) else resumeRun(pending.runId,replayFresh=parked!=null)
                return
            }
            // The transcript page and the run lookups are independent: side by side (one round trip less on a slow tunnel).
            val pageJob=Parallel.async {client.newestMessages(selection.subChatId)}
            val active=client.active(selection.subChatId).firstOrNull()
            val latest=active ?: client.latest(selection.subChatId)
            state=state.withHistory(Parallel.await(pageJob,40_000))
            if(latest!=null && (!latest.terminal || latest.status in setOf("uncertain","interrupted"))) {
                verifyRun(latest,expectedRunId=null)
                liveHere=!latest.terminal
                commit(SavedConversation(projection=StreamProjection(latest.id))) // New projection always replays from 0.
                gapRetries=0;reconnectTries=0;highWater=0;attach(latest.id)
            } else { commit(SavedConversation());publish(latest?.status ?: "ready") }
        } catch(failure:Exception) {
            val code=safeCode(failure)
            // A run this phone did not start that still cannot be shown: read the transcript instead of parking, so the composer is free.
            if(saved.pending==null && !liveHere && canSettle(code) && settleFromHistory("ready")) return
            publish("paused",code)
        }
    }
    /**
     * «Показать» / reconnect of a turn that already has a run. The server is asked first: a finished run is settled from history (transcript
     * reloaded, journal cleared, composer freed); a live one is followed — from the saved cursor, or, when the chat was parked on a failure,
     * from 0 into a fresh projection (the saved one may be what failed).
     */
    private fun resumeRun(runId:String,replayFresh:Boolean) {
        val run=client.run(runId)
        if(run==null) { if(!settleFromHistory("interrupted")) throw ProtocolFailure("RUN_NOT_FOUND");return }
        verifyRun(run,expectedRunId=runId)
        if(run.terminal) { settle(run);return }
        if(replayFresh || saved.projection?.runId!=runId) commit(saved.copy(projection=StreamProjection(runId)))
        gapRetries=0;reconnectTries=0;highWater=saved.projection?.cursor ?: 0;attach(runId)
    }
    /** Drops the run from the journal and shows the transcript as the server has it. False when the transcript could not be read (nothing changed). */
    private fun settleFromHistory(phase:String):Boolean {
        return try {
            val sub=client.newestMessages(selection.subChatId)
            commit(SavedConversation())
            highWater=0;gapRetries=0;reconnectTries=0;cancelWanted=false
            state=state.withHistory(sub)
            publish(phase);true
        } catch(_:Exception) {false}
    }
    private fun verifyRun(run:WireRun, expectedRunId:String?=saved.projection?.runId) {
        // The run is pinned by chat, sub-chat and (when known) run id. Its provider is the server's choice (2.0.0-beta.36, «Модели») and a
        // run the phone did not start (service job, task, orchestrator, desktop turn) carries any provider and client message id (beta.62).
        if(run.subChatId!=selection.subChatId || run.chatId!=selection.chatId || expectedRunId?.let { it!=run.id }==true) throw ProtocolFailure("RUN_IDENTITY_MISMATCH")
    }
    private fun attach(runId:String,phase:String="streaming") {
        generation++;val owner=generation;attachPhase=phase
        snapshot=null;publish(phase)
        subscription=client.attach(runId,saved.projection?.cursor ?: 0,object:RunObserver {
            override fun onFrame(frame:ViewerFrame)=dispatch {
                if(owner!=generation) return@dispatch
                try {
                    when(frame) {
                        is ViewerFrame.Snapshot->{verifyRun(frame.run);snapshot=frame.run;publish(if(justStarted) "streaming" else if(attachPhase=="reconnecting") "reconnecting" else "replaying");justStarted=false}
                        is ViewerFrame.Event->{
                            // The server's own order is the truth: an event ahead of the snapshot (which only carries the run row) is applied.
                            val projection=saved.projection ?: StreamProjection(runId)
                            val next=projection.apply(frame)
                            commitProgress(saved.copy(projection=next))
                            if(next.cursor>highWater) { highWater=next.cursor;gapRetries=0;reconnectTries=0 }
                            publish(if(frame.chunk.optionalStringOrNull("type")=="finish") "finishing" else "streaming")
                        }
                        ViewerFrame.Reconnect->scheduleReattach(runId,"RECONNECT_REQUIRED")
                        else->Unit
                    }
                } catch(failure:Exception) {
                    val code=safeCode(failure)
                    if(code in TRANSIENT_STREAM_CODES) scheduleReattach(runId,code)
                    else if(replayable(code)) recoverGap(runId,code)
                    else { detach();publish("paused",code) }
                }
            }
            override fun onComplete()=dispatch { if(owner==generation) reconcile(runId) }
            override fun onFailure(code:String)=dispatch {
                if(owner==generation) {
                    if(code in TRANSIENT_STREAM_CODES) scheduleReattach(runId,code)
                    else if(replayable(code)) recoverGap(runId,code)
                    else { detach();publish("paused",code) }
                }
            }
        })
    }
    /**
     * The socket of a run went away (blip, server restart, app was away). The run is most likely still going: reattach from the cursor
     * after 0.5/1/2/4/4 s, in the «reconnecting» phase. The «Ответ продолжается на сервере» banner (phase paused) only appears when the
     * tries are used up without progress. Each try first asks the server for the run, so a finished run is shown as finished, not parked.
     */
    private fun scheduleReattach(runId:String,code:String) {
        detach()
        if(reconnectTries>=RECONNECT_BACKOFF_MS.size) { publish("paused",code);return }
        val delay=RECONNECT_BACKOFF_MS[reconnectTries++]
        publish("reconnecting")
        val owner=generation
        retryTimer=schedule(delay) { dispatch { if(owner==generation) reattachNow(runId,code) } }
    }
    private fun reattachNow(runId:String,code:String) {
        retryTimer=null
        try {
            client.connect()
            val run=client.run(runId) ?: throw ProtocolFailure("RUN_NOT_FOUND")
            verifyRun(run)
            if(run.terminal) { settle(run);return }
            if(cancelWanted) { client.cancel(runId);cancelWanted=false }
        } catch(failure:Exception) {
            val next=safeCode(failure)
            if(next in TRANSIENT_STREAM_CODES) scheduleReattach(runId,next) else publish("paused",next)
            return
        }
        attach(runId,"reconnecting")
    }
    /**
     * A frame or stream failure a replay may fix (REPLAY_GAP, FRAME_TOO_LARGE, any unknown protocol code). The server's run is
     * the truth: a finished run is reconciled from history and never parked; a live one replays from 0 into a fresh projection.
     */
    private fun recoverGap(runId:String,code:String) {
        detach()
        try {
            val run=client.run(runId) ?: throw ProtocolFailure("RUN_NOT_FOUND")
            verifyRun(run)
            if(run.terminal) { settle(run);return }
        } catch(failure:Exception) {
            val next=safeCode(failure)
            if(next in TRANSIENT_STREAM_CODES) scheduleReattach(runId,next) else publish("paused",next)
            return
        }
        if(gapRetries++<2) {
            commit(saved.copy(projection=StreamProjection(runId))) // replays below highWater again: that is not progress
            attach(runId)
        } else publish("paused",code) // replays did not help but the run is live: keep it journaled and the composer blocked (a second send would start a second run); «Показать» retries
    }
    private fun reconcile(runId:String) {
        try {
            val run=client.run(runId) ?: throw ProtocolFailure("RUN_NOT_FOUND");verifyRun(run)
            if(!run.terminal) { scheduleReattach(runId,"TERMINAL_NOT_CONFIRMED");return }
            settle(run)
        } catch(failure:Exception) {
            val code=safeCode(failure)
            if(code in TRANSIENT_STREAM_CODES) scheduleReattach(runId,code) else publish("paused",code)
        }
    }
    /** A finished run: the answer comes from history; the partial projection (and with it any stale tail under the answer) is dropped. */
    private fun settle(run:WireRun) {
        val sub=client.newestMessages(selection.subChatId)
        commit(SavedConversation())
        highWater=0;gapRetries=0;reconnectTries=0;cancelWanted=false
        state=state.withHistory(sub)
        publish(run.status)
    }
    /** «Стоп» was pressed while the link was down: delivered as soon as the run is reattached (the answer must stop, not stay unstoppable behind «Нет связи»). */
    private var cancelWanted=false
    fun cancel() {
        val id=saved.pending?.runId ?: saved.projection?.runId ?: return
        try {
            val requested=client.cancel(id)
            cancelWanted=false
            if(requested) publish("cancel-requested") else reconcile(id)
        } catch(failure:Exception) {
            val code=safeCode(failure)
            // A dropped link is not a failed stop: the stop is remembered, the stream reattaches, and the first reattach sends it.
            if(code in TRANSIENT_STREAM_CODES) { cancelWanted=true;scheduleReattach(id,code) } else publish("paused",code)
        }
    }
    /**
     * Idle catch-up (2.0.0-beta.60): the transcript moved on without this phone (another device, the desktop, a task or the orchestrator wrote
     * to it) and [slice] is its newest page. Replaces the shown page and publishes; true when something changed. Never touches a chat that has a
     * turn or a run of its own (pending turn, attached projection): that run re-reads history itself when it ends (settle), and replacing the
     * page under a streaming answer would flicker it. The phase and problem stay as they are.
     */
    fun adoptHistory(slice:OlderMessages):Boolean {
        if(saved.pending!=null || saved.projection!=null) return false
        if(slice.page.revision==state.page.revision && slice.messages==state.history) return false
        state=state.withHistory(slice)
        publish(state.phase,state.problem)
        return true
    }
    fun pause() { detach();publish("paused") }
    fun detach() { justStarted=false;generation++;subscription?.close();subscription=null;retryTimer?.close();retryTimer=null }
    companion object {
        /** A ProtocolFailure keeps its code (the client already turned a dropped link into NETWORK_UNCERTAIN); an unreadable server answer is DECODE_UNEXPECTED; only the rest is a local storage/lock problem. */
        fun safeCode(failure:Exception):String {
            if(failure is ProtocolFailure) return failure.code
            if(com.gora.mobile.native.FailureCodes.isDecode(failure)) return "DECODE_UNEXPECTED"
            return "LOCAL_STORAGE_OR_LOCK_REQUIRED"
        }
    }
}
