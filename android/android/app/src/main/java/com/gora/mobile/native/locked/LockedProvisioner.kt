package com.gora.mobile.native.locked

import com.gora.mobile.live.*
import com.gora.mobile.native.SessionPlatform
import com.gora.mobile.native.authFailures
import com.gora.mobile.native.ensureLockedSubChat
import com.gora.mobile.native.pairingFrom
import com.gora.mobile.transport.OwnerServerConfig
import com.gora.mobile.transport.PhonePairing
import com.gora.mobile.transport.PhoneSshIdentity
import kotlinx.serialization.json.*
import java.util.UUID

/**
 * Keeps the lock-screen credential in step with the server while the phone is UNLOCKED and the normal session is connected (device
 * token). Sequence of a full provisioning ([LockedPlan.Issue] with rotateKey):
 *  1. `chats.ensureMain` + the hub's «Экран блокировки» sub-chat ([ensureLockedSubChat], created once; the open chat is untouched);
 *  2. `chats.getSubChat {includeMessages:false}` → its cwd/mode (fallback for the locked turn);
 *  3. a new non-auth-bound RSA-3072 Keystore key ([LockedKeys.create]);
 *  4. `pairing.issue()` → one-time pairCode (its host pin must equal the connected enrollment's);
 *  5. the existing `gora-enroll` channel ([SessionPlatform.authorizePhoneKey], exactly like pairing) authorizes the second public key → deviceKeyId;
 *  6. `runtime.lockedAssistant.issue({subChatId})` → `gla_` token (rotates: the previous one dies at once);
 *  7. the record is saved encrypted; the previous second key is erased.
 * A token-only refresh ([LockedPlan.Issue] without rotateKey) does 1, 2, 6, 7. Every public method is serialised.
 */
