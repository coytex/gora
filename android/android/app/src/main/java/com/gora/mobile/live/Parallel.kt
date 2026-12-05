package com.gora.mobile.live

import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Independent server reads that used to run one after another (catalog, saved providers, the chat, its transcript page and head) now run
 * side by side, each with its own deadline: an opening screen waits for the slowest of them, not for their sum, and a read that only decorates the
 * screen can be given up without failing the rest. Plain threads (the owner's worker is single and must not be borrowed).
 */
/** Failure code of an opening conversation that a newer request replaced: not an error to show, the newer one answers the person. */
const val OPEN_SUPERSEDED = "OPEN_SUPERSEDED"
object Parallel {
    private val pool by lazy { Executors.newCachedThreadPool { Thread(it, "gora-parallel").apply { isDaemon = true } } }
    fun <T> async(block: () -> T): Future<T> = pool.submit(Callable { block() })
    /**
     * The result of [future], or the failure it ended with (a [ProtocolFailure] stays one). Waiting longer than [timeoutMs] gives up with
     * NETWORK_UNCERTAIN (a timeout) and cancels the read.
     */
    fun <T> await(future: Future<T>, timeoutMs: Long): T {
        try {
            return future.get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (failure: ExecutionException) {
            throw failure.cause ?: failure
        } catch (_: TimeoutException) {
            future.cancel(true)
            throw ProtocolFailure("NETWORK_UNCERTAIN", TIMED_OUT)
        } catch (interrupted: InterruptedException) {
            future.cancel(true)
            Thread.currentThread().interrupt()
            throw interrupted
        }
    }
    /**
     * [await] for an opening conversation: looks at [cancelled] every 100 ms and gives the read up (cancelling it) with [OPEN_SUPERSEDED] as soon as the
     * person has asked for another conversation, so the owner's worker is free for it at once instead of after this read's own deadline.
     * [cancelRead] false: a read that other opens share (the catalog) is only waited for, never cancelled by giving up on it.
     */
    fun <T> awaitUnless(future: Future<T>, timeoutMs: Long, cancelled: () -> Boolean, cancelRead: Boolean = true): T {
        val end = System.nanoTime() + timeoutMs * 1_000_000
        while (true) {
            if (cancelled()) { if (cancelRead) future.cancel(true); throw ProtocolFailure(OPEN_SUPERSEDED) }
            val leftMs = (end - System.nanoTime()) / 1_000_000
            try {
                return future.get(maxOf(1L, minOf(100L, leftMs)), TimeUnit.MILLISECONDS)
            } catch (failure: ExecutionException) {
                throw failure.cause ?: failure
            } catch (_: TimeoutException) {
                if (leftMs <= 100) { if (cancelRead) future.cancel(true); throw ProtocolFailure("NETWORK_UNCERTAIN", TIMED_OUT) }
            } catch (interrupted: InterruptedException) {
                future.cancel(true)
                Thread.currentThread().interrupt()
                throw interrupted
            }
        }
    }
    /** [await] that never throws: null on any failure or timeout (a read the screen can do without). */
    fun <T> awaitOrNull(future: Future<T>, timeoutMs: Long): T? = try { await(future, timeoutMs) } catch (_: Exception) { null }
}
