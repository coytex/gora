package com.gora.mobile.native

import org.junit.Assert.*
import org.junit.Test
import java.net.BindException
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class OAuthLoopbackTest {
    @Test fun readsCodeAndStateFromTheRequestLine() {
        val callback = OAuthLoopback.parseRequestLine("GET /callback?code=abc%20d&state=s1 HTTP/1.1")!!
        assertEquals("abc d", callback.code)
        assertEquals("s1", callback.state)
        assertNull(callback.error)
    }
    @Test fun anErrorWithoutCodeIsStillACallback() {
        val callback = OAuthLoopback.parseRequestLine("GET /callback?error=access_denied&state=s1 HTTP/1.1")!!
        assertEquals("access_denied", callback.error)
        assertNull(callback.code)
    }
    @Test fun otherPathsAndIncompleteQueriesAreIgnored() {
        assertNull(OAuthLoopback.parseRequestLine("GET /favicon.ico HTTP/1.1"))
        assertNull(OAuthLoopback.parseRequestLine("GET /callback HTTP/1.1"))
        assertNull(OAuthLoopback.parseRequestLine("GET /callback?code=only HTTP/1.1"))
        assertNull(OAuthLoopback.parseRequestLine("POST /callback?code=a&state=b HTTP/1.1"))
    }
    @Test fun aBusyPortFailsToStart() {
        ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1")).use { held ->
            val loopback = OAuthLoopback(held.localPort)
            try { loopback.start(); fail("bound a port that is taken") } catch (_: BindException) {}
        }
    }
    @Test fun receivesTheBrowserReturnAndAnswersWithAPage() {
        val free = ServerSocket(0).use { it.localPort }
        val loopback = OAuthLoopback(free)
        loopback.start()
        val pool = Executors.newSingleThreadExecutor()
        try {
            val waiting = pool.submit<OAuthLoopback.Callback?> { loopback.await(5000) }
            val connection = URL("http://127.0.0.1:$free/callback?code=C&state=S").openConnection() as HttpURLConnection
            assertEquals(200, connection.responseCode)
            assertTrue(connection.inputStream.readBytes().toString(Charsets.UTF_8).contains("Gora"))
            val callback = waiting.get(5, TimeUnit.SECONDS)!!
            assertEquals("C", callback.code)
            assertEquals("S", callback.state)
        } finally { loopback.stop(); pool.shutdownNow() }
    }
    @Test fun stoppingEndsTheWaitAndTimeoutGivesNull() {
        val free = ServerSocket(0).use { it.localPort }
        val loopback = OAuthLoopback(free)
        loopback.start()
        assertNull(loopback.await(150))
        loopback.stop()
        assertNull(loopback.await(150))
    }
}
