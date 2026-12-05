package com.gora.mobile.assistant

import org.junit.Assert.*
import org.junit.Test

class OwnerActionTest {
    @Test fun confirmationIsOneShotExpiresAndLockInvalidatesIt() {
        var now=100L;val broker=OwnerActionBroker {now}
        val first=broker.propose(OwnerAction.Dial("+79991234567"))
        assertEquals(OwnerAction.Dial("+79991234567"),broker.confirm(first.id))
        assertThrows(VoiceFailure::class.java){broker.confirm(first.id)}
        val expired=broker.propose(OwnerAction.Permissions);now+=61000
        assertThrows(VoiceFailure::class.java){broker.confirm(expired.id)}
        val locked=broker.propose(OwnerAction.Permissions);broker.clear()
        assertThrows(VoiceFailure::class.java){broker.confirm(locked.id)}
    }
    @Test fun arbitraryUrisAndUssdCannotBecomeDialActions() {
        for(value in listOf("tel:123", "*#06#", "https://evil", "123;456", "intent://anything"))
            assertThrows(IllegalArgumentException::class.java){OwnerAction.Dial(value)}
    }
}
