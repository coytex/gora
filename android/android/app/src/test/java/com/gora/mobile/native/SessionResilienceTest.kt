package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.EOFException
import java.net.UnknownHostException

/**
 * 2.0.0-beta.41 (session-network): a network failure is never a key failure, never a lock and never a PIN; a dropped tunnel heals by
 * itself with a growing delay; a server that is still starting is just another «not yet».
 */
class SessionResilienceTest {
    private val sink=RecordingSink()
    private val toClose=mutableListOf<SessionOwner>()
    private fun make(platform:FakePlatform,delays:List<Long> = listOf(10L,10L,20L)):SessionOwner {
        val session=SessionOwner(platform,sink,emitIntervalMs=10,recoveryDelaysMs=delays)
        toClose.add(session);return session
    }
    @After fun cleanup() {toClose.forEach {it.close()}}
    private fun sshDown(cause:Throwable?=UnknownHostException("gora.example")):Throwable=IllegalStateException("SSH connection or pin/signing verification failed",cause)
    private fun waitFor(what:String,limitMs:Long=5000,condition:()->Boolean) {
        val end=System.currentTimeMillis()+limitMs
        while(!condition()) {check(System.currentTimeMillis()<end) {"timed out: $what"};Thread.sleep(10)}
    }
    private fun connected(platform:FakePlatform,delays:List<Long> = listOf(10L,10L,20L)):SessionOwner {
        platform.seedEnrollment();val session=make(platform,delays)
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        return session
    }

    // ---- codes -------------------------------------------------------------------------------------------------------------
    @Test fun networkExceptionsAreNetworkUncertainNotAKeyFailure() {
        assertEquals("NETWORK_UNCERTAIN",FailureCodes.codeOf(sshDown()))
        assertEquals("NETWORK_UNCERTAIN",FailureCodes.codeOf(sshDown(null)))
        assertEquals("NETWORK_UNCERTAIN",FailureCodes.codeOf(EOFException()))
        assertEquals("NETWORK_UNCERTAIN",FailureCodes.codeOf(java.net.SocketTimeoutException()))
        assertEquals("NETWORK_UNCERTAIN",FailureCodes.codeOf(java.util.concurrent.TimeoutException()))
    }
    @Test fun protocolFailuresKeepTheirCode() {
        assertEquals("TUNNEL_CLOSED",FailureCodes.codeOf(ProtocolFailure("TUNNEL_CLOSED")))
    }
    @Test fun realKeyAndStorageProblemsKeepTheKeyCode() {
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",FailureCodes.codeOf(IllegalStateException("Foreground vault locked")))
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",FailureCodes.codeOf(RuntimeException("boom")))
        class JSchException(message:String):Exception(message)
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",FailureCodes.codeOf(sshDown(JSchException("HostKey has been changed: gora"))))
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",FailureCodes.codeOf(sshDown(JSchException("Auth fail"))))
        assertEquals("NETWORK_UNCERTAIN",FailureCodes.codeOf(sshDown(JSchException("timeout: socket is not established"))))
    }
    @Test fun anExpiredKeystoreAuthorizationIsLockedNotNetwork() {
        class UserNotAuthenticatedException:Exception("User not authenticated")
        val failure=sshDown(UserNotAuthenticatedException())
        assertTrue(FailureCodes.needsAuth(failure))
        assertEquals("LOCKED",FailureCodes.codeOf(failure))
    }

