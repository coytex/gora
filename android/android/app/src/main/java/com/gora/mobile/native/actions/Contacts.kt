package com.gora.mobile.native.actions

import android.Manifest
import android.content.Context
import android.net.Uri
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Email
import android.provider.ContactsContract.CommonDataKinds.Nickname
import android.provider.ContactsContract.CommonDataKinds.Note
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.CommonDataKinds.Relation
import kotlinx.serialization.json.*
import java.util.Locale

/**
 * contacts.search: matches the display name, nickname, Relation rows (Google Contacts «Связь» — the contact IS the owner's mother/…)
 * and Russian/English relational words («мама/маме/маму», «mom», «папа», «жена»…). Ranking: match quality, starred, frequent (STREQUENT).
 */
internal object Contacts {
    class Number(val number: String, val label: String, val primary: Boolean, val type: Int)
    class Candidate(val id: Long, val name: String) {
        val numbers = ArrayList<Number>(); val emails = ArrayList<String>()
        var nickname: String? = null; var relation: String? = null
        var starred = false; var times = 0; var score = 0.0
        val relRows = ArrayList<Triple<Int, String, String>>() // type, label, name-of-relative
        val notes = ArrayList<String>()
        fun primaryNumber(): Number? = numbers.firstOrNull { it.primary } ?: numbers.firstOrNull { it.type == Phone.TYPE_MOBILE } ?: numbers.firstOrNull()
    }

    private val endings = listOf("ами", "ями", "ого", "его", "ому", "ему", "ыми", "ими", "ой", "ей", "ом", "ем", "ам", "ям", "ах", "ях", "ою", "ею", "ов", "ев", "ий", "ый", "ую", "юю", "ая", "яя", "у", "ю", "а", "я", "е", "ы", "и", "о", "ь", "й")
    private class Rel(val key: String, val ru: String, words: List<String>, val types: Set<Int>) { val stems = words.map { stem(norm(it)) }.toSet() }
    private val rels = listOf(
        Rel("mother", "мама", listOf("мама", "мамочка", "мамуля", "мамулечка", "мамка", "мать", "матушка", "мами", "mom", "mum", "mother", "mama", "mommy", "mum"), setOf(Relation.TYPE_MOTHER)),
        Rel("father", "папа", listOf("папа", "папочка", "папуля", "отец", "батя", "папка", "dad", "daddy", "father", "papa"), setOf(Relation.TYPE_FATHER)),
        Rel("wife", "жена", listOf("жена", "женушка", "супруга", "wife"), setOf(Relation.TYPE_SPOUSE, Relation.TYPE_PARTNER, Relation.TYPE_DOMESTIC_PARTNER)),
        Rel("husband", "муж", listOf("муж", "мужик", "супруг", "husband"), setOf(Relation.TYPE_SPOUSE, Relation.TYPE_PARTNER, Relation.TYPE_DOMESTIC_PARTNER)),
        Rel("brother", "брат", listOf("брат", "братишка", "братик", "brother", "bro"), setOf(Relation.TYPE_BROTHER)),
        Rel("sister", "сестра", listOf("сестра", "сестрёнка", "сестренка", "сестричка", "sister", "sis"), setOf(Relation.TYPE_SISTER)),
        Rel("son", "сын", listOf("сын", "сынок", "сыночек", "son"), setOf(Relation.TYPE_CHILD)),
        Rel("daughter", "дочь", listOf("дочь", "дочка", "дочери", "дочерью", "доченька", "daughter"), setOf(Relation.TYPE_CHILD)),
        Rel("grandmother", "бабушка", listOf("бабушка", "бабуля", "баба", "бабуль", "grandma", "grandmother", "granny", "nana"), setOf(Relation.TYPE_RELATIVE)),
        Rel("grandfather", "дедушка", listOf("дедушка", "дед", "дедуля", "grandpa", "grandfather", "granddad"), setOf(Relation.TYPE_RELATIVE)),
        Rel("aunt", "тётя", listOf("тетя", "тётя", "тетка", "aunt", "auntie"), setOf(Relation.TYPE_RELATIVE)),
        Rel("uncle", "дядя", listOf("дядя", "дядька", "uncle"), setOf(Relation.TYPE_RELATIVE)),
        Rel("boss", "начальник", listOf("начальник", "начальница", "шеф", "босс", "руководитель", "boss", "manager"), setOf(Relation.TYPE_MANAGER)),
        Rel("friend", "друг", listOf("друг", "подруга", "friend"), setOf(Relation.TYPE_FRIEND)),
        Rel("partner", "половинка", listOf("любимая", "любимый", "девушка", "парень", "партнер", "партнёр", "girlfriend", "boyfriend", "partner"), setOf(Relation.TYPE_PARTNER, Relation.TYPE_DOMESTIC_PARTNER, Relation.TYPE_SPOUSE)),
        Rel("parents", "родители", listOf("родители", "родитель", "parents", "parent"), setOf(Relation.TYPE_PARENT, Relation.TYPE_MOTHER, Relation.TYPE_FATHER)),
        Rel("assistant", "помощник", listOf("помощник", "ассистент", "секретарь", "assistant"), setOf(Relation.TYPE_ASSISTANT)),
    )
    private val relByType: Map<Int, String> = mapOf(
        Relation.TYPE_MOTHER to "mother", Relation.TYPE_FATHER to "father", Relation.TYPE_PARENT to "parent", Relation.TYPE_SPOUSE to "spouse", Relation.TYPE_PARTNER to "partner",
        Relation.TYPE_DOMESTIC_PARTNER to "partner", Relation.TYPE_BROTHER to "brother", Relation.TYPE_SISTER to "sister", Relation.TYPE_CHILD to "child", Relation.TYPE_FRIEND to "friend",
        Relation.TYPE_MANAGER to "manager", Relation.TYPE_ASSISTANT to "assistant", Relation.TYPE_RELATIVE to "relative", Relation.TYPE_REFERRED_BY to "referred_by")
    private val skip = setOf("мой", "моя", "мое", "мои", "моего", "моей", "моему", "моим", "моих", "мою", "моем", "my", "контакт", "номер", "телефон", "the", "a")

