package com.gora.mobile.native

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.gora.mobile.AssistantActivity
import com.gora.mobile.MainActivity
import com.gora.mobile.NativeEvents
import com.gora.mobile.assistant.AssistFiles
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.live.obj
import com.gora.mobile.live.text
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.FileInputStream

/**
 * 2.0.0-beta.2 assistant overlay support for NativeModules.GoraNative: voice input with live partial results (`assistVoice`
 * events), the assist screen context saved by GoraVoiceSession (sent only on request), opening/closing the overlay and Gora.
 * Recognised text is never logged.
 */
class AssistantBridge(private val context: Context, private val session: SessionOwner, private val chat: ChatSessionOwner) {
  companion object { @Volatile private var pendingOpen: String? = null }
  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var dictation: VoskDictation? = null
  private var listener: com.gora.mobile.native.voice.VoiceListener? = null
  private var generation = 0

  private fun voice(state: String, value: String = "", level: Float = 0f, engine: String = "system") {
    when (state) {
      "listening" -> AssistTiming.mark("mic-open", engine)
      "speech" -> AssistTiming.mark("speech")
      "partial" -> AssistTiming.mark("first-partial")
      "final" -> AssistTiming.mark("transcript", "engine=$engine chars=${value.length}")
      "error" -> AssistTiming.mark("voice-error", value)
    }
    NativeEvents.emit("assistVoice", obj("state" to text(state), "text" to text(value), "level" to JsonPrimitive(level), "engine" to text(engine)).toString())
  }

  /**
   * The server's recognizer, if it can be used now (not known missing; connected session, or the lock-screen token while locked).
   * The supplier connects lazily on the voice thread when the utterance ends.
   */
  private fun serverClient(): (() -> com.gora.mobile.live.OwnerClient?)? {
    val runtime = com.gora.mobile.native.OwnerRuntime.get(context)
    if (!com.gora.mobile.native.voice.ServerAsr.usable()) return null
    if (runtime.voiceReady()) return { runtime.voiceClient() }
    // 2.0.0-beta.27: the sheet opens the microphone at once, while the session may still be connecting: the utterance is recorded now
    // and sent when it ends, waiting up to 8 s for the connection (else it falls back to the offline recognizer).
    if (!runtime.reconnectable()) return null
    return { runtime.awaitVoiceClient(8_000L) }
  }

  /**
   * 2.0.0-beta.13 [options]: {locale, mode:'auto'|'hold', duplex}. Gora's own capture (server recognizer, offline fallback) unless the
   * owner chose the phone's recognizer or nothing else works; hold-to-talk and duplex need Gora's capture.
   */
  fun listenWith(options: String) = main.post {
    AssistTiming.mark("listen-call")
    val o = try { kotlinx.serialization.json.Json.parseToJsonElement(options).jsonObject } catch (_: Exception) { null }
    val locale = o?.get("locale")?.jsonPrimitive?.contentOrNull ?: "ru-RU"
    start(locale, hold = o?.get("mode")?.jsonPrimitive?.contentOrNull == "hold", duplex = o?.get("duplex")?.jsonPrimitive?.booleanOrNull == true)
  }

  /** Starts one utterance (ru-RU by default). */
  fun listen(locale: String) = main.post { start(locale, hold = false, duplex = false) }

  /** Hold-to-talk release: recognise what was said so far (the system recognizer is simply asked to stop listening). */
  fun finish() = main.post {
    listener?.finish() ?: dictation?.finish() ?: recognizer?.stopListening()
  }

  private fun start(locale: String, hold: Boolean, duplex: Boolean) {
    stop()
    val speech = com.gora.mobile.native.OwnerRuntime.get(context).speech
    // The user starts talking: any spoken answer ends at once — except in duplex voice mode, where talking over it stops it (barge-in).
    if (!duplex) Thread { speech.stop() }.start()
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { voice("error", "MIC_PERMISSION_DENIED"); return }
    val choice = VoiceInput.engine(context)
    val server = if (choice == "server") serverClient() else null
    val offline = VoskDictation.ready(context)
    if (server != null || ((choice != "system" || hold || duplex) && offline)) {
      val mine = ++generation
      listener = com.gora.mobile.native.voice.VoiceListener(context, server, locale.ifBlank { "ru-RU" }, VoiceInput.pauseMs(context), hold, duplex,
        speaking = { speech.isSpeaking() }, stopSpeaking = { speech.stop() }) { state, value, level, engine ->
        main.post { if (mine == generation) voice(state, value, level, engine) }
      }.also { it.start() }
      return
    }
    legacy(locale)
  }

