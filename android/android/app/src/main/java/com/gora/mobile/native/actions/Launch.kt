package com.gora.mobile.native.actions

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.AlarmClock
import android.provider.Settings
import androidx.core.net.toUri
import kotlinx.serialization.json.*

/** navigation.start, maps.search, share, email.compose, open_url, open_app. */
internal object Launch {
    private const val GOOGLE_MAPS = "com.google.android.apps.maps"
    private const val YANDEX_MAPS = "ru.yandex.yandexmaps"
    private const val YANDEX_NAVI = "ru.yandex.yandexnavi"

    private fun mapsPackage(env: Env) = Ui.resolvePackage(env.context, Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=test")))
    private fun mapsCard(env: Env, value: String, title: String, subtitle: String?, pkg: String?) = card("navigation", Ui.label(env.context, pkg) ?: "Карты", value, title = title, subtitle = subtitle, appPackage = pkg)

    fun navigate(env: Env): Outcome {
        val destination = env.str("destination", 300) ?: throw Failure("не указан пункт назначения destination")
        val mode = (env.str("mode", 20) ?: "driving").lowercase()
        val (code, ru, travel) = when (mode) {
            "walking", "walk", "пешком" -> Triple("w", "Пешком", "walking")
            "bicycling", "cycling", "bike", "велосипед" -> Triple("b", "На велосипеде", "bicycling")
            "transit", "public", "транспорт" -> Triple("", "На транспорте", "transit")
            else -> Triple("d", "На машине", "driving")
        }
        val q = Uri.encode(destination)
        val ctx = env.context
        // 1) Google Maps turn-by-turn (not for transit), 2) Google Maps directions, 3) Yandex, 4) any maps app via geo:
        val candidates = ArrayList<Pair<Intent, String?>>()
        if (code.isNotEmpty() && Ui.installed(ctx, GOOGLE_MAPS)) candidates.add(Intent(Intent.ACTION_VIEW, "google.navigation:q=$q&mode=$code".toUri()).setPackage(GOOGLE_MAPS) to GOOGLE_MAPS)
        if (Ui.installed(ctx, GOOGLE_MAPS)) candidates.add(Intent(Intent.ACTION_VIEW, "https://www.google.com/maps/dir/?api=1&destination=$q&travelmode=$travel".toUri()).setPackage(GOOGLE_MAPS) to GOOGLE_MAPS)
        if (Ui.installed(ctx, YANDEX_MAPS)) candidates.add(Intent(Intent.ACTION_VIEW, "yandexmaps://maps.yandex.ru/?text=$q".toUri()).setPackage(YANDEX_MAPS) to YANDEX_MAPS)
        candidates.add(Intent(Intent.ACTION_VIEW, "geo:0,0?q=$q".toUri()) to null)
        for ((intent, pkg) in candidates) {
            if (ctx.packageManager.queryIntentActivities(intent, 0).isEmpty()) continue
            Ui.start(env, intent, "не удалось открыть карты")
            val shownPkg = pkg ?: mapsPackage(env)
            val full = intent.data?.scheme == "google.navigation"
            return Outcome(if (full) "Маршрут до «$destination» открыт в картах — навигация запущена ($ru)" else "Карты открыты с маршрутом до «$destination» ($ru) — нажмите «Начать» в приложении карт", "🧭 Маршрут · $destination",
                obj("opened" to true, "navigationStarted" to full), mapsCard(env, destination, "Маршрут", ru, shownPkg))
        }
        throw Failure("на телефоне нет приложения карт для построения маршрута")
    }

    fun mapsSearch(env: Env): Outcome {
        val query = env.str("query", 300) ?: throw Failure("не указан запрос query")
        val intent = Intent(Intent.ACTION_VIEW, "geo:0,0?q=${Uri.encode(query)}".toUri())
        Ui.start(env, intent, "на телефоне нет приложения карт")
        return Outcome("Поиск на карте открыт: «$query»", "🗺 На карте · $query", obj("opened" to true), mapsCard(env, query, "Поиск на карте", null, mapsPackage(env)))
    }

    fun share(env: Env): Outcome {
        val text = env.str("text", 20_000); val url = env.str("url", 2048)
        if (text == null && url == null) throw Failure("нужен text или url")
        val body = listOfNotNull(text, url).joinToString("\n")
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, body)
        env.str("subject", 200)?.let { send.putExtra(Intent.EXTRA_SUBJECT, it) }
        Ui.start(env, Intent.createChooser(send, "Поделиться"), "нет приложений для отправки")
        return Outcome("Открыто меню «Поделиться» — пользователь выбирает, куда отправить", "📤 Поделиться", obj("opened" to true, "sent" to false),
            card("generic", "Поделиться", trimText(body, 90), title = "Отправить"))
    }

