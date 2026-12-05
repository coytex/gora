package com.gora.mobile.native.waiting

import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class WaitingLogicTest {
    private fun result(id: String, title: String = "Шапка", summary: String = "Поправил", pending: Int = 0, blocks: Int = 0) =
        WaitingEntry("result", id, "chat-$id", "Сайт", title, summary, pending, blocks, 1L)
    private fun question(id: String, text: String = "Какой телефон?", blocks: Int = 0) = WaitingEntry("question", id, "chat-$id", "Сайт", text, "", 0, blocks, 1L)
    private fun snap(blocked: Int = 0, vararg items: WaitingEntry) = WaitingSnapshot(1, blocked, items.toList())
    private val noon = 12 * 60
    private val never = QuietHours(enabled = false)
    private val t0 = 1_000_000L

    @Test fun pluralsOfTheSummaryLine() {
        assertEquals("1 дело готово", WaitingText.results(1))
        assertEquals("2 дела готовы", WaitingText.results(2))
        assertEquals("4 дела готовы", WaitingText.results(4))
        assertEquals("5 дел готово", WaitingText.results(5))
        assertEquals("11 дел готово", WaitingText.results(11))
        assertEquals("21 дело готово", WaitingText.results(21))
        assertEquals("1 вопрос", WaitingText.questions(1))
        assertEquals("3 вопроса", WaitingText.questions(3))
        assertEquals("7 вопросов", WaitingText.questions(7))
        assertEquals("3 дела готовы, 1 вопрос", WaitingText.counts(3, 1))
        assertEquals("2 вопроса", WaitingText.counts(0, 2))
        assertEquals("5 дел готово", WaitingText.counts(5, 0))
    }

    @Test fun blockedSentenceAgreesWithTheNumber() {
        assertEquals("", WaitingText.blockedSentence(0))
        assertEquals("Без вашего „да“ остальное 1 дело стоит.", WaitingText.blockedSentence(1))
        assertEquals("Без вашего „да“ остальные 3 дела стоят.", WaitingText.blockedSentence(3))
        assertEquals("Без вашего „да“ остальные 5 дел стоят.", WaitingText.blockedSentence(5))
        assertEquals("Без вашего „да“ остальное 21 дело стоит.", WaitingText.blockedSentence(21))
    }

    @Test fun singleTexts() {
        val r = result("a", title = "Шапка сайта", summary = "  Поправил\n шапку ")
        assertEquals("Дело „Шапка сайта“ готово", WaitingText.singleTitle(r))
        assertEquals("Поправил шапку", WaitingText.singleBody(r, 0))
        assertEquals("Можно посмотреть и принять", WaitingText.singleBody(result("b", summary = ""), 0))
        assertEquals("Поправил шапку\nБез вашего „да“ остальные 2 дела стоят.", WaitingText.singleBody(r, 2))
        val q = question("q", "Какой телефон на сайте?")
        assertEquals("Вопрос по проекту Сайт", WaitingText.singleTitle(q))
        assertEquals("Какой телефон на сайте?", WaitingText.singleBody(q, 0))
    }

    @Test fun truncatedChatNamesLoseTheirTrailingDots() {
        assertEquals("Измени заголовок на главн", WaitingText.cleanName("Измени заголовок на главн..."))
        assertEquals("Измени заголовок на главн…", WaitingText.cleanName("Измени заголовок на главн… "))
        assertEquals("Добавь на сайт короткий блок…", WaitingText.cleanName("Добавь на сайт короткий блок…"))
        assertEquals("Шапка", WaitingText.cleanName("Шапка …"))
        assertEquals("Шапка", WaitingText.cleanName("Шапка"))
        assertEquals("Дело „Измени заголовок на главн“ готово", WaitingText.singleTitle(result("a", title = "Измени заголовок на главн...")))
        assertEquals("Вопрос по проекту Сайт", WaitingText.singleTitle(question("q").copy(projectName = "Сайт...")))
    }

    @Test fun longTitlesAreCutOnAWordAndShownWholeWhenExpanded() {
        assertEquals("Добавь на сайт короткий блок «Как…", WaitingText.cutWords("Добавь на сайт короткий блок «Как заказать» в три шага", 34))
        assertEquals("Шапка", WaitingText.cutWords("Шапка", 44))
        val long = result("a", title = "Добавь на сайт короткий блок «Как заказать» в три шага: выбрать, написать нам, забрать")
        val title = WaitingText.singleTitle(long)
        assertTrue(title, title.endsWith("…“ готово"))
        assertFalse(title, title.contains("б“"))
        assertTrue(WaitingText.singleBody(long, 0).endsWith("„Добавь на сайт короткий блок «Как заказать» в три шага: выбрать, написать нам, забрать“"))
        assertEquals("Поправил", WaitingText.singleBody(result("b", summary = "Поправил"), 0))
    }

    @Test fun summaryTexts() {
        assertEquals("3 дела готовы, 1 вопрос Без вашего „да“ остальные 2 дела стоят.", WaitingText.summaryBody(Action.Summary(3, 1, 2, morning = false)))
        assertEquals("Пока вы отдыхали: 2 дела готовы", WaitingText.summaryBody(Action.Summary(2, 0, 0, morning = true)))
    }

    @Test fun errorLinesAreRussianAndHaveNoGitWords() {
        for (code in listOf("made-up", "conflict", "main-dirty", "nothing", "no-agent", "not-found", "zzz", null)) {
            val line = WaitingText.errorLine(code)
            assertTrue(line, line.any { it in 'А'..'я' })
            assertFalse(line, Regex("git|merge|commit|ветк", RegexOption.IGNORE_CASE).containsMatchIn(line))
        }
    }

    @Test fun oneNewItemIsOneRichNotificationAfterTheWindow() {
        val d = WaitingDecider()
        val first = d.onSnapshot(snap(0, result("a")), t0, never, noon)
        assertTrue(first.actions.isEmpty())
        assertEquals(t0 + WaitingDecider.WINDOW_MS, first.wakeAtMs)
        val flushed = d.evaluate(t0 + WaitingDecider.WINDOW_MS, never, noon)
        assertEquals(listOf<Action>(Action.Single(result("a"), 0)), flushed.actions)
        assertNull(flushed.wakeAtMs)
        assertEquals(setOf("a"), d.notified)
        // same snapshot again: nothing new
        assertTrue(d.onSnapshot(snap(0, result("a")), t0 + 60_000, never, noon).actions.isEmpty())
    }

    @Test fun itemsInsideTheWindowBecomeOneSummary() {
        val d = WaitingDecider()
        d.onSnapshot(snap(0, result("a")), t0, never, noon)
        d.onSnapshot(snap(0, result("a"), result("b"), question("q")), t0 + 4_000, never, noon)
        val out = d.evaluate(t0 + 20_000, never, noon)
        assertEquals(listOf<Action>(Action.Summary(2, 1, 0, morning = false)), out.actions)
        assertEquals(setOf("a", "b", "q"), d.notified)
    }

    @Test fun blockedFromTheSnapshotIsUsedWhenTheItemHasNone() {
        val d = WaitingDecider()
        d.onSnapshot(snap(4, result("a")), t0, never, noon)
        assertEquals(listOf<Action>(Action.Single(result("a"), 4)), d.evaluate(t0 + 20_000, never, noon).actions)
        val e = WaitingDecider()
        e.onSnapshot(snap(4, result("a", blocks = 2)), t0, never, noon)
        assertEquals(listOf<Action>(Action.Single(result("a", blocks = 2), 2)), e.evaluate(t0 + 20_000, never, noon).actions)
    }

    @Test fun aRestartDoesNotNotifyAgainAndGoneItemsAreCancelled() {
        val d = WaitingDecider(notified = setOf("a"))
        assertTrue(d.onSnapshot(snap(0, result("a")), t0, never, noon).actions.isEmpty())
        val gone = d.onSnapshot(snap(0), t0 + 1_000, never, noon)
        assertEquals(listOf<Action>(Action.Cancel("a")), gone.actions)
        assertTrue(d.notified.isEmpty())
    }

    @Test fun summaryIsTakenDownWhenNothingWaits() {
        val d = WaitingDecider()
        d.onSnapshot(snap(0, result("a"), result("b")), t0, never, noon)
        assertTrue(d.evaluate(t0 + 20_000, never, noon).actions.single() is Action.Summary)
        val out = d.onSnapshot(snap(0), t0 + 30_000, never, noon)
        assertTrue(out.actions.containsAll(listOf(Action.Cancel("a"), Action.Cancel("b"), Action.CancelSummary)))
    }

    @Test fun quietHoursHoldEverythingAndPostOneMorningSummary() {
        val quiet = QuietHours() // 23:00-08:00
        val night = 2 * 60
        val d = WaitingDecider()
        val out = d.onSnapshot(snap(0, result("a"), question("q")), t0, quiet, night)
        assertTrue(out.actions.isEmpty())
        assertTrue(d.notified.isEmpty())
        assertEquals(setOf("a", "q"), d.held)
        val minuteStart = t0 - t0 % 60_000
        assertEquals(minuteStart + 6 * 60 * 60_000L + 1_000L, out.wakeAtMs) // 02:00 -> 08:00
        // still night: nothing
        assertTrue(d.evaluate(t0 + 3_600_000, quiet, 3 * 60).actions.isEmpty())
        // morning: one summary with the leading phrase, then nothing more
        val morning = d.evaluate(t0 + 7 * 3_600_000L, quiet, 8 * 60)
        assertEquals(listOf<Action>(Action.Summary(1, 1, 0, morning = true)), morning.actions)
        assertTrue(d.held.isEmpty())
        assertEquals(setOf("a", "q"), d.notified)
        assertTrue(d.evaluate(t0 + 8 * 3_600_000L, quiet, 8 * 60 + 5).actions.isEmpty())
    }

    @Test fun itemsDecidedAtNightAreNotInTheMorningSummary() {
        val quiet = QuietHours()
        val d = WaitingDecider()
        d.onSnapshot(snap(0, result("a"), result("b")), t0, quiet, 60)
        d.onSnapshot(snap(0, result("b")), t0 + 1_000, quiet, 61)
        val morning = d.evaluate(t0 + 10 * 3_600_000L, quiet, 9 * 60)
        assertEquals(listOf<Action>(Action.Summary(1, 0, 0, morning = true)), morning.actions)
    }

    @Test fun anItemBufferedWhenQuietHoursStartMovesToTheMorning() {
        val quiet = QuietHours()
        val d = WaitingDecider()
        d.onSnapshot(snap(0, result("a")), t0, quiet, 22 * 60 + 59)
        val out = d.evaluate(t0 + 20_000, quiet, 23 * 60)
        assertTrue(out.actions.isEmpty())
        assertEquals(setOf("a"), d.held)
    }

    @Test fun quietIntervalWrapsMidnightAndSameStartEndNeverMutes() {
        val q = QuietHours()
        assertTrue(q.isQuiet(23 * 60)); assertTrue(q.isQuiet(0)); assertTrue(q.isQuiet(7 * 60 + 59))
        assertFalse(q.isQuiet(8 * 60)); assertFalse(q.isQuiet(12 * 60)); assertFalse(q.isQuiet(22 * 60 + 59))
        assertEquals(60, q.minutesUntilEnd(7 * 60))
        assertEquals(9 * 60, q.minutesUntilEnd(23 * 60))
        assertFalse(QuietHours(true, 100, 100).isQuiet(100))
        assertFalse(QuietHours(false, 23 * 60, 8 * 60).isQuiet(0))
        val daytime = QuietHours(true, 13 * 60, 14 * 60)
        assertTrue(daytime.isQuiet(13 * 60 + 30)); assertFalse(daytime.isQuiet(14 * 60))
    }

    @Test fun wireParsingIsTolerant() {
        val data = Json.parseToJsonElement("""{"seq":3,"blocked":2.0,"items":[
            {"kind":"result","id":"c1","chatId":"x","projectName":"Сайт","title":"Шапка","summary":"","madeUpPending":1,"blocks":0,"createdAt":1700000000000},
            {"kind":"question","id":"n1","chatId":"y","projectName":"Сайт","title":"Телефон?","summary":"","madeUpPending":0,"blocks":3,"createdAt":5},
            {"kind":"weird","id":"z"},{"id":"nokind"}]}""")
        val s = WaitingWire.snapshot(data)!!
        assertEquals(3L, s.seq); assertEquals(2, s.blocked)
        assertEquals(listOf("c1", "n1"), s.items.map { it.id })
        assertEquals(1, s.items[0].madeUpPending); assertEquals(3, s.items[1].blocks); assertTrue(s.items[1].isQuestion)
        assertNull(WaitingWire.snapshot(Json.parseToJsonElement("[]")))
        assertNull(WaitingWire.snapshot(null))
    }

    @Test fun decisionAnswers() {
        assertEquals(true to null, WaitingWire.decision(Json.parseToJsonElement("""{"ok":true}""")))
        assertEquals(false to "made-up", WaitingWire.decision(Json.parseToJsonElement("""{"ok":false,"code":"made-up"}""")))
        assertEquals(true to null, WaitingWire.decision(Json.parseToJsonElement("""{"done":1}""")))
        assertEquals(true to null, WaitingWire.decision(null))
    }
}
