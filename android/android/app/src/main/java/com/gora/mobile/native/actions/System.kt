package com.gora.mobile.native.actions

import android.app.NotificationManager
import android.bluetooth.BluetoothAdapter
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.media.session.MediaSessionManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.os.StatFs
import android.provider.Settings
import android.view.KeyEvent
import com.gora.mobile.native.DeviceContext
import com.gora.mobile.native.GoraNotificationListener
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** media.control, volume.set, flashlight, dnd, device.status, settings.open, notifications.recent. */
internal object SystemActions {
    private val settingsApp = "Настройки"

    // ---- media.control -------------------------------------------------------------------------------------------------------
    fun media(env: Env): Outcome {
        val raw = env.str("command", 20)?.lowercase() ?: throw Failure("нет команды command (play, pause, next, prev)")
        val (key, label) = when (raw) {
            "play", "resume" -> KeyEvent.KEYCODE_MEDIA_PLAY to "Воспроизведение"
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE to "Пауза"
            "next", "skip" -> KeyEvent.KEYCODE_MEDIA_NEXT to "Следующий трек"
            "prev", "previous", "back" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS to "Предыдущий трек"
            "stop" -> KeyEvent.KEYCODE_MEDIA_STOP to "Стоп"
            "toggle", "playpause" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE to "Пауза/воспроизведение"
            else -> throw Failure("неизвестная команда «$raw» (play, pause, next, prev)")
        }
        val audio = env.app.getSystemService(AudioManager::class.java)
        val wasPlaying = audio.isMusicActive
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, key)); audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, key))
        var playing = wasPlaying
        for (i in 0 until 6) { Thread.sleep(300); playing = audio.isMusicActive
            if ((key == KeyEvent.KEYCODE_MEDIA_PLAY && playing) || ((key == KeyEvent.KEYCODE_MEDIA_PAUSE || key == KeyEvent.KEYCODE_MEDIA_STOP) && !playing)) break }
        val now = nowPlaying(env.app)
        val ok = when (key) {
            KeyEvent.KEYCODE_MEDIA_PLAY -> playing
            KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_STOP -> !playing || !wasPlaying
            KeyEvent.KEYCODE_MEDIA_NEXT, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> wasPlaying || playing || now != null
            else -> wasPlaying != playing || now != null
        }
        val result = obj("done" to ok, "playing" to playing, "nowPlaying" to now)
        val c = card("media", "Медиа", label, title = now, subtitle = if (playing) "Играет" else "Не играет")
        if (!ok) return Outcome(when (key) {
            KeyEvent.KEYCODE_MEDIA_PLAY -> "Команда отправлена, но музыка не заиграла: на телефоне нет приложения, которое можно продолжить. Запустите воспроизведение в плеере"
            else -> "Сейчас ничего не играет — команда «$label» ни на что не подействовала"
        }, "🎵 $label — не выполнено", result, c, ok = false)
        return Outcome("Команда «$label» выполнена" + (now?.let { ". Сейчас: $it" } ?: ""), "🎵 $label", result, c)
    }
    private fun nowPlaying(context: Context): String? = try {
        if (!GoraNotificationListener.enabled(context)) null else {
            val manager = context.getSystemService(MediaSessionManager::class.java)
            val md = manager.getActiveSessions(GoraNotificationListener.component(context)).firstOrNull()?.metadata
            val title = md?.getString(android.media.MediaMetadata.METADATA_KEY_TITLE); val artist = md?.getString(android.media.MediaMetadata.METADATA_KEY_ARTIST)
            listOfNotNull(artist?.takeIf { it.isNotBlank() }, title?.takeIf { it.isNotBlank() }).joinToString(" — ").ifEmpty { null }
        }
    } catch (_: Exception) { null }

    // ---- volume.set ----------------------------------------------------------------------------------------------------------
    fun volume(env: Env): Outcome {
        val level = env.int("level", 0..100)!!
        val name = (env.str("stream", 20) ?: "music").lowercase()
        val (stream, label) = when (name) {
            "music", "media", "музыка", "медиа" -> AudioManager.STREAM_MUSIC to "Громкость медиа"
            "ring", "ringtone", "звонок" -> AudioManager.STREAM_RING to "Громкость звонка"
            "alarm", "будильник" -> AudioManager.STREAM_ALARM to "Громкость будильника"
            "notification", "уведомления" -> AudioManager.STREAM_NOTIFICATION to "Громкость уведомлений"
            "call", "voice", "разговор" -> AudioManager.STREAM_VOICE_CALL to "Громкость разговора"
            "system", "система" -> AudioManager.STREAM_SYSTEM to "Системная громкость"
            else -> throw Failure("неизвестный поток «$name» (music, ring, alarm, notification, call, system)")
        }
        val audio = env.app.getSystemService(AudioManager::class.java)
        val max = audio.getStreamMaxVolume(stream); val min = if (Build.VERSION.SDK_INT >= 28) audio.getStreamMinVolume(stream) else 0
        val target = (min + Math.round(level / 100.0 * (max - min)).toInt()).coerceIn(min, max)
        try { audio.setStreamVolume(stream, target, AudioManager.FLAG_SHOW_UI) }
        catch (_: SecurityException) { throw Failure("Android не даёт менять эту громкость без доступа к режиму «Не беспокоить» — включите его для Gora в настройках", "Нужен доступ к «Не беспокоить»") }
        val actual = if (max - min > 0) Math.round((audio.getStreamVolume(stream) - min) * 100.0 / (max - min)).toInt() else 0
        val ok = actual == level || Math.abs(actual - level) <= 100 / maxOf(max - min, 1)
        return Outcome(if (ok) "$label: $actual%" else "$label установлена на $actual% (ближайшее доступное значение к $level%)", "🔊 $label $actual%", obj("level" to actual, "requested" to level, "stream" to name),
            card("setting", settingsApp, "$actual%", title = label, appPackage = Ui.resolvePackage(env.context, Intent(Settings.ACTION_SOUND_SETTINGS))))
    }

    // ---- flashlight ----------------------------------------------------------------------------------------------------------
    fun flashlight(env: Env): Outcome {
        val on = env.bool("on") ?: throw Failure("нужен параметр on (true/false)")
        val manager = env.app.getSystemService(CameraManager::class.java)
        val id = manager.cameraIdList.firstOrNull { val ch = manager.getCameraCharacteristics(it); ch.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true && ch.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK }
            ?: manager.cameraIdList.firstOrNull { manager.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
            ?: throw Failure("на этом телефоне нет вспышки для фонарика")
        try { manager.setTorchMode(id, on) } catch (e: Exception) { throw Failure("не удалось " + (if (on) "включить" else "выключить") + " фонарик: камера занята другим приложением") }
        return Outcome(if (on) "Фонарик включён" else "Фонарик выключен", if (on) "🔦 Фонарик включён" else "🔦 Фонарик выключен", obj("on" to on),
            card("setting", settingsApp, if (on) "Включён" else "Выключен", title = "Фонарик", toggle = toggle(on, obj("action" to "flashlight", "on" to !on))))
    }

    // ---- dnd -----------------------------------------------------------------------------------------------------------------
    fun dnd(env: Env): Outcome {
        val on = env.bool("on") ?: throw Failure("нужен параметр on (true/false)")
        val nm = env.app.getSystemService(NotificationManager::class.java)
        if (!nm.isNotificationPolicyAccessGranted) {
            try { Ui.start(env, Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS), "нет экрана доступа к режиму «Не беспокоить»") } catch (_: Failure) {}
            return Outcome("Нужно разрешение: Gora не может менять режим «Не беспокоить». Открыты настройки — включите «Доступ к режиму Не беспокоить» для Gora и повторите", "🌙 Нужно разрешение для «Не беспокоить»",
                obj("on" to (nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL), "needsAccess" to true), card("setting", settingsApp, "Нужен доступ", title = "Не беспокоить"),
                ok = false, permission = "NOTIFICATION_POLICY", needsSettings = true)
        }
        // «Не беспокоить» keeps alarms ringing: the user's morning alarm must still wake them.
        nm.setInterruptionFilter(if (on) NotificationManager.INTERRUPTION_FILTER_ALARMS else NotificationManager.INTERRUPTION_FILTER_ALL)
        Thread.sleep(250)
        val actual = nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
        val ok = actual == on
        return Outcome(if (ok) (if (on) "Режим «Не беспокоить» включён (будильники будут звонить)" else "Режим «Не беспокоить» выключен") else "Система не применила режим «Не беспокоить»", if (ok) (if (on) "🌙 Не беспокоить включён" else "🌙 Не беспокоить выключен") else "🌙 «Не беспокоить» не изменился",
            obj("on" to actual), card("setting", settingsApp, if (actual) "Включён" else "Выключен", title = "Не беспокоить", subtitle = if (actual) "будильники звонят" else null, toggle = toggle(actual, obj("action" to "dnd", "on" to !actual))), ok = ok)
    }

    // ---- device.status -------------------------------------------------------------------------------------------------------
    fun status(env: Env): Outcome {
        val ctx = env.app
        val battery = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = battery?.let { val l = it.getIntExtra(BatteryManager.EXTRA_LEVEL, -1); val s = it.getIntExtra(BatteryManager.EXTRA_SCALE, 100); if (l >= 0 && s > 0) l * 100 / s else null }
        val st = battery?.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        val charging = st == BatteryManager.BATTERY_STATUS_CHARGING || st == BatteryManager.BATTERY_STATUS_FULL
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val caps = cm.activeNetwork?.let { cm.getNetworkCapabilities(it) }
        val netType = when { caps == null -> "none"; caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"; caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"; caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"; caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"; else -> "other" }
        val connected = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        val audio = ctx.getSystemService(AudioManager::class.java)
        fun pct(stream: Int) = audio.getStreamMaxVolume(stream).let { if (it > 0) audio.getStreamVolume(stream) * 100 / it else 0 }
        val ringer = when (audio.ringerMode) { AudioManager.RINGER_MODE_SILENT -> "silent"; AudioManager.RINGER_MODE_VIBRATE -> "vibrate"; else -> "normal" }
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val dnd = nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL && nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
        val stat = try { StatFs(Environment.getDataDirectory().path) } catch (_: Exception) { null }
        val fields = linkedMapOf<String, JsonElement>(
            "battery" to obj("level" to level, "charging" to charging, "powerSaver" to ctx.getSystemService(PowerManager::class.java).isPowerSaveMode),
            "network" to obj("type" to netType, "connected" to connected),
            "ringer" to JsonPrimitive(ringer), "volume" to obj("music" to pct(AudioManager.STREAM_MUSIC), "ring" to pct(AudioManager.STREAM_RING), "alarm" to pct(AudioManager.STREAM_ALARM)),
            "dnd" to JsonPrimitive(dnd), "notificationAccess" to JsonPrimitive(GoraNotificationListener.enabled(ctx)))
        stat?.let { fields["storage"] = obj("freeGb" to Math.round(it.availableBytes / 1.0e8) / 10.0, "totalGb" to Math.round(it.totalBytes / 1.0e8) / 10.0) }
        try { DeviceContext.build(ctx).get("location")?.jsonObject?.let { l -> fields["location"] = obj("lat" to l["lat"], "lon" to l["lon"], "accuracyM" to l["accuracyM"]) } } catch (_: Exception) {}
        val netRu = when (netType) { "wifi" -> "Wi‑Fi"; "cellular" -> "мобильная сеть"; "ethernet" -> "Ethernet"; "vpn" -> "VPN"; "none" -> "нет сети"; else -> "сеть" } + if (!connected && netType != "none") " (без интернета)" else ""
        val value = level?.let { "Батарея $it%" } ?: "Статус"
        val sub = listOfNotNull(if (charging) "заряжается" else null, netRu, if (dnd) "не беспокоить" else null, when (ringer) { "silent" -> "без звука"; "vibrate" -> "вибро"; else -> null }).joinToString(" · ")
        return Outcome("$value${if (charging) ", заряжается" else ""}; $netRu; звонок: $ringer; не беспокоить: ${if (dnd) "включён" else "выключен"}", "📱 $value" + if (charging) " ⚡" else "",
            JsonObject(fields), card("setting", "Телефон", value, title = "Состояние телефона", subtitle = sub))
    }

    // ---- settings.open -------------------------------------------------------------------------------------------------------
    private val panels: Map<String, Pair<String, String>> = mapOf(
        "wifi" to (Settings.ACTION_WIFI_SETTINGS to "Wi‑Fi"), "bluetooth" to (Settings.ACTION_BLUETOOTH_SETTINGS to "Bluetooth"),
        "location" to (Settings.ACTION_LOCATION_SOURCE_SETTINGS to "Местоположение"), "battery" to (Settings.ACTION_BATTERY_SAVER_SETTINGS to "Батарея"),
        "display" to (Settings.ACTION_DISPLAY_SETTINGS to "Экран"), "sound" to (Settings.ACTION_SOUND_SETTINGS to "Звук"),
        "notifications" to ("android.settings.NOTIFICATION_SETTINGS" to "Уведомления"), "apps" to (Settings.ACTION_APPLICATION_SETTINGS to "Приложения"),
        "airplane" to (Settings.ACTION_AIRPLANE_MODE_SETTINGS to "Режим полёта"), "nfc" to (Settings.ACTION_NFC_SETTINGS to "NFC"),
        "data" to (Settings.ACTION_DATA_ROAMING_SETTINGS to "Мобильные данные"), "internet" to (Settings.Panel.ACTION_INTERNET_CONNECTIVITY to "Интернет"),
        "volume" to (Settings.Panel.ACTION_VOLUME to "Громкость"), "storage" to (Settings.ACTION_INTERNAL_STORAGE_SETTINGS to "Память"),
        "accessibility" to (Settings.ACTION_ACCESSIBILITY_SETTINGS to "Специальные возможности"), "language" to (Settings.ACTION_LOCALE_SETTINGS to "Язык"),
        "date" to (Settings.ACTION_DATE_SETTINGS to "Дата и время"), "privacy" to (Settings.ACTION_PRIVACY_SETTINGS to "Конфиденциальность"),
        "security" to (Settings.ACTION_SECURITY_SETTINGS to "Безопасность"), "dnd" to ("android.settings.ZEN_MODE_PRIORITY_SETTINGS" to "Не беспокоить"))
    private val panelAlias = mapOf("wi-fi" to "wifi", "вайфай" to "wifi", "блютуз" to "bluetooth", "экран" to "display", "звук" to "sound", "батарея" to "battery", "аккумулятор" to "battery",
        "геолокация" to "location", "gps" to "location", "уведомления" to "notifications", "приложения" to "apps", "самолёт" to "airplane", "авиарежим" to "airplane", "мобильные данные" to "data", "mobile" to "data")

    fun settings(env: Env): Outcome {
        val raw = (env.str("panel", 40) ?: throw Failure("нет параметра panel")).lowercase().trim()
        val key = panelAlias[raw] ?: raw
        val entry = panels[key]
        val known = entry != null
        val (action, label) = entry ?: (Settings.ACTION_SETTINGS to "Настройки")
        var intent = Intent(action)
        if (env.context.packageManager.queryIntentActivities(intent, 0).isEmpty()) { intent = Intent(Settings.ACTION_SETTINGS); }
        Ui.start(env, intent, "не удалось открыть настройки")
        val shown = if (intent.action == action) label else "Настройки"
        val detail = if (known && intent.action == action) "Открыты настройки: $label" else if (known) "Раздел «$label» на этом телефоне недоступен, открыты общие настройки" else "Раздел «$raw» не распознан, открыты общие настройки"
        return Outcome(detail, "⚙️ $shown", obj("opened" to true, "panel" to (if (known) key else "settings")), card("setting", settingsApp, shown, title = "Настройки", appPackage = Ui.resolvePackage(env.context, Intent(Settings.ACTION_SETTINGS))))
    }

    // ---- notifications.recent ------------------------------------------------------------------------------------------------
    fun notifications(env: Env): Outcome {
        val limit = env.int("limit", 1..50, required = false) ?: 10
        val app = env.str("app", 60)
        val ctx = env.app
        if (!GoraNotificationListener.enabled(ctx)) {
            try { Ui.start(env, Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS), "нет экрана доступа к уведомлениям") } catch (_: Failure) {}
            return Outcome("Доступ к уведомлениям не включён. Открыты настройки — включите Gora в списке «Доступ к уведомлениям» и повторите. Gora видит уведомления только с этого момента", "🔔 Нужен доступ к уведомлениям",
                obj("enabled" to false), card("generic", settingsApp, "Нужен доступ", title = "Уведомления"), ok = false, permission = "NOTIFICATION_LISTENER", needsSettings = true)
        }
        if (!GoraNotificationListener.connected) {
            try { android.service.notification.NotificationListenerService.requestRebind(GoraNotificationListener.component(ctx)) } catch (_: Exception) {}
            for (i in 0 until 10) { if (GoraNotificationListener.connected) break; Thread.sleep(300) }
        }
        val zone = ZoneId.systemDefault()
        val items = GoraNotificationListener.recent(limit, app)
        val list = items.map { obj("app" to it.app, "title" to it.title, "text" to it.text, "time" to OffsetDateTime.ofInstant(Instant.ofEpochMilli(it.time), zone).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)) }
        val detail = if (items.isEmpty()) "Уведомлений нет${app?.let { " от «$it»" } ?: ""}. Gora запоминает только то, что пришло, пока доступ включён и приложение живо" else "Уведомлений: ${items.size}"
        val first = items.firstOrNull()
        return Outcome(detail, "🔔 Уведомлений: ${items.size}", obj("notifications" to JsonArray(list)),
            card("generic", "Уведомления", first?.let { it.app } ?: "Нет", title = "Последние уведомления", subtitle = first?.let { listOf(it.title, it.text).filter { s -> s.isNotEmpty() }.joinToString(": ") }))
    }
}
