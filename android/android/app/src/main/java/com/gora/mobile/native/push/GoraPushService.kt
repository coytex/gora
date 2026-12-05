package com.gora.mobile.native.push

import android.app.Application
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/** The UnifiedPush connector's service: events from the distributor app. The message body carries nothing readable and is not looked at. */
class GoraPushService : PushService() {
    private val app get() = applicationContext as Application
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) { PushRegistration.onNewEndpoint(app, endpoint.url) }
    override fun onMessage(message: PushMessage, instance: String) { PushWake.handle(applicationContext) }
    override fun onRegistrationFailed(reason: FailedReason, instance: String) { PushRegistration.onFailed(app, reason) }
    override fun onUnregistered(instance: String) { PushRegistration.onUnregistered(app) }
}
