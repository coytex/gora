package com.gora.mobile.native.waiting

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import com.gora.mobile.MainActivity
import com.gora.mobile.NativeEvents

/**
 * Posts the notifications [WaitingDecider] asks for (channel «Решения»). The Android part is thin: texts come from [WaitingText].
 * Tags: the item id for its card, `out:<id>` for the short outcome that replaces it, `summary` for the batched one.
 */
object WaitingNotifications {
    const val CHANNEL = "waiting"
    const val EXTRA_OPEN = "gora.open.waiting"
    const val ACTION_ACT = "com.gora.mobile.WAITING_ACT"
    const val KEY_REPLY = "waiting_answer"
    private const val NOTE = 7431
    private const val SUMMARY_TAG = "summary"
    private const val GROUP = "gora-decisions"
    private const val GROUP_TAG = "group"
    private const val GENERIC_TAG = "generic"
    @Volatile private var pendingOpen = false

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)
    private fun ensureChannel(context: Context) {
        manager(context).createNotificationChannel(NotificationChannel(CHANNEL, "Решения", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Дела, которые ждут вашего решения, и вопросы агентов"
        })
    }
    private fun openIntent(context: Context, tag: String): PendingIntent = PendingIntent.getActivity(context, tag.hashCode(),
        Intent(context, MainActivity::class.java).putExtra(EXTRA_OPEN, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .setData(Uri.parse("gora-waiting://open/$tag")), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    private fun actionIntent(context: Context, op: String, entry: WaitingEntry, mutable: Boolean): PendingIntent = PendingIntent.getBroadcast(context, "${entry.id}:$op".hashCode(),
        Intent(context, WaitingActionReceiver::class.java).setAction(ACTION_ACT).setData(Uri.parse("gora-waiting://act/${entry.id}/$op"))
            .putExtra("op", op).putExtra("id", entry.id).putExtra("chat", entry.chatId),
        PendingIntent.FLAG_UPDATE_CURRENT or (if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE))
    private fun builder(context: Context, tag: String, title: String, body: String) = Notification.Builder(context, CHANNEL)
        .setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle(title).setContentText(body.lineSequence().first())
        .setStyle(Notification.BigTextStyle().bigText(body)).setAutoCancel(true).setContentIntent(openIntent(context, tag)).setGroup(GROUP)
    private fun notify(context: Context, tag: String, notification: Notification) {
        try { manager(context).notify(tag, NOTE, notification); if (tag != GENERIC_TAG) manager(context).cancel(GENERIC_TAG, NOTE) } catch (_: SecurityException) {}
        refreshGroup(context)
    }
    /**
     * Our own group (so Android's auto-group never owns the tap): a silent summary is kept while any child of ours is on screen
     * and a tap on the collapsed group opens «Что ждёт вас»; it goes when the last child is gone.
     */
    private fun refreshGroup(context: Context) {
        val m = manager(context)
        try {
            val children = m.activeNotifications.count { it.id == NOTE && it.tag != GROUP_TAG }
            if (children == 0) { m.cancel(GROUP_TAG, NOTE); return }
            ensureChannel(context)
            m.notify(GROUP_TAG, NOTE, Notification.Builder(context, CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle(WaitingText.SUMMARY_TITLE)
                .setContentText(WaitingText.SUMMARY_TITLE).setGroup(GROUP).setGroupSummary(true).setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
                .setOnlyAlertOnce(true).setAutoCancel(true).setContentIntent(openIntent(context, GROUP_TAG)).build())
        } catch (_: Exception) {}
    }

    fun apply(context: Context, action: Action) {
        when (action) {
            is Action.Single -> single(context, action.entry, action.blocked)
            is Action.Summary -> {
                ensureChannel(context)
                notify(context, SUMMARY_TAG, builder(context, SUMMARY_TAG, WaitingText.SUMMARY_TITLE, WaitingText.summaryBody(action)).build())
            }
            is Action.Cancel -> { manager(context).cancel(action.id, NOTE); refreshGroup(context) }
            Action.CancelSummary -> { manager(context).cancel(SUMMARY_TAG, NOTE); refreshGroup(context) }
        }
    }
    private fun single(context: Context, entry: WaitingEntry, blocked: Int) {
        ensureChannel(context)
        val b = builder(context, entry.id, WaitingText.singleTitle(entry), WaitingText.singleBody(entry, blocked))
        if (entry.isQuestion) {
            val reply = RemoteInput.Builder(KEY_REPLY).setLabel("Ваш ответ").build()
            b.addAction(Notification.Action.Builder(Icon.createWithResource(context, android.R.drawable.ic_menu_send), "Ответить", actionIntent(context, "answer", entry, mutable = true)).addRemoteInput(reply).build())
        } else if (entry.madeUpPending == 0) {
            // With made-up facts pending there is no «Принять» (same rule as the card): a tap opens the card.
            b.addAction(Notification.Action.Builder(Icon.createWithResource(context, android.R.drawable.ic_menu_agenda), "Принять", actionIntent(context, "accept", entry, mutable = false)).build())
            b.addAction(Notification.Action.Builder(Icon.createWithResource(context, android.R.drawable.ic_menu_close_clear_cancel), "Отклонить", actionIntent(context, "reject", entry, mutable = false)).build())
        }
        notify(context, entry.id, b.build())
    }

    /** The push wake-up could not fetch details (locked session): one notification with no content; a tap opens the app and, after unlock, «Что ждёт вас». */
    fun generic(context: Context) {
        ensureChannel(context)
        val b = Notification.Builder(context, CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setContentTitle("Gora").setContentText("В Gora вас ждёт решение")
            .setAutoCancel(true).setContentIntent(openIntent(context, GENERIC_TAG))
        try { manager(context).notify(GENERIC_TAG, NOTE, b.build()) } catch (_: SecurityException) {}
    }

    /** Replaces the card of [id] with a one-line outcome that dismisses itself; a tap opens «Что ждёт вас». */
    fun outcome(context: Context, id: String, line: String, seconds: Long = 6) {
        ensureChannel(context)
        manager(context).cancel(id, NOTE)
        val b = builder(context, "out:$id", line, line).setTimeoutAfter(seconds * 1000L)
        notify(context, "out:$id", b.build())
    }
    fun cancelAll(context: Context) { try { manager(context).activeNotifications.filter { it.id == NOTE }.forEach { manager(context).cancel(it.tag, NOTE) } } catch (_: Exception) {} }

    /** MainActivity forwards its intent: a tap on any of our notifications opens «Что ждёт вас» (kept for [takeOpen], emitted as `waitingOpen`). */
    fun handleLaunch(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_OPEN, false) != true) return
        intent.removeExtra(EXTRA_OPEN)
        pendingOpen = true
        NativeEvents.emit("waitingOpen", "{}")
    }
    fun takeOpen(): Boolean = pendingOpen.also { pendingOpen = false }
    fun enabled(context: Context) = manager(context).areNotificationsEnabled()
}
