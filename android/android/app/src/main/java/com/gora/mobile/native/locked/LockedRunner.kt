package com.gora.mobile.native.locked

import com.gora.mobile.live.*
import com.gora.mobile.native.TunnelHandle
import com.gora.mobile.transport.ExternalRsaSigner
import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import java.io.Closeable
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/*
 * Design note — lock-screen assistant turns (openspec/changes/add-locked-assistant-token/contract.md).
 *
 * While the keyguard is up the normal session is gone (OwnerRuntime locks it on device lock: the main tunnel key, the vault key and the
 * device token are all user-auth bound and unusable). This runner is the only thing that talks to the server then, and it uses exactly
 * two secrets, both provisioned earlier by LockedProvisioner while the phone was unlocked:
 *   - a SECOND tunnel key (AndroidKeyStore RSA-3072, non-exportable, NOT user-auth bound, no unlocked-device requirement), authorized on
 *     the host through the ordinary `gora-enroll` channel with the same restrictions as the main key (port-forward to 127.0.0.1:4820 only);
 *   - the `gla_` token (AES-GCM at rest under a non-auth-bound Keystore key), which the server limits to runs.* / deviceActions.report /
 *     chats.getSubChat / runtime.whoami of ONE hub sub-chat («Экран блокировки»), locked turns only, claude-code/openai engines only.
 * Nothing here touches SessionOwner, the vault, the main key or the device token. Secrets are never logged (codes only).
 *
 * One turn: own PinnedSshTunnel (second key) → OkHttpGoraClient(Bearer gla_…, whoami must say kind "agent" + our sub-chat) →
 * runs.start {provider:"claude-code", input: VerifiedProviderTurnAdapter text input + deviceContext{locked:true,…}} → runs.attach.
 * Events are mapped by LockedStream (text via StreamProjection; device_action executed natively once per toolCallId and reported with
 * deviceActions.report; request_unlock / needsUnlock / LOCKED_UNSUPPORTED → `unlock`). UNAUTHORIZED/FORBIDDEN on the token → `unlock`
 * + the credential is marked stale (re-issued on the next unlocked connect). The tunnel closes [IDLE_CLOSE_MS] after the run ends, when
 * the sheet closes, and when the device is unlocked. Events reach JS as `lockedRun` {key, state, text?, chip?, reason?, code?}.
 */