class LockedProvisioner(private val platform:SessionPlatform,private val keys:LockedKeys,private val store:LockedStore,
                        private val prefs:LockedPrefs,private val log:(String)->Unit={},private val now:()->Long=System::currentTimeMillis,
                        /** QA builds: the QA hub sub-chat to bind to (throws when missing — fail closed); null in published builds. */
                        private val qaSubChat:()->String?={null}) {
    /** null: unknown yet; false: this server image has no `runtime.lockedAssistant.*` (re-checked after a process restart). */
    @Volatile var supported:Boolean?=null;private set

    /**
     * Called after every unlocked connect and when the setting changes. [config] is the connected enrollment's tunnel config.
     * Returns the plan that was applied (null: nothing asked / unsupported). Failures are logged by code and swallowed.
     */
    @Synchronized fun sync(client:OwnerClient,config:OwnerServerConfig?,enabled:Boolean):LockedPlan? {
        if(supported==false) {if(!enabled) eraseLocal();return null}
        val status=try {LockedStatus.parse(client.call("runtime.lockedAssistant.status",JsonObject(emptyMap()),false))} catch(failure:ProtocolFailure) {
            if(failure.code in LockedPolicy.UNSUPPORTED) {supported=false;log("locked: server has no lock-screen tokens");if(!enabled) eraseLocal()}
            else log("locked: status failed code=${failure.code}")
            return null
        }
        supported=true
        val record=store.load()
        val plan=LockedPolicy.plan(enabled,record,client.identity,status,now(),prefs.pendingRevoke)
        try {
            when(plan) {
                LockedPlan.Keep->Unit
                is LockedPlan.Disable->{revokeRemote(client);eraseLocal()}
                is LockedPlan.Issue->{
                    // A record of another server/profile/device (re-pair, switched connection) is forgotten before the new one is made.
                    val same=record?.takeIf {it.identity==client.identity}
                    if(record!=null && same==null) eraseLocal()
                    issue(client,config,same,plan.rotateKey)
                }
            }
            log("locked: plan=${plan.javaClass.simpleName}${(plan as? LockedPlan.Issue)?.let {" rotateKey=${it.rotateKey}"} ?: ""}")
        } catch(failure:Exception) {
            log("locked: ${plan.javaClass.simpleName} failed code=${(failure as? ProtocolFailure)?.code ?: failure.javaClass.simpleName}")
        }
        return plan
    }

    private fun issue(client:OwnerClient,config:OwnerServerConfig?,previous:LockedRecord?,rotate:Boolean) {
        val identity=client.identity
        val (hubId,listed)=ensureLockedSubChat(client,qaSubChat())
        val context=try {ContractV1.subChat(client.call("chats.getSubChat",obj("id" to text(listed.id),"includeMessages" to JsonPrimitive(false)),false)).context} catch(failure:ProtocolFailure) {
            if(failure.code in authFailures) throw failure;null
        }
        val rotateKey=rotate || previous==null
        var alias=previous?.keyAlias;var deviceKeyId=previous?.deviceKeyId;var keyCreatedAt=previous?.keyCreatedAt ?: 0L
        var tunnel=previous?.tunnelConfig
        var created:String?=null
        try {
            if(rotateKey) {
                val pinned=config ?: throw ProtocolFailure("NOT_CONNECTED")
                val fresh="gora.phone.locked.v1."+UUID.randomUUID()
                val signer=keys.create(fresh);created=fresh
                val pairing=pairingFrom(client.call("pairing.issue",JsonObject(emptyMap()),true))
                // The second key is authorized only on the host this phone is already connected to (same pin, same server/profile).
                if(pairing.hostFingerprint!=pinned.fingerprint || pairing.serverId!=identity.serverId || pairing.profileId!=identity.profileId) throw ProtocolFailure("ENROLLMENT_IDENTITY_MISMATCH")
                val label=(platform.deviceLabel()+" · экран блокировки").take(64)
                deviceKeyId=platform.authorizePhoneKey(pairing,PhoneSshIdentity(signer).authorizedKey(),label)
                alias=fresh;keyCreatedAt=now();tunnel=pairing.tunnelConfig()
            }
            val issued=client.call("runtime.lockedAssistant.issue",obj("subChatId" to text(listed.id)),true).objectValue()
            val token=issued.string("token")
            if(issued.string("subChatId")!=listed.id || issued.string("chatId")!=hubId) throw ProtocolFailure("LOCKED_BINDING_MISMATCH")
            val endpoint=tunnel ?: throw ProtocolFailure("NOT_CONNECTED")
            val record=LockedRecord(token,issued.string("tokenId"),hubId,listed.id,issued.optionalStringOrNull("createdAt") ?: now().toString(),
                deviceKeyId ?: throw ProtocolFailure("KEY_UNAVAILABLE"),alias ?: throw ProtocolFailure("KEY_UNAVAILABLE"),keyCreatedAt,
                identity.serverId,identity.profileId,identity.deviceId,endpoint.host,endpoint.port,endpoint.user,endpoint.fingerprint,
                context?.cwd ?: previous?.cwd,context?.projectPath ?: previous?.projectPath,context?.mode ?: previous?.mode ?: "agent")
            store.save(record)
            prefs.pendingRevoke=false
            if(rotateKey && previous!=null && previous.keyAlias!=record.keyAlias) keys.erase(previous.keyAlias)
            created=null
        } finally {
            // A key created for a failed attempt never stays in the Keystore (its host entry, if any, expires with the 90-day TTL).
            created?.let {keys.erase(it)}
        }
    }

    /** Best effort `runtime.lockedAssistant.revoke()` with the device token; remembers a failure for the next connect. */
    @Synchronized fun revokeRemote(client:OwnerClient?):Boolean {
        if(client==null) {prefs.pendingRevoke=true;return false}
        return try {client.call("runtime.lockedAssistant.revoke",JsonObject(emptyMap()),true);prefs.pendingRevoke=false;true} catch(failure:ProtocolFailure) {
            log("locked: revoke failed code=${failure.code}")
            prefs.pendingRevoke=failure.code !in LockedPolicy.UNSUPPORTED && failure.code !in authFailures
            false
        }
    }

    /**
     * Local erase: the second Keystore key and the encrypted token. The host's authorized_keys line of the second key (deviceKeyId) is
     * not removable from the phone — `gora-enroll` exposes only `authorize`, exactly as for the main key — it expires after 90 days and
     * reaches only :4820, where it is useless without a token.
     */
    @Synchronized fun eraseLocal() {
        val record=store.load()
        record?.let {keys.erase(it.keyAlias)}
        store.erase()
    }

    /** Runner feedback while locked: the server refused the token → re-issue on the next unlocked connect. */
    @Synchronized fun markStale() {store.load()?.takeIf {!it.stale}?.let {store.save(it.copy(stale=true))}}
    @Synchronized fun tunnelFailed() {store.load()?.let {store.save(it.copy(tunnelFailures=it.tunnelFailures+1))}}
    @Synchronized fun tunnelWorked() {store.load()?.takeIf {it.tunnelFailures>0}?.let {store.save(it.copy(tunnelFailures=0))}}
}