    fun email(env: Env): Outcome {
        val to = env.str("to", 300); val subject = env.str("subject", 300); val body = env.str("body", 20_000)
        val intent = Intent(Intent.ACTION_SENDTO, Uri.fromParts("mailto", to.orEmpty(), null))
        to?.let { intent.putExtra(Intent.EXTRA_EMAIL, it.split(',', ';').map(String::trim).filter(String::isNotEmpty).toTypedArray()) }
        subject?.let { intent.putExtra(Intent.EXTRA_SUBJECT, it) }; body?.let { intent.putExtra(Intent.EXTRA_TEXT, it) }
        Ui.start(env, intent, "на телефоне нет почтового приложения")
        val pkg = Ui.resolvePackage(env.context, Intent(Intent.ACTION_SENDTO, Uri.fromParts("mailto", "a@b.c", null)))
        return Outcome("Черновик письма открыт в почте${to?.let { " ($it)" } ?: ""} — пользователь проверяет и отправляет сам", "✉️ Письмо${to?.let { " · $it" } ?: ""}", obj("opened" to true, "sent" to false),
            card("message", Ui.label(env.context, pkg) ?: "Почта", subject ?: trimText(body ?: "Новое письмо", 90), title = to ?: "Новое письмо", subtitle = "Черновик", appPackage = pkg))
    }

    fun openUrl(env: Env): Outcome {
        val raw = env.str("url", 2048) ?: throw Failure("нет ссылки")
        val uri = try { Uri.parse(raw) } catch (_: Exception) { throw Failure("некорректная ссылка") }
        val scheme = uri.scheme?.lowercase(); val host = uri.host
        if ((scheme != "http" && scheme != "https") || host.isNullOrEmpty()) throw Failure("разрешены только ссылки http и https")
        val intent = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
        Ui.start(env, intent, "нет приложения для ссылок")
        val pkg = Ui.resolvePackage(env.context, intent)
        return Outcome("Открыто: $host", "🔗 Открыто: $host", obj("opened" to true), card("app", Ui.label(env.context, pkg) ?: "Браузер", host, title = "Ссылка", subtitle = trimText(raw, 80), appPackage = pkg))
    }

    fun openApp(env: Env): Outcome {
        val query = env.str("app", 120) ?: throw Failure("не указано приложение")
        val pm = env.context.packageManager
        val byPackage = if (query.contains('.')) pm.getLaunchIntentForPackage(query) else null
        if (byPackage != null) {
            val label = Ui.label(env.context, query) ?: query
            Ui.start(env, byPackage, "приложение не запускается"); return opened(query, label)
        }
        val launchers = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PackageManager.MATCH_ALL).map { it to it.loadLabel(pm).toString() }
        val exact = launchers.filter { it.second.equals(query, ignoreCase = true) }
        val match = exact.firstOrNull() ?: launchers.filter { it.second.contains(query, ignoreCase = true) }.minByOrNull { it.second.length }
            ?: return openKind(env, query) ?: throw Failure("приложение «$query» не найдено")
        val info = match.first.activityInfo
        Ui.start(env, Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setClassName(info.packageName, info.name), "приложение не запускается")
        return opened(info.packageName, match.second)
    }
    private fun opened(pkg: String?, label: String) = Outcome("Открыто приложение $label", "Открыто приложение $label", obj("opened" to true, "app" to label, "package" to pkg), card("app", label, "Открыто", appPackage = pkg))

    /** Common app names (Russian or English) when no launcher label matches — the label differs by phone and language. */
    private fun openKind(env: Env, query: String): Outcome? {
        val q = query.lowercase().trim()
        fun main(category: String) = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, category)
        val (intent, name) = when {
            q in setOf("часы", "будильник", "будильники", "таймер", "clock", "alarm", "alarms") -> Intent(AlarmClock.ACTION_SHOW_ALARMS) to "Часы"
            q in setOf("камера", "camera") -> Intent(android.provider.MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA) to "Камера"
            q in setOf("настройки", "settings") -> Intent(Settings.ACTION_SETTINGS) to "Настройки"
            q in setOf("телефон", "звонки", "phone", "dialer") -> Intent(Intent.ACTION_DIAL) to "Телефон"
            q in setOf("браузер", "browser", "интернет") -> main(Intent.CATEGORY_APP_BROWSER) to "Браузер"
            q in setOf("календарь", "calendar") -> main(Intent.CATEGORY_APP_CALENDAR) to "Календарь"
            q in setOf("контакты", "contacts") -> main(Intent.CATEGORY_APP_CONTACTS) to "Контакты"
            q in setOf("сообщения", "смс", "sms", "messages", "messaging") -> main(Intent.CATEGORY_APP_MESSAGING) to "Сообщения"
            q in setOf("почта", "email", "mail", "gmail") -> main(Intent.CATEGORY_APP_EMAIL) to "Почта"
            q in setOf("галерея", "фото", "gallery", "photos") -> main(Intent.CATEGORY_APP_GALLERY) to "Галерея"
            q in setOf("карты", "maps", "навигатор") -> main(Intent.CATEGORY_APP_MAPS) to "Карты"
            q in setOf("музыка", "music") -> main(Intent.CATEGORY_APP_MUSIC) to "Музыка"
            q in setOf("калькулятор", "calculator") -> main(Intent.CATEGORY_APP_CALCULATOR) to "Калькулятор"
            q in setOf("файлы", "files") -> main(Intent.CATEGORY_APP_FILES) to "Файлы"
            else -> return null
        }
        if (env.context.packageManager.queryIntentActivities(intent, 0).isEmpty()) return null
        Ui.start(env, intent, "приложение не запускается")
        return opened(Ui.resolvePackage(env.context, intent), name)
    }
}
