package com.gora.mobile.native.locked

import com.gora.mobile.live.*
import com.gora.mobile.native.CONFIG
import com.gora.mobile.native.FakePlatform
import com.gora.mobile.native.FakeSigner
import com.gora.mobile.native.LOCKED_SUBCHAT
import com.gora.mobile.transport.ExternalRsaSigner
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class MemoryLockedStore:LockedStore {
    var record:LockedRecord?=null
    override fun load()=record
    override fun save(record:LockedRecord) {this.record=record}
    override fun erase() {record=null}
}
class MemoryLockedKeys:LockedKeys {
    val signers=HashMap<String,ExternalRsaSigner>()
    val erased=mutableListOf<String>()
    override fun create(alias:String)=signers.getOrPut(alias) {FakeSigner()}
    override fun existing(alias:String)=signers[alias] ?: error("no key")
    override fun erase(alias:String) {erased+=alias;signers.remove(alias)}
}
class MemoryLockedPrefs:LockedPrefs {override var pendingRevoke=false}

class LockedProvisionerTest {
    private val platform=FakePlatform()
    private val client=platform.client
    private val store=MemoryLockedStore()
    private val keys=MemoryLockedKeys()
    private val prefs=MemoryLockedPrefs()
    private var clock=10_000L
    private val provisioner=LockedProvisioner(platform,keys,store,prefs,now={clock})
    private var status:JsonElement=obj("active" to JsonPrimitive(false))
    private var statusFailure:String?=null
    private var fingerprint=CONFIG.fingerprint
    private var issued=0
    private val token get()="gla_"+issued.toString().repeat(43).take(43)

    init {
        client.chats["hub"]=obj("id" to text("hub"),"name" to text("Hub"),"kind" to text("hub"),"projectId" to JsonNull,
            "subChats" to JsonArray(listOf(client.subChatJson("hub","main"))))
        client.rpcResult={path->when(path) {
            "runtime.lockedAssistant.status"->{statusFailure?.let {throw ProtocolFailure(it)};status}
            "chats.createSubChat"->obj("id" to text("lock"),"chatId" to text("hub"),"name" to text(LOCKED_SUBCHAT),"mode" to text("agent"),"messages" to JsonArray(emptyList()))
            "chats.getSubChat"->obj("id" to text("lock"),"chatId" to text("hub"),"name" to text(LOCKED_SUBCHAT),"mode" to text("agent"),
                "chat" to obj("id" to text("hub"),"worktreePath" to text("/srv/hub"),"kind" to text("hub")),"messages" to JsonArray(emptyList()))
            "pairing.issue"->obj("host" to text("host.invalid"),"sshPort" to JsonPrimitive(22),"serverId" to text("server-a"),"profileId" to text("profile-a"),
                "hostFingerprint" to text(fingerprint),"bootstrapCode" to text("boot-code"),"pairCode" to text("pair-code"),"expiresAt" to JsonPrimitive(1))
            "runtime.lockedAssistant.issue"->{issued++;obj("token" to text(token),"tokenId" to text("t$issued"),"chatId" to text("hub"),"subChatId" to text("lock"),"createdAt" to text("2026-10-24T00:00:00Z"))}
            "runtime.lockedAssistant.revoke"->obj("revoked" to JsonPrimitive(1))
            else->JsonObject(emptyMap())
        }}
    }
    private fun paths()=client.calls.map {it.first}
    private fun activeFor(record:LockedRecord) {status=obj("active" to JsonPrimitive(true),"tokenId" to text(record.tokenId),"subChatId" to text(record.subChatId))}

