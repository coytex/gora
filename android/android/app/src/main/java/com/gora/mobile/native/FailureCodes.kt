package com.gora.mobile.native

import com.gora.mobile.live.ProtocolFailure
import java.io.IOException
import java.util.concurrent.TimeoutException

/**
 * Maps a failure that is not already a [ProtocolFailure] to the code JS understands. The old catch-all turned every plain exception
 * (an SSH tunnel that could not open because the network was off, an EOF on the forwarded socket) into
 * CONNECTION_KEY_OR_STORAGE_FAILED, which the phone then treated like a broken key: lock screen, PIN, «Подключить заново».
 * Only a real key/storage problem keeps that code; a dead network is NETWORK_UNCERTAIN (retryable, never a lock).
 * No message text is read for anything but the SSH library's own words for «host key» / «authentication» failures.
 */
object FailureCodes {
    private fun chain(failure:Throwable):List<Throwable> {
        val seen=ArrayList<Throwable>();var next:Throwable?=failure
        while(next!=null && seen.none {it===next} && seen.size<12) {seen.add(next);next=next.cause}
        return seen
    }
    /** The Keystore wants a fresh user authentication (the 30 s window lapsed): a prompt can fix it, a retry cannot. */
    fun needsAuth(failure:Throwable)=chain(failure).any {it.javaClass.simpleName=="UserNotAuthenticatedException"}
    private fun keyBroken(failure:Throwable)=chain(failure).any {it.javaClass.simpleName in setOf("KeyPermanentlyInvalidatedException","InvalidKeyException","KeyStoreException","UnrecoverableKeyException")}
    /** SSH-level refusals that a retry will not fix: the pinned host key changed, or the server no longer accepts this device key. */
    private fun sshRefused(failure:Throwable)=chain(failure).any {
        it.javaClass.simpleName=="JSchException" && Regex("hostkey|auth fail|auth cancel|userauth",RegexOption.IGNORE_CASE).containsMatchIn(it.message.orEmpty())
    }
    fun isNetwork(failure:Throwable):Boolean {
        if(needsAuth(failure) || keyBroken(failure) || sshRefused(failure)) return false
        return chain(failure).any {it is IOException || it is TimeoutException || it.javaClass.simpleName=="JSchException"} ||
            // PinnedSshTunnel's own wrapper when the original cause is unknown (older builds, tests).
            failure is IllegalStateException && failure.message.orEmpty().startsWith("SSH connection")
    }
    /**
     * A server answer this phone could not read (a missing or odd field that slipped past the decoders: kotlinx.serialization, a cast, a
     * missing map key, a number). It is a DECODE problem of that one answer — never a broken key or storage (2026-12-02: such answers were
     * reported as «Не удалось открыть защищённое подключение» and locked the open of half the conversations).
     */
    fun isDecode(failure:Throwable)=chain(failure).any {it is kotlinx.serialization.SerializationException || it is NoSuchElementException || it is ClassCastException ||
        it is NumberFormatException || it is IndexOutOfBoundsException || it is NullPointerException || it is ArithmeticException}
    /** Code for any failure of a native operation. */
    fun codeOf(failure:Throwable):String = when {
        failure is ProtocolFailure->failure.code
        needsAuth(failure)->"LOCKED"
        isNetwork(failure)->"NETWORK_UNCERTAIN"
        isDecode(failure)->"DECODE_UNEXPECTED"
        else->"CONNECTION_KEY_OR_STORAGE_FAILED"
    }
}
