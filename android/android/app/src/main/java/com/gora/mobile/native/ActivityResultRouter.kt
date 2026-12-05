package com.gora.mobile.native

import android.app.Activity
import android.content.Intent
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.ReactApplicationContext
import java.util.concurrent.ConcurrentHashMap

/** startActivityForResult plumbing for the React activity (CRM NativeFiles pattern). Results are held until the activity is resumed. */
class ActivityResultRouter(private val context:ReactApplicationContext,private val runtime:OwnerRuntime) {
    private val handlers=ConcurrentHashMap<Int,(Int,Intent?)->Unit>()
    private val listener:ActivityEventListener=object:BaseActivityEventListener() {
        override fun onActivityResult(activity:Activity,requestCode:Int,resultCode:Int,data:Intent?) {
            val handler=handlers.remove(requestCode) ?: return
            runtime.externalUiFinished()
            runtime.whenResumed {handler(resultCode,data)}
        }
    }
    init {context.addActivityEventListener(listener)}
    fun launch(intent:Intent,requestCode:Int,onResult:(Int,Intent?)->Unit) {
        val activity=context.currentActivity ?: throw IllegalStateException("no activity")
        if(handlers.putIfAbsent(requestCode,onResult)!=null) throw IllegalStateException("busy")
        runtime.externalUiStarted()
        try {activity.startActivityForResult(intent,requestCode)} catch(failure:Exception) {handlers.remove(requestCode);runtime.externalUiFinished();throw failure}
    }
    fun close() {context.removeActivityEventListener(listener)}
}