    fun norm(s: String): String = s.lowercase(Locale.ROOT).replace('ё', 'е').map { if (it.isLetterOrDigit()) it else ' ' }.joinToString("").trim().replace(Regex("\\s+"), " ")
    /** Crude Russian ending stripper: мама/маме/маму/мамой -> мам; Артёму -> артем. Latin words are left alone. */
    fun stem(word: String): String {
        if (word.none { it in 'а'..'я' }) return word
        for (e in endings) if (word.length - e.length >= 3 && word.endsWith(e)) return word.dropLast(e.length)
        return word
    }
    private fun tokens(s: String) = norm(s).split(' ').filter { it.isNotEmpty() }

    private fun relOf(queryTokens: List<String>): Rel? { for (t in queryTokens) { val s = stem(t); rels.firstOrNull { s in it.stems }?.let { return it } }; return null }

    /** Loads the whole address book (names + the few data kinds we need). Call after READ_CONTACTS is granted. */
    private fun load(context: Context): Map<Long, Candidate> {
        val cr = context.contentResolver
        val map = LinkedHashMap<Long, Candidate>()
        @Suppress("DEPRECATION")
        val projection = arrayOf(ContactsContract.Contacts._ID, ContactsContract.Contacts.DISPLAY_NAME, ContactsContract.Contacts.STARRED, ContactsContract.Contacts.TIMES_CONTACTED)
        cr.query(ContactsContract.Contacts.CONTENT_URI, projection, null, null, null)?.use { c ->
            while (c.moveToNext() && map.size < 20000) {
                val name = c.getString(1)?.trim().orEmpty()
                map[c.getLong(0)] = Candidate(c.getLong(0), name).also { it.starred = c.getInt(2) == 1; it.times = c.getInt(3) }
            }
        }
        val types = arrayOf(Phone.CONTENT_ITEM_TYPE, Email.CONTENT_ITEM_TYPE, Nickname.CONTENT_ITEM_TYPE, Relation.CONTENT_ITEM_TYPE, Note.CONTENT_ITEM_TYPE)
        val dataProjection = arrayOf(ContactsContract.Data.CONTACT_ID, ContactsContract.Data.MIMETYPE, ContactsContract.Data.DATA1, ContactsContract.Data.DATA2, ContactsContract.Data.DATA3, ContactsContract.Data.IS_PRIMARY, ContactsContract.Data.IS_SUPER_PRIMARY)
        cr.query(ContactsContract.Data.CONTENT_URI, dataProjection, "${ContactsContract.Data.MIMETYPE} IN (${types.joinToString(",") { "?" }})", types, null)?.use { c ->
            while (c.moveToNext()) {
                val contact = map[c.getLong(0)] ?: continue
                val d1 = c.getString(2)?.trim().orEmpty(); val d2 = c.getInt(3); val d3 = c.getString(4)?.trim().orEmpty()
                val primary = c.getInt(5) == 1 || c.getInt(6) == 1
                when (c.getString(1)) {
                    Phone.CONTENT_ITEM_TYPE -> if (d1.isNotEmpty() && contact.numbers.none { it.number.filter(Char::isDigit) == d1.filter(Char::isDigit) })
                        contact.numbers.add(Number(d1, Phone.getTypeLabel(context.resources, d2, d3).toString(), primary, d2))
                    Email.CONTENT_ITEM_TYPE -> if (d1.isNotEmpty()) contact.emails.add(d1)
                    Nickname.CONTENT_ITEM_TYPE -> if (d1.isNotEmpty() && contact.nickname == null) contact.nickname = d1
                    Relation.CONTENT_ITEM_TYPE -> contact.relRows.add(Triple(d2, d3, d1))
                    Note.CONTENT_ITEM_TYPE -> if (d1.isNotEmpty()) contact.notes.add(d1.take(300))
                }
            }
        }
        return map
    }

