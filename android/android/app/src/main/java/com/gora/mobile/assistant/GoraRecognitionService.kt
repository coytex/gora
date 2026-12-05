package com.gora.mobile.assistant

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

/**
 * Required assistant metadata endpoint (voice_interaction_service.xml). Android makes it the system's default speech
 * recognizer while Gora is the digital assistant, so (2.0.0-beta.2) it forwards to the phone's real recognizer
 * ([SpeechServices.delegate]) instead of failing — other apps' voice typing keeps working. No audio is stored.
 */
class GoraRecognitionService : RecognitionService() {
  private var delegate: SpeechRecognizer? = null

  override fun onStartListening(recognizerIntent: Intent?, listener: Callback) {
    close()
    val target = SpeechServices.delegate(this) ?: return listener.error(SpeechRecognizer.ERROR_CLIENT)
    val engine = try { SpeechRecognizer.createSpeechRecognizer(this, target) } catch (_: RuntimeException) { return listener.error(SpeechRecognizer.ERROR_CLIENT) }
    delegate = engine
    engine.setRecognitionListener(object : RecognitionListener {
      override fun onReadyForSpeech(params: Bundle?) = listener.readyForSpeech(params ?: Bundle())
      override fun onBeginningOfSpeech() = listener.beginningOfSpeech()
      override fun onRmsChanged(rmsdB: Float) = listener.rmsChanged(rmsdB)
      override fun onBufferReceived(buffer: ByteArray?) { buffer?.let(listener::bufferReceived) }
      override fun onEndOfSpeech() = listener.endOfSpeech()
      override fun onError(error: Int) { listener.error(error); close() }
      override fun onResults(results: Bundle?) { listener.results(results ?: Bundle()); close() }
      override fun onPartialResults(partialResults: Bundle?) = listener.partialResults(partialResults ?: Bundle())
      override fun onEvent(eventType: Int, params: Bundle?) {}
    })
    engine.startListening(recognizerIntent ?: Intent())
  }
  override fun onStopListening(listener: Callback) { delegate?.stopListening() }
  override fun onCancel(listener: Callback) = close()
  override fun onDestroy() { close(); super.onDestroy() }
  private fun close() { delegate?.let { try { it.cancel(); it.destroy() } catch (_: RuntimeException) {} }; delegate = null }
}

/** The phone's own speech recognition services, never Gora's forwarding endpoint. */
object SpeechServices {
  private val preferred = listOf("com.google.android.googlequicksearchbox", "com.google.android.as", "com.google.android.tts", "com.samsung.android.bixby.agent")
  fun delegate(context: Context): ComponentName? {
    val services = context.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
      .map { ComponentName(it.serviceInfo.packageName, it.serviceInfo.name) }.filter { it.packageName != context.packageName }
    return services.minByOrNull { preferred.indexOf(it.packageName).let { index -> if (index < 0) preferred.size else index } }
  }
}
