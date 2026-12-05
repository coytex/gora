package com.gora.mobile.assistant

import android.app.role.RoleManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Is Gora the phone's digital assistant right now. */
object AssistRole {
    fun held(context: Context) = try { context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true } catch (_: Exception) { false }
}

/** 2.0.0-beta.27: `:voice` → main process at the start of the assist gesture: reconnect the session while the sheet is being drawn. */
class AssistPrewarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        try { com.gora.mobile.native.OwnerRuntime.get(context.applicationContext).prewarm("gesture") } finally { pending.finish() }
    }
}
