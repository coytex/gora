package com.gora.mobile.native.waiting

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.live.obj
import com.gora.mobile.live.text
import com.gora.mobile.native.OwnerRuntime

/**
 * «Принять» / «Отклонить» / «Ответить» from a notification. The call goes through the live owner session (goAsync); when there is
 * none (the phone was locked) the card is replaced by a line that opens the app on «Что ждёт вас» and says nothing is lost.
 */
class WaitingActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val op = intent.getStringExtra("op") ?: return
        val id = intent.getStringExtra("id") ?: return
        val chat = intent.getStringExtra("chat") ?: ""
        val reply = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(WaitingNotifications.KEY_REPLY)?.toString()?.trim()
        val app = context.applicationContext
        val pending = goAsync()
        WaitingWatcher.io.execute { try { run(app, op, id, chat, reply) } catch (_: Exception) {} finally { pending.finish() } }
    }

    companion object {
        /** Public for tests of the wiring on a device: logcat tag GoraWaiting. */
        fun run(context: Context, op: String, id: String, chat: String, reply: String?) {
            val client = OwnerRuntime.peek()?.session?.client
            if (client == null) { Log.i(WaitingWatcher.TAG, "action $op without session"); WaitingNotifications.outcome(context, id, WaitingText.OFFLINE_LINE, 30); return }
            if (op == "answer" && reply.isNullOrEmpty()) { WaitingNotifications.outcome(context, id, "Ответ пустой — откройте Gora", 20); return }
            val line = try {
                val result = when (op) {
                    "accept" -> client.call("previewVersion.accept", obj("chatId" to text(chat)), true)
                    "reject" -> client.call("previewVersion.reject", obj("chatId" to text(chat)), true)
                    else -> client.call("waiting.answer", obj("needId" to text(id), "value" to text(reply!!)), true)
                }
                val (ok, code) = WaitingWire.decision(result)
                Log.i(WaitingWatcher.TAG, "action $op ok=$ok code=${code ?: "-"}")
                if (ok) when (op) { "accept" -> "Принято"; "reject" -> "Отклонено"; else -> "Ответ отправлен" } else WaitingText.errorLine(code)
            } catch (failure: ProtocolFailure) {
                Log.i(WaitingWatcher.TAG, "action $op failed code=${failure.code}")
                if (failure.code.startsWith("TUNNEL") || failure.code == "LOCKED" || failure.code == "NETWORK_UNCERTAIN" || failure.code == "NOT_ENROLLED") WaitingText.OFFLINE_LINE else WaitingText.errorLine(null)
            }
            WaitingNotifications.outcome(context, id, line, if (line == "Принято" || line == "Отклонено" || line == "Ответ отправлен") 6 else 30)
        }
    }
}

/** Fires at the end of the quiet hours (inexact, allowed while idle: no exact-alarm permission) and asks the watcher to re-evaluate. */
class WaitingAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { WaitingWatcher.poke(); com.gora.mobile.native.push.PushWake.releaseHeld(context) }
    companion object {
        private fun pending(context: Context, flags: Int) = PendingIntent.getBroadcast(context, 7432, Intent(context, WaitingAlarmReceiver::class.java).setAction("com.gora.mobile.WAITING_WAKE"), flags or PendingIntent.FLAG_IMMUTABLE)
        fun schedule(context: Context, atMs: Long) {
            try { context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, pending(context, PendingIntent.FLAG_UPDATE_CURRENT)) } catch (_: Exception) {}
        }
        fun cancel(context: Context) {
            pending(context, PendingIntent.FLAG_NO_CREATE)?.let { try { context.getSystemService(AlarmManager::class.java).cancel(it) } catch (_: Exception) {}; it.cancel() }
        }
    }
}
