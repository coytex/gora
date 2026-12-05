package com.gora.mobile.native.push

import android.content.Context

/** What the phone remembers about push: the endpoint the distributor gave, the one the server was told, the last failure, a held night notification. */
object PushStore {
    private const val PREFS = "gora_push"
    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun endpoint(context: Context): String? = prefs(context).getString("endpoint", null)
    fun setEndpoint(context: Context, url: String?) { prefs(context).edit().apply { if (url == null) remove("endpoint") else putString("endpoint", url) }.apply() }
    /** The endpoint the server has registered for this device (null: nothing). */
    fun registered(context: Context): String? = prefs(context).getString("registered", null)
    /** [identity]: the server identity (storageKey) the registration was made on; null clears both. B-04: a registration is only valid for the server that took it. */
    fun setRegistered(context: Context, url: String?, identity: String? = null) {
        prefs(context).edit().apply { if (url == null) { remove("registered"); remove("registeredFor") } else { putString("registered", url); if (identity == null) remove("registeredFor") else putString("registeredFor", identity) } }.apply()
    }
    fun registeredFor(context: Context): String? = prefs(context).getString("registeredFor", null)
    fun failure(context: Context): String? = prefs(context).getString("failure", null)
    fun setFailure(context: Context, code: String?) { prefs(context).edit().apply { if (code == null) remove("failure") else putString("failure", code) }.apply() }
    fun heldUntil(context: Context): Long = prefs(context).getLong("heldUntil", 0L)
    fun setHeldUntil(context: Context, atMs: Long) { prefs(context).edit().apply { if (atMs <= 0L) remove("heldUntil") else putLong("heldUntil", atMs) }.apply() }
    fun clear(context: Context) { prefs(context).edit().clear().apply() }
}
