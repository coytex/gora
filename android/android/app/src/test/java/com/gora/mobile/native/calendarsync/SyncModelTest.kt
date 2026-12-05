package com.gora.mobile.native.calendarsync

import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset

class SyncModelTest {
    private val zone = ZoneId.of("Europe/Moscow")
    private val now = 1_790_000_000_000L
    private fun r(id: String, title: String = "Позвонить маме", due: Long = now + 3_600_000L, rrule: String? = null, notes: String = "") = GoraReminder(id, title, notes, due, rrule)
    private fun linked(rem: GoraReminder, eventId: Long): Pair<Link, PhoneEvent> {
        val spec = Planner.spec(rem)
        val link = Link(rem.id, eventId, Hashes.gora(rem), spec.snapshot)
        return link to PhoneEvent(eventId, 7, spec.title, spec.start, false, spec.rrule, description = spec.description)
    }

    // ---- recurrence → RRULE ---------------------------------------------------------------------------------------------------
    @Test fun goraShorthandsAndRulesMapToCalendarRrules() {
        assertNull(Rrules.fromGora(null)); assertNull(Rrules.fromGora("")); assertNull(Rrules.fromGora("none"))
        assertEquals("FREQ=DAILY", Rrules.fromGora("daily"))
        assertEquals("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", Rrules.fromGora("weekdays"))
        assertEquals("FREQ=WEEKLY", Rrules.fromGora("weekly"))
        assertEquals("FREQ=MONTHLY", Rrules.fromGora("monthly"))
        assertEquals("FREQ=YEARLY", Rrules.fromGora("yearly"))
        assertEquals("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", Rrules.fromGora("RRULE:FREQ=WEEKLY;BYDAY=FR,MO,TH,TU,WE"))
        assertEquals("FREQ=DAILY;INTERVAL=2;COUNT=5", Rrules.fromGora("freq=daily;count=5;interval=2"))
        assertEquals("FREQ=DAILY", Rrules.fromGora("FREQ=DAILY;INTERVAL=1"))
        assertEquals("FREQ=WEEKLY;UNTIL=20261231T000000Z", Rrules.fromGora("FREQ=WEEKLY;UNTIL=20261231T000000Z"))
        assertNull(Rrules.fromGora("FREQ=HOURLY")); assertNull(Rrules.fromGora("garbage"))
    }
    @Test fun canonicalIgnoresWhatSyncAdaptersRewrite() {
        assertEquals(Rrules.canonical("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"), Rrules.canonical("FREQ=WEEKLY;WKST=MO;BYDAY=FR,TH,WE,TU,MO;INTERVAL=1"))
        assertNull(Rrules.canonical(null))
    }
    @Test fun phoneRrulesMapBackToGoraRecurrence() {
        assertEquals("none", Rrules.toGora(null))
        assertEquals("FREQ=DAILY", Rrules.toGora("FREQ=DAILY;WKST=SU"))
        assertEquals("FREQ=MONTHLY", Rrules.toGora("FREQ=MONTHLY;BYMONTHDAY=15"))
        assertEquals("FREQ=YEARLY", Rrules.toGora("FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=8"))
        assertEquals("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE", Rrules.toGora("FREQ=WEEKLY;INTERVAL=2;BYDAY=WE,MO"))
        assertNull(Rrules.toGora("FREQ=MONTHLY;BYDAY=2MO"))
        assertNull(Rrules.toGora("FREQ=MONTHLY;BYDAY=MO;BYSETPOS=-1"))
        assertNull(Rrules.toGora("FREQ=HOURLY"))
    }
    @Test fun eventSpecIsAThirtyMinuteTaggedEvent() {
        val spec = Planner.spec(r("rem_1", notes = "  купить хлеб ", rrule = "weekdays"))
        assertEquals(30 * 60_000L, spec.end - spec.start)
        assertEquals("PT30M", spec.duration)
        assertEquals("купить хлеб\n\ngora:reminder:rem_1", spec.description)
        assertEquals("rem_1", Tags.find(spec.description))
        assertEquals("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", spec.rrule)
        assertEquals("gora:reminder:x", Tags.description("", "x"))
    }

