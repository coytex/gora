package com.gora.mobile.native

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import com.gora.mobile.native.actions.*
import kotlinx.serialization.json.*
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * «Real-life assistant» (contract-v2): executes ONE `device_action` tool call on the phone and returns
 * `{ok, detail, chip, result?, card?, permission?, needsSettings?}`:
 *  - detail: Russian, ≤2000, goes to deviceActions.report; chip: the inline chat text; result: the contract's payload for the agent;
 *  - card: DeviceCard (src/gora/voice.ts) for a visible result; permission/needsSettings: what is missing so the chip can offer «Разрешить».
 * JS decides when (current run of the current chat, once per toolCallId) and reports to the server. Each action runs under the
 * contract's timeout (minus a margin) and answers ok:false instead of hanging. Old names set_alarm/set_timer/dismiss_alarm are aliases.
 */
object DeviceActions {
    /** Set by GoraNativeModule; needed by camera.capture for startActivityForResult. */
    @Volatile var router: ActivityResultRouter? = null
    private val pool = Executors.newCachedThreadPool { r -> Thread(r, "gora-device-action").apply { isDaemon = true } }

    private val aliases = mapOf("set_alarm" to "alarms.set", "set_timer" to "timers.set", "dismiss_alarm" to "alarms.dismiss")
    /** Contract-v2 waits in seconds; for the fire-and-forget actions the agent does not wait, 30 s is a sanity bound. */
    private val timeouts = mapOf(
        "contacts.search" to 25, "phone.call" to 30, "sms.send" to 90, "alarms.list" to 20, "alarms.set" to 20, "alarms.dismiss" to 20, "alarms.delete" to 20,
        "timers.set" to 20, "timers.cancel" to 20, "calendar.device.list" to 25, "calendar.device.create" to 60, "media.control" to 15, "volume.set" to 15, "flashlight" to 15,
        "dnd" to 20, "camera.capture" to 120, "notifications.recent" to 20, "device.status" to 15)
    private val titles = mapOf(
        "contacts.search" to "найти контакт", "phone.call" to "позвонить", "sms.send" to "отправить SMS", "messengers.open" to "открыть мессенджер", "alarms.list" to "прочитать будильники",
        "alarms.set" to "поставить будильник", "alarms.dismiss" to "отключить будильник", "alarms.delete" to "удалить будильник", "timers.set" to "запустить таймер", "timers.cancel" to "отменить таймер",
        "calendar.device.list" to "прочитать календарь", "calendar.device.create" to "создать событие", "media.control" to "управлять музыкой", "volume.set" to "изменить громкость",
        "flashlight" to "переключить фонарик", "dnd" to "переключить «Не беспокоить»", "navigation.start" to "построить маршрут", "maps.search" to "найти на карте", "camera.capture" to "сделать снимок",
        "share" to "поделиться", "email.compose" to "написать письмо", "open_url" to "открыть ссылку", "open_app" to "открыть приложение", "settings.open" to "открыть настройки",
        "notifications.recent" to "прочитать уведомления", "device.status" to "узнать состояние телефона")

    fun run(context: Context, activity: Activity?, inputJson: String, router: ActivityResultRouter? = this.router): JsonObject {
        val args = try { Json.parseToJsonElement(inputJson).jsonObject } catch (_: Exception) { null }
        val raw = (args?.get("action") as? JsonPrimitive)?.contentOrNull.orEmpty()
        val name = aliases[raw] ?: raw
        val title = titles[name] ?: "выполнить действие"
        if (args == null) return failure("некорректные параметры", "Не удалось $title: некорректные параметры")
        if (name !in titles) return failure("неизвестное действие «$raw»", "Не удалось $title: неизвестное действие")
        val seconds = timeouts[name] ?: 30
        val deadline = SystemClock.elapsedRealtime() + seconds * 1000L - 2000L
        val env = Env(context, activity, args, deadline, router)
        val task = pool.submit<Outcome> { execute(name, env) }
        return try {
            val outcome = task.get(seconds * 1000L - 1500L, TimeUnit.MILLISECONDS)
            val r = JsonObject(buildMap {
                put("ok", JsonPrimitive(outcome.ok)); put("detail", JsonPrimitive(outcome.detail.take(2000))); put("chip", JsonPrimitive(outcome.chip.take(300)))
                outcome.result?.let { put("result", it) }; outcome.card?.let { put("card", it) }
                outcome.permission?.let { put("permission", JsonPrimitive(it)) }; if (outcome.needsSettings) put("needsSettings", JsonPrimitive(true))
            })
            r
        } catch (_: TimeoutException) {
            task.cancel(true)
            failure("телефон не успел выполнить действие за ${seconds} с", "Не удалось $title: телефон не ответил вовремя")
        } catch (e: ExecutionException) {
            when (val cause = e.cause) {
                is Failure -> failure(cause.reason, cause.chip ?: "Не удалось $title: ${cause.reason}", permission = cause.permission, needsSettings = cause.needsSettings)
                is SecurityException -> failure("нет разрешения Android на это действие", "Не удалось $title: нет разрешения")
                else -> failure("внутренняя ошибка (${cause?.javaClass?.simpleName ?: "?"})", "Не удалось $title")
            }
        } catch (_: InterruptedException) {
            failure("действие прервано", "Не удалось $title")
        }
    }

    private fun execute(name: String, env: Env): Outcome = when (name) {
        "contacts.search" -> Contacts.search(env)
        "phone.call" -> Phone.call(env)
        "sms.send" -> Phone.sms(env)
        "messengers.open" -> Phone.messenger(env)
        "alarms.list" -> Clock.list(env)
        "alarms.set" -> Clock.set(env)
        "alarms.dismiss" -> Clock.dismiss(env)
        "alarms.delete" -> Clock.delete(env)
        "timers.set" -> Clock.timerSet(env)
        "timers.cancel" -> Clock.timerCancel(env)
        "calendar.device.list" -> CalendarActions.list(env)
        "calendar.device.create" -> CalendarActions.create(env)
        "media.control" -> SystemActions.media(env)
        "volume.set" -> SystemActions.volume(env)
        "flashlight" -> SystemActions.flashlight(env)
        "dnd" -> SystemActions.dnd(env)
        "navigation.start" -> Launch.navigate(env)
        "maps.search" -> Launch.mapsSearch(env)
        "camera.capture" -> Camera.capture(env)
        "share" -> Launch.share(env)
        "email.compose" -> Launch.email(env)
        "open_url" -> Launch.openUrl(env)
        "open_app" -> Launch.openApp(env)
        "settings.open" -> SystemActions.settings(env)
        "notifications.recent" -> SystemActions.notifications(env)
        "device.status" -> SystemActions.status(env)
        else -> throw Failure("неизвестное действие")
    }

    private fun failure(detail: String, chip: String, permission: String? = null, needsSettings: Boolean = false) = JsonObject(buildMap {
        put("ok", JsonPrimitive(false)); put("detail", JsonPrimitive(detail.take(2000))); put("chip", JsonPrimitive(chip.take(300)))
        permission?.let { put("permission", JsonPrimitive(it)) }; if (needsSettings) put("needsSettings", JsonPrimitive(true))
    })
}
