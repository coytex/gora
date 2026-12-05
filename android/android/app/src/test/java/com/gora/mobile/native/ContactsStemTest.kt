package com.gora.mobile.native

import com.gora.mobile.native.actions.Contacts
import org.junit.Assert.assertEquals
import org.junit.Test

class ContactsStemTest {
    private fun s(w: String) = Contacts.stem(Contacts.norm(w))
    @Test fun russianRelationalFormsShareAStem() {
        assertEquals(s("мама"), s("маме")); assertEquals(s("мама"), s("маму")); assertEquals(s("мама"), s("мамой"))
        assertEquals(s("папа"), s("папе")); assertEquals(s("Артём"), s("Артёму")); assertEquals(s("Мария"), s("Марии"))
        assertEquals("mom", s("Mom")); assertEquals("мам", s("Мама ❤️"))
    }
}