    // ---- Gora → phone -----------------------------------------------------------------------------------------------------------
    @Test fun goraPassCreatesUpdatesAndDeletes() {
        val keep = r("keep"); val moved = r("moved"); val gone = r("gone")
        val (lKeep) = linked(keep, 1); val (lMoved) = linked(moved, 2); val (lGone) = linked(gone, 3)
        val plan = Planner.gora(listOf(lKeep, lMoved, lGone), listOf(keep, moved.copy(dueAt = moved.dueAt + 600_000L), r("new")), emptyMap(), emptySet())
        assertEquals(listOf("new"), plan.create.map { it.reminderId })
        assertEquals(listOf(2L), plan.update.map { it.first.eventId })
        assertEquals(moved.dueAt + 600_000L, plan.update.single().second.start)
        assertEquals(listOf(3L), plan.delete.map { it.eventId })
        assertEquals(listOf(1L), plan.keep.map { it.eventId })
    }
    @Test fun goraPassLeavesPendingRemindersAndAdoptsTaggedEvents() {
        val edited = r("edited"); val (link) = linked(edited, 5)
        val plan = Planner.gora(listOf(link), listOf(edited.copy(title = "stale server copy"), r("done-on-phone"), r("lost")), mapOf("lost" to 9L), setOf("edited", "done-on-phone"))
        assertTrue(plan.update.isEmpty()); assertTrue(plan.delete.isEmpty())
        assertEquals(listOf(5L), plan.keep.map { it.eventId })
        assertTrue(plan.create.isEmpty()) // done-on-phone is pending, not re-created
        assertEquals(listOf(9L to "lost"), plan.adopt.map { it.first to it.second.reminderId })
    }
    @Test fun snoozeDoesNotTouchTheEvent() {
        val rem = r("s"); val (link) = linked(rem, 1)
        // reminders.list carries snoozedUntil separately; GoraReminder only has dueAt, so a snooze is no change at all
        assertTrue(Planner.gora(listOf(link), listOf(rem), emptyMap(), emptySet()).update.isEmpty())
    }

