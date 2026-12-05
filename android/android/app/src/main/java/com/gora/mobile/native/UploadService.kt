package com.gora.mobile.native

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.content.ContextCompat

/** Foreground service («Загрузки», dataSync) that keeps the process alive while FileUploads has work; stops itself when the queue is empty. */
class UploadService : Service() {
    private val main=Handler(Looper.getMainLooper())
    private var lastNotify=0L
    private val listener:()->Unit={main.post {refresh()}}
    private val uploads get()=FileUploads.get(this)

    override fun onBind(intent:Intent?):IBinder? = null
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
        val manager=getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL,"Загрузки",NotificationManager.IMPORTANCE_LOW).apply {setShowBadge(false)})
        try {
            startForeground(NOTIFICATION,build(),ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } catch(_:Exception) {stopSelf();return START_NOT_STICKY}
        uploads.removeListener(listener);uploads.addListener(listener)
        if(!uploads.hasActive()) {stopForeground(STOP_FOREGROUND_REMOVE);stopSelf()}
        return START_NOT_STICKY
    }
    override fun onDestroy() {uploads.removeListener(listener);super.onDestroy()}

    private fun refresh() {
        if(!uploads.hasActive()) {uploads.removeListener(listener);stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();return}
        val now=System.currentTimeMillis()
        if(now-lastNotify<700) return
        lastNotify=now
        try {getSystemService(NotificationManager::class.java).notify(NOTIFICATION,build())} catch(_:Exception) {}
    }
    private fun build():Notification {
        val summary=uploads.summary()
        val total=summary.active+summary.finished+summary.failed
        val open=packageManager.getLaunchIntentForPackage(packageName)?.let {PendingIntent.getActivity(this,0,it,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)}
        val builder=Notification.Builder(this,CHANNEL).setSmallIcon(com.gora.mobile.R.drawable.ic_stat_gora).setOnlyAlertOnce(true).setOngoing(true)
            .setContentTitle("Загрузка в Гору").setContentText("Файлов: ${summary.finished + summary.failed} из $total · ${summary.percent}%")
            .setProgress(100,summary.percent,summary.active>0 && summary.percent==0)
        if(summary.failed>0) builder.setSubText("Ошибок: ${summary.failed}")
        open?.let {builder.setContentIntent(it)}
        return builder.build()
    }

    companion object {
        private const val CHANNEL="uploads"
        private const val NOTIFICATION=7420
        fun start(context:Context) {
            try {ContextCompat.startForegroundService(context,Intent(context,UploadService::class.java))} catch(_:Exception) {/* uploads still run in the process */}
        }
    }
}
