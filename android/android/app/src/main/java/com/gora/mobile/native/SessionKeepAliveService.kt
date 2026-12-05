package com.gora.mobile.native

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * Foreground service (specialUse) that exists only so Android does not freeze the process while the owner's session is unlocked:
 * a frozen process lets the SSH tunnel die, and rebuilding it needs a Keystore signature (a device PIN outside the 30-minute auth window).
 * Holds no secrets and does no work itself; the session, tunnel and keepalives live in [OwnerRuntime]. Started from a visible activity
 * once the session connects; stopped when it locks, disconnects or is revoked. The notification's «Заблокировать» locks the session.
 */
class SessionKeepAliveService : Service() {
    override fun onBind(intent:Intent?):IBinder? = null
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
        if(intent?.action==ACTION_LOCK) {
            OwnerRuntime.peek()?.lockFromUser()
            stopSelf();return START_NOT_STICKY
        }
        val manager=getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL,"Подключение",NotificationManager.IMPORTANCE_LOW).apply {setShowBadge(false);setSound(null,null);enableVibration(false)})
        try {
            if(Build.VERSION.SDK_INT>=34) startForeground(NOTIFICATION,build(),ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(NOTIFICATION,build())
        } catch(failure:Exception) {
            Log.i("GoraOwner","keepalive start refused ${failure.javaClass.simpleName}");stopSelf();return START_NOT_STICKY
        }
        running=true;Log.i("GoraOwner","keepalive start")
        // Process was recreated without a live session (or the session locked meanwhile): nothing to keep alive.
        val runtime=OwnerRuntime.peek()
        if(runtime==null || runtime.session.client==null) {stopForeground(STOP_FOREGROUND_REMOVE);stopSelf()}
        return START_NOT_STICKY
    }
    override fun onDestroy() {
        if(running) Log.i("GoraOwner","keepalive stop")
        running=false;super.onDestroy()
    }
    private fun build():Notification {
        val flags=PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open=packageManager.getLaunchIntentForPackage(packageName)?.let {PendingIntent.getActivity(this,0,it,flags)}
        val lock=PendingIntent.getService(this,1,Intent(this,SessionKeepAliveService::class.java).setAction(ACTION_LOCK),flags)
        val builder=Notification.Builder(this,CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
            .setContentTitle("Gora на связи").setContentText("Защищённое подключение к вашему серверу").setCategory(Notification.CATEGORY_SERVICE)
            .addAction(Notification.Action.Builder(null,"Заблокировать",lock).build())
        open?.let {builder.setContentIntent(it)}
        return builder.build()
    }

    companion object {
        private const val CHANNEL="keepalive"
        private const val NOTIFICATION=7421
        private const val ACTION_LOCK="com.gora.mobile.action.LOCK_SESSION"
        @Volatile var running=false;private set
        /** Must be called while an activity is visible; background-start refusals (ForegroundServiceStartNotAllowedException) are swallowed. */
        fun start(context:Context) {
            if(running) return
            try {ContextCompat.startForegroundService(context,Intent(context,SessionKeepAliveService::class.java))}
            catch(failure:Exception) {Log.i("GoraOwner","keepalive start skipped ${failure.javaClass.simpleName}")}
        }
        fun stop(context:Context) {
            try {context.stopService(Intent(context,SessionKeepAliveService::class.java))} catch(_:Exception) {}
        }
    }
}
