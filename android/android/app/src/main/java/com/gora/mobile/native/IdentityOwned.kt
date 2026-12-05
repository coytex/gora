package com.gora.mobile.native

import com.gora.mobile.live.BoundIdentity

/** One string for a server + profile + device identity, used to tie stored data to the account that created it. */
fun BoundIdentity.storageKey(): String = listOf(serverId, profileId, deviceId).joinToString("|") { it.replace("%", "%25").replace("|", "%7C") }

/**
 * A store whose contents belong to ONE identity (media cache, files cache, ...): [bind] on every connect wipes the contents when
 * the owner is another identity or unknown (data from before the binding existed), [clear] wipes on forget/revoke. Pure: the
 * marker and the wipe are passed in (JVM-tested).
 */
class IdentityOwned(private val read: () -> String?, private val write: (String?) -> Unit, private val wipe: () -> Unit) {
    /** True when the contents were wiped. */
    @Synchronized fun bind(identity: BoundIdentity): Boolean {
        val key = identity.storageKey()
        val owner = read()
        if (owner == key) return false
        wipe(); write(key)
        return true
    }
    @Synchronized fun clear() { wipe(); write(null) }
}