    // ---- cold start / restore -----------------------------------------------------------------------------------------------
    @Test fun restoreWithoutNetworkIsRetryableAndKeepsTheUnlockedVault() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        platform.tunnelThrowable=sshDown()
        assertEquals("NETWORK_UNCERTAIN",session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        val view=session.sessionView()
        assertEquals("locked",view.getValue("phase").jsonPrimitive.content)
        assertEquals("NETWORK_UNCERTAIN",view.getValue("problem").jsonPrimitive.content)
        assertNull(session.client);assertTrue(session.holdsKey)
        // The network is back: the next restore reuses the vault, so no new Keystore authorization is needed.
        platform.tunnelThrowable=null
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertEquals("connected",phaseOf(sink))
        assertEquals(1,platform.vaultOpens)
    }
    @Test fun aRealKeyFailureStillClosesTheVault() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        platform.tunnelThrowable=IllegalStateException("Foreground vault locked")
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertFalse(session.holdsKey)
    }
    @Test fun lockClosesAVaultKeptAfterANetworkFailure() {
        val platform=FakePlatform();platform.seedEnrollment();val session=make(platform)
        platform.tunnelThrowable=sshDown()
        session.runTask("restore",true) {owner->session.restoreConnection(owner)}
        assertTrue(session.holdsKey)
        session.lock()
        assertFalse(session.holdsKey)
    }

    // ---- a dropped tunnel ---------------------------------------------------------------------------------------------------
    @Test fun restoreAfterADropWithoutNetworkKeepsTheSessionAndNeverLocks() {
        val platform=FakePlatform();val session=connected(platform)
        (platform.tunnels.last() as FakeTunnel).up=false
        platform.tunnelThrowable=sshDown()
        assertTrue(session.sessionView().getValue("offline").jsonPrimitive.boolean)
        assertEquals("NETWORK_UNCERTAIN",session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertNotNull(session.client)
        assertEquals("connected",session.sessionView().getValue("phase").jsonPrimitive.content)
        platform.tunnelThrowable=null
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertFalse(session.tunnelDropped)
        assertFalse(session.sessionView().getValue("offline").jsonPrimitive.boolean)
        assertEquals(1,platform.vaultOpens)
    }
    @Test fun aDroppedTunnelRecoversByItselfWithRetriesAfterTheNetworkReturns() {
        val platform=FakePlatform();val session=connected(platform)
        val tunnelsBefore=platform.tunnelConfigs.size
        (platform.tunnels.last() as FakeTunnel).up=false
        platform.tunnelThrowable=sshDown()
        session.recoverTunnelAsync()
        waitFor("three failed attempts") {platform.tunnelConfigs.size>=tunnelsBefore+3}
        assertTrue(session.tunnelDropped)
        assertNotNull(session.client)
        assertEquals("connected",session.sessionView().getValue("phase").jsonPrimitive.content)
        platform.tunnelThrowable=null
        waitFor("recovery") {!session.tunnelDropped}
        waitFor("view") {!session.sessionView().getValue("offline").jsonPrimitive.boolean}
        assertEquals("connected",phaseOf(sink))
        assertEquals(1,platform.vaultOpens)
    }
    @Test fun aServerThatIsStillStartingIsRetriedNotDenied() {
        val platform=FakePlatform();val session=connected(platform)
        (platform.tunnels.last() as FakeTunnel).up=false
        platform.client.connectFailure="NETWORK_UNCERTAIN"   // sshd is up, the gora-server behind it is not yet
        session.recoverTunnelAsync()
        waitFor("a retry") {platform.tunnelConfigs.size>=3}
        assertNotEquals("denied",phaseOf(sink))
        platform.client.connectFailure=null
        waitFor("recovery") {!session.tunnelDropped}
    }
    @Test fun aServerThatRefusesTheDeviceAfterTheDropDeniesTheSession() {
        val platform=FakePlatform();val session=connected(platform)
        (platform.tunnels.last() as FakeTunnel).up=false
        platform.client.connectFailure="UNAUTHORIZED"
        session.recoverTunnelAsync()
        waitFor("denied") {phaseOf(sink)=="denied"}
        assertNull(session.client)
    }
    @Test fun retriesStopWhenTheAppLeavesTheForeground() {
        val platform=FakePlatform();val session=connected(platform,delays=listOf(20L))
        (platform.tunnels.last() as FakeTunnel).up=false
        platform.tunnelThrowable=sshDown()
        session.recoverTunnelAsync()
        waitFor("first attempt") {platform.tunnelConfigs.size>=2}
        session.lock()
        val seen=platform.tunnelConfigs.size
        Thread.sleep(150)
        assertTrue(platform.tunnelConfigs.size<=seen+1)
    }

    // ---- real JSch messages ---------------------------------------------------------------------------------------------------
    @Test fun realJschMessagesAreClassifiedBySshLevel() {
        fun code(message:String,cause:Throwable?=null)=FailureCodes.codeOf(sshDown(com.jcraft.jsch.JSchException(message,cause)))
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",code("reject HostKey: 203.0.113.10"))
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",code("HostKey has been changed: 203.0.113.10"))
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",code("Auth fail"))
        assertEquals("CONNECTION_KEY_OR_STORAGE_FAILED",code("Auth fail for methods 'publickey'"))
        assertEquals("NETWORK_UNCERTAIN",code("java.net.ConnectException: Connection refused",java.net.ConnectException("Connection refused")))
        assertEquals("NETWORK_UNCERTAIN",code("timeout: socket is not established"))
        assertEquals("NETWORK_UNCERTAIN",code("java.net.UnknownHostException: gora.example",UnknownHostException("gora.example")))
    }

    // ---- a key that needs the user --------------------------------------------------------------------------------------------
    class UserNotAuthenticatedException:Exception("User not authenticated")
    @Test fun aTunnelThatNeedsAPromptLocksInsteadOfRetryingForever() {
        val platform=FakePlatform();val session=connected(platform)
        (platform.tunnels.last() as FakeTunnel).up=false
        assertTrue(session.sessionView().getValue("offline").jsonPrimitive.boolean)
        platform.tunnelThrowable=sshDown(UserNotAuthenticatedException())
        session.recoverTunnelAsync()
        waitFor("lock") {session.sessionView().getValue("phase").jsonPrimitive.content=="locked"}
        val view=session.sessionView()
        assertFalse(view.getValue("offline").jsonPrimitive.boolean)
        assertNull(session.client);assertFalse(session.holdsKey)
        val seen=platform.tunnelConfigs.size
        Thread.sleep(150)
        assertEquals(seen,platform.tunnelConfigs.size)   // no silent retries after the lock
        // The prompt path: the usual restore (the JS reconnect screen) brings the session back once the key is usable.
        platform.tunnelThrowable=null
        assertNull(session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertEquals("connected",session.sessionView().getValue("phase").jsonPrimitive.content)
    }
    @Test fun deviceLockDuringANetworkFailureClosesTheKeptVault() {
        val platform=FakePlatform();val session=connected(platform)
        (platform.tunnels.last() as FakeTunnel).up=false
        platform.tunnelThrowable=sshDown()
        assertEquals("NETWORK_UNCERTAIN",session.runTask("restore",true) {owner->session.restoreConnection(owner)})
        assertTrue(session.holdsKey)
        session.lock(reason="device-locked")
        assertFalse(session.holdsKey)
        assertEquals("locked",session.sessionView().getValue("phase").jsonPrimitive.content)
    }

    // ---- backoff bookkeeping --------------------------------------------------------------------------------------------------
    @Test fun aBusyOwnerDoesNotUseUpABackoffStep() {
        val platform=FakePlatform();val session=connected(platform,delays=listOf(10L,10L,20L))
        (platform.tunnels.last() as FakeTunnel).up=false
        val release=java.util.concurrent.CountDownLatch(1)
        session.task("hold",done={}) {release.await(5,java.util.concurrent.TimeUnit.SECONDS)}
        waitFor("busy") {session.isBusy}
        val before=session.recoveryAttempts
        session.recoverTunnelAsync()
        Thread.sleep(100)   // BUSY, rescheduled a few times
        assertEquals(before,session.recoveryAttempts)
        release.countDown()
        waitFor("recovery") {!session.tunnelDropped}
    }
    @Test fun aRetryThatFiresInTheBackgroundRunsOnceWhenTheAppIsBack() {
        val platform=FakePlatform();val session=connected(platform,delays=listOf(300L))
        (platform.tunnels.last() as FakeTunnel).up=false
        platform.tunnelThrowable=sshDown()
        session.recoverTunnelAsync()
        waitFor("first attempt") {platform.tunnelConfigs.size>=2}
        session.gate.lock(OwnerState())    // the app went to the background; the client is still there
        Thread.sleep(500)
        platform.tunnelThrowable=null
        assertTrue(session.tunnelDropped)  // the timer fired in the background and did nothing
        session.onForeground()
        waitFor("recovery") {!session.tunnelDropped}
    }
}
