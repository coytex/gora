package com.gora.mobile.native.push

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.obj
import com.gora.mobile.live.text
import com.gora.mobile.native.OwnerRuntime
import com.gora.mobile.native.storageKey
import com.gora.mobile.native.waiting.WaitingWatcher
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.UnifiedPush

/**
 * UnifiedPush registration: the distributor app (ntfy and the like) gives the phone an endpoint, the phone tells the server over its
 * session (`push.register`) when it is connected. The server never learns anything but that URL.
 */
object PushRegistration {
    private const val TAG = PushWake.TAG

    /** The session connected (also after every reconnect): make sure a distributor is in use and the server knows the endpoint. */
    fun onConnected(app: Application) {
        WaitingWatcher.io.execute {
            try {
                ensureConnector(app)
                val client = OwnerRuntime.peek()?.session?.client ?: return@execute
                sync(app, client)
            } catch (failure: Throwable) { Log.i(TAG, "connect sync failed ${failure.javaClass.simpleName}") }
        }
    }

    private fun ensureConnector(app: Application) {
        val saved = UnifiedPush.getSavedDistributor(app)
        if (saved == null) {
            UnifiedPush.tryUseCurrentOrDefaultDistributor(app) { ok -> if (ok) UnifiedPush.register(app) else Log.i(TAG, "no default distributor") }
        } else if (PushStore.endpoint(app) == null) UnifiedPush.register(app)
    }

    /** Tells the server the endpoint (or that there is none now). Needs a live client. */
    fun sync(app: Context, client: OwnerClient) {
        val endpoint = PushStore.endpoint(app)
        val identity = client.identity.storageKey()
        when (PushSync.plan(endpoint, PushStore.registered(app), PushStore.registeredFor(app), identity)) {
            PushSync.Action.NONE -> return
            PushSync.Action.FORGET_OTHER_SERVER -> { PushStore.setRegistered(app, null); Log.i(TAG, "registration of another server dropped"); return }
            PushSync.Action.UNREGISTER -> {
                client.call("push.unregister", JsonObject(emptyMap()), true)
                PushStore.setRegistered(app, null)
                Log.i(TAG, "unregistered at server")
                return
            }
            PushSync.Action.REGISTER -> {}
        }
        val answer = client.call("push.register", obj("endpoint" to text(endpoint!!)), true)
        val ok = (answer as? JsonObject)?.get("ok")?.jsonPrimitive?.booleanOrNull == true
        if (ok) { PushStore.setRegistered(app, endpoint, identity); PushStore.setFailure(app, null); Log.i(TAG, "registered at server") }
        else { val code = ((answer as? JsonObject)?.get("code") as? JsonPrimitive)?.contentOrNull ?: "refused"; PushStore.setFailure(app, "server:$code"); Log.i(TAG, "server refused endpoint code=$code") }
    }

    fun onNewEndpoint(app: Application, url: String) {
        PushStore.setEndpoint(app, url); PushStore.setFailure(app, null)
        Log.i(TAG, "endpoint received")
        val client = OwnerRuntime.peek()?.session?.client ?: return   // locked: the next connect tells the server
        WaitingWatcher.io.execute { try { sync(app, client) } catch (failure: Throwable) { Log.i(TAG, "sync failed ${failure.javaClass.simpleName}") } }
    }
    fun onFailed(app: Application, reason: FailedReason) { PushStore.setFailure(app, "connector:${reason.name}"); Log.i(TAG, "registration failed ${reason.name}") }
    fun onUnregistered(app: Application) {
        PushStore.setEndpoint(app, null)
        val client = OwnerRuntime.peek()?.session?.client ?: return
        WaitingWatcher.io.execute { try { sync(app, client) } catch (_: Throwable) {} }
    }

    /** «Отключить» is about to revoke this device: take the endpoint down at the server while the session still can. */
    fun beforeRevoke(app: Application, client: OwnerClient) {
        try { client.call("push.unregister", JsonObject(emptyMap()), true) } catch (_: Exception) {}
    }
    /** The enrollment was erased locally. */
    fun forget(app: Application) {
        try { UnifiedPush.unregister(app) } catch (_: Exception) {}
        PushStore.clear(app)
    }

    /** The settings row: JSON for JS. */
    fun stateJson(app: Context): String {
        val installed = UnifiedPush.getDistributors(app)
        val saved = UnifiedPush.getSavedDistributor(app)
        val label = saved?.let { try { app.packageManager.getApplicationLabel(app.packageManager.getApplicationInfo(it, 0)).toString() } catch (_: PackageManager.NameNotFoundException) { null } }
        return JsonObject(mapOf(
            "installed" to JsonPrimitive(installed.size),
            "distributor" to (if (saved == null) JsonNull else JsonPrimitive(label ?: saved)),
            "endpoint" to JsonPrimitive(PushStore.endpoint(app) != null),
            "server" to JsonPrimitive(PushStore.registered(app) != null && PushStore.registered(app) == PushStore.endpoint(app) &&
                OwnerRuntime.peek()?.session?.client?.identity?.storageKey().let { current -> current == null || current == PushStore.registeredFor(app) }),
            "failure" to (PushStore.failure(app)?.let { JsonPrimitive(it) } ?: JsonNull),
        )).toString()
    }

    /** «Выбрать»: the connector's own chooser over the installed distributors; [done] gets whether one was picked. */
    fun choose(activity: Activity, done: (Boolean) -> Unit) {
        UnifiedPush.tryPickDistributor(activity) { ok ->
            if (ok) { PushStore.setFailure(activity, null); UnifiedPush.register(activity.applicationContext) }
            done(ok)
        }
    }
    fun disable(app: Application) {
        try { UnifiedPush.unregister(app); UnifiedPush.removeDistributor(app) } catch (_: Exception) {}
        PushStore.setEndpoint(app, null); PushStore.setFailure(app, null)
        val client = OwnerRuntime.peek()?.session?.client ?: return
        WaitingWatcher.io.execute { try { sync(app, client) } catch (_: Throwable) {} }
    }
}