class LockedRunner(
    private val store:LockedStore,
    private val keys:LockedKeys,
    private val provisioner:LockedProvisioner,
    private val tunnels:(OwnerServerConfig,ExternalRsaSigner)->TunnelHandle,
    private val clients:(LoopbackEndpoint,DeviceCredential,String)->OwnerClient,
    /** DeviceContext for a locked turn (always `locked: true`; [voice] adds `voice: true`). Called on the runner thread. */
    private val deviceContext:(voice:Boolean)->JsonObject,
    /** DeviceActions.run(...) for one `device_action` input; blocking. */
    private val deviceAction:(inputJson:String)->JsonObject,
    private val keyguardLocked:()->Boolean,
    private val emit:(JsonObject)->Unit,
    private val log:(String)->Unit={},
    private val worker:ScheduledExecutorService=Executors.newSingleThreadScheduledExecutor {r->Thread(r,"gora-locked").apply {isDaemon=true}},
    private val actions:ExecutorService=Executors.newCachedThreadPool {r->Thread(r,"gora-locked-action").apply {isDaemon=true}},
) {
    private class Turn(val key:String,val runId:String,var stream:LockedStream,val executed:MutableSet<String>,var attach:Closeable?=null,var reattached:Boolean=false,var ended:Boolean=false,var failure:String?=null)
    // Worker-thread state only.
    private var tunnel:TunnelHandle?=null
    private var client:OwnerClient?=null
    private var connectedFor:String?=null
    private var turn:Turn?=null
    private var idleClose:ScheduledFuture<*>?=null
    private var timeout:ScheduledFuture<*>?=null

    /** Starts one locked turn; returns the request key the events carry. */
    fun ask(text:String,voice:Boolean):String {
        val key=UUID.randomUUID().toString()
        val prompt=text.trim().take(4000)
        worker.execute {
            try {start(key,prompt,voice)} catch(failure:Exception) {
                val code=(failure as? ProtocolFailure)?.code ?: "LOCKED_FAILED"
                log("locked run failed code=$code")
                endTurn()
                if(code in tokenRefused) {provisioner.markStale();send(key,"unlock",reason="token")}
                else if(code=="LOCKED_UNSUPPORTED" || code=="HTTP_400" || code=="BAD_REQUEST") send(key,"unlock",reason="locked_unsupported")
                else send(key,"error",code=code)
                scheduleClose()
            }
        }
        return key
    }
    /**
     * 2.0.0-beta.13: the `gla_` client for `/voice/transcribe` and `/voice/synthesize` on the lock screen (add-voice-module §4), over the
     * same second tunnel; null when not provisioned, stale or unlocked. Blocking (may open the tunnel): never on the main thread.
     */
    fun voiceClient():OwnerClient? = try {
        worker.submit<OwnerClient?> {
            val record=store.load()
            if(record==null || record.stale || !keyguardLocked()) null else connect(record).also {if(turn==null) scheduleClose()}
        }.get(10,TimeUnit.SECONDS)
    } catch(_:Exception) {null}
    /** Cheap check (no network): a lock-screen voice client can be had. */
    fun voiceReady():Boolean {val record=store.load();return record!=null && !record.stale}
    /** The sheet closed or the device unlocked: detach and close the tunnel now (a running server turn continues on its own). */
    fun close() {worker.execute {endTurn();closeTransport()}}

    private fun start(key:String,prompt:String,voice:Boolean) {
        if(prompt.isBlank()) throw ProtocolFailure("EMPTY_TURN")
        if(!keyguardLocked()) throw ProtocolFailure("NOT_LOCKED")   // unlocked: the normal session handles it
        endTurn();idleClose?.cancel(false)
        val record=store.load() ?: throw ProtocolFailure("LOCKED_NOT_PROVISIONED")
        if(record.stale) throw ProtocolFailure("UNAUTHORIZED")
        send(key,"running")
        val live=connect(record)
        val sub=subChat(live,record)
        val selection=ChatSelection(record.identity,record.chatId,record.subChatId,PROVIDER,"")
        val base=VerifiedProviderTurnAdapter.prepare(selection,sub,prompt)
        val context=JsonObject(deviceContext(voice)+("locked" to JsonPrimitive(true)))
        // 2.0.0-beta.36: «auto» + purpose "locked" — the server applies «Голосовой режим» within the lock-screen engines (else Claude Code).
        var pending=if(com.gora.mobile.live.ServerRouting.auto) PendingTurn.freeze(selection,com.gora.mobile.live.ServerRouting.autoInput(JsonObject(base+("deviceContext" to context)),"locked"),wireProvider="auto")
            else PendingTurn.freeze(selection,JsonObject(base+("deviceContext" to context)))
        val ack=try {live.start(pending.envelope)} catch(failure:ProtocolFailure) {
            // 2.0.0-beta.13: an older server refuses `voiceMode` — the same turn once more without it (`voice: true` still asks for a spoken reply).
            val reduced=if(failure.code=="BAD_REQUEST" || failure.code=="HTTP_400") com.gora.mobile.native.VoiceTurn.withoutMode(pending.envelope["input"]!!.jsonObject) else null
            if(reduced==null) throw failure
            pending=pending.withInput(reduced);live.start(pending.envelope)
        }
        log("locked run started")
        val executed=mutableSetOf<String>()
        val current=Turn(key,ack.runId,LockedStream(ack.runId,executed),executed)
        turn=current
        timeout=worker.schedule(Runnable {if(turn===current && !current.ended) fail(current,"TIMEOUT")},RUN_TIMEOUT_MS,TimeUnit.MILLISECONDS)
        attach(live,current)
    }

    private fun connect(record:LockedRecord):OwnerClient {
        val existing=client
        if(existing!=null && tunnel?.alive==true && connectedFor==record.tokenId) return existing
        closeTransport()
        val signer=try {keys.existing(record.keyAlias)} catch(_:Exception) {throw ProtocolFailure("LOCKED_KEY_UNAVAILABLE")}
        val opened=try {tunnels(record.tunnelConfig,signer)} catch(failure:Exception) {provisioner.tunnelFailed();throw ProtocolFailure("TUNNEL_FAILED")}
        tunnel=opened
        provisioner.tunnelWorked()
        val live=clients(opened.endpoint,record.credential(),record.subChatId)
        client=live;connectedFor=record.tokenId
        // health + whoami: kind "agent", our deviceId, our sub-chat. A failed check never leaves a half-open client for the next turn.
        try {live.connect()} catch(failure:Exception) {closeTransport();throw failure}
        return live
    }

    /** The bound sub-chat's context (cwd); falls back to what provisioning saved when the call is refused or old. */
    private fun subChat(live:OwnerClient,record:LockedRecord):ServerSubChat {
        val fetched=try {ContractV1.subChat(live.call("chats.getSubChat",obj("id" to text(record.subChatId),"includeMessages" to JsonPrimitive(false)),false))} catch(failure:ProtocolFailure) {
            if(failure.code in tokenRefused) throw failure;null
        }
        if(fetched!=null && (fetched.id!=record.subChatId || fetched.chatId!=record.chatId)) throw ProtocolFailure("CHAT_IDENTITY_MISMATCH")
        val context=fetched?.context ?: record.context() ?: throw ProtocolFailure("SERVER_WORKING_PATH_REQUIRED")
        return ServerSubChat(record.subChatId,record.chatId,fetched?.name ?: "Экран блокировки",emptyList(),context)
    }

    private fun attach(live:OwnerClient,current:Turn) {
        current.attach=live.attach(current.runId,0,object:RunObserver {
            override fun onFrame(frame:ViewerFrame) {worker.execute {if(turn===current && !current.ended) handle(live,current,frame)}}
            override fun onComplete() {worker.execute {if(turn===current && !current.ended) complete(live,current)}}
            override fun onFailure(code:String) {worker.execute {if(turn===current && !current.ended) fail(current,code)}}
        })
    }

    private fun handle(live:OwnerClient,current:Turn,frame:ViewerFrame) {
        when(frame) {
            is ViewerFrame.Snapshot->if(frame.run.id!=current.runId || frame.run.subChatId!=store.load()?.subChatId) fail(current,"RUN_IDENTITY_MISMATCH")
            is ViewerFrame.Event->{
                val signals=try {current.stream.apply(frame)} catch(failure:ProtocolFailure) {
                    if(failure.code in setOf("REPLAY_GAP","PART_REPLAY_REQUIRED") && !current.reattached) {
                        // Same recovery as the chat: replay from 0 once; [executed] keeps device actions from running twice.
                        current.reattached=true;current.attach?.close()
                        current.stream=LockedStream(current.runId,current.executed)
                        attach(live,current)
                    } else fail(current,failure.code)
                    return
                }
                for(signal in signals) when(signal) {
                    is LockedSignal.Text->send(current.key,"text",body=signal.text)
                    is LockedSignal.DeviceAction->runAction(live,current,signal)
                    is LockedSignal.Unlock->{
                        // The owner has to unlock; the request continues in the main hub. The server run finishes on its own.
                        log("locked run needs unlock reason=${signal.reason}")
                        send(current.key,"unlock",reason=signal.reason,body=current.stream.text.takeIf {it.isNotBlank()})
                        endTurn();scheduleClose();return
                    }
                    is LockedSignal.Failed->{current.failure=signal.code}
                    LockedSignal.Finished->Unit
                }
            }
            ViewerFrame.Reconnect->fail(current,"RECONNECT_REQUIRED")
            else->Unit
        }
    }

    /** Executes one device_action off the runner thread, shows its chip/card and reports it (the agent waits for the report). */
    private fun runAction(live:OwnerClient,current:Turn,signal:LockedSignal.DeviceAction) {
        val raw=(signal.input["action"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        // Second line of defence (the stream already gates): nothing outside LOCKED_DEVICE_ACTIONS runs over the keyguard.
        if(!LockedPolicy.lockedActionAllowed(raw)) {log("locked action refused");send(current.key,"unlock",reason="action_locked");endTurn();scheduleClose();return}
        send(current.key,"card",chip=chip(signal.toolCallId,"running","Выполняю на телефоне…",null))
        actions.execute {
            val outcome=try {deviceAction(signal.input.toString())} catch(_:Exception) {obj("ok" to JsonPrimitive(false),"detail" to text("внутренняя ошибка"),"chip" to text("Не получилось"))}
            val ok=(outcome["ok"] as? JsonPrimitive)?.booleanOrNull==true
            val detail=(outcome["detail"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            val chipText=(outcome["chip"] as? JsonPrimitive)?.contentOrNull?.takeIf {it.isNotBlank()} ?: detail
            worker.execute {if(turn===current) send(current.key,"card",chip=chip(signal.toolCallId,if(ok) "ok" else "error",chipText,outcome["card"]))}
            val report=JsonObject(buildMap {
                put("runId",text(current.runId));put("toolCallId",text(signal.toolCallId));put("action",text(LockedPolicy.canonicalAction(raw)))
                put("ok",JsonPrimitive(ok));put("detail",text(detail.take(2000)))
                outcome["result"]?.let {put("result",it)}
            })
            try {live.call("deviceActions.report",report,true)} catch(failure:ProtocolFailure) {log("locked report failed code=${failure.code}")}
        }
    }

    private fun complete(live:OwnerClient,current:Turn) {
        val status=try {live.run(current.runId)?.status} catch(_:ProtocolFailure) {null}
        val stream=current.stream
        current.ended=true;timeout?.cancel(false)
        when {
            stream.unlocked->Unit   // already announced
            stream.answerIsUnlock()->send(current.key,"unlock",reason="reply")
            stream.text.isNotBlank()->send(current.key,"done",body=stream.text)
            else->send(current.key,"error",code=current.failure ?: if(status=="completed") "EMPTY_ANSWER" else "RUN_${(status ?: "unknown").uppercase()}")
        }
        endTurn();scheduleClose()
    }

    private fun fail(current:Turn,code:String) {
        current.ended=true;timeout?.cancel(false)
        log("locked stream failed code=$code")
        when {
            current.stream.unlocked->Unit
            code in tokenRefused->{provisioner.markStale();send(current.key,"unlock",reason="token")}
            // A dropped stream after the answer is complete is not worth an error.
            current.stream.finished && current.stream.text.isNotBlank()->send(current.key,"done",body=current.stream.text)
            else->send(current.key,"error",code=code)
        }
        endTurn();scheduleClose()
    }

    private fun endTurn() {
        val current=turn ?: return
        turn=null;current.ended=true;timeout?.cancel(false)
        try {current.attach?.close()} catch(_:Exception) {}
    }
    private fun scheduleClose() {
        idleClose?.cancel(false)
        idleClose=worker.schedule(Runnable {if(turn==null) closeTransport()},IDLE_CLOSE_MS,TimeUnit.MILLISECONDS)
    }
    private fun closeTransport() {
        idleClose?.cancel(false);idleClose=null
        try {client?.close()} catch(_:Exception) {}
        try {tunnel?.close()} catch(_:Exception) {}
        client=null;tunnel=null;connectedFor=null
    }

    private fun chip(id:String,state:String,label:String,card:JsonElement?)=JsonObject(buildMap {
        put("id",text(id));put("state",text(state));put("text",text(label.take(300)))
        card?.takeIf {it is JsonObject}?.let {put("card",it)}
    })
    private fun send(key:String,state:String,body:String?=null,chip:JsonObject?=null,reason:String?=null,code:String?=null) {
        emit(JsonObject(buildMap {
            put("key",text(key));put("state",text(state))
            body?.let {put("text",text(it))};chip?.let {put("chip",it)};reason?.let {put("reason",text(it))};code?.let {put("code",text(it))}
        }))
    }

    companion object {
        const val PROVIDER="claude-code"
        const val IDLE_CLOSE_MS=20_000L
        const val RUN_TIMEOUT_MS=180_000L
        /** The server refused the `gla_` token itself (revoked, rotated, device revoked, or not bound to what we hold). */
        val tokenRefused=setOf("UNAUTHORIZED","FORBIDDEN","DEVICE_MISMATCH")
    }
}
