package com.gora.mobile.assistant

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.util.Log
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.gora.mobile.live.DraftTarget
import com.gora.mobile.native.OwnerRuntime
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.Executors

/**
 * NativeModules.GoraVoice (08 §4.2, 09 §4 GoraVoiceBridge). All speech objects live on the main thread.
 * Events (JSON strings via RCTDeviceEventEmitter): voiceStatus {text}, voiceText {ticket,text} (contract, 09 §4);
 * supplemental: speechQueue {active}, voiceListening {active:false} (end of an utterance).
 * Recognised text is never logged; log lines carry only fixed event names.
 */
class GoraVoiceModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context), ActivityEventListener, LifecycleEventListener {
  private val broker = OwnerActionBroker()
  private var speech: OnDeviceSpeech? = null
  private var output: OfflineSpeechOutput? = null
  private var roleRequest: Promise? = null
  private var micRequest: Promise? = null
  private var micTicket: String? = null
  private var deferredListen: Pair<String, Promise>? = null
  private var resumed = false
  private val io = Executors.newSingleThreadExecutor()
  private val app = context.applicationContext as Application

  /** 08 §4.4: stop microphone/TTS and drop action tickets when the React activity stops (not on pause: system dialogs pause it). */
  private val activityCallbacks = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityStopped(activity: Activity) {
      if (activity.javaClass.simpleName != "MainActivity" || activity.isChangingConfigurations) return
      UiThreadUtil.runOnUiThread { stopAll() }
    }
    override fun onActivityCreated(activity: Activity, state: Bundle?) {}
    override fun onActivityStarted(activity: Activity) {}
    override fun onActivityResumed(activity: Activity) {}
    override fun onActivityPaused(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}
  }

  init {
    context.addActivityEventListener(this)
    context.addLifecycleEventListener(this)
    app.registerActivityLifecycleCallbacks(activityCallbacks)
  }

  override fun getName() = "GoraVoice"

  private fun emit(name: String, payload: JSONObject) {
    if (!context.hasActiveReactInstance()) return
    context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(name, payload.toString())
  }
  private fun status(text: String) = emit("voiceStatus", JSONObject().put("text", text))
  private fun queueState() = emit("speechQueue", JSONObject().put("active", output?.active == true))
  private fun log(event: String) { Log.i(TAG, event) }

  private fun speechEngine() = speech ?: OnDeviceSpeech(context.applicationContext).also { speech = it }

  @ReactMethod fun available(promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        val tts = context.packageManager.queryIntentServices(Intent("android.intent.action.TTS_SERVICE"), 0).isNotEmpty()
        promise.resolve(Arguments.createMap().apply { putBoolean("stt", speechEngine().available()); putBoolean("tts", tts) })
      } catch (_: Exception) { promise.reject("RPC_ERROR", "") }
    }
  }

  /** Resolves true once listening starts; rejects MIC_PERMISSION_DENIED when the user declines (JS shows the settings banner). */
  @ReactMethod fun startListening(ticket: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      if (ticket.isEmpty() || ticket.length > 128) { promise.reject("RPC_ERROR", ""); return@runOnUiThread }
      if (micRequest != null) { promise.reject("BUSY", ""); return@runOnUiThread }
      output?.stop()
      if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { beginListening(ticket, promise); return@runOnUiThread }
      val activity = context.currentActivity as? PermissionAwareActivity
      if (activity == null) { promise.reject("MIC_PERMISSION_DENIED", ""); return@runOnUiThread }
      micRequest = promise
      micTicket = ticket
      log("mic-permission-request")
      activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC_REQUEST) { code, _, results ->
        if (code != MIC_REQUEST) return@requestPermissions false
        val pending = micRequest
        val pendingTicket = micTicket
        micRequest = null
        micTicket = null
        if (pending != null && pendingTicket != null) {
          if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            if (resumed) beginListening(pendingTicket, pending) else deferredListen = pendingTicket to pending
          } else {
            log("mic-permission-denied")
            status("Микрофон не включён. Разрешите его в настройках Gora.")
            pending.reject("MIC_PERMISSION_DENIED", "")
          }
        }
        true
      }
    }
  }

  private fun beginListening(ticket: String, promise: Promise) {
    val engine = speechEngine()
    if (!engine.available()) { status("Локальное распознавание недоступно. Используйте клавиатуру."); promise.resolve(false); return }
    log("stt-start")
    // Dictation is bound to the current draft revision natively; a changed chat/draft invalidates the ticket.
    val draftTicket = OwnerRuntime.get(context).chat.draftInputTicket()
    promise.resolve(true) // before start(): a synchronous failure then reaches JS as voiceListening{false} after this result
    engine.start(
      onText = { text -> applyToDraft(draftTicket, text, ticket) },
      onStatus = ::status,
      onClosed = { emit("voiceListening", JSONObject().put("active", false)) },
    )
  }

  /** Text goes into the native draft directly; the contract event voiceText is still emitted (`applied` tells JS not to insert it again). */
  private fun applyToDraft(draftTicket: Triple<Long, DraftTarget, String>?, text: String, ticket: String) {
    if (draftTicket == null) { emit("voiceText", JSONObject().put("ticket", ticket).put("text", text).put("applied", false)); return }
    io.execute {
      var applied = false
      try {
        val chat = OwnerRuntime.get(context).chat
        val base = chat.draft().message
        chat.applyRecognizedText(draftTicket, if (base.isBlank()) text else base.trimEnd() + " " + text)
        applied = chat.draft().revision != draftTicket.third
      } catch (_: Exception) {
        log("dictation-draft-failed")
      }
      emit("voiceText", JSONObject().put("ticket", ticket).put("text", text).put("applied", applied))
    }
  }

  @ReactMethod fun stopListening(promise: Promise) {
    UiThreadUtil.runOnUiThread { speech?.close(); deferredListen?.second?.resolve(false); deferredListen = null; status(""); promise.resolve(null) }
  }

  @ReactMethod fun speak(text: String, locale: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        speech?.close()
        val player = output ?: OfflineSpeechOutput(context.applicationContext) { status(it); queueState() }.also { output = it }
        log("tts-speak")
        val started = player.speakAfterUserTap(text, Locale.forLanguageTag(locale.ifBlank { "ru-RU" }))
        queueState()
        promise.resolve(started)
      } catch (e: VoiceFailure) { promise.reject(e.code, "") } catch (_: Exception) { promise.reject("RPC_ERROR", "") }
    }
  }

  @ReactMethod fun stopSpeaking(promise: Promise) { UiThreadUtil.runOnUiThread { stopOutput(); promise.resolve(null) } }

  private fun stopOutput() { output?.close(); output = null; status(""); queueState() }

  private fun roleManager(): RoleManager? = context.getSystemService(RoleManager::class.java)
  private fun roleState() = roleManager().let { manager ->
    val available = manager?.isRoleAvailable(RoleManager.ROLE_ASSISTANT) == true
    Arguments.createMap().apply { putBoolean("available", available); putBoolean("held", available && manager?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true) }
  }

  @ReactMethod fun assistantRole(promise: Promise) { promise.resolve(roleState()) }

  @ReactMethod fun requestAssistantRole(promise: Promise) {
    UiThreadUtil.runOnUiThread {
      val manager = roleManager()
      val activity = context.currentActivity
      val state = roleState()
      if (manager == null || activity == null || !state.getBoolean("available") || state.getBoolean("held")) { promise.resolve(state); return@runOnUiThread }
      if (roleRequest != null) { promise.reject("BUSY", ""); return@runOnUiThread }
      try {
        roleRequest = promise
        log("role-request")
        activity.startActivityForResult(manager.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT), ROLE_REQUEST)
      } catch (_: ActivityNotFoundException) { roleRequest = null; promise.reject("PICKER_UNAVAILABLE", "") }
    }
  }

  @ReactMethod fun proposeAction(kind: String, number: String?, promise: Promise) {
    try {
      val action = when (kind) {
        "dial" -> OwnerAction.Dial(number.orEmpty())
        "permissions" -> OwnerAction.Permissions
        else -> throw IllegalArgumentException()
      }
      val ticket = broker.propose(action)
      promise.resolve(Arguments.createMap().apply { putString("id", ticket.id); putDouble("expiresAt", ticket.expiresAt.toDouble()) })
    } catch (_: IllegalArgumentException) { promise.reject("RPC_ERROR", "") }
  }

  /** Consumes the one-shot ticket and opens the system screen; the user finishes the action there. */
  @ReactMethod fun confirmAction(id: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        val action = broker.confirm(id)
        val intent = when (action) {
          OwnerAction.Permissions -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
          is OwnerAction.Dial -> Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", action.number, null))
        }
        log("action-confirmed")
        val activity = context.currentActivity
        if (activity != null) activity.startActivity(intent) else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        promise.resolve(true)
      } catch (e: VoiceFailure) { promise.reject(e.code, "") } catch (_: ActivityNotFoundException) { promise.reject("PICKER_UNAVAILABLE", "") }
    }
  }

  @ReactMethod fun addListener(name: String) {}
  @ReactMethod fun removeListeners(count: Int) {}

  /** Stops microphone/TTS and drops pending action tickets (old MainActivity.onStop). */
  private fun stopAll() {
    speech?.close()
    deferredListen?.second?.resolve(false)
    deferredListen = null
    broker.clear()
    if (output != null) stopOutput()
  }

  override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode != ROLE_REQUEST) return
    roleRequest?.resolve(roleState())
    roleRequest = null
  }
  override fun onNewIntent(intent: Intent) {}
  override fun onHostResume() {
    resumed = true
    val pending = deferredListen ?: return
    deferredListen = null
    beginListening(pending.first, pending.second)
  }
  override fun onHostPause() { resumed = false }
  override fun onHostDestroy() {}

  override fun invalidate() {
    context.removeActivityEventListener(this)
    context.removeLifecycleEventListener(this)
    app.unregisterActivityLifecycleCallbacks(activityCallbacks)
    io.shutdown()
    UiThreadUtil.runOnUiThread { stopAll(); speech = null }
    super.invalidate()
  }

  companion object {
    const val TAG = "GoraVoice"
    private const val ROLE_REQUEST = 9401
    private const val MIC_REQUEST = 9402
  }
}
