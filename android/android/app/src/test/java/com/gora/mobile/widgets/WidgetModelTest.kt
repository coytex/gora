package com.gora.mobile.widgets

import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

class WidgetModelTest {
    private val zone = ZoneId.of("Europe/Moscow")
    private fun at(y: Int, m: Int, d: Int, h: Int, min: Int) = LocalDateTime.of(y, m, d, h, min).atZone(zone).toInstant().toEpochMilli()
    private val now = at(2026, 10, 24, 12, 0)

    private val json = """{"v":1,"at":$now,
      "runs":[
        {"id":"t1","title":"Обновить зависимости","project":"gora","provider":"Claude","status":"running","startedAt":${now - 600_000}},
        {"id":"t2","title":"Миграция","project":"crm","provider":"Codex","status":"needs_input","startedAt":${now - 60_000},"chatId":"c2"},
        {"id":"t3","title":"Старое","status":"done","finishedAt":${now - 3_600_000}},
        {"id":"t4","title":"Свежее","status":"failed","finishedAt":${now - 300_000},"step":"Ошибка: нет доступа"},
        {"id":"","title":"без id"},
        "мусор"
      ],
      "tasks":[{"id":"k1","kind":"card","title":"Отчёт","due":"2026-10-23T09:00:00Z","overdue":true,"boardId":"b1"},
               {"id":"h1","kind":"habit","title":"Зарядка","date":"2026-10-24"},
               {"id":"x","kind":"other","title":"неизвестный тип"}],
      "reminders":[{"id":"r1","title":"Позвонить","at":${now + 3_600_000}},{"id":"r2","title":"Хлеб","at":${now - 60_000}},{"id":"r3","title":"Без времени"}],
      "events":[{"id":"e1","title":"Планёрка","start":${at(2026, 10, 24, 10, 0)}},{"id":"e2","title":"Обед","start":${at(2026, 10, 24, 14, 0)}},
                {"id":"e3","title":"Отпуск","start":${at(2026, 10, 24, 0, 0)},"allDay":true},{"id":"e4","title":"Завтра","start":${at(2026, 10, 25, 9, 0)}}],
      "future":"ignored"}"""

    @Test fun parsesAndDropsMalformedRows() {
        val s = WidgetModel.parse(json)!!
        assertEquals(now, s.at)
        assertEquals(listOf("t1", "t2", "t3", "t4"), s.runs.map { it.id })
        assertEquals(WidgetModel.RunState.WAITING, s.runs[1].status)
        assertEquals("c2", s.runs[1].chatId)
        assertEquals(listOf("k1", "h1"), s.tasks.map { it.id })
        assertEquals(at(2026, 10, 23, 12, 0), s.tasks[0].due)
        assertEquals("2026-10-24", s.tasks[1].date)
        assertEquals(listOf("r1", "r2"), s.reminders.map { it.id })
        assertEquals(4, s.events.size)
    }

    @Test fun rejectsBrokenOrNewerSnapshots() {
        assertNull(WidgetModel.parse(null))
        assertNull(WidgetModel.parse(""))
        assertNull(WidgetModel.parse("{"))
        assertNull(WidgetModel.parse("[]"))
        assertNull(WidgetModel.parse("""{"v":1}"""))
        assertNull(WidgetModel.parse("""{"v":2,"at":1}"""))
        assertNotNull(WidgetModel.parse("""{"v":1,"at":"2026-10-24T09:00:00Z"}"""))
    }

    @Test fun runsOrderedActiveFirstAndOldFinishedDropped() {
        val runs = WidgetModel.visibleRuns(WidgetModel.parse(json)!!, now)
        assertEquals(listOf("t2", "t1", "t4"), runs.map { it.id })
        assertEquals("crm · Codex · ждёт подтверждения", WidgetModel.runSubtitle(runs[0]))
        assertEquals("gora · Claude · работает", WidgetModel.runSubtitle(runs[1]))
        assertEquals("Свежее", runs[2].title)
        // 40 minutes later the failed run is gone too.
        assertEquals(listOf("t2", "t1"), WidgetModel.visibleRuns(WidgetModel.parse(json)!!, now + 40 * 60_000L).map { it.id })
    }

    @Test fun pendingTapsOverlayTasks() {
        val s = WidgetModel.parse(json)!!
        val pending = listOf(WidgetModel.PendingOp("card", "k1", true, null, 1L))
        val tasks = WidgetModel.tasks(s, pending)
        assertEquals(listOf("h1", "k1"), tasks.map { it.id })
        assertTrue(tasks.last().done)
        assertFalse(tasks.first().done)
    }

