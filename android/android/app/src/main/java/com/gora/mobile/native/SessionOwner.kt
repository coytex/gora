package com.gora.mobile.native

import com.gora.mobile.live.*
import com.gora.mobile.platform.PhoneKeystoreKey
import com.gora.mobile.platform.Vault
import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import java.io.Closeable
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Main-process foreground session (port of LiveClientOwner without domains and Compose state).
 * The server owns runs; no service keeps a phone tunnel alive. One worker thread + `busy` flag serialise state-changing
 * operations exactly like before; a second operation during `busy` is rejected with BUSY. Domain RPCs (`rpc`, `subscribe`)
 * bypass the queue and only require a verified client.
 */
class SessionOwner(val platform:SessionPlatform,private val sink:EventSink,private val scheduler:ScheduledExecutorService=Executors.newSingleThreadScheduledExecutor {r->Thread(r,"gora-emit").apply {isDaemon=true}},
                   emitIntervalMs:Long=60,internal val log:(String)->Unit={},
                   /** Waits between silent tunnel recovery attempts after a failed one (the last value repeats). */
                   private val recoveryDelaysMs:List<Long> = DEFAULT_RECOVERY_DELAYS_MS):Closeable {
    internal val gate=ForegroundGate(OwnerState())
    private val worker=Executors.newSingleThreadExecutor {r->Thread(r,"gora-owner").apply {isDaemon=true}}
    private val busy=AtomicBoolean(false)
    @Volatile private var connectingOp=false
    /** A connect/restore task is running right now (the assistant's recognizer waits for it instead of dropping to offline). */
    val connectingNow get()=busy.get() && connectingOp
    @Volatile private var restoringOp=false
    private val transferCancelled=AtomicBoolean(false)
    internal val enrollmentKeys=EnrollmentKeyState()
    @Volatile internal var tunnel:TunnelHandle?=null
    @Volatile internal var client:OwnerClient?=null
    @Volatile internal var vault:Vault?=null
    @Volatile private var hint=platform.loadHint()
    private val emitter=ViewEmitter(sink,scheduler,emitIntervalMs)
    private val subscriptions=ConcurrentHashMap<String,Closeable>()
    private val disconnectHooks=CopyOnWriteArrayList<()->Unit>()
    internal val epoch get()=gate.token
    internal val current get()=gate.value
    internal val foreground get()=gate.isForeground
    internal fun valid(owner:Long)=gate.valid(owner)
    internal fun onDisconnect(hook:()->Unit) {disconnectHooks.add(hook)}
    private val lockHooks=CopyOnWriteArrayList<()->Unit>()
    /** Runs when the app is locked (idle, device lock, «Заблокировать»): the preview proxy closes and its secret is forgotten. Not run by a tunnel drop. */
    internal fun onLock(hook:()->Unit) {lockHooks.add(hook)}
    private val connectHooks=CopyOnWriteArrayList<()->Unit>()
    /** Runs after a client is connected and published (reminder queue flush); hooks must not block. */
    internal fun onConnect(hook:()->Unit) {connectHooks.add(hook)}
    /** The tunnel config of the connected enrollment (null while disconnected); the lock-screen provisioning pins its pairing host to it. */
    @Volatile internal var activeConfig:OwnerServerConfig?=null;private set
    private val revokeHooks=CopyOnWriteArrayList<(OwnerClient)->Unit>()
    /** Runs with the still-authorized client right before «Отключить» revokes this device (best effort; failures are swallowed). */
    internal fun onBeforeRevoke(hook:(OwnerClient)->Unit) {revokeHooks.add(hook)}
    private val forgetHooks=CopyOnWriteArrayList<()->Unit>()
    /** Runs after an enrollment was erased locally («Отключить», «Удалить подключение»). */
    internal fun onForget(hook:()->Unit) {forgetHooks.add(hook)}
    val isBusy get()=busy.get()
    fun emit(name:String,json:String) {sink.emit(name,json)}

    companion object {
        /** 2 s, 4 s, 8 s, 15 s, 30 s, then every 60 s. */
        val DEFAULT_RECOVERY_DELAYS_MS=listOf(2_000L,4_000L,8_000L,15_000L,30_000L,60_000L)
    }

    // ---- views -------------------------------------------------------------------------------------------------------------
    fun sessionView():JsonObject=Views.session(current,busy.get(),connectingOp,restoringOp,platform.deviceSecure,hint,offline=tunnelDropped)
    fun chatView():JsonObject=Views.chat(current)
    /** Pushes the current projections to JS (session immediately, chat throttled). */
    internal fun emitViews(immediateChat:Boolean=false) {
        emitter.session(sessionView().toString())
        emitter.chat(immediateChat) {chatView().toString()}
    }

    // ---- state plumbing (as LiveClientOwner.publish/task) ------------------------------------------------------------------
    internal fun publish(owner:Long,value:OwnerState) {
        if(!gate.update(owner) {old->
            // A background read (the catalog) may sign the phone out between the moment the worker built [value] from the connected state and now:
            // the sign-out is final until a new connect starts (which clears the problem first), never undone by a publish built on the older state.
            if(!old.connected && old.problem in authFailures && value.connected) return@update old
            val withDraft=if(old.draftTarget!=null && old.draftTarget==value.draftTarget) value.copy(draft=old.draft,documentContext=old.draft?.context) else value
            // The model catalog is read by a background thread ([ChatSessionOwner.startProviders]) and lands through [update]: a publish built from an
            // older state must never take it away again (a lost update left a conversation «Проверяем модели…» for good). Same server, same catalog.
            if(old.connected && withDraft.connected && old.identity==withDraft.identity) withDraft.copy(providers=old.providers,providersLoaded=old.providersLoaded,providersProblem=old.providersProblem) else withDraft
        }) return
        emitViews()
    }
    /** An atomic change of the state by a thread that is not the owner's worker (a background read that finishes later); publishes only while [owner] is current. */
    internal fun update(owner:Long,change:(OwnerState)->OwnerState) {
        if(gate.update(owner,change)) emitViews()
    }
    /** The server refused THIS device on a read the owner's worker did not run (a background read): the same sign-out as [authFailed], from any thread. */
    internal fun deny(owner:Long,code:String)=authFailed(owner,code)
    /**
     * Serialised operation. [done] receives null on success or the error code (BUSY when another operation runs).
     * Failure semantics follow the old owner: a failed connect or an auth failure drops the connection and resets state to the problem;
     * other failures keep the session and record the problem.
     */
    fun task(name:String,connecting:Boolean=false,done:(String?)->Unit,action:(Long)->Unit) {
        if(!busy.compareAndSet(false,true)) {log("task $name rejected: BUSY");done("BUSY");return}
        val owner=epoch
        log("task $name start epoch=$owner")
        connectingOp=connecting;restoringOp=name=="restore"
        if(!gate.update(owner) {it.copy(problem=null)}) {busy.set(false);connectingOp=false;restoringOp=false;done("LOCKED");return}
        emitViews()
        worker.execute {
            var code:String?=null
            try {
                if(!valid(owner)) {code="LOCKED";return@execute}
                publish(owner,current.copy(problem=null,notice=null));action(owner)
                if(!valid(owner)) code="LOCKED"
            } catch(failure:Exception) {
                code=FailureCodes.codeOf(failure)
                // A background read (the model catalog) may already have signed the phone out: what the worker meets afterwards (LOCKED, NOT_ENROLLED: the client is gone) is not the cause to show.
                // An open that a newer open replaced is no failure at all: the newer one shows its own result.
                if(valid(owner) && code!=OPEN_SUPERSEDED && !(current.problem in authFailures && !current.connected)) {
                    if(!current.connected || code in authFailures) {
                        // A dead network says nothing about the key: keep the unlocked vault so the next attempt needs no PIN.
                        disconnectResources(keepVault=code=="NETWORK_UNCERTAIN" && code !in authFailures)
                        publish(owner,OwnerState(problem=code,enrollments=current.enrollments,locked=false))
                    }
                    else publish(owner,current.copy(problem=code,canSend=if(code=="NETWORK_UNCERTAIN") current.canSend else false))
                }
            } finally {
                if(owner!=epoch) disconnectResources()
                gate.update(owner) {it.copy(transferActive=false)}
                connectingOp=false;restoringOp=false;busy.set(false)
                emitViews()
                log("task $name end code=${code ?: "ok"} epoch=$owner")
                done(code)
            }
        }
    }
    // ---- opening a conversation (2026-12-02) ---------------------------------------------------------------------------------
    // Two screens (the project's chat and the task's, a re-render after the app came back) asked for the same conversation at once: the second was
    // rejected BUSY and the first paid for a second full load. Now an open is identified by its target [key]:
    //  - the same target while it is opening (or queued behind the one opening) JOINS it: one load, every caller gets its result;
    //  - another target replaces what is queued and tells the one opening to stop at its next checkpoint (it ends with OPEN_SUPERSEDED, no problem
    //    is shown), the newest request runs next - never BUSY between two opens.
    // Anything else on the owner (send, connect, model pick) still answers BUSY through [task] as before.
    private class OpenRequest(val key:String,val name:String,val action:(Long,()->Boolean)->Unit) {
        val waiters=CopyOnWriteArrayList<(String?)->Unit>()
        @Volatile var cancelled=false
    }
    private val openLock=Any()
    private var openRunning:OpenRequest?=null
    private var openPending:OpenRequest?=null
    /** [action] gets a `cancelled` probe it should check between its reads; once true it must stop (throw [OPEN_SUPERSEDED]). */
    fun openTask(key:String,name:String,done:(String?)->Unit,action:(Long,()->Boolean)->Unit) {
        val request:OpenRequest;var dropped:OpenRequest?=null
        synchronized(openLock) {
            val running=openRunning;val pending=openPending
            if(pending!=null && pending.key==key) {pending.waiters.add(done);log("open $name joins the queued one");return}
            if(pending==null && running!=null && running.key==key && !running.cancelled) {running.waiters.add(done);log("open $name joins the running one");return}
            request=OpenRequest(key,name,action).also {it.waiters.add(done)}
            if(running!=null) {
                running.cancelled=true;dropped=pending;openPending=request
                log("open $name supersedes ${running.name}")
            } else openRunning=request
        }
        dropped?.waiters?.forEach {it(OPEN_SUPERSEDED)}
        if(openRunning===request) startOpen(request)
    }
    private fun startOpen(request:OpenRequest) {
        task(request.name,false,{code->
            var next:OpenRequest?=null
            synchronized(openLock) {
                if(openRunning===request) {openRunning=null;next=openPending;openPending=null;openRunning=next}
            }
            request.waiters.forEach {it(code)}
            next?.let {startOpen(it)}
        }) {owner->request.action(owner) {request.cancelled}}
    }
    /** Runs [action] on the owner worker without the busy gate (callbacks from the chat coordinator). */
    internal fun dispatch(owner:Long,action:()->Unit) {worker.execute {if(valid(owner)) action()}}

    // ---- connection --------------------------------------------------------------------------------------------------------
    /**
     * No live session: «LOCKED» in the background; in front, «NOT_ENROLLED» only when the phone really holds no connection. An enrolled phone whose session was
     * closed (a tunnel recovery that gave up and locked, a client that went away) is a lost link — «TUNNEL_CLOSED», which the app answers with a restore
     * and one repeat — not «Телефон ещё не подключён» (D2, 2026-12-02: that text stuck for minutes after an outage until the app was restarted).
     */
    internal fun live():OwnerClient=client ?: throw ProtocolFailure(if(!foreground) "LOCKED" else if(hint.enrollments>0) "TUNNEL_CLOSED" else "NOT_ENROLLED")
    internal fun api()=MobileApi(live())
    private fun remember(infos:List<EnrollmentInfo>,label:String=hint.label) {
        val next=SessionHint(infos.size,label,infos.find {it.active}?.id)
        if(next!=hint) {hint=next;platform.saveHint(next)}
    }
    fun generatePhoneKey(owner:Long,wizardId:String) {
        val ticket=enrollmentKeys.begin(wizardId) {PhoneKeystoreKey.UNLOCKED_PREFIX+UUID.randomUUID()}
        publish(owner,current.copy(pendingEnrollmentKey=null))
        val publicKey=com.gora.mobile.transport.PhoneSshIdentity(platform.createKey(ticket.alias)).authorizedKey()
        if(!valid(owner)) return
        val pending=enrollmentKeys.complete(ticket,publicKey) ?: return
        publish(owner,current.copy(pendingEnrollmentKey=pending))
    }
    fun enroll(owner:Long,config:OwnerServerConfig,code:String,wizardId:String,keyId:String) {
        // Reject stale/active/foreign-wizard keys before enrollment/connection side effects.
        val (expected,alias,signer)=checkedKey(wizardId,keyId)
        bind(owner,expected,alias,signer,config,code)
    }
    /**
     * One-scan pairing (mobile-handoff.md §2), strictly in order: the device key was generated by [generatePhoneKey]; the host's
     * `gora-enroll` channel authorizes its public line for `gora-tunnel`; then the pinned tunnel opens and `/bootstrap` redeems the code.
     * Nothing durable is written before the device token is saved; the decoded payload is not kept.
     */
    fun pair(owner:Long,pairing:com.gora.mobile.transport.PhonePairing,wizardId:String,keyId:String) {
        val (expected,alias,signer)=checkedKey(wizardId,keyId)
        val label=platform.deviceLabel()
        log("pair enroll epoch=$owner")
        platform.authorizePhoneKey(pairing,expected.publicKey,label)
        if(!valid(owner)) return
        log("pair tunnel epoch=$owner")
        bind(owner,expected,alias,signer,pairing.tunnelConfig(),pairing.bootstrapCode)
    }
    private fun checkedKey(wizardId:String,keyId:String):Triple<PendingEnrollmentKey,String,com.gora.mobile.transport.ExternalRsaSigner> {
        val expected=enrollmentKeys.pendingFor(wizardId) ?: throw ProtocolFailure("GENERATE_PHONE_KEY_FIRST")
        if(expected.keyId!=keyId) throw ProtocolFailure("ENROLLMENT_KEY_CHANGED")
        val alias=enrollmentKeys.requireAlias(expected)
        val signer=platform.existingKey(alias)
        enrollmentKeys.verifyPublicKey(expected,com.gora.mobile.transport.PhoneSshIdentity(signer).authorizedKey())
        return Triple(expected,alias,signer)
    }
    private fun bind(owner:Long,expected:PendingEnrollmentKey,alias:String,signer:com.gora.mobile.transport.ExternalRsaSigner,config:OwnerServerConfig,code:String) {
        disconnectResources();val unlocked=platform.openVault();vault=unlocked
        val connection=platform.connectTunnel(config,signer)
        if(!valid(owner)) {connection.close();return};tunnel=connection
        val credential=platform.redeem(connection.endpoint,config.serverId,config.profileId,code,platform.deviceLabel())
        // A-08: from here the server holds an owner device for this credential. Until it is saved on the phone, every way out revokes it.
        if(!valid(owner)) {platform.discardCredential(connection.endpoint,credential);return}
        try {unlocked.saveEnrollment(config,credential,alias)} catch(failure:Throwable) {platform.discardCredential(connection.endpoint,credential);throw failure}
        enrollmentKeys.consume(expected)
        publish(owner,current.copy(pendingEnrollmentKey=null))
        openClient(owner,config,credential)
    }
    fun restoreConnection(owner:Long,expected:BoundIdentity?=null) {
        // Same unlocked session, only the network went away: rebuild the tunnel without touching the vault or the open chat.
        if(expected==null && client!=null && vault!=null && tunnelDropped) {
            when(val result=recoverTunnel(owner)) {
                Recovery.Recovered,Recovery.Stale->return
                Recovery.Offline->throw ProtocolFailure("NETWORK_UNCERTAIN")
                is Recovery.Denied->throw ProtocolFailure(result.code)
                Recovery.Failed,Recovery.Skipped->{}   // needs the prompt (or is not a plain drop): the full path below says why
            }
        }
        // The vault of this foreground session is still unlocked after a network failure: reuse it instead of asking the Keystore again.
        val kept=vault
        disconnectResources(keepVault=kept!=null);val unlocked=kept ?: platform.openVault();vault=unlocked
        val enrolled=unlocked.activeEnrollment() ?: throw ProtocolFailure("NOT_ENROLLED")
        if(expected!=null && enrolled.credential.identity!=expected) throw ProtocolFailure("SERVER_PROFILE_MISMATCH")
        val connection=platform.connectTunnel(enrolled.config,platform.existingKey(enrolled.sshAlias))
        if(!valid(owner)) {connection.close();return};tunnel=connection;enrollmentKeys.activate(enrolled.sshAlias);openClient(owner,enrolled.config,enrolled.credential)
    }
    private fun openClient(owner:Long,server:OwnerServerConfig,credential:DeviceCredential) {
        val connection=tunnel ?: throw ProtocolFailure("TUNNEL_CLOSED")
        val live=platform.newClient(connection.endpoint,credential);client=live;live.connect();activeConfig=server
        // lock()/disconnect on another thread may have closed the vault while this connect was running: that is LOCKED, not an NPE.
        val infos=(vault ?: throw ProtocolFailure("LOCKED")).enrollmentInfos();val label="${server.serverId} / ${server.profileId}"
        val key=com.gora.mobile.transport.PhoneSshIdentity(platform.existingKey(enrollmentKeys.activeAlias ?: throw ProtocolFailure("KEY_UNAVAILABLE"))).authorizedKey()
        remember(infos,label)
        publish(owner,OwnerState(connected=true,identity=credential.identity,enrollments=infos,publicKey=key,serverLabel=label))
        connectHooks.forEach {try {it()} catch(_:Exception) {}}
        // The user has just got through whatever prompt this key needed: swap it for one that never asks again (best effort, retried on every connect).
        dispatch(owner) {upgradeTunnelKey(owner)}
    }
    /**
     * Replaces an auth-bound tunnel key (<= beta.59: PIN/strong unlock again every 30 min, so face-unlock users were asked constantly) by a
     * [PhoneKeystoreKey.UNLOCKED_PREFIX] key: generated in the Keystore, authorized on the host through the same `pairing.issue` +
     * `gora-enroll` path as the lock-screen key, proven by opening a tunnel with it, and only then written into the enrollment; the old key
     * is erased last. Any failure leaves the working key in place. The old host authorized_keys line is not removable from the phone
     * (`gora-enroll` has only `authorize`); it is useless once the private key is gone.
     */
    internal fun upgradeTunnelKey(owner:Long) {
        val open=vault ?: return;val live=client ?: return;val config=activeConfig ?: return
        var fresh:String?=null
        try {
            val enrolled=open.activeEnrollment() ?: return
            if(!PhoneKeystoreKey.isUserAuthBound(enrolled.sshAlias) || !platform.deviceSecure) return
            val alias=PhoneKeystoreKey.UNLOCKED_PREFIX+UUID.randomUUID();fresh=alias
            val signer=platform.createKey(alias)
            val pairing=pairingFrom(live.call("pairing.issue",JsonObject(emptyMap()),true))
            if(pairing.hostFingerprint!=config.fingerprint || pairing.serverId!=enrolled.credential.identity.serverId || pairing.profileId!=enrolled.credential.identity.profileId) throw ProtocolFailure("ENROLLMENT_IDENTITY_MISMATCH")
            platform.authorizePhoneKey(pairing,com.gora.mobile.transport.PhoneSshIdentity(signer).authorizedKey(),platform.deviceLabel())
            platform.connectTunnel(pairing.tunnelConfig(),signer).close()   // proof that the host accepts the new key
            if(!valid(owner) || vault!==open) return
            val old=open.replaceSshAlias(enrolled.id,alias);fresh=null
            enrollmentKeys.activate(alias)
            try {platform.eraseKey(old)} catch(_:Exception) {}
            log("tunnel key upgraded")
        } catch(failure:Exception) {
            log("tunnel key upgrade failed code=${FailureCodes.codeOf(failure)}")
        } finally {
            fresh?.let {try {platform.eraseKey(it)} catch(_:Exception) {}}
        }
    }
    /** Outcome of a silent tunnel recovery. */
    internal sealed class Recovery {
        object Recovered:Recovery()
        /** Nothing to do (no live client, or the tunnel is fine). */
        object Skipped:Recovery()
        /** The session changed under the attempt. */
        object Stale:Recovery()
        /** The network or the server is not reachable yet: retry later, keep the session. */
        object Offline:Recovery()
        /** Not retryable silently (the Keystore wants a prompt, the host key changed, the server dropped this key). */
        object Failed:Recovery()
        /** The server answered and refused this device. */
        class Denied(val code:String):Recovery()
    }
    private val recoveryAttempt=java.util.concurrent.atomic.AtomicInteger(0)
    private val recoveryPending=AtomicBoolean(false)
    private val recoveryMissed=AtomicBoolean(false)
    /** Backoff steps used so far (tests). */
    internal val recoveryAttempts get()=recoveryAttempt.get()
    /** A retry of the silent recovery is already scheduled. */
    val recoveryScheduled get()=recoveryPending.get()
    /** Waits [recoveryDelaysMs] (the last repeats) and tries again while the tunnel is still down and the app is in front. */
    private fun scheduleRecovery(advance:Boolean=true) {
        if(!recoveryPending.compareAndSet(false,true)) return
        // A busy owner (another task running) is not a failed attempt: it must not eat a backoff step.
        val delay=recoveryDelaysMs[minOf(if(advance) recoveryAttempt.getAndIncrement() else recoveryAttempt.get(),recoveryDelaysMs.lastIndex)]
        log("tunnel retry in ${delay}ms")
        try {
            scheduler.schedule(Runnable {
                recoveryPending.set(false)
                if(tunnelDropped) {
                    // In the background nothing may run (the gate would drop it): do it once as soon as the app is back in front.
                    if(foreground) recoverTunnelAsync() else recoveryMissed.set(true)
                }
            },delay,java.util.concurrent.TimeUnit.MILLISECONDS)
        } catch(_:java.util.concurrent.RejectedExecutionException) {recoveryPending.set(false)}
    }
    /**
     * Silent tunnel recovery while the session is unlocked: the vault (and its RAM data key) is still open, so only the SSH signature
     * needs the Keystore. Works without a prompt within the key's user-auth window; otherwise signing fails and nothing changes (the caller
     * falls back to the usual restore → unlock screen). A network or server that is not back yet is [Recovery.Offline]: the session stays.
     */
    private fun recoverTunnel(owner:Long):Recovery {
        val open=vault ?: return Recovery.Skipped
        if(client==null || tunnel?.alive!=false) return Recovery.Skipped
        var fresh:TunnelHandle?=null;var freshClient:OwnerClient?=null
        try {
            val enrolled=open.activeEnrollment() ?: return Recovery.Failed
            fresh=platform.connectTunnel(enrolled.config,platform.existingKey(enrolled.sshAlias))
            freshClient=platform.newClient(fresh.endpoint,enrolled.credential);freshClient.connect()
            if(!valid(owner)) {freshClient.close();fresh.close();return Recovery.Stale}
            closeSubscriptions()
            val oldClient=client;val oldTunnel=tunnel
            tunnel=fresh;client=freshClient
            try {oldClient?.close()} catch(_:Exception) {}
            try {oldTunnel?.close()} catch(_:Exception) {}
            recoveryAttempt.set(0)
            publish(owner,current.copy(problem=null))
            log("tunnel recovered silently epoch=$owner")
            return Recovery.Recovered
        } catch(failure:Exception) {
            try {freshClient?.close()} catch(_:Exception) {}
            try {fresh?.close()} catch(_:Exception) {}
            val code=FailureCodes.codeOf(failure)
            log("tunnel recovery failed code=$code ${failure.javaClass.simpleName}")
            return when {
                FailureCodes.needsAuth(failure)->Recovery.Failed
                code in authFailures->Recovery.Denied(code)
                code=="CONNECTION_KEY_OR_STORAGE_FAILED"->Recovery.Failed
                else->Recovery.Offline   // NETWORK_UNCERTAIN, TUNNEL_CLOSED, a server that is still starting
            }
        }
    }
    /** True while connected but the SSH tunnel is gone. */
    val tunnelDropped get()=client!=null && tunnel?.alive==false
    /** The unlocked key material is held in RAM (a live client, or a vault kept open after a network failure). */
    val holdsKey get()=client!=null || vault!=null
    /**
     * Queues a silent recovery on the owner worker; [done] gets whether the tunnel was replaced. A busy owner skips it (and tries again
     * later). A failed attempt schedules the next one with a growing delay, so a network blip or a server restart heals without a prompt.
     */
    fun recoverTunnelAsync(done:(Boolean)->Unit={}) {
        if(!tunnelDropped) {done(false);return}
        var outcome:Recovery=Recovery.Skipped
        task("recoverTunnel",done={code->
            if(code=="BUSY" && tunnelDropped) scheduleRecovery(advance=false)
            done(outcome===Recovery.Recovered)
        }) {owner->
            outcome=try {recoverTunnel(owner)} catch(_:Exception) {Recovery.Failed}
            when(val result=outcome) {
                Recovery.Offline->scheduleRecovery()
                is Recovery.Denied->authFailed(owner,result.code)
                // Not retryable silently (a prompt is needed): lock instead of showing «Нет связи, повторяем…» forever.
                Recovery.Failed->lock(stayForeground=foreground,reason="tunnel-needs-user")
                else->{}
            }
        }
    }
    fun showEnrollments(owner:Long):List<EnrollmentInfo> {
        // A live session keeps its vault open: «Сервер Gora» lists the other connections without tearing this one down.
        val open=vault
        if(client!=null && open!=null) return open.enrollmentInfos()
        disconnectResources();val unlocked=platform.openVault();vault=unlocked
        val infos=unlocked.enrollmentInfos();remember(infos)
        publish(owner,OwnerState(enrollments=infos));return infos
    }
    fun switchEnrollment(owner:Long,id:String) {
        disconnectResources();val unlocked=platform.openVault();vault=unlocked;unlocked.selectEnrollment(id)
        restoreConnection(owner)
    }
    fun removeLocalEnrollment(owner:Long,id:String):List<EnrollmentInfo> {
        // Another saved connection while this one is live: forget it and leave the session (and the lock-screen credential of the active server) alone.
        val open=vault
        if(client!=null && open!=null) {
            val target=open.enrollmentInfos().find {it.id==id} ?: throw ProtocolFailure("ENROLLMENT_NOT_FOUND")
            if(!target.active) {
                platform.eraseKey(open.removeEnrollment(id))
                val rest=open.enrollmentInfos();remember(rest)
                publish(owner,current.copy(enrollments=rest));return rest
            }
        }
        disconnectResources();val unlocked=platform.openVault();vault=unlocked
        val alias=unlocked.removeEnrollment(id);platform.eraseKey(alias)
        forgetHooks.forEach {try {it()} catch(_:Exception) {}}
        val infos=unlocked.enrollmentInfos();remember(infos,if(infos.isEmpty()) "" else hint.label)
        publish(owner,OwnerState(enrollments=infos));return infos
    }
    /**
     * «Отключить»: revoke this device's server token, then forget the connection locally (no host call; the tunnel key is forward-only).
     * The connections screen closes the live session to read the vault, so without a client reconnect the active enrollment first —
     * quietly, without publishing a connected state (the caller unlocked the device just before).
     */
    fun revoke(owner:Long) {
        val active=client ?: run {
            disconnectResources();val unlocked=platform.openVault();vault=unlocked
            val enrolled=unlocked.activeEnrollment() ?: throw ProtocolFailure("NOT_ENROLLED")
            val connection=platform.connectTunnel(enrolled.config,platform.existingKey(enrolled.sshAlias))
            if(!valid(owner)) {connection.close();return};tunnel=connection;enrollmentKeys.activate(enrolled.sshAlias)
            platform.newClient(connection.endpoint,enrolled.credential).also {client=it;it.connect()}
        }
        revokeHooks.forEach {try {it(active)} catch(_:Exception) {}}
        active.revokeCurrentDevice();val alias=vault!!.eraseEnrollmentLocally();platform.eraseKey(alias)
        forgetHooks.forEach {try {it()} catch(_:Exception) {}}
        val infos=try {vault!!.enrollmentInfos()} catch(_:Exception) {emptyList()}
        remember(infos,"")
        disconnectResources();publish(owner,OwnerState(problem="DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER",enrollments=infos))
    }
    fun onForeground() {
        log("foreground");gate.resume();recoveryAttempt.set(0);emitViews()
        if(recoveryMissed.getAndSet(false) && tunnelDropped) recoverTunnelAsync()
    }
    /** [stayForeground]: explicit lock from the UI while the app is visible must not block the next restore (the gate would stay backgrounded). */
    fun lock(stayForeground:Boolean=false,reason:String="user") {
        log("lock reason=$reason stayForeground=$stayForeground")
        lockHooks.forEach {try {it()} catch(_:Exception) {}}
        gate.lock(OwnerState(locked=true))
        if(stayForeground) gate.resume()
        disconnectResources();emitViews(true)
    }
    /** [keepVault]: close the connection but leave the unlocked vault (RAM data key) in place for the next attempt. */
    internal fun disconnectResources(keepVault:Boolean=false) {
        recoveryMissed.set(false)
        disconnectHooks.forEach {it()}
        closeSubscriptions()
        client?.close();client=null;activeConfig=null;tunnel?.close();tunnel=null
        if(!keepVault) {vault?.close();vault=null}
        enrollmentKeys.disconnected()
    }
    override fun close() {lock();enrollmentKeys.clearPending();worker.shutdownNow();scheduler.shutdownNow()}

    // ---- transfers (flag shared with AssetBridge) --------------------------------------------------------------------------
    fun cancelTransfer() {transferCancelled.set(true)}
    internal fun beginTransfer(owner:Long) {transferCancelled.set(false);publish(owner,current.copy(transferActive=true))}
    internal val transferWasCancelled get()=transferCancelled.get()
    internal fun progress(kind:String,done:Long,total:Long) {
        sink.emit("transferProgress",obj("kind" to text(kind),"done" to JsonPrimitive(done),"total" to JsonPrimitive(total)).toString())
    }

    // ---- domain RPC and subscriptions (no queue, verified client only) -----------------------------------------------------
    /** runtime.lockedAssistant.issue returns the `gla_` token: only the native provisioning may call it, never JS. */
    private val deniedPaths=setOf("runtime.revokeDevice","runtime.lockedAssistant.issue")
    private fun checkedPath(path:String):String {
        if(!path.matches(Regex("[A-Za-z0-9_]{1,64}(\\.[A-Za-z0-9_]{1,64}){0,3}")) || path in deniedPaths || path.startsWith("bootstrap") || path.startsWith("devices.")) throw ProtocolFailure("RPC_PATH_REJECTED")
        return path
    }
    private fun parseInput(inputJson:String):JsonElement {
        if(inputJson.isBlank()) return JsonObject(emptyMap())
        return ContractV1.parse(inputJson)
    }
    fun rpc(path:String,inputJson:String,mutation:Boolean):String {
        val clean=checkedPath(path);val input=parseInput(inputJson);val owner=epoch
        var active=live()
        return try {
            try {active.call(clean,input,mutation).toString()} catch(failure:ProtocolFailure) {
                // TUNNEL_CLOSED is raised before anything is sent, so one retry after a silent tunnel recovery is safe.
                if(failure.code!="TUNNEL_CLOSED" || !tunnelDropped) throw failure
                val latch=java.util.concurrent.CountDownLatch(1);var ok=false
                recoverTunnelAsync {ok=it;latch.countDown()}
                if(!latch.await(25,java.util.concurrent.TimeUnit.SECONDS) || !ok) throw failure
                active=live();active.call(clean,input,mutation).toString()
            }
        } catch(failure:ProtocolFailure) {
            log("rpc $clean failed code=${failure.code}")
            if(failure.code in authFailures) authFailed(owner,failure.code)
            throw failure
        }
    }
    private fun authFailed(owner:Long,code:String) {
        if(!valid(owner)) return
        disconnectResources();publish(owner,OwnerState(problem=code,enrollments=current.enrollments))
    }
    fun subscribe(path:String,inputJson:String):String {
        val clean=checkedPath(path);val input=parseInput(inputJson);val owner=epoch
        if(subscriptions.size>=8) throw ProtocolFailure("SUBSCRIPTION_LIMIT")
        val id=UUID.randomUUID().toString()
        val handle=live().subscribe(clean,input,object:SubscriptionObserver {
            override fun onData(data:JsonElement) {
                if(subscriptions.containsKey(id)) sink.emit("subscriptionEvent",obj("id" to text(id),"data" to data).toString())
            }
            override fun onComplete() {closed(id,null)}
            override fun onFailure(code:String) {
                closed(id,code)
                if(code in authFailures) authFailed(owner,code)
            }
        })
        subscriptions[id]=handle
        log("subscribe $clean id=$id")
        return id
    }
    private fun closed(id:String,code:String?) {
        if(subscriptions.remove(id)==null) return
        log("subscription $id closed code=${code ?: "none"}")
        sink.emit("subscriptionClosed",obj("id" to text(id),"code" to (code?.let(::text) ?: JsonNull)).toString())
    }
    fun unsubscribe(id:String) {subscriptions.remove(id)?.let {try {it.close()} catch(_:Exception) {}}}
    private fun closeSubscriptions() {
        val ids=subscriptions.keys.toList()
        for(id in ids) {
            val handle=subscriptions.remove(id) ?: continue
            try {handle.close()} catch(_:Exception) {}
            sink.emit("subscriptionClosed",obj("id" to text(id),"code" to text("TUNNEL_CLOSED")).toString())
        }
    }
}

internal fun pairingFrom(value:JsonElement):com.gora.mobile.transport.PhonePairing {
    val d=value.objectValue()
    return try {
        com.gora.mobile.transport.PhonePairing(d.string("host"),d.number("sshPort").toInt(),d.string("serverId"),d.string("profileId"),d.string("hostFingerprint"),d.string("bootstrapCode"),d.string("pairCode"))
    } catch(failure:ProtocolFailure) {throw failure} catch(_:IllegalArgumentException) {throw ProtocolFailure("PAIR_PAYLOAD_INVALID")}
}
