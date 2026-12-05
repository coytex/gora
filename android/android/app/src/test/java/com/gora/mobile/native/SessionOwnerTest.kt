package com.gora.mobile.native

import com.gora.mobile.live.*
import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class SessionOwnerTest {
    private val sink=RecordingSink()
    private fun owner(platform:FakePlatform)=SessionOwner(platform,sink,emitIntervalMs=10)
    private val toClose=mutableListOf<SessionOwner>()
    private fun make(platform:FakePlatform)=owner(platform).also {toClose.add(it)}
    @After fun cleanup() {toClose.forEach {it.close()}}

    @Test fun phaseWithoutEnrollmentsIsNotEnrolledAndWithHintIsLockedWithoutTouchingTheVault() {
        assertEquals("notEnrolled",make(FakePlatform()).sessionView().getValue("phase").jsonPrimitive.content)
        val platform=FakePlatform();platform.seedEnrollment()
        val view=make(platform).sessionView()
        assertEquals("locked",view.getValue("phase").jsonPrimitive.content)
        assertEquals(1,view.getValue("enrollmentsCount").jsonPrimitive.int)
        assertEquals(JsonNull,view.getValue("identity"))
    }
    @Test fun restoreEmitsConnectingThenConnectedAndNeverLeaksTheToken() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        val phases=sink.named("sessionChanged").map {it.getValue("phase").jsonPrimitive.content}
        assertEquals(listOf("connecting","connected"),phases.distinct())
        val view=session.sessionView()
        assertEquals("connected",view.getValue("phase").jsonPrimitive.content)
        assertEquals("server-a / profile-a",view.getValue("serverLabel").jsonPrimitive.content)
        assertEquals("device-a",view.getValue("identity").jsonObject.getValue("deviceId").jsonPrimitive.content)
        assertTrue(view.getValue("publicKey").jsonPrimitive.content.startsWith("ssh-rsa "))
        assertTrue(sink.events.none {it.second.contains(TOKEN)})
    }
    @Test fun generateKeyThenEnrollSavesTheEnrollmentAndConnectsWithoutExposingTheCode() {
        val platform=FakePlatform();val session=make(platform)
        assertNull(session.runTask("generatePhoneKey") {owner->session.generatePhoneKey(owner,"wiz-1")})
        val pending=session.current.pendingEnrollmentKey!!
        assertEquals("wiz-1",pending.wizardId)
        assertEquals(pending.keyId,sink.named("sessionChanged").last().getValue("pendingEnrollmentKey").jsonObject.getValue("keyId").jsonPrimitive.content)
        assertNull(session.runTask("enroll",true) {owner->session.enroll(owner,CONFIG,"one-time-code","wiz-1",pending.keyId)})
        assertEquals("connected",phaseOf(sink))
        assertEquals(1,platform.vault.enrollmentInfos().size)
        assertEquals(1,platform.hint.enrollments)
        assertTrue(sink.events.none {it.second.contains("one-time-code") || it.second.contains(TOKEN)})
    }
    @Test fun enrollWithAnotherKeyIdOrWithoutGeneratedKeyIsRejectedBeforeAnySideEffect() {
        val platform=FakePlatform();val session=make(platform)
        assertEquals("GENERATE_PHONE_KEY_FIRST",session.runTask("enroll",true) {owner->session.enroll(owner,CONFIG,"c","wiz-1","k")})
        session.runTask("generatePhoneKey") {owner->session.generatePhoneKey(owner,"wiz-1")}
        assertEquals("ENROLLMENT_KEY_CHANGED",session.runTask("enroll",true) {owner->session.enroll(owner,CONFIG,"c","wiz-1","other-key")})
        assertTrue(platform.tunnels.isEmpty())
        assertTrue(platform.vault.enrollmentInfos().isEmpty())
    }
    @Test fun aFailureAfterBootstrapRevokesTheDeviceTheServerJustCreated() {
        // A-08: saving the enrollment fails after /bootstrap issued a credential: no token stays behind on the server.
        val platform=FakePlatform();val session=make(platform)
        session.runTask("generatePhoneKey") {owner->session.generatePhoneKey(owner,"wiz-1")}
        val pending=session.current.pendingEnrollmentKey!!
        platform.vault.saveFailure="ENROLLMENT_LIMIT"
        assertEquals("ENROLLMENT_LIMIT",session.runTask("enroll",true) {owner->session.enroll(owner,CONFIG,"code","wiz-1",pending.keyId)})
        assertEquals(listOf(IDENTITY.deviceId),platform.discarded.toList())
        assertEquals(0,platform.vault.enrollmentInfos().size)
    }
    @Test fun aSavedEnrollmentIsNotRevoked() {
        val platform=FakePlatform();val session=make(platform)
        session.runTask("generatePhoneKey") {owner->session.generatePhoneKey(owner,"wiz-1")}
        val pending=session.current.pendingEnrollmentKey!!
        assertNull(session.runTask("enroll",true) {owner->session.enroll(owner,CONFIG,"code","wiz-1",pending.keyId)})
        assertTrue(platform.discarded.isEmpty())
    }
    private val pairing=com.gora.mobile.transport.PhonePairing("203.0.113.10",22,"server-a","profile-a",
        "SHA256:OZXAOGJChqb/0PHP5jwZm6eNWGAzo8Jo5/0gOCtajz0","boot-code-1","pair-code-1")
    @Test fun pairAuthorizesTheKeyThenTunnelsAsGoraTunnelAndRedeemsTheBootstrapCode() {
        val platform=FakePlatform();val session=make(platform)
        session.runTask("generatePhoneKey") {owner->session.generatePhoneKey(owner,"wiz-p")}
        val pending=session.current.pendingEnrollmentKey!!
        assertNull(session.runTask("pair",true) {owner->session.pair(owner,pairing,"wiz-p",pending.keyId)})
        assertEquals(listOf(pending.publicKey),platform.authorized)
        val tunnel=platform.tunnelConfigs.single()
        assertEquals("gora-tunnel",tunnel.user);assertEquals("203.0.113.10",tunnel.host);assertEquals(22,tunnel.port)
        assertEquals(pairing.hostFingerprint,tunnel.fingerprint)
        assertEquals(listOf("boot-code-1"),platform.redeemed)
        assertEquals("connected",phaseOf(sink))
        assertEquals(1,platform.vault.enrollmentInfos().size)
        assertTrue(sink.events.none {it.second.contains("pair-code-1") || it.second.contains("boot-code-1") || it.second.contains(TOKEN)})
    }
    @Test fun declinedPairCodeStopsBeforeTheTunnelAndKeepsTheKeyForARetry() {
        val platform=FakePlatform();platform.authorizeFailure="PAIR_CODE_DECLINED";val session=make(platform)
        session.runTask("generatePhoneKey") {owner->session.generatePhoneKey(owner,"wiz-p")}
        val pending=session.current.pendingEnrollmentKey!!
        assertEquals("PAIR_CODE_DECLINED",session.runTask("pair",true) {owner->session.pair(owner,pairing,"wiz-p",pending.keyId)})
        assertTrue(platform.tunnelConfigs.isEmpty());assertTrue(platform.redeemed.isEmpty())
        assertTrue(platform.vault.enrollmentInfos().isEmpty())
        // The Keystore key stays pending for this wizard: a retry re-runs generatePhoneKey and gets the same key back.
        assertEquals(pending,session.enrollmentKeys.pendingFor("wiz-p"))
    }
    @Test fun pairWithoutAGeneratedKeyIsRejectedBeforeTheHostIsContacted() {
        val platform=FakePlatform();val session=make(platform)
        assertEquals("GENERATE_PHONE_KEY_FIRST",session.runTask("pair",true) {owner->session.pair(owner,pairing,"wiz-p","k")})
        assertTrue(platform.authorized.isEmpty())
    }
    @Test fun keyGenerationNeedsAScreenLock() {
        val platform=FakePlatform(secure=false);val session=make(platform)
        assertEquals("SECURITY_SETUP_REQUIRED",session.runTask("generatePhoneKey") {owner->session.generatePhoneKey(owner,"w")})
        assertFalse(session.sessionView().getValue("deviceSecure").jsonPrimitive.boolean)
    }
    @Test fun lockClosesEverythingAndIsFollowedByLockedPhaseUntilForeground() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        session.lock()
        assertEquals("locked",phaseOf(sink))
        assertTrue(platform.client.closed)
        assertNull(session.client)
        assertEquals("LOCKED",session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        session.onForeground()
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertEquals("connected",phaseOf(sink))
    }
    @Test fun explicitUiLockStaysRestorable() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        session.lock(stayForeground=true)
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
    }
    @Test fun lockInvalidatesAnInFlightOperationSoItCannotPublishOrReconnect() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        val started=CountDownLatch(1);val release=CountDownLatch(1);var code:String?="pending";val done=CountDownLatch(1)
        session.task("restore",true,{code=it;done.countDown()}) {owner->
            session.restoreConnection(owner);started.countDown();release.await(5,TimeUnit.SECONDS)
            session.publish(owner,session.current.copy(notice="late"))
        }
        assertTrue(started.await(5,TimeUnit.SECONDS))
        session.lock()
        release.countDown()
        assertTrue(done.await(5,TimeUnit.SECONDS))
        assertEquals("LOCKED",code)
        assertNull(session.client)
        assertEquals("locked",phaseOf(sink))
        assertNull(session.current.notice)
    }
    @Test fun secondOperationDuringBusyIsRejectedWithBusy() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        val gate=CountDownLatch(1);val done=CountDownLatch(1)
        session.task("restore",true,{done.countDown()}) {gate.await(5,TimeUnit.SECONDS)}
        assertTrue(session.isBusy)
        assertTrue(session.sessionView().getValue("busy").jsonPrimitive.boolean)
        assertEquals("BUSY",session.runTask("other") {})
        gate.countDown();assertTrue(done.await(5,TimeUnit.SECONDS))
    }
    @Test fun authFailureOnConnectBecomesDeniedAndDropsResources() {
        val platform=FakePlatform();platform.seedEnrollment();platform.client.connectFailure="UNAUTHORIZED";val session=make(platform)
        assertEquals("UNAUTHORIZED",session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        val view=session.sessionView()
        assertEquals("denied",view.getValue("phase").jsonPrimitive.content)
        assertEquals("UNAUTHORIZED",view.getValue("problem").jsonPrimitive.content)
        assertNull(session.client);assertNull(session.tunnel)
    }
    @Test fun networkFailureKeepsTheSavedConnectionRetryableAsLocked() {
        val platform=FakePlatform();platform.seedEnrollment();platform.tunnelFailure="NETWORK_UNCERTAIN";val session=make(platform)
        assertEquals("NETWORK_UNCERTAIN",session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        val view=session.sessionView()
        assertEquals("locked",view.getValue("phase").jsonPrimitive.content)
        assertEquals("NETWORK_UNCERTAIN",view.getValue("problem").jsonPrimitive.content)
    }
    @Test fun revokeLeavesNotEnrolledWithTheOwnerInstruction() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        assertNull(session.runTask("revokeDevice") {owner->session.revoke(owner)})
        val view=session.sessionView()
        assertEquals("notEnrolled",view.getValue("phase").jsonPrimitive.content)
        assertEquals("DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER",view.getValue("problem").jsonPrimitive.content)
        assertEquals(1,platform.erased.size)
        assertTrue(platform.vault.enrollmentInfos().isEmpty())
    }
    @Test fun revokeRunsTheLockScreenHooksBeforeTheDeviceRevokeAndForgetsAfterIt() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        val order=mutableListOf<String>()
        session.onBeforeRevoke {client->order+="before:${client.identity.deviceId}:${platform.vault.enrollmentInfos().size}"}
        session.onForget {order+="forget:${platform.vault.enrollmentInfos().size}"}
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        assertEquals(CONFIG,session.activeConfig)
        assertNull(session.runTask("revokeDevice") {owner->session.revoke(owner)})
        assertEquals(listOf("before:device-a:1","forget:0"),order)
        assertNull(session.activeConfig)
    }
    @Test fun revokeFromTheConnectionsListReconnectsQuietlyThenRevokes() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        assertNull(session.runTask("listEnrollments") {owner->session.showEnrollments(owner)})
        assertNull(session.client)
        val phasesBefore=sink.named("sessionChanged").size
        assertNull(session.runTask("revokeDevice") {owner->session.revoke(owner)})
        assertEquals(1,platform.tunnels.size)
        assertTrue(platform.vault.enrollmentInfos().isEmpty())
        assertTrue(sink.named("sessionChanged").drop(phasesBefore).none {it.getValue("phase").jsonPrimitive.content=="connected"})
        assertEquals("DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER",session.sessionView().getValue("problem").jsonPrimitive.content)
    }
    @Test fun removeEnrollmentErasesTheKeyAndReturnsTheRemainingList() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        var infos=emptyList<EnrollmentInfo>()
        val id=platform.vault.enrollmentInfos().single().id
        assertNull(session.runTask("removeEnrollment") {owner->infos=session.removeLocalEnrollment(owner,id)})
        assertTrue(infos.isEmpty());assertEquals(1,platform.erased.size)
        assertEquals("notEnrolled",session.sessionView().getValue("phase").jsonPrimitive.content)
    }

    @Test fun listingAndForgettingAnotherConnectionKeepsALiveSession() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        val first=platform.vault.enrollmentInfos().single().id
        val alias="gora.phone.ssh.v1.00000000-0000-4000-8000-000000000002";platform.signers[alias]=FakeSigner()
        platform.vault.saveEnrollment(OwnerServerConfig("other.invalid",22,"gora","SHA256:"+"B".repeat(43),"server-b","profile-b"),DeviceCredential(BoundIdentity("server-b","profile-b","device-b"),TOKEN),alias)
        platform.vault.selectEnrollment(first)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        assertNotNull(session.client)
        var infos=emptyList<EnrollmentInfo>()
        assertNull(session.runTask("listEnrollments") {owner->infos=session.showEnrollments(owner)})
        assertEquals(listOf("host.invalid","other.invalid"),infos.map {it.host});assertNotNull(session.client)
        val other=infos.first {!it.active}.id
        assertNull(session.runTask("removeEnrollment") {owner->infos=session.removeLocalEnrollment(owner,other)})
        assertEquals(listOf("host.invalid"),infos.map {it.host});assertNotNull(session.client)
        assertTrue(platform.erased.contains(alias))
    }

    @Test fun aPhoneWithoutAnyConnectionIsStillNotEnrolled() {
        val session=make(FakePlatform())
        assertEquals("NOT_ENROLLED",assertThrows(ProtocolFailure::class.java) {session.rpc("projects.list","",false)}.code)
    }

    // ---- rpc / subscribe ---------------------------------------------------------------------------------------------------
    @Test fun rpcRequiresAConnectionRejectsCredentialPathsAndReturnsUnwrappedJson() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        assertEquals("an enrolled phone without a live session has a lost link, not an unenrolled phone","TUNNEL_CLOSED",assertThrows(ProtocolFailure::class.java) {session.rpc("projects.list","",false)}.code)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        platform.client.rpcResult={obj("ok" to JsonPrimitive(true))}
        assertEquals("""{"ok":true}""",session.rpc("memory.list","""{"limit":5}""",false))
        assertEquals(obj("limit" to JsonPrimitive(5)),platform.client.calls.last().second)
        assertEquals("RPC_PATH_REJECTED",assertThrows(ProtocolFailure::class.java) {session.rpc("runtime.revokeDevice","{}",true)}.code)
        assertEquals("RPC_PATH_REJECTED",assertThrows(ProtocolFailure::class.java) {session.rpc("runtime.lockedAssistant.issue","{}",true)}.code)
        assertEquals("RPC_PATH_REJECTED",assertThrows(ProtocolFailure::class.java) {session.rpc("a/b","{}",false)}.code)
        assertEquals("INVALID_JSON",assertThrows(ProtocolFailure::class.java) {session.rpc("memory.list","{",false)}.code)
    }
    @Test fun rpcAuthFailureDeniesTheSession() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        platform.client.rpcResult={throw ProtocolFailure("UNAUTHORIZED")}
        assertEquals("UNAUTHORIZED",assertThrows(ProtocolFailure::class.java) {session.rpc("memory.list","{}",false)}.code)
        assertEquals("denied",phaseOf(sink))
    }
    /** A plain 403 refuses ONE call (a project the role may not see, EACCES in the files): the sign-in stays and the next call works. */
    @Test fun aPlainForbiddenIsAPerCallErrorAndKeepsTheSession() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        platform.client.rpcResult={throw ProtocolFailure("FORBIDDEN","Только владелец может это сделать")}
        val failure=assertThrows(ProtocolFailure::class.java) {session.rpc("memory.list","{}",false)}
        assertEquals("FORBIDDEN",failure.code);assertEquals("Только владелец может это сделать",failure.detail)
        assertEquals("connected",phaseOf(sink))
        platform.client.rpcResult={obj("ok" to JsonPrimitive(true))}
        assertEquals("""{"ok":true}""",session.rpc("memory.list","{}",false))
        assertEquals("connected",phaseOf(sink))
    }
    @Test fun subscribeForwardsDataClosesAndStopsOnUnsubscribe() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        val id=session.subscribe("projectOrchestrator.onEvent","""{"projectId":"p1"}""")
        platform.client.observer!!.onData(obj("type" to text("tasks-changed"),"taskId" to text("t1")))
        val event=sink.named("subscriptionEvent").single()
        assertEquals(id,event.getValue("id").jsonPrimitive.content)
        assertEquals("tasks-changed",event.getValue("data").jsonObject.getValue("type").jsonPrimitive.content)
        session.unsubscribe(id)
        assertTrue(platform.client.subscriptionClosed)
        platform.client.observer!!.onData(obj("type" to text("late")))
        assertEquals(1,sink.named("subscriptionEvent").size)
    }
    @Test fun subscriptionFailureAndLockEmitSubscriptionClosed() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        val first=session.subscribe("projectOrchestrator.onEvent","{}")
        platform.client.observer!!.onFailure("NETWORK_UNCERTAIN")
        val closed=sink.named("subscriptionClosed").single()
        assertEquals(first,closed.getValue("id").jsonPrimitive.content)
        assertEquals("NETWORK_UNCERTAIN",closed.getValue("code").jsonPrimitive.content)
        val second=session.subscribe("providers.onChanged","{}")
        session.lock()
        assertEquals(second,sink.named("subscriptionClosed").last().getValue("id").jsonPrimitive.content)
        assertEquals("TUNNEL_CLOSED",sink.named("subscriptionClosed").last().getValue("code").jsonPrimitive.content)
    }
    @Test fun subscriptionsAreLimited() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        repeat(8) {session.subscribe("providers.onChanged","{}")}
        assertEquals("SUBSCRIPTION_LIMIT",assertThrows(ProtocolFailure::class.java) {session.subscribe("providers.onChanged","{}")}.code)
    }

    // ---- tunnel key upgrade (no more repeated screen-lock prompts) ---------------------------------------------------------
    private fun pairingJson()=obj("host" to text("host.invalid"),"sshPort" to JsonPrimitive(22),"serverId" to text("server-a"),"profileId" to text("profile-a"),
        "hostFingerprint" to text(CONFIG.fingerprint),"bootstrapCode" to text("boot"),"pairCode" to text("pair"))
    private fun awaitTrue(timeoutMs:Long=3000,check:()->Boolean):Boolean {val end=System.currentTimeMillis()+timeoutMs;while(System.currentTimeMillis()<end) {if(check()) return true;Thread.sleep(20)};return check()}

    @Test fun connectingWithAnAuthBoundKeyUpgradesItToAKeyThatNeverPrompts() {
        val platform=FakePlatform();val oldAlias=platform.seedEnrollment(legacy=true)
        platform.client.rpcResult={path->if(path=="pairing.issue") pairingJson() else JsonObject(emptyMap())}
        val session=make(platform)
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertTrue(awaitTrue {platform.vault.activeEnrollment()!!.sshAlias.startsWith("gora.phone.ssh.v2.")})
        assertEquals(1,platform.authorized.size)
        assertTrue(awaitTrue {platform.erased.contains(oldAlias)})
        assertTrue(platform.client.calls.any {it.first=="pairing.issue" && it.third})
        // The next start signs with the new key and reaches the same enrollment (token and id unchanged).
        val again=make(platform)
        assertNull(again.runTask("restore",true) {owner->again.restoreConnection(owner)})
        assertEquals("connected",again.sessionView().getValue("phase").jsonPrimitive.content)
        assertEquals(1,platform.authorized.size)    // already a v2 key: no second upgrade
    }
    @Test fun aFailedUpgradeKeepsTheWorkingKeyAndErasesTheNewOne() {
        val platform=FakePlatform();platform.seedEnrollment(legacy=true);val old=platform.vault.activeEnrollment()!!.sshAlias
        platform.client.rpcResult={path->if(path=="pairing.issue") pairingJson() else JsonObject(emptyMap())}
        platform.authorizeFailure="PAIR_REJECTED"
        val session=make(platform)
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertTrue(awaitTrue {platform.client.calls.any {it.first=="pairing.issue"}})
        assertTrue(awaitTrue {platform.signers.keys.none {it.startsWith("gora.phone.ssh.v2.")}})
        assertEquals(old,platform.vault.activeEnrollment()!!.sshAlias)
        assertEquals("connected",session.sessionView().getValue("phase").jsonPrimitive.content)
    }
    @Test fun anUpgradeForAnotherHostIsRefused() {
        val platform=FakePlatform();platform.seedEnrollment(legacy=true);val old=platform.vault.activeEnrollment()!!.sshAlias
        platform.client.rpcResult={path->if(path=="pairing.issue") JsonObject(pairingJson()+("hostFingerprint" to text("SHA256:"+"B".repeat(43)))) else JsonObject(emptyMap())}
        val session=make(platform)
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertTrue(awaitTrue {platform.client.calls.any {it.first=="pairing.issue"}})
        Thread.sleep(100)
        assertTrue(platform.authorized.isEmpty());assertEquals(old,platform.vault.activeEnrollment()!!.sshAlias)
    }
    @Test fun newPhoneKeysAreCreatedWithoutAUserAuthRequirement() {
        val platform=FakePlatform();val session=make(platform)
        session.runTask("gen",false) {owner->session.generatePhoneKey(owner,"w1")}
        assertTrue(platform.signers.keys.single().startsWith("gora.phone.ssh.v2."))
    }
}