    private fun frequent(context: Context): List<Long> = try {
        val out = ArrayList<Long>()
        context.contentResolver.query(ContactsContract.Contacts.CONTENT_STREQUENT_URI, arrayOf(ContactsContract.Contacts._ID), null, null, null)?.use { c -> while (c.moveToNext() && out.size < 40) out.add(c.getLong(0)) }
        out
    } catch (_: Exception) { emptyList() }

    private fun score(c: Candidate, q: List<String>, rel: Rel?): Double {
        val nameTokens = tokens(c.name); val nickTokens = c.nickname?.let(::tokens).orEmpty()
        var best = 0.0
        if (q.isNotEmpty()) {
            fun tokenScore(t: String, pool: List<String>): Double {
                val st = stem(t)
                return pool.maxOfOrNull { p -> val sp = stem(p); if (sp == st) 100.0 else if (st.length >= 2 && sp.startsWith(st)) 72.0 else if (st.length >= 3 && sp.contains(st)) 45.0 else 0.0 } ?: 0.0
            }
            val name = q.map { tokenScore(it, nameTokens) }; val nick = q.map { tokenScore(it, nickTokens) }
            val byName = if (name.all { it > 0 }) name.average() else 0.0
            val byNick = if (nick.all { it > 0 }) nick.average() * 0.97 else 0.0
            best = maxOf(byName, byNick)
        }
        if (rel != null) {
            if (nameTokens.any { stem(it) in rel.stems }) best = maxOf(best, 88.0)
            if (nickTokens.any { stem(it) in rel.stems }) best = maxOf(best, 95.0)
            for ((type, label, who) in c.relRows) {
                if (type in rel.types && !(type == Relation.TYPE_RELATIVE && rel.key in setOf("grandmother", "grandfather", "aunt", "uncle"))) best = maxOf(best, if (type == Relation.TYPE_PARENT) 45.0 else 92.0)
                if (type == Relation.TYPE_CUSTOM || type == Relation.TYPE_RELATIVE || type == Relation.TYPE_PARENT) {
                    if (tokens(label).any { stem(it) in rel.stems } || tokens(who).any { stem(it) in rel.stems }) best = maxOf(best, 90.0)
                }
                if (type == Relation.TYPE_PARENT && rel.key in setOf("mother", "father")) best = maxOf(best, 45.0)
            }
            if (c.notes.any { n -> tokens(n).any { stem(it) in rel.stems } }) best = maxOf(best, 25.0)
        }
        if (best <= 0) return 0.0
        return best
    }

