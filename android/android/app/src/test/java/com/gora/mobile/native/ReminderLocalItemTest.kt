package com.gora.mobile.native

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** The item a reminder made without a link is stored as (ReminderNotifications.addLocal): local, kind reminder, never part of the server feed. */
class ReminderLocalItemTest {
    private fun parse(text: String) = ReminderNotifications.Item.of(Json.parseToJsonElement(text).jsonObject, local = true)

    @Test fun aLocalReminderKeepsItsTextAndTime() {
        val item = parse("""{"kind":"reminder","id":"u1abc","title":"Позвонить маме","notes":"вечером","at":1893456000000}""")!!
        assertEquals("reminder", item.kind); assertEquals("u1abc", item.id); assertEquals("Позвонить маме", item.title)
        assertEquals(1893456000000L, item.at); assertTrue(item.local)
        assertEquals("reminder:u1abc", item.ref)
    }
    @Test fun aBlankTitleBecomesTheDefaultAndTextIsCut() {
        val item = parse("""{"kind":"reminder","id":"u2","title":"","notes":"${"я".repeat(900)}","at":1}""")!!
        assertEquals("Напоминание", item.title); assertEquals(500, item.notes.length)
    }
    @Test fun anItemWithoutIdOrTimeOrWithAnUnknownKindIsRefused() {
        assertNull(parse("""{"kind":"reminder","title":"a","at":1}"""))
        assertNull(parse("""{"kind":"reminder","id":"x","title":"a"}"""))
        assertNull(parse("""{"kind":"alarm","id":"x","title":"a","at":1}"""))
    }
    @Test fun theLocalFlagSurvivesTheStoredJson() {
        val item = parse("""{"kind":"reminder","id":"u3","title":"a","at":5}""")!!
        val again = ReminderNotifications.Item.of(item.json(), local = false)!!
        assertTrue(again.local); assertEquals(item.code, again.code)
    }
}
