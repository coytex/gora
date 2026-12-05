package com.gora.mobile.native.calendarsync

import android.app.job.JobParameters
import android.app.job.JobService
import java.util.concurrent.TimeUnit

/**
 * Background side of the reminder ⇄ calendar sync: the periodic job (15 min, persisted) and the content-trigger job (Events changed,
 * also when the app process is gone). Without a live owner session the pass only queues phone changes (Gora is updated on the next
 * connect); with one it also flushes and, for the periodic job, pulls Gora's reminders.
 */
class CalendarSyncJobService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val app = applicationContext
        if (!CalendarSync.enabled(app)) return false
        val content = CalendarSync.isContentJob(params.jobId)
        Thread({
            try { CalendarSync.request(app, if (content) CalendarSync.SCOPE_PHONE else CalendarSync.SCOPE_FULL, if (content) "content-job" else "periodic-job").get(5, TimeUnit.MINUTES) }
            catch (_: Exception) {}
            finally {
                if (content) CalendarSync.scheduleContentJob(app) else CalendarSync.scheduleJobs(app)
                jobFinished(params, false)
            }
        }, "gora-calendar-job").start()
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean = false
}
