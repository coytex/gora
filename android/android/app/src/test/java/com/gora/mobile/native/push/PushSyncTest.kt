package com.gora.mobile.native.push

import com.gora.mobile.native.push.PushSync.Action
import org.junit.Assert.assertEquals
import org.junit.Test

class PushSyncTest {
    private val a = "srv-a|prof|dev"
    private val b = "srv-b|prof|dev"
    private val url = "https://ntfy.example/up123"

    @Test fun nothingToDoWhenTheSameServerHoldsTheSameEndpoint() {
        assertEquals(Action.NONE, PushSync.plan(url, url, a, a))
        assertEquals(Action.NONE, PushSync.plan(null, null, null, a))
    }
    @Test fun theSameEndpointIsRegisteredAgainOnANewServer() {
        // B-04: switching to B with the same UnifiedPush endpoint must register there.
        assertEquals(Action.REGISTER, PushSync.plan(url, url, a, b))
    }
    @Test fun aRegistrationFromBeforeTheIdentityWasRecordedIsNotTrusted() {
        assertEquals(Action.REGISTER, PushSync.plan(url, url, null, a))
    }
    @Test fun aNewOrChangedEndpointRegisters() {
        assertEquals(Action.REGISTER, PushSync.plan(url, null, null, a))
        assertEquals(Action.REGISTER, PushSync.plan("https://ntfy.example/other", url, a, a))
    }
    @Test fun noEndpointUnregistersOnlyOnTheServerThatHoldsIt() {
        assertEquals(Action.UNREGISTER, PushSync.plan(null, url, a, a))
        assertEquals(Action.FORGET_OTHER_SERVER, PushSync.plan(null, url, a, b))
        assertEquals(Action.FORGET_OTHER_SERVER, PushSync.plan(null, url, null, b))
    }
}
