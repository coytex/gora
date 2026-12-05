package com.gora.mobile.live

/**
 * 2.0.0-beta.40: the newest compact transcript page of recently opened sub-chats, keyed by sub-chat id and carrying the transcript
 * revision. Reopening a chat paints this page at once while the server's page (which carries the current revision) is fetched;
 * an unchanged revision keeps what is shown. Memory only: a transcript is private text and is never written to disk in the clear.
 */
object TranscriptCache {
    private const val MAX_ENTRIES=16
    private const val MAX_CHARS=1_500_000
    private val entries=object:LinkedHashMap<String,OlderMessages>(16,0.75f,true) {
        override fun removeEldestEntry(eldest:MutableMap.MutableEntry<String,OlderMessages>?)=size>MAX_ENTRIES
    }
    @Synchronized fun put(subChatId:String,page:OlderMessages) {
        val chars=page.messages.sumOf { it.text.length+it.details.sumOf { d->d.text.length } }
        if(chars>MAX_CHARS) entries.remove(subChatId) else entries[subChatId]=page
    }
    @Synchronized fun peek(subChatId:String):OlderMessages? = entries[subChatId]
    @Synchronized fun clear() { entries.clear() }
}
