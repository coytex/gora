package com.gora.mobile.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import androidx.core.content.ContextCompat

/**
 * The OS controls this service's lifecycle (process `:voice`). Never start a tunnel, React or the microphone here.
 * 2.0.0-beta.2: screen context (assist data + screenshot) is accepted; the session keeps it on the phone and the overlay
 * sends it only when the user taps «Что на экране?».
 * 2.0.0-beta.8: while Gora is the assistant, the wake word service asks (package-local broadcast) for a session, which Android
 * allows from the background; the session then opens the overlay with `wake=true`.
 */
class GoraVoiceInteractionService : VoiceInteractionService() {
  private var receiver: BroadcastReceiver? = null
  override fun onReady() {
    super.onReady()
    setDisabledShowContext(0)
    receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        try { showSession(Bundle().apply { putBoolean("wake", true) }, 0) } catch (_: Exception) {}
      }
    }
    ContextCompat.registerReceiver(this, receiver, IntentFilter("com.gora.mobile.action.WAKE_SHOW_SESSION"), ContextCompat.RECEIVER_NOT_EXPORTED)
  }
  /** 2.0.0-beta.27: the assist gesture has started — reconnect Gora's session in the main process while the sheet is being drawn. */
  override fun onPrepareToShowSession(args: Bundle, flags: Int) {
    super.onPrepareToShowSession(args, flags)
    try { sendBroadcast(Intent("com.gora.mobile.action.ASSIST_PREWARM").setPackage(packageName)) } catch (_: Exception) {}
  }
  override fun onShutdown() {
    receiver?.let { try { unregisterReceiver(it) } catch (_: Exception) {} }
    receiver = null
    super.onShutdown()
  }
}
