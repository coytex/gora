package com.gora.mobile.native

import com.gora.mobile.live.BoundIdentity
import org.junit.Assert.*
import org.junit.Test

class IdentityOwnedTest {
    private val a = BoundIdentity("server-a", "profile-a", "device-a")
    private val b = BoundIdentity("server-b", "profile-a", "device-a")
    private var owner: String? = null
    private var wipes = 0
    private fun store() = IdentityOwned({ owner }, { owner = it }, { wipes++ })

    @Test fun anUnknownOwnerIsWipedOnce() {
        val s = store()
        assertTrue(s.bind(a)); assertEquals(1, wipes); assertEquals(a.storageKey(), owner)
        assertFalse(s.bind(a)); assertEquals(1, wipes)
    }
    @Test fun anotherServerAccountOrDeviceWipes() {
        val s = store(); s.bind(a); wipes = 0
        assertTrue(s.bind(b)); assertEquals(1, wipes)
        assertTrue(s.bind(BoundIdentity("server-b", "profile-2", "device-a"))); assertEquals(2, wipes)
        assertTrue(s.bind(BoundIdentity("server-b", "profile-2", "device-2"))); assertEquals(3, wipes)
    }
    @Test fun forgetWipesAndClearsTheOwner() {
        val s = store(); s.bind(a); wipes = 0
        s.clear(); assertEquals(1, wipes); assertNull(owner)
        assertTrue("the next connect starts from an empty store", s.bind(a))
    }
    @Test fun keysDoNotCollideAcrossFieldBoundaries() {
        assertNotEquals(BoundIdentity("a|b", "c", "d").storageKey(), BoundIdentity("a", "b|c", "d").storageKey())
    }
}