    @Test fun pendingRoundTripAndMerge() {
        val a = WidgetModel.PendingOp("card", "k1", true, null, 10L)
        val b = WidgetModel.PendingOp("habit", "h1", true, "2026-10-24", 11L)
        val c = WidgetModel.PendingOp("card", "k1", false, null, 12L)
        val merged = WidgetModel.mergePending(listOf(a, b), listOf(c))
        assertEquals(listOf(b, c), merged)
        assertEquals(merged, WidgetModel.parsePending(WidgetModel.pendingJson(merged)))
        // An older op restored after a failed flush must not override a newer tap.
        assertEquals(listOf(b, c), WidgetModel.mergePending(merged, listOf(a)))
        assertEquals(emptyList<WidgetModel.PendingOp>(), WidgetModel.parsePending("not json"))
        assertEquals(1, WidgetModel.parsePending("""[{"kind":"card","id":"z","done":true},{"kind":"bad","id":"y"}]""").size)
    }

    @Test fun remindersHonourLocalDoneAndSnooze() {
        val s = WidgetModel.parse(json)!!
        val none = WidgetStore.overridesOf(null, null)
        assertEquals(listOf("r2", "r1"), WidgetModel.reminders(s, none, now).map { it.id })
        // r2 done on the phone (handled up to its fire time), r1 snoozed by an hour.
        val snoozeUntil = now + 2 * 3_600_000L
        val o = WidgetStore.overridesOf("""{"reminder:r2":${now - 60_000},"reminder:r1":${snoozeUntil + 90_000}}""",
            """[{"kind":"reminder","id":"r1","title":"Позвонить","notes":"","at":$snoozeUntil,"allDay":false,"local":true}]""")
        val list = WidgetModel.reminders(s, o, now)
        assertEquals(listOf("r1"), list.map { it.id })
        assertEquals(snoozeUntil, list[0].at)
        assertTrue(list[0].snoozed)
        // A recurring reminder moved to its next occurrence by the server shows again.
        val next = WidgetModel.parse("""{"v":1,"at":$now,"reminders":[{"id":"r2","title":"Хлеб","at":${now + 86_400_000}}]}""")!!
        assertEquals(listOf("r2"), WidgetModel.reminders(next, o, now).map { it.id })
    }

    @Test fun eventsUpcomingFirstAllDayOnTop() {
        val events = WidgetModel.events(WidgetModel.parse(json)!!, now, zone)
        assertEquals(listOf("e3", "e2", "e4"), events.map { it.id })
    }

    @Test fun formatsTimesInRussian() {
        assertEquals("14:30", WidgetModel.whenLabel(at(2026, 10, 24, 14, 30), now, zone))
        assertEquals("завтра 09:00", WidgetModel.whenLabel(at(2026, 10, 25, 9, 0), now, zone))
        assertEquals("вчера 18:30", WidgetModel.whenLabel(at(2026, 10, 23, 18, 30), now, zone))
        assertEquals("Весь день", WidgetModel.whenLabel(at(2026, 10, 24, 0, 0), now, zone, allDay = true))
        assertTrue(WidgetModel.whenLabel(at(2026, 11, 12, 9, 0), now, zone).matches(Regex("12 \\S+ 09:00")))
        assertEquals("45 с", WidgetModel.duration(45_000))
        assertEquals("12 мин", WidgetModel.duration(12 * 60_000L))
        assertEquals("1 ч 05 мин", WidgetModel.duration(65 * 60_000L))
        assertEquals("", WidgetModel.staleLabel(now - 60_000, now, zone))
        assertEquals("данные от 11:00", WidgetModel.staleLabel(now - 3_600_000, now, zone))
        assertTrue(WidgetModel.header(now, zone).first().isUpperCase())
    }

    @Test fun statusAliases() {
        assertEquals(WidgetModel.RunState.WORKING, WidgetModel.state("running"))
        assertEquals(WidgetModel.RunState.WORKING, WidgetModel.state(null))
        assertEquals(WidgetModel.RunState.ERROR, WidgetModel.state("failed"))
        assertEquals(WidgetModel.RunState.STALLED, WidgetModel.state("stalled"))
        assertEquals(WidgetModel.RunState.CANCELLED, WidgetModel.state("cancelled"))
    }

    @Test fun snapshotAndTapsCarryTheAccountTheyBelongTo() {
        // B-03
        assertEquals("srv/prof/dev", WidgetModel.accountOf("""{"v":1,"at":1,"account":"srv/prof/dev"}"""))
        assertNull(WidgetModel.accountOf("""{"v":1,"at":1}"""))
        assertNull(WidgetModel.accountOf("""{"v":1,"at":1,"account":""}"""))
        assertNull(WidgetModel.accountOf("not json"))
        val a = WidgetModel.PendingOp("card", "k1", true, null, 10L, "acc-a")
        assertEquals(listOf(a), WidgetModel.parsePending(WidgetModel.pendingJson(listOf(a))))
        // The same item of two accounts is two taps; unstamped (older build) taps do not survive a change of account.
        val b = a.copy(account = "acc-b", queuedAt = 11L)
        assertEquals(listOf(a, b), WidgetModel.mergePending(listOf(a), listOf(b)))
        val old = WidgetModel.PendingOp("card", "k2", true, null, 9L)
        assertEquals(listOf(b), WidgetModel.pendingFor(listOf(a, b, old), "acc-b"))
        assertEquals(emptyList<WidgetModel.PendingOp>(), WidgetModel.pendingFor(listOf(old), "acc-b"))
    }
}
