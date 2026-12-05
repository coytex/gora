package com.gora.mobile.native

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Alarm fired: posts the notification (channel `reminders`). */
class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val item = intent.getStringExtra("item") ?: return
        val pending = goAsync()
        ReminderNotifications.runAsync { try { ReminderNotifications.fire(context.applicationContext, item) } finally { com.gora.mobile.widgets.Widgets.refreshAsync(context); pending.finish() } }
    }
}

/** Готово / Отложить from a notification action; the server call runs off the main thread under goAsync. */
class ReminderActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val item = intent.getStringExtra("item") ?: return
        val op = intent.getStringExtra("op") ?: return
        val minutes = intent.getIntExtra("minutes", 10)
        val pending = goAsync()
        ReminderNotifications.runAsync { try { ReminderNotifications.act(context.applicationContext, item, op, minutes) } finally { com.gora.mobile.widgets.Widgets.refreshAsync(context); pending.finish() } }
    }
}

/** BOOT_COMPLETED / MY_PACKAGE_REPLACED / TIME_SET / TIMEZONE_CHANGED: rebuild the alarms from the stored feed (no server needed). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        ReminderNotifications.runAsync { try { ReminderNotifications.reschedule(context.applicationContext) } finally { pending.finish() } }
    }
}
