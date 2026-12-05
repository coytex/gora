package com.gora.mobile.native

import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/** JSON-string events to JS (RCTDeviceEventEmitter in production, a recorder in tests). */
fun interface EventSink { fun emit(name:String,json:String) }

/**
 * sessionChanged: immediate, de-duplicated. chatChanged: de-duplicated and coalesced to at most one event per [intervalMs]
 * (leading edge immediately, trailing edge scheduled) so token streams do not flood the bridge. The trailing event is built lazily
 * from the latest state, so skipped intermediate states cost nothing.
 */
class ViewEmitter(private val sink:EventSink,private val scheduler:ScheduledExecutorService,private val intervalMs:Long=60,
                  private val clock:()->Long={System.nanoTime()/1_000_000}) {
    private var lastSession:String?=null
    private var lastChat:String?=null
    private var lastChatAt=Long.MIN_VALUE/2
    private var scheduled=false
    private var chatSupplier:(()->String)?=null
    @Synchronized fun session(json:String) {
        if(json==lastSession) return
        lastSession=json;sink.emit("sessionChanged",json)
    }
    @Synchronized fun chat(immediate:Boolean=false,supplier:()->String) {
        chatSupplier=supplier
        val now=clock();val wait=lastChatAt+intervalMs-now
        if(immediate || wait<=0) sendChat(now)
        else if(!scheduled) {
            scheduled=true
            scheduler.schedule({synchronized(this) {scheduled=false;sendChat(clock())}},wait,TimeUnit.MILLISECONDS)
        }
    }
    private fun sendChat(now:Long) {
        val json=chatSupplier?.invoke() ?: return
        if(json==lastChat) return
        lastChat=json;lastChatAt=now;sink.emit("chatChanged",json)
    }
}
