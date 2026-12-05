package com.gora.mobile.native.push

/** B-04: what `sync` does with the server, from the endpoint, the stored registration and WHICH server took it (pure, JVM-tested). */
object PushSync {
    enum class Action { NONE, REGISTER, UNREGISTER, FORGET_OTHER_SERVER }

    /**
     * [registeredFor]: the identity of the server that holds [registered] (null for a registration made before it was recorded, which is
     * treated as foreign). A registration of another server is never reused as "already registered" here, and it cannot be unregistered here.
     */
    fun plan(endpoint: String?, registered: String?, registeredFor: String?, identity: String): Action {
        val foreign = registered != null && registeredFor != identity
        if (foreign) return if (endpoint == null) Action.FORGET_OTHER_SERVER else Action.REGISTER
        if (endpoint == registered) return Action.NONE
        return if (endpoint == null) Action.UNREGISTER else Action.REGISTER
    }
}
