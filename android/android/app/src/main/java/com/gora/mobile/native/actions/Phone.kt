package com.gora.mobile.native.actions

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.telephony.SmsManager
import kotlinx.serialization.json.*
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** phone.call, sms.send, messengers.open. */
internal object Phone {
    class Recipient(val number: String?, val name: String?, val contactId: Long?)
    private val emergency = setOf("112", "911", "999", "101", "102", "103", "104", "110", "113", "122", "123", "190", "191", "192", "193", "194", "195", "199")

    fun cleanNumber(raw: String): String? {
        val s = raw.trim().filter { it.isDigit() || it == '+' || it == '*' || it == '#' }
        val plus = s.startsWith("+")
        val body = s.filter { it != '+' }
        if (body.count { it.isDigit() } < 3 || body.length > 20) return null
        return (if (plus) "+" else "") + body
    }
    private fun looksLikeNumber(raw: String) = raw.count { it.isDigit() } >= 3 && raw.all { it.isDigit() || it in "+-() .*#" }

    /** number | contactId | (to as number or contact name). Prompts for READ_CONTACTS only when a contact has to be resolved. */
    fun recipient(env: Env, nameKeys: List<String> = listOf("to", "number")): Recipient {
        val idText = env.text("contactId", 30)
        if (idText != null) {
            val id = idText.toLongOrNull() ?: throw Failure("некорректный contactId")
            Permissions.require(env, listOf(Manifest.permission.READ_CONTACTS), "контактам", "чтобы найти номер контакта", "READ_CONTACTS")
            val c = Contacts.byId(env.context, id) ?: throw Failure("контакт $idText не найден")
            val n = c.primaryNumber() ?: throw Failure("у контакта ${c.name} нет номера телефона")
            return Recipient(n.number, c.name, id)
        }
        for (key in nameKeys) {
            val raw = env.text(key, 120) ?: continue
            if (looksLikeNumber(raw)) {
                val n = cleanNumber(raw) ?: throw Failure("некорректный номер")
                return Recipient(n, Contacts.nameOf(env.context, n), null)
            }
            Permissions.require(env, listOf(Manifest.permission.READ_CONTACTS), "контактам", "чтобы найти номер по имени", "READ_CONTACTS")
            val c = Contacts.find(env.context, raw, 3).firstOrNull { it.numbers.isNotEmpty() } ?: throw Failure("контакт «$raw» с номером не найден")
            return Recipient(c.primaryNumber()!!.number, c.name, c.id)
        }
        throw Failure("не указан получатель (number, contactId или to)")
    }

