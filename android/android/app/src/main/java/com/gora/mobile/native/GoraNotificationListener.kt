package com.gora.mobile.native

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationManagerCompat
import java.util.ArrayDeque

/**
 * Keeps a small IN-MEMORY ring of recent notifications for the assistant's `notifications.recent` action. Nothing is persisted, nothing
 * leaves the phone except what the owner's agent asks for; works only after the owner enabled «Доступ к уведомлениям» for Gora.
 */
class GoraNotificationListener : NotificationListenerService() {
    class Item(val key: String, val pkg: String, val app: String, val title: String, val text: String, val time: Long)

    override fun onListenerConnected() {
        connected = true
        try { activeNotifications?.forEach { remember(applicationContext, it, seed = true) } } catch (_: Exception) {}
    }
    override fun onListenerDisconnected() { connected = false }
    override fun onNotificationPosted(sbn: StatusBarNotification) { remember(applicationContext, sbn, seed = false) }

    companion object {
        private const val MAX = 100
        private val ring = ArrayDeque<Item>()
        @Volatile var connected = false

        fun enabled(context: Context): Boolean = NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)
        fun component(context: Context) = ComponentName(context, GoraNotificationListener::class.java)

        private fun remember(context: Context, sbn: StatusBarNotification, seed: Boolean) {
            if (sbn.packageName == context.packageName) return
            val n = sbn.notification ?: return
            if ((n.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
            val extras = n.extras ?: return
            val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
            val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()
            if (title.isEmpty() && text.isEmpty()) return
            val app = try { context.packageManager.getApplicationInfo(sbn.packageName, 0).loadLabel(context.packageManager).toString() } catch (_: Exception) { sbn.packageName }
            val item = Item(sbn.key, sbn.packageName, app, title.take(200), text.take(400), if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis())
            synchronized(ring) {
                ring.removeAll { it.key == item.key && it.text == item.text && it.title == item.title }
                ring.addFirst(item)
                // seeded items arrive in no particular order: keep the ring sorted newest first
                if (seed) { val sorted = ring.sortedByDescending { it.time }; ring.clear(); sorted.forEach { ring.addLast(it) } }
                while (ring.size > MAX) ring.removeLast()
            }
        }

        fun recent(limit: Int, app: String?): List<Item> = synchronized(ring) {
            val q = app?.lowercase()
            ring.filter { q == null || it.app.lowercase().contains(q) || it.pkg.lowercase().contains(q) }.take(limit)
        }
    }
}
