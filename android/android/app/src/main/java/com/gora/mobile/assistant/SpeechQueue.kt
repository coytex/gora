package com.gora.mobile.assistant

import java.text.BreakIterator
import java.util.Locale

interface SpeechSink {fun enqueue(text:String,id:String):Boolean;fun stop()}
/** One platform utterance in flight; late/duplicate callbacks never advance a new playback. */
class SpeechQueue(private val sink:SpeechSink,private val status:(String)->Unit) {
    private var generation=0L
    private var chunks:List<String> = emptyList()
    private var index=0
    private var waiting:String?=null
    val active get()=waiting!=null
    fun play(text:String,limit:Int) {
        stop()
        if(text.isBlank()) {status("Нет текста для озвучки.");return}
        if(text.length>maxText) throw VoiceFailure("TTS_TEXT_LIMIT")
        chunks=split(text,limit);index=0;next()
    }
    private fun next() {
        if(index>=chunks.size){chunks=emptyList();waiting=null;status("Озвучка завершена.");return}
        val id="$generation:${index++}";waiting=id
        if(!sink.enqueue(chunks[index-1],id)){error(id);return}
        status("Локальная озвучка: часть $index из ${chunks.size}.")
    }
    fun done(id:String){if(waiting!=id) return;waiting=null;next()}
    fun error(id:String){if(waiting!=id) return;stop();status("Ошибка локальной озвучки. Продолжение остановлено.")}
    fun stop(){generation++;waiting=null;chunks=emptyList();index=0;sink.stop()}
    companion object {
        const val maxText=262144
        fun split(text:String,limit:Int):List<String> {
            if(limit<2) throw VoiceFailure("TTS_PLATFORM_LIMIT")
            val boundaries=BreakIterator.getCharacterInstance(Locale.ROOT).apply {setText(text)}
            val parts=mutableListOf<String>();var start=0
            while(start<text.length) {
                var end=minOf(start+limit,text.length)
                if(end<text.length) {
                    if(!boundaries.isBoundary(end)) end=boundaries.preceding(end)
                    fun joined(at:Int):Boolean {
                        if(at<=start || at>=text.length) return false
                        val next=text.codePointAt(at);val before=text.codePointBefore(at)
                        val mark=Character.getType(next) in setOf(Character.NON_SPACING_MARK.toInt(),Character.COMBINING_SPACING_MARK.toInt(),Character.ENCLOSING_MARK.toInt())
                        var regional=0;var cursor=at
                        while(cursor>start && text.codePointBefore(cursor) in 0x1F1E6..0x1F1FF){regional++;cursor-=Character.charCount(text.codePointBefore(cursor))}
                        return next==0x200D || before==0x200D || mark || next in 0xFE00..0xFE0F || next in 0x1F3FB..0x1F3FF || (next in 0x1F1E6..0x1F1FF && regional%2==1)
                    }
                    while(end>start && joined(end)) end=boundaries.preceding(end)
                    if(end<=start) throw VoiceFailure("TTS_PLATFORM_LIMIT")
                    val preferred=(end-1 downTo start+(end-start)/2).firstOrNull {text[it]=='\n' || (text[it].isWhitespace() && it>start && text[it-1] in ".!?。！？")}
                    if(preferred!=null && boundaries.isBoundary(preferred+1) && !joined(preferred+1)) end=preferred+1
                }
                parts+=text.substring(start,end);start=end
            }
            return parts
        }
    }
}
