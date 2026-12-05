package com.gora.mobile.assistant

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/** One explicit, bounded foreground utterance. No cloud fallback and no raw audio storage. */
class OnDeviceSpeech(private val context: Context) {
    private var recognizer: SpeechRecognizer? = null
    private val handler = Handler(Looper.getMainLooper())
    private var timeout: Runnable? = null
    private var generation = 0
    private var onClosed: (() -> Unit)? = null

    fun available(): Boolean = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

    /** [onClosed] fires once when this utterance ends for any reason (result, error, timeout, manual close). */
    fun start(onText: (String) -> Unit, onStatus: (String) -> Unit, onClosed: (() -> Unit)? = null) {
        check(Looper.myLooper() == Looper.getMainLooper())
        close()
        if (!available()) { onStatus("Локальное распознавание недоступно. Используйте клавиатуру."); return }
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            onStatus("Разрешение микрофона не предоставлено."); return
        }
        if (Build.VERSION.SDK_INT < 31) return
        val current = generation
        this.onClosed = onClosed
        try {
            val local = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            recognizer = local
            local.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) { if (current == generation) onStatus("Слушаю на устройстве…") }
                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() { if (current == generation) onStatus("Распознаю на устройстве…") }
                override fun onError(error: Int) {
                    if (current != generation) return
                    close()
                    onStatus("Локальное распознавание завершено без результата. Облачный сервис не включён.")
                }
                override fun onResults(results: Bundle?) {
                    if (current != generation) return
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                    close()
                    if (text != null) onText(text)
                    onStatus("Проверьте текст перед отправкой.")
                }
                override fun onPartialResults(partialResults: Bundle?) = Unit
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            })
            timeout = Runnable { close(); onStatus("Голосовой ввод остановлен по таймеру.") }.also {
                handler.postDelayed(it, 30_000)
            }
            onStatus("Запуск локального микрофона…")
            com.gora.mobile.native.EarconGuard.mute(context)
            local.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            })
        } catch (_: RuntimeException) {
            close()
            onStatus("Не удалось запустить локальное распознавание. Используйте клавиатуру.")
        }
    }

    fun close() {
        check(Looper.myLooper() == Looper.getMainLooper())
        generation++
        timeout?.let(handler::removeCallbacks)
        timeout = null
        val previous = recognizer
        recognizer = null
        previous?.cancel()
        previous?.destroy()
        if (previous != null) com.gora.mobile.native.EarconGuard.release()
        val closed = onClosed
        onClosed = null
        if (previous != null) closed?.invoke()
    }
}
