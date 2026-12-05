package com.gora.mobile.assistant

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/** Created only on explicit Play. All state/callbacks serialized on the main thread. */
class OfflineSpeechOutput(context:Context,private val status:(String)->Unit={}) {
    private val main=Handler(Looper.getMainLooper())
    private var ready=false
    private var failed=false
    private var closed=false
    private var pending:Pair<String,Locale>?=null
    private var engine:TextToSpeech?=null
    private val queue=SpeechQueue(object:SpeechSink {
        override fun enqueue(text:String,id:String)=engine?.speak(text,TextToSpeech.QUEUE_FLUSH,null,id)==TextToSpeech.SUCCESS
        override fun stop(){engine?.stop()}
    },status)
    init {
        engine=TextToSpeech(context.applicationContext) {result->main.post {
            if(closed) return@post
            ready=result==TextToSpeech.SUCCESS;failed=!ready
            if(ready) {
                engine?.setOnUtteranceProgressListener(object:UtteranceProgressListener() {
                    override fun onStart(id:String) {}
                    override fun onDone(id:String) {main.post {if(!closed) queue.done(id)}}
                    @Deprecated("Platform callback") override fun onError(id:String) {main.post {if(!closed) queue.error(id)}}
                    override fun onError(id:String,errorCode:Int) {main.post {if(!closed) queue.error(id)}}
                    override fun onStop(id:String,interrupted:Boolean) {main.post {if(!closed) queue.error(id)}}
                })
                val request=pending;pending=null;if(request!=null) play(request.first,request.second)
            } else {pending=null;status("Локальная озвучка недоступна. Облачный голос не включён.")}
        }}
    }
    /** True while a request is waiting for the engine or an utterance is in flight. */
    val active get()=pending!=null || queue.active
    fun speakAfterUserTap(text:String,locale:Locale):Boolean {
        if(closed || failed){status("Локальный голос недоступен. Попробуйте заново после остановки.");return false}
        stop()
        if(text.isBlank()) return false
        if(text.length>SpeechQueue.maxText){status("Ответ превышает лимит озвучки 262144 символа. Озвучка не начата.");return false}
        if(!ready){pending=text to locale;status("Подготовка локального голоса…");return true}
        return play(text,locale)
    }
    private fun play(text:String,locale:Locale):Boolean {
        val tts=engine ?: return false
        val voice=tts.voices?.firstOrNull {!it.isNetworkConnectionRequired && it.locale.language==locale.language}
        if(voice==null || tts.setVoice(voice)!=TextToSpeech.SUCCESS){status("Локальный голос для этого языка не установлен. Облачная озвучка не включена.");return false}
        return try {queue.play(text,TextToSpeech.getMaxSpeechInputLength());queue.active} catch(_:Exception){queue.stop();status("Не удалось подготовить весь ответ к озвучке.");false}
    }
    fun stop(){pending=null;queue.stop();if(!closed) status("Озвучка остановлена.")}
    fun close(){closed=true;ready=false;pending=null;queue.stop();engine?.shutdown();engine=null}
}
