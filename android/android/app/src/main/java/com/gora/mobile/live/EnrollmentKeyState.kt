package com.gora.mobile.live

/** Public metadata only; no private key bytes. Not persisted or logged. */
data class PendingEnrollmentKey(val wizardId:String,val keyId:String,val publicKey:String) {
    init {require(wizardId.isNotBlank() && keyId.isNotBlank() && publicKey.isNotBlank())}
    override fun toString()="PendingEnrollmentKey(<redacted>)"
}
internal data class PendingKeyTicket(val wizardId:String,val alias:String,val generation:Long) {
    override fun toString()="PendingKeyTicket(<redacted>)"
}
/** Owner's RAM boundary: active connection and pending enrollment never imply each other. */
internal class EnrollmentKeyState {
    private var active:String?=null
    private var candidate:PendingKeyTicket?=null
    private var ready:PendingEnrollmentKey?=null
    private var generation=0L
    val activeAlias:String? @Synchronized get()=active
    @Synchronized fun activate(alias:String) {require(alias.isNotBlank());active=alias;clearPending()}
    // Preserve pending metadata across explicit credential UI/foreground lock, as before.
    @Synchronized fun disconnected(){active=null}
    @Synchronized fun begin(wizardId:String,newAlias:()->String):PendingKeyTicket {
        require(wizardId.isNotBlank())
        val alias=candidate?.takeIf {it.wizardId==wizardId}?.alias ?: newAlias()
        require(alias.isNotBlank() && alias!=active)
        ready=null
        return PendingKeyTicket(wizardId,alias,++generation).also {candidate=it}
    }
    // Keystore lookup/generation happens outside this monitor; late callbacks cannot publish readiness.
    @Synchronized fun complete(ticket:PendingKeyTicket,publicKey:String):PendingEnrollmentKey? {
        if(candidate!=ticket) return null
        return PendingEnrollmentKey(ticket.wizardId,ticket.alias,publicKey).also {ready=it}
    }
    @Synchronized fun pendingFor(wizardId:String)=ready?.takeIf {it.wizardId==wizardId}
    @Synchronized fun requireAlias(expected:PendingEnrollmentKey):String {
        val pending=ready ?: throw ProtocolFailure("GENERATE_PHONE_KEY_FIRST")
        if(pending!=expected) throw ProtocolFailure("ENROLLMENT_KEY_CHANGED")
        val ticket=candidate ?: throw ProtocolFailure("GENERATE_PHONE_KEY_FIRST")
        if(ticket.wizardId!=pending.wizardId || ticket.alias!=pending.keyId) throw ProtocolFailure("ENROLLMENT_KEY_CHANGED")
        return ticket.alias
    }
    @Synchronized fun verifyPublicKey(expected:PendingEnrollmentKey,actual:String) {
        requireAlias(expected)
        if(actual!=expected.publicKey) throw ProtocolFailure("ENROLLMENT_KEY_CHANGED")
    }
    @Synchronized fun consume(expected:PendingEnrollmentKey) {val alias=requireAlias(expected);clearPending();active=alias}
    @Synchronized fun clearPending(){candidate=null;ready=null;generation++}
}
