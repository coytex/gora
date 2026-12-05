package com.gora.mobile.live

/** One monitor protects epoch, foreground status and visible value together. */
class ForegroundGate<T>(initial:T) {
    private var generation=0L
    private var foreground=true
    private var current=initial
    val token:Long @Synchronized get()=generation
    val value:T @Synchronized get()=current
    val isForeground:Boolean @Synchronized get()=foreground
    @Synchronized fun valid(owner:Long)=owner==generation && foreground
    fun publish(owner:Long,value:T)=update(owner){value}
    @Synchronized fun update(owner:Long,change:(T)->T):Boolean {
        if(owner!=generation || !foreground) return false
        current=change(current);return true
    }
    @Synchronized fun view(owner:Long):T?=if(owner==generation && foreground) current else null
    @Synchronized fun lock(value:T) {generation++;foreground=false;current=value}
    @Synchronized fun resume() {foreground=true}
}