  /** The phone's recognizer (or Vosk's old one-shot dictation): no VAD endpointing of our own. */
  private fun legacy(locale: String) {
    // The system default recognizer is Gora's own forwarding endpoint while Gora is the assistant: talk to the real one.
    val onDevice = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
    val service = com.gora.mobile.assistant.SpeechServices.delegate(context)
    val mine = ++generation
    // 2.0.0-beta.9: Gora's own offline recognizer (no earcon at all) when chosen, or when the phone has none.
    if ((VoiceInput.engine(context) == "gora" || (!onDevice && service == null)) && VoskDictation.ready(context)) {
      dictation = VoskDictation(context) { state, value, level -> main.post { if (mine == generation) { if (state == "level") voice("level", level = level, engine = "offline") else voice(state, value, engine = "offline") } } }.also { it.start() }
      return
    }
    if (!onDevice && service == null) { voice("error", "SPEECH_UNAVAILABLE"); return }
    // Prefer the phone's full recognizer (Russian works there); the on-device one only when nothing else is installed.
    val engine = try { if (service == null && Build.VERSION.SDK_INT >= 31) SpeechRecognizer.createOnDeviceSpeechRecognizer(context) else SpeechRecognizer.createSpeechRecognizer(context, service) }
      catch (_: RuntimeException) { voice("error", "SPEECH_UNAVAILABLE"); return }
    recognizer = engine
    // The recognizer's start/stop tones: silenced for the whole utterance (EarconGuard), unmuted right after it ends.
    EarconGuard.mute(context)
    engine.setRecognitionListener(object : RecognitionListener {
      override fun onReadyForSpeech(params: Bundle?) { if (mine == generation) voice("listening") }
      override fun onBeginningOfSpeech() {}
      override fun onRmsChanged(rmsdB: Float) { if (mine == generation) voice("level", level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)) }
      override fun onBufferReceived(buffer: ByteArray?) {}
      override fun onEndOfSpeech() { if (mine == generation) voice("processing") }
      override fun onError(error: Int) {
        if (mine != generation) return
        voice(if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) "end" else "error", if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) "MIC_PERMISSION_DENIED" else "")
        stop()
      }
      override fun onResults(results: Bundle?) {
        if (mine != generation) return
        voice("final", results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty())
        stop()
      }
      override fun onPartialResults(partial: Bundle?) {
        if (mine != generation) return
        partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.takeIf { it.isNotBlank() }?.let { voice("partial", it) }
      }
      override fun onEvent(eventType: Int, params: Bundle?) {}
    })
    try { engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale.ifBlank { "ru-RU" })
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, service == null)
    }) } catch (_: RuntimeException) { stop(); voice("error", "SPEECH_UNAVAILABLE") }
  }

  fun stop() {
    if (Looper.myLooper() != Looper.getMainLooper()) { main.post { stop() }; return }
    generation++
    dictation?.cancel(); dictation = null
    listener?.cancel(); listener = null
    val had = recognizer != null
    recognizer?.let { try { it.cancel(); it.destroy() } catch (_: RuntimeException) {} }
    recognizer = null
    if (had) EarconGuard.release()
  }

  /** What the OS handed over with this assist invocation: {screenshot, text} flags only (no content). */
  fun screenContext() = obj("screenshot" to JsonPrimitive(AssistFiles.image(context).exists()), "text" to JsonPrimitive(AssistFiles.text(context).exists())).toString()

  /** «Что на экране?»: the screenshot goes into the hub draft as an image; the visible text comes back for the message. */
  fun attachScreen(done: (String?, String?) -> Unit) {
    val image = AssistFiles.image(context)
    val screenText = AssistFiles.text(context).takeIf { it.exists() }?.readText().orEmpty()
    if (!image.exists()) { done(null, screenText); return }
    val binding = chat.imageBinding(session.isBusy) ?: return done("CHAT_NOT_READY", null)
    session.task("attachImage", true, { code -> done(code, if (code == null) screenText else null) }) { owner ->
      chat.attachImage(owner, binding, "Экран.jpg", "image/jpeg") { FileInputStream(image) }
    }
  }

  fun discardScreen() = AssistFiles.clear(context)

  /** Opens the full Gora app on the hub chat and closes the overlay. */
  fun openGora(activity: Activity?, target: String) {
    pendingOpen = target.ifBlank { "hub" }
    context.startActivity(Intent(context, MainActivity::class.java).setData(Uri.parse("gora-mobile://${target.ifBlank { "hub" }}"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
    if (activity is AssistantActivity) activity.finish()
  }

  /** The in-app path to the same overlay. */
  fun openAssistant() {
    AssistFiles.clear(context)
    context.startActivity(Intent(context, AssistantActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  fun close(activity: Activity?) { stop(); EarconGuard.restoreNow(); VoskDictation.release(); AssistFiles.clear(context); if (activity is AssistantActivity) activity.finish() }

  /** What «Открыть в Горе» asked the main app to show; read once (the app may already be running in another task). */
  fun takeOpenRequest(): String? = pendingOpen.also { pendingOpen = null }

  fun keyguardLocked() = context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

  /** Asks the user to unlock the device (the Keystore needs it); resolves true once the keyguard is gone. */
  fun dismissKeyguard(activity: Activity?, done: (Boolean) -> Unit) {
    val manager = context.getSystemService(KeyguardManager::class.java)
    if (manager == null || !manager.isKeyguardLocked) return done(true)
    if (activity == null) return done(false)
    main.post {
      manager.requestDismissKeyguard(activity, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() = done(true)
        override fun onDismissCancelled() = done(false)
        override fun onDismissError() = done(false)
      })
    }
  }
}