    @Test fun firstConnectCreatesTheSubChatAuthorizesASecondKeyAndIssuesTheToken() {
        assertEquals(LockedPlan.Issue(true),provisioner.sync(client,CONFIG,enabled=true))
        val record=store.record!!
        assertEquals("lock",record.subChatId);assertEquals("hub",record.chatId);assertEquals("t1",record.tokenId)
        assertEquals("/srv/hub",record.cwd);assertEquals("0123456789abcdef0123456789abcdef",record.deviceKeyId)
        assertEquals("gora-tunnel",record.user);assertEquals(CONFIG.fingerprint,record.fingerprint);assertEquals(clock,record.keyCreatedAt)
        assertTrue(record.keyAlias.startsWith("gora.phone.locked.v1."));assertTrue(keys.signers.containsKey(record.keyAlias))
        assertEquals(1,platform.authorized.size)
        assertTrue(platform.authorized.single().startsWith("ssh-rsa "))
        val order=paths().filter {it in setOf("runtime.lockedAssistant.status","chats.createSubChat","pairing.issue","runtime.lockedAssistant.issue")}
        assertEquals(listOf("runtime.lockedAssistant.status","chats.createSubChat","pairing.issue","runtime.lockedAssistant.issue"),order)
        val issueInput=client.calls.first {it.first=="runtime.lockedAssistant.issue"}
        assertEquals("lock",(issueInput.second as JsonObject)["subChatId"]!!.jsonPrimitive.content);assertTrue(issueInput.third)
        assertTrue(provisioner.supported==true)
    }
    @Test fun aCurrentTokenIsKeptWithoutNewCodesOrKeys() {
        provisioner.sync(client,CONFIG,true);activeFor(store.record!!)
        val before=client.calls.size
        assertEquals(LockedPlan.Keep,provisioner.sync(client,CONFIG,true))
        assertEquals(listOf("runtime.lockedAssistant.status"),client.calls.drop(before).map {it.first})
    }
    @Test fun aRevokedOrRotatedTokenIsReissuedWithTheSameKey() {
        provisioner.sync(client,CONFIG,true);val first=store.record!!
        status=obj("active" to JsonPrimitive(false))
        assertEquals(LockedPlan.Issue(false),provisioner.sync(client,CONFIG,true))
        val second=store.record!!
        assertEquals("t2",second.tokenId);assertEquals(first.keyAlias,second.keyAlias);assertEquals(first.deviceKeyId,second.deviceKeyId)
        assertEquals(1,platform.authorized.size);assertEquals(1,paths().count {it=="pairing.issue"})
        assertTrue(keys.erased.isEmpty())
    }
    @Test fun staleTokenFromTheLockedRunnerIsReissuedOnTheNextConnect() {
        provisioner.sync(client,CONFIG,true);activeFor(store.record!!)
        provisioner.markStale();assertTrue(store.record!!.stale)
        assertEquals(LockedPlan.Issue(false),provisioner.sync(client,CONFIG,true))
        assertFalse(store.record!!.stale)
    }
    @Test fun anOldKeyIsRotatedAndTheOldAliasErased() {
        provisioner.sync(client,CONFIG,true);val first=store.record!!;activeFor(first)
        clock+=LockedPolicy.KEY_ROTATE_MS
        assertEquals(LockedPlan.Issue(true),provisioner.sync(client,CONFIG,true))
        val second=store.record!!
        assertNotEquals(first.keyAlias,second.keyAlias);assertEquals(listOf(first.keyAlias),keys.erased);assertEquals(2,platform.authorized.size)
    }
    @Test fun aRecordOfAnotherDeviceIsErasedAndReplaced() {
        store.record=lockedRecord(deviceId="device-old");keys.create("gora.phone.locked.v1.k1")
        assertEquals(LockedPlan.Issue(true),provisioner.sync(client,CONFIG,true))
        assertEquals("device-a",store.record!!.deviceId);assertTrue("gora.phone.locked.v1.k1" in keys.erased)
    }
    @Test fun aPairingCodeForAnotherHostIsNeverAuthorizedAndTheNewKeyIsDropped() {
        fingerprint="SHA256:"+"B".repeat(43)
        provisioner.sync(client,CONFIG,true)
        assertNull(store.record);assertTrue(platform.authorized.isEmpty())
        assertEquals(1,keys.erased.size);assertTrue(keys.signers.isEmpty())
        assertFalse(paths().contains("runtime.lockedAssistant.issue"))
    }
    @Test fun aFailedAuthorizeLeavesNothingBehind() {
        platform.authorizeFailure="PAIR_CODE_DECLINED"
        provisioner.sync(client,CONFIG,true)
        assertNull(store.record);assertTrue(keys.signers.isEmpty())
    }
    @Test fun settingOffRevokesAndErases() {
        provisioner.sync(client,CONFIG,true);val record=store.record!!;activeFor(record)
        assertEquals(LockedPlan.Disable(true),provisioner.sync(client,CONFIG,enabled=false))
        assertTrue(paths().contains("runtime.lockedAssistant.revoke"))
        assertNull(store.record);assertEquals(listOf(record.keyAlias),keys.erased);assertFalse(prefs.pendingRevoke)
    }
    @Test fun offlineRevokeIsRememberedAndDoneOnTheNextConnect() {
        provisioner.sync(client,CONFIG,true)
        assertFalse(provisioner.revokeRemote(null));provisioner.eraseLocal()
        assertTrue(prefs.pendingRevoke);assertNull(store.record)
        status=obj("active" to JsonPrimitive(false))
        assertEquals(LockedPlan.Disable(true),provisioner.sync(client,CONFIG,enabled=false))
        assertFalse(prefs.pendingRevoke)
    }
    @Test fun anOlderServerTurnsTheFeatureOffUntilRestart() {
        statusFailure="HTTP_404"
        assertNull(provisioner.sync(client,CONFIG,true))
        assertEquals(false,provisioner.supported)
        val before=client.calls.size
        assertNull(provisioner.sync(client,CONFIG,true))
        assertEquals(before,client.calls.size)
        assertNull(store.record)
    }
    @Test fun tunnelFailuresAreCountedAndResetOnSuccess() {
        provisioner.sync(client,CONFIG,true)
        provisioner.tunnelFailed();provisioner.tunnelFailed()
        assertEquals(2,store.record!!.tunnelFailures)
        provisioner.tunnelWorked();assertEquals(0,store.record!!.tunnelFailures)
    }
}
