package com.gora.mobile.live

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.Executors

class ForegroundGateTest {
    @Test fun workerCapturedBeforeLockCannotRepublishSecretAfterForegroundReturn() {
        val gate=ForegroundGate("secret history");val old=gate.token
        val captured=CountDownLatch(1);val resume=CountDownLatch(1)
        val executor=Executors.newSingleThreadExecutor()
        try {
            val worker=executor.submit<Boolean> {assertTrue(gate.valid(old));captured.countDown();assertTrue(resume.await(3,TimeUnit.SECONDS));gate.publish(old,"secret history")}
            assertTrue(captured.await(3,TimeUnit.SECONDS));gate.lock("LOCKED");gate.resume();resume.countDown()
            assertFalse(worker.get(3,TimeUnit.SECONDS));assertNull(gate.view(old));assertEquals("LOCKED",gate.view(gate.token))
        } finally {resume.countDown();executor.shutdownNow()}
    }
    @Test fun oldCompletionCannotClearOrReplaceNewSessionState() {
        val gate=ForegroundGate("old");val old=gate.token;gate.lock("LOCKED");gate.resume();val fresh=gate.token
        assertTrue(gate.publish(fresh,"new profile"));assertFalse(gate.publish(old,"old profile"))
        assertEquals("new profile",gate.view(fresh))
    }
    @Test fun lockSerializesWithValidationAndValueReplacement() {
        val gate=ForegroundGate("private");val token=gate.token
        val inUpdate=CountDownLatch(1);val release=CountDownLatch(1);val attempted=CountDownLatch(1);val locked=CountDownLatch(1)
        val threads=Executors.newFixedThreadPool(2)
        try {
            val writer=threads.submit {gate.update(token){inUpdate.countDown();assertTrue(release.await(3,TimeUnit.SECONDS));"late private"}}
            assertTrue(inUpdate.await(3,TimeUnit.SECONDS))
            val locker=threads.submit {attempted.countDown();gate.lock("LOCKED");gate.resume();locked.countDown()}
            assertTrue(attempted.await(3,TimeUnit.SECONDS));assertFalse(locked.await(100,TimeUnit.MILLISECONDS))
            release.countDown();writer.get(3,TimeUnit.SECONDS);locker.get(3,TimeUnit.SECONDS)
            assertEquals("LOCKED",gate.view(gate.token));assertNull(gate.view(token))
        } finally {release.countDown();threads.shutdownNow()}
    }

}