    fun find(context: Context, query: String, limit: Int = 8): List<Candidate> {
        val q = tokens(query).filter { it !in skip }
        val rel = relOf(q)
        if (q.isEmpty() && rel == null) return emptyList()
        val all = load(context)
        val hot = frequent(context)
        val scored = ArrayList<Candidate>()
        for (c in all.values) {
            val base = score(c, q, rel)
            if (base <= 0) continue
            var s = base
            if (c.starred) s += 4
            val idx = hot.indexOf(c.id); if (idx >= 0) s += maxOf(0.0, 8 - idx * 0.4)
            s += minOf(5.0, c.times / 10.0)
            if (c.numbers.isEmpty()) s -= 3
            c.score = s
            c.relation = c.relRows.firstOrNull { it.first != Relation.TYPE_CUSTOM }?.let { relByType[it.first] } ?: c.relRows.firstOrNull()?.second?.takeIf { it.isNotEmpty() }
            scored.add(c)
        }
        return scored.sortedWith(compareByDescending<Candidate> { it.score }.thenBy { it.name }).take(limit)
    }

    fun byId(context: Context, id: Long): Candidate? {
        val c = Candidate(id, "")
        var name: String? = null
        context.contentResolver.query(Uri.withAppendedPath(ContactsContract.Contacts.CONTENT_URI, id.toString()), arrayOf(ContactsContract.Contacts.DISPLAY_NAME, ContactsContract.Contacts.STARRED), null, null, null)?.use { if (it.moveToFirst()) { name = it.getString(0); c.starred = it.getInt(1) == 1 } }
        val found = name ?: return null
        val full = Candidate(id, found.trim()).also { it.starred = c.starred }
        context.contentResolver.query(Phone.CONTENT_URI, arrayOf(Phone.NUMBER, Phone.TYPE, Phone.LABEL, Phone.IS_PRIMARY, Phone.IS_SUPER_PRIMARY), "${Phone.CONTACT_ID}=?", arrayOf(id.toString()), null)?.use { p ->
            while (p.moveToNext()) {
                val n = p.getString(0)?.trim().orEmpty(); if (n.isEmpty() || full.numbers.any { it.number.filter(Char::isDigit) == n.filter(Char::isDigit) }) continue
                full.numbers.add(Number(n, Phone.getTypeLabel(context.resources, p.getInt(1), p.getString(2)).toString(), p.getInt(3) == 1 || p.getInt(4) == 1, p.getInt(1)))
            }
        }
        return full
    }

    /** Name of the contact owning [number] (PhoneLookup) — only when READ_CONTACTS is already granted; never prompts. */
    fun nameOf(context: Context, number: String): String? {
        if (!Permissions.granted(context, Manifest.permission.READ_CONTACTS)) return null
        return try {
            context.contentResolver.query(Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number)), arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        } catch (_: Exception) { null }
    }

    fun json(c: Candidate): JsonObject = buildJsonObject {
        put("id", c.id.toString()); put("name", c.name)
        put("numbers", JsonArray(c.numbers.map { obj("number" to it.number, "label" to it.label) }))
        if (c.emails.isNotEmpty()) put("emails", JsonArray(c.emails.distinct().take(5).map(::JsonPrimitive)))
        c.nickname?.let { put("nickname", it) }
        c.relation?.let { put("relation", it) }
        put("starred", c.starred); put("timesContacted", c.times)
    }

    fun search(env: Env): Outcome {
        val query = env.str("query", 120) ?: throw Failure("не указан запрос query")
        Permissions.require(env, listOf(Manifest.permission.READ_CONTACTS), "контактам", "чтобы найти нужного человека", "READ_CONTACTS")
        val found = find(env.context, query)
        val result = obj("contacts" to JsonArray(found.map(::json)))
        if (found.isEmpty()) return Outcome("Контакт «$query» не найден", "Контакт «$query» не найден", result,
            card("contact", "Контакты", "Не найдено", title = query))
        val top = found.first()
        val number = top.primaryNumber()
        val note = if (found.size > 1) "Найдено ${found.size}, лучший: ${top.name}" else "Найден контакт ${top.name}"
        return Outcome(note, "👤 ${top.name}" + (number?.let { " · ${it.number}" } ?: ""), result,
            card("contact", "Контакты", number?.number ?: "нет номера", title = top.name, subtitle = listOfNotNull(number?.label, top.relation?.let { rels.firstOrNull { r -> r.key == it }?.ru ?: it }).joinToString(" · ").ifEmpty { null },
                appPackage = Ui.resolvePackage(env.context, android.content.Intent.makeMainSelectorActivity(android.content.Intent.ACTION_MAIN, android.content.Intent.CATEGORY_APP_CONTACTS))))
    }
}
