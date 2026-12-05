package com.gora.mobile.native.waiting

/**
 * 2.0.0-beta.41 «Что ждёт вас»: the decisions behind the notifications, with no Android in it (JVM tests: WaitingLogicTest).
 * [WaitingDecider] turns snapshots of `waiting.onChange` into [Action]s: one rich notification for a lone new item, ONE summary when
 * 2+ items arrive inside the 6 s window (was 20 s: a lone result always waited the whole window), nothing at night (those items are held and summarised in the morning), and cancellation of
 * the notifications of items that are no longer waiting.
 */
data class WaitingEntry(
    val kind: String,           // "result" | "question"
    val id: String,
    val chatId: String,
    val projectName: String,
    val title: String,          // result: chat name; question: the question text
    val summary: String,
    val madeUpPending: Int,
    val blocks: Int,
    val createdAt: Long,
) {
    val isQuestion get() = kind == "question"
}
data class WaitingSnapshot(val seq: Long, val blocked: Int, val items: List<WaitingEntry>)

/** Night quiet hours in minutes after local midnight; the interval wraps midnight when start > end. start == end means «never». */
data class QuietHours(val enabled: Boolean = true, val startMinute: Int = 23 * 60, val endMinute: Int = 8 * 60) {
    fun normalized() = QuietHours(enabled, Math.floorMod(startMinute, DAY), Math.floorMod(endMinute, DAY))
    fun isQuiet(minuteOfDay: Int): Boolean {
        val q = normalized()
        if (!q.enabled || q.startMinute == q.endMinute) return false
        val m = Math.floorMod(minuteOfDay, DAY)
        return if (q.startMinute < q.endMinute) m >= q.startMinute && m < q.endMinute else m >= q.startMinute || m < q.endMinute
    }
    /** Minutes from [minuteOfDay] to the end of the quiet interval (1..1440); only meaningful while [isQuiet]. */
    fun minutesUntilEnd(minuteOfDay: Int): Int {
        val d = Math.floorMod(normalized().endMinute - Math.floorMod(minuteOfDay, DAY), DAY)
        return if (d == 0) DAY else d
    }
    companion object { const val DAY = 24 * 60 }
}

sealed class Action {
    /** One rich notification for a single new item. [blocked] = the sentence's number (item.blocks, else the snapshot's). */
    data class Single(val entry: WaitingEntry, val blocked: Int) : Action()
    /** One summary notification; [morning] = «Пока вы отдыхали: …». */
    data class Summary(val results: Int, val questions: Int, val blocked: Int, val morning: Boolean) : Action()
    /** Take down the notification of an item that is no longer waiting. */
    data class Cancel(val id: String) : Action()
    object CancelSummary : Action()
}
data class Outcome(val actions: List<Action>, /** earliest moment the decider wants to be asked again (epoch ms), or null */ val wakeAtMs: Long?)

object WaitingText {
    fun plural(n: Int, one: String, few: String, many: String): String {
        val abs = Math.abs(n); val last = abs % 10; val tens = abs % 100
        return when { tens in 11..14 -> many; last == 1 -> one; last in 2..4 -> few; else -> many }
    }
    fun results(n: Int) = "$n ${plural(n, "дело готово", "дела готовы", "дел готово")}"
    fun questions(n: Int) = "$n ${plural(n, "вопрос", "вопроса", "вопросов")}"
    /** «Без вашего „да“ остальные 3 дела стоят.» — agrees with the number; empty when nothing is blocked. */
    fun blockedSentence(n: Int): String = if (n <= 0) "" else {
        val noun = plural(n, "дело", "дела", "дел")
        when (plural(n, "1", "2", "5")) {
            "1" -> "Без вашего „да“ остальное $n $noun стоит."
            else -> "Без вашего „да“ остальные $n $noun стоят."
        }
    }
    /** «3 дела готовы, 1 вопрос» (only the non-zero parts). */
    fun counts(results: Int, questions: Int): String = listOfNotNull(results.takeIf { it > 0 }?.let(::results), questions.takeIf { it > 0 }?.let(::questions)).joinToString(", ")
    fun summaryBody(a: Action.Summary): String {
        val head = (if (a.morning) "Пока вы отдыхали: " else "") + counts(a.results, a.questions)
        return listOf(head, blockedSentence(a.blocked)).filter { it.isNotEmpty() }.joinToString(" ")
    }
    const val SUMMARY_TITLE = "Что ждёт вас"
    const val RESULT_FALLBACK = "Можно посмотреть и принять"
    /**
     * A chat name an old version cut by characters («Измени заголовок на главн...») loses its dots; a title the server cut on a word
     * («Добавь на сайт короткий блок…») keeps its ellipsis, so it is clear the title goes on.
     */
    fun cleanName(name: String): String {
        val text = name.trim().replace(Regex("\\s*\\.{2,}$"), "").replace(Regex("\\s+…$"), "").trim()
        return text.ifEmpty { name.trim() }
    }
    const val TITLE_MAX = 44
    /** Cut on a word boundary with an ellipsis (never in the middle of a word); text that fits stays as it is. */
    fun cutWords(text: String, max: Int): String {
        val clean = text.replace(Regex("\\s+"), " ").trim()
        if (clean.length <= max) return clean
        val head = clean.take(max)
        val at = head.lastIndexOf(' ')
        val base = if (at > max / 2) head.substring(0, at) else head
        return base.trimEnd { !it.isLetterOrDigit() } + "…"
    }
    private fun resultTitle(e: WaitingEntry) = cutWords(cleanName(e.title), TITLE_MAX)
    fun singleTitle(e: WaitingEntry) = when {
        e.isQuestion -> "Вопрос по проекту ${cleanName(e.projectName)}"
        else -> "Дело „${resultTitle(e)}“ готово"
    }
    fun singleBody(e: WaitingEntry, blocked: Int): String {
        val base = if (e.isQuestion) e.title else e.summary.replace(Regex("\\s+"), " ").trim().ifEmpty { RESULT_FALLBACK }
        // A title that had to be cut shows whole in the expanded notification
        val whole = if (e.isQuestion || resultTitle(e) == cleanName(e.title)) "" else "„${cleanName(e.title)}“"
        return listOf(base, whole, blockedSentence(blocked)).filter { it.isNotEmpty() }.joinToString("\n")
    }
    /** Short Russian line for a refused decision (`code` from the server's `{ok:false, code}`). */
    fun errorLine(code: String?): String = when (code) {
        "made-up" -> "Сначала решите по придуманному — откройте Gora"
        "conflict" -> "Изменения не сходятся с проектом — разберитесь на компьютере"
        "main-dirty" -> "В проекте есть несохранённые правки — сохраните их на компьютере"
        "nothing" -> "Принимать уже нечего"
        "no-agent" -> "Агент этого дела сейчас недоступен"
        "not-found" -> "Дело уже не найдено"
        else -> "Не получилось — откройте Gora, решение ждёт вас"
    }
    const val OFFLINE_LINE = "Откройте Gora — решение ждёт вас, ничего не потеряно"
}