    // ---- phone → Gora -----------------------------------------------------------------------------------------------------------
    @Test fun phoneEditsBecomeFieldWiseUpdates() {
        val rem = r("a"); val (link, event) = linked(rem, 1)
        val plan = Planner.phone(listOf(link), mapOf(1L to event.copy(title = "Позвонить папе", start = event.start + 1_800_000L)), emptyList(), emptyList(), false, zone, now)
        val op = plan.queue.single()
        assertEquals("update", op.kind); assertEquals("a", op.reminderId)
        assertEquals("Позвонить папе", op.title); assertEquals(event.start + 1_800_000L, op.dueAt); assertNull(op.recurrence)
        assertEquals("Позвонить папе", plan.links.single().phone.title)
        // unchanged next time: nothing new queued
        assertEquals(1, Planner.phone(plan.links, mapOf(1L to event.copy(title = "Позвонить папе", start = event.start + 1_800_000L)), emptyList(), plan.queue, false, zone, now).queue.size)
    }
    @Test fun repeatedEditsMergeIntoOneUpdate() {
        val rem = r("a"); val (link, event) = linked(rem, 1)
        val first = Planner.phone(listOf(link), mapOf(1L to event.copy(title = "X")), emptyList(), emptyList(), false, zone, now)
        val second = Planner.phone(first.links, mapOf(1L to event.copy(title = "X", rrule = "FREQ=DAILY")), emptyList(), first.queue, false, zone, now)
        val op = second.queue.single()
        assertEquals("X", op.title); assertEquals("FREQ=DAILY", op.recurrence)
    }
    @Test fun allDayEventBecomesNineInTheMorning() {
        val rem = r("a"); val (link, event) = linked(rem, 1)
        val day = LocalDate.of(2026, 11, 2)
        val utcMidnight = day.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        val op = Planner.phone(listOf(link), mapOf(1L to event.copy(start = utcMidnight, allDay = true)), emptyList(), emptyList(), false, zone, now).queue.single()
        assertEquals(day.atTime(LocalTime.of(9, 0)).atZone(zone).toInstant().toEpochMilli(), op.dueAt)
    }
    @Test fun deletedEventCompletesItsReminder() {
        val once = r("once"); val daily = r("daily", rrule = "daily")
        val (l1, e1) = linked(once, 1); val (l2) = linked(daily, 2)
        val queued = listOf(ServerOp("update", 1, "once", title = "old edit"))
        val plan = Planner.phone(listOf(l1, l2), mapOf(1L to e1.copy(deleted = true)), emptyList(), queued, false, zone, now)
        assertTrue(plan.links.isEmpty())
        assertEquals(listOf("complete" to "once", "complete" to "daily"), plan.queue.map { it.kind to it.reminderId })
        assertFalse(plan.queue[0].stopRepeat); assertTrue(plan.queue[1].stopRepeat)
        assertEquals(listOf(1L), plan.purge)
        // and the Gora pass will not re-create them while the completes wait
        assertTrue(Planner.gora(plan.links, listOf(once, daily), emptyMap(), Planner.pendingIds(plan.queue)).create.isEmpty())
    }
    @Test fun newEventsImportOnlyFromTheGoraCalendar() {
        val fresh = PhoneEvent(10, 7, "Купить молоко", now + 86_400_000L, false, null)
        val old = PhoneEvent(11, 7, "Давно прошло", now - 3 * 86_400_000L, false, null)
        val oldRepeating = PhoneEvent(12, 7, "Зарядка", now - 30 * 86_400_000L, false, "FREQ=DAILY")
        val tagged = PhoneEvent(13, 7, "Наше", now, false, null, description = "gora:reminder:abc")
        val deleted = PhoneEvent(14, 7, "Удалено", now, false, null, deleted = true)
        val all = listOf(fresh, old, oldRepeating, tagged, deleted)
        assertTrue(Planner.phone(emptyList(), emptyMap(), all, emptyList(), false, zone, now).queue.isEmpty())
        val plan = Planner.phone(emptyList(), emptyMap(), all, emptyList(), true, zone, now)
        assertEquals(listOf(10L to "none", 12L to "FREQ=DAILY"), plan.queue.map { it.eventId to it.recurrence })
        assertTrue(plan.queue.all { it.kind == "create" && it.reminderId == null })
        // second scan: already pending, not queued twice; an edit updates the pending create; a delete drops it
        val again = Planner.phone(emptyList(), emptyMap(), listOf(fresh.copy(title = "Купить кефир"), oldRepeating.copy(deleted = true)), plan.queue, true, zone, now)
        assertEquals(listOf(10L), again.queue.map { it.eventId })
        assertEquals("Купить кефир", again.queue.single().title)
        assertEquals(listOf(12L), again.purge)
    }

    // ---- persistence ------------------------------------------------------------------------------------------------------------
    @Test fun linksAndQueueRoundTrip() {
        val (link) = linked(r("a", rrule = "weekly"), 42)
        assertEquals(listOf(link), Wire.links(Wire.links(listOf(link))))
        val ops = listOf(ServerOp("complete", 1, "a", stopRepeat = true, queuedAt = 5), ServerOp("create", 2, null, "t", 9, "none", queuedAt = 6, snapshot = PhoneSnapshot("t", 9, false, null)))
        assertEquals(ops, Wire.ops(Wire.ops(ops)))
        assertTrue(Wire.links("not json").isEmpty())
    }
    @Test fun parsesRemindersListInEveryDateShape() {
        val list = Wire.reminders("""[{"id":"a","title":"A","dueAt":"2026-10-25T06:00:00.000Z","status":"open","rrule":"FREQ=DAILY"},
            {"id":"b","title":"","dueAt":1790000000000,"status":"open"},{"id":"c","title":"C","dueAt":{"${'$'}date":"2026-10-25T06:00:00Z"},"status":"done"},
            {"id":"d","title":"D","dueAt":null}]""")
        assertEquals(listOf("a", "b"), list.map { it.id })
        assertEquals(1_792_908_000_000L, list[0].dueAt)
        assertEquals("Без названия", list[1].title)
    }
}