    private fun dialerPackage(context: Context) = Ui.resolvePackage(context, Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", "112", null)))

    fun call(env: Env): Outcome {
        val r = recipient(env, listOf("number", "to"))
        val number = r.number!!
        val shown = r.name?.let { "$it · $number" } ?: number
        val uri = Uri.fromParts("tel", number, null)
        val isEmergency = number.filter { it.isDigit() } in emergency && !number.startsWith("+")
        var reason: String? = if (isEmergency) "экстренный номер — набираю в звонилке, нажмите «Вызов»" else null
        var allowed = false
        if (!isEmergency) {
            when (Permissions.request(env, listOf(Manifest.permission.CALL_PHONE))) {
                Grant.GRANTED -> allowed = true
                Grant.PERMANENT -> reason = "нет разрешения на звонки (Разрешите «Телефон» в настройках Android) — номер набран в звонилке, нажмите «Вызов»"
                Grant.DENIED -> reason = "пользователь не разрешил звонки из Gora — номер набран в звонилке, нажмите «Вызов»"
                Grant.UNAVAILABLE -> reason = "нет доступа к экрану для запроса разрешения — номер набран в звонилке, нажмите «Вызов»"
                Grant.TIMEOUT -> reason = "запрос разрешения на звонки остался без ответа — номер набран в звонилке"
            }
        }
        val pkg = dialerPackage(env.context)
        val callCard = card("call", "Телефон", number, title = r.name ?: "Звонок", subtitle = if (allowed) "Вызов…" else "Нажмите «Вызов»", appPackage = pkg)
        if (allowed) {
            Ui.start(env, Intent(Intent.ACTION_CALL, uri), "нет приложения для звонков")
            return Outcome("Звонок начат: $shown", "📞 Звоню · $shown", obj("started" to true), callCard)
        }
        Ui.start(env, Intent(Intent.ACTION_DIAL, uri), "нет приложения для звонков")
        return Outcome("Номер $shown открыт в звонилке, но звонок НЕ начат: $reason", "📞 Номер набран · $shown — нажмите «Вызов»", obj("started" to false, "dialerOpened" to true), callCard,
            permission = if (!isEmergency) "CALL_PHONE" else null, needsSettings = reason?.contains("настройках") == true)
    }

    // ---- sms.send ⚠ --------------------------------------------------------------------------------------------------------
    private fun smsManager(context: Context): SmsManager = if (Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) else @Suppress("DEPRECATION") SmsManager.getDefault()

    fun sms(env: Env): Outcome {
        val text = env.str("text", 1000) ?: throw Failure("нет текста сообщения text")
        val r = recipient(env, listOf("to", "number"))
        val number = r.number!!
        val who = r.name?.let { "$it ($number)" } ?: number
        Ui.confirm(env, "Отправить SMS?", "Кому: $who\n\n«$text»", "Отправить")
        val msgCard = card("message", "Сообщения", trimText(text, 90), title = r.name ?: number, subtitle = if (r.name != null) number else null,
            appPackage = Ui.resolvePackage(env.context, Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_MESSAGING)))
        val grant = Permissions.request(env, listOf(Manifest.permission.SEND_SMS))
        if (grant != Grant.GRANTED) {
            val why = when (grant) {
                Grant.PERMANENT -> "нет разрешения на SMS (Разрешите «SMS» в настройках Android)"
                Grant.DENIED -> "пользователь не разрешил отправку SMS из Gora"
                Grant.TIMEOUT -> "запрос разрешения на SMS остался без ответа"
                else -> "нет доступа к экрану для запроса разрешения"
            }
            val intent = Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", number, null)).putExtra("sms_body", text)
            Ui.start(env, intent, "нет приложения для SMS")
            return Outcome("Открыто для отправки: $why. SMS НЕ отправлено — нужно нажать «Отправить» в приложении сообщений", "✉️ Открыто для отправки · $who", obj("sent" to false, "opened" to true), msgCard,
                permission = "SEND_SMS", needsSettings = grant == Grant.PERMANENT)
        }
        val manager = smsManager(env.context)
        val parts = manager.divideMessage(text)
        val action = "com.gora.mobile.SMS_SENT_" + UUID.randomUUID()
        val latch = CountDownLatch(parts.size)
        val failures = AtomicInteger(0); val firstError = AtomicInteger(Activity.RESULT_OK)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (resultCode != Activity.RESULT_OK) { failures.incrementAndGet(); firstError.compareAndSet(Activity.RESULT_OK, resultCode) }
                latch.countDown()
            }
        }
        val filter = IntentFilter(action)
        if (Build.VERSION.SDK_INT >= 33) env.app.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED) else env.app.registerReceiver(receiver, filter)
        try {
            val sent = ArrayList<PendingIntent>()
            for (i in parts.indices) sent.add(PendingIntent.getBroadcast(env.app, i, Intent(action).setPackage(env.app.packageName), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            if (parts.size == 1) manager.sendTextMessage(number, null, text, sent[0], null) else manager.sendMultipartTextMessage(number, null, parts, sent, null)
            val done = latch.await(maxOf(env.remainingMs() - 1500, 3000), TimeUnit.MILLISECONDS)
            if (!done) return Outcome("Система не подтвердила отправку SMS вовремя — не отправляйте повторно, проверьте в «Сообщениях»", "✉️ Отправка не подтверждена · $who", obj("sent" to false, "confirmed" to false), msgCard, ok = false)
            if (failures.get() > 0) {
                val reason = when (firstError.get()) { SmsManager.RESULT_ERROR_NO_SERVICE -> "нет сети"; SmsManager.RESULT_ERROR_RADIO_OFF -> "включён режим полёта"; SmsManager.RESULT_ERROR_NULL_PDU -> "некорректное сообщение"; else -> "ошибка оператора или SIM" }
                return Outcome("SMS не отправлено: $reason", "✉️ Не отправлено · $reason", obj("sent" to false), msgCard, ok = false)
            }
            return Outcome("SMS отправлено: $who (в приложении «Сообщения» оно может не отображаться)", "✉️ SMS отправлено · $who", obj("sent" to true), msgCard)
        } finally { try { env.app.unregisterReceiver(receiver) } catch (_: Exception) {} }
    }

    // ---- messengers.open ↗ ---------------------------------------------------------------------------------------------------
    private class Messenger(val key: String, val label: String, val packages: List<String>)
    private val telegram = Messenger("telegram", "Telegram", listOf("org.telegram.messenger", "org.telegram.messenger.web", "org.telegram.plus", "org.thunderdog.challegram"))
    private val whatsapp = Messenger("whatsapp", "WhatsApp", listOf("com.whatsapp", "com.whatsapp.w4b"))
    private val viber = Messenger("viber", "Viber", listOf("com.viber.voip"))
    private fun messengerOf(raw: String): Messenger? = when (raw.lowercase().replace(" ", "")) {
        "telegram", "tg", "телеграм", "телеграмм", "tlg" -> telegram
        "whatsapp", "wa", "ватсап", "вотсап", "ватсапп", "вацап", "whatsap" -> whatsapp
        "viber", "вайбер", "вибер" -> viber
        else -> null
    }

    private fun copy(env: Env, text: String) { try { (env.app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Gora", text)) } catch (_: Exception) {} }

    fun messenger(env: Env): Outcome {
        val appName = env.str("app", 40) ?: throw Failure("не указан мессенджер app (telegram, whatsapp, viber)")
        val m = messengerOf(appName) ?: throw Failure("неизвестный мессенджер «$appName» (поддерживаются telegram, whatsapp, viber)")
        val pkg = m.packages.firstOrNull { Ui.installed(env.context, it) } ?: throw Failure("${m.label} не установлен на этом телефоне")
        val text = env.str("text", 2000)
        val toRaw = env.text("to", 120)
        var name: String? = null
        var digits: String? = null; var username: String? = null
        if (env.text("contactId", 30) != null) { val r = recipient(env); digits = r.number!!.filter { it.isDigit() }; name = r.name }
        else if (toRaw != null) {
            val trimmed = toRaw.removePrefix("@").removePrefix("https://t.me/").removePrefix("t.me/")
            when {
                looksLikeNumber(toRaw) -> { digits = cleanNumber(toRaw)!!.filter { it.isDigit() }; name = Contacts.nameOf(env.context, toRaw) }
                m === telegram && Regex("[A-Za-z][A-Za-z0-9_]{4,31}").matches(trimmed) -> username = trimmed
                else -> { val r = recipient(env, listOf("to")); digits = r.number!!.filter { it.isDigit() }; name = r.name }
            }
        }
        var note: String
        val intent: Intent
        var copied = false
        when {
            m === whatsapp && digits != null -> { intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/$digits" + (text?.let { "?text=" + Uri.encode(it) } ?: ""))); note = "Открыт чат в WhatsApp" + if (text != null) " с готовым текстом — нажмите «Отправить»" else "" }
            m === telegram && username != null -> { intent = Intent(Intent.ACTION_VIEW, Uri.parse("tg://resolve?domain=$username")); note = "Открыт чат с @$username в Telegram" }
            m === telegram && digits != null -> { intent = Intent(Intent.ACTION_VIEW, Uri.parse("tg://resolve?phone=$digits")); note = "Открыт чат в Telegram" }
            m === viber && digits != null -> { intent = Intent(Intent.ACTION_VIEW, Uri.parse("viber://chat?number=%2B$digits")); note = "Открыт чат в Viber" }
            text != null -> { intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text); note = "Открыт выбор чата в ${m.label} с готовым текстом — выберите получателя и нажмите «Отправить»" }
            else -> { intent = env.context.packageManager.getLaunchIntentForPackage(pkg)!!; note = "Открыт ${m.label}" }
        }
        if (intent.action != Intent.ACTION_MAIN) intent.setPackage(pkg)
        if (text != null && m !== whatsapp && intent.action == Intent.ACTION_VIEW) { copy(env, text); copied = true; note += ". Текст скопирован в буфер — вставьте его в чат и отправьте (${m.label} не принимает готовый текст в ссылке)" }
        Ui.start(env, intent, "не удалось открыть ${m.label}")
        val title = name ?: username?.let { "@$it" } ?: digits?.let { "+$it" }
        return Outcome("$note. Сообщение само не отправляется — его отправляет пользователь", "💬 ${m.label}" + (title?.let { " · $it" } ?: ""),
            obj("opened" to true, "app" to m.key, "textCopied" to copied, "sent" to false),
            card("message", m.label, text?.let { trimText(it, 90) } ?: "Чат открыт", title = title ?: m.label, subtitle = if (copied) "текст в буфере" else null, appPackage = pkg))
    }
}