class WaitingDecider(
    notified: Set<String> = emptySet(),
    held: Set<String> = emptySet(),
    private val windowMs: Long = WINDOW_MS,
) {
    /** Ids already announced (persisted by the caller so a restart does not repeat them). */
    val notified: MutableSet<String> = notified.toMutableSet()
    /** Ids that arrived at night; summarised once the quiet hours end. */
    val held: MutableSet<String> = held.toMutableSet()
    private val buffer = LinkedHashSet<String>()
    private var windowEnd: Long? = null
    private var summaryShown = false
    private var last: WaitingSnapshot? = null

    /** When the batching window ends (null: no window open). */
    fun windowEndMs(): Long? = windowEnd

    fun onSnapshot(snapshot: WaitingSnapshot, nowMs: Long, quiet: QuietHours, minuteOfDay: Int): Outcome { last = snapshot; return evaluate(nowMs, quiet, minuteOfDay) }

    /** Timer, quiet-hours change or app start: re-evaluate with the last snapshot. */
    fun evaluate(nowMs: Long, quiet: QuietHours, minuteOfDay: Int): Outcome {
        val snap = last ?: return Outcome(emptyList(), null)
        val actions = ArrayList<Action>()
        val byId = snap.items.associateBy { it.id }
        // Items that are not waiting any more: take their notifications down and forget them.
        for (id in notified.toList()) if (id !in byId) actions += Action.Cancel(id)
        notified.retainAll(byId.keys); held.retainAll(byId.keys); buffer.retainAll(byId.keys)
        if (byId.isEmpty() && summaryShown) { actions += Action.CancelSummary; summaryShown = false }
        val isQuiet = quiet.isQuiet(minuteOfDay)
        val fresh = snap.items.filter { it.id !in notified && it.id !in held && it.id !in buffer }
        if (isQuiet) {
            // Nothing is posted at night: everything not announced yet waits for the morning.
            held += fresh.map { it.id }; held += buffer; buffer.clear(); windowEnd = null
        } else {
            val morning = snap.items.filter { it.id in held }
            if (morning.isNotEmpty()) {
                held.clear(); notified += morning.map { it.id }
                actions += summary(snap.items, snap.blocked, morning = true)
                summaryShown = true
            }
            if (fresh.isNotEmpty()) { buffer += fresh.map { it.id }; if (windowEnd == null) windowEnd = nowMs + windowMs }
            val end = windowEnd
            if (end != null && nowMs >= end && buffer.isNotEmpty()) {
                val batch = buffer.mapNotNull { byId[it] }
                buffer.clear(); windowEnd = null
                notified += batch.map { it.id }
                if (batch.size == 1) { val e = batch[0]; actions += Action.Single(e, if (e.blocks > 0) e.blocks else snap.blocked) }
                else { actions += summary(snap.items, snap.blocked, morning = false); summaryShown = true }
            } else if (buffer.isEmpty()) windowEnd = null
        }
        val wake = when {
            isQuiet && held.isNotEmpty() -> nowMs - nowMs % 60_000L + quiet.minutesUntilEnd(minuteOfDay) * 60_000L + 1_000L
            windowEnd != null -> windowEnd
            else -> null
        }
        return Outcome(actions, wake)
    }
    /** The counts are those of the whole list the app shows (one source of truth), not only of what arrived in this batch. */
    private fun summary(items: List<WaitingEntry>, blocked: Int, morning: Boolean) =
        Action.Summary(items.count { !it.isQuestion }, items.count { it.isQuestion }, blocked, morning)

    companion object { const val WINDOW_MS = 6_000L }
}
