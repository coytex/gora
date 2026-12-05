package com.gora.mobile.live

import com.gora.mobile.transport.OwnerServerConfig
import org.junit.Assert.*
import org.junit.Test

class EnrollmentBookTest {
    private class Store:DraftStorage {
        val values=mutableMapOf<String,String>()
        override fun readDraft(binding:String)=values[binding]
        override fun writeDraft(binding:String,value:String){values[binding]=value}
        override fun eraseDraft(binding:String){values.remove(binding)}
    }
    private fun profile(server:String,device:String,alias:String)=SavedEnrollment(OwnerServerConfig("test.invalid",22,"phone","SHA256:"+"A".repeat(43),server,"p"),DeviceCredential(BoundIdentity(server,"p",device),"fixture-token-$device"),alias)
    @Test fun encryptedStoreBoundaryRoundtripSwitchAndNoAutoFallbackAfterDelete() {
        val store=Store();val book=EnrollmentBook(store)
        val a=profile("a","d1","gora.phone.ssh.rsa.v1");val b=profile("b","d2","gora.phone.ssh.v1.00000000-0000-0000-0000-000000000001")
        book.add(a);book.add(b);assertEquals(b.id,book.active()!!.id)
        val restored=EnrollmentBook(store);restored.select(a.id);assertEquals("a",restored.active()!!.credential.identity.serverId)
        assertEquals("fixture-token-d1",restored.active()!!.credential.token)
        restored.remove(a.id);assertNull(restored.active());assertEquals(listOf(b.id),restored.list().map {it.id})
        restored.select(b.id);assertEquals(b.sshAlias,restored.active()!!.sshAlias)
        assertFalse(b.toString().contains("fixture-token"))
    }
    @Test fun aliasCannotBeTransferredToAnotherTargetAndUnknownSelectionFails() {
        val book=EnrollmentBook(Store());val a=profile("a","d1","gora.phone.ssh.rsa.v1");book.add(a)
        assertThrows(ProtocolFailure::class.java){book.add(profile("b","d2",a.sshAlias))}
        assertThrows(ProtocolFailure::class.java){book.select("missing")}
        assertEquals(a.id,book.active()!!.id)
    }

    @Test fun replaceAliasSwitchesTheKeyAndKeepsTheEnrollment() {
        val store=Store();val book=EnrollmentBook(store);val a=profile("a","d1","gora.phone.ssh.rsa.v1");book.add(a)
        val fresh="gora.phone.ssh.v2.00000000-0000-4000-8000-000000000009"
        assertEquals("gora.phone.ssh.rsa.v1",book.replaceAlias(a.id,fresh))
        val restored=EnrollmentBook(store).active()!!
        assertEquals(fresh,restored.sshAlias);assertEquals(a.id,restored.id);assertEquals("fixture-token-d1",restored.credential.token)
        assertThrows(ProtocolFailure::class.java){book.replaceAlias("missing",fresh)}
        assertThrows(ProtocolFailure::class.java){profile("x","d9","gora.phone.ssh.v3.00000000-0000-4000-8000-000000000009")}
    }
}
