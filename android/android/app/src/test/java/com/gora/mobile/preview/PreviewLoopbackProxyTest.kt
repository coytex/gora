package com.gora.mobile.preview

import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * The preview proxy against a fake upstream (a plain ServerSocket standing for the tunnel's end): the host check, the path rules, the headers it sets
 * and drops, the byte channel of a WebSocket, the secret that changes when the proxy is closed (lock) and the lease. No emulator is needed.
 */
class PreviewLoopbackProxyTest {
    private val token = "tok_SECRET_device_token_123"
    private lateinit var upstream: ServerSocket
    private val heads = CopyOnWriteArrayList<String>()
    private val blocked = CopyOnWriteArrayList<String>()
    @Volatile private var reply: (String) -> ByteArray = { _ -> "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: keep-alive\r\nContent-Length: 2\r\n\r\nhi".toByteArray() }
    @Volatile private var tunnelPort = 0
    @Volatile private var unavailable = false
    private lateinit var proxy: PreviewLoopbackProxy
    private val now = AtomicLong(1_000)

    @Before fun setUp() {
        upstream = ServerSocket(0, 20, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)))
        tunnelPort = upstream.localPort
        Thread {
            while (!upstream.isClosed) {
                val socket = try { upstream.accept() } catch (_: Exception) { return@Thread }
                Thread { serve(socket) }.apply { isDaemon = true }.start()
            }
        }.apply { isDaemon = true }.start()
        proxy = PreviewLoopbackProxy({ if (unavailable) throw PreviewUnavailable("tunnel-closed") else PreviewUpstream(tunnelPort, token) }, { blocked.add(it) }, 60_000, { now.get() })
    }
    @After fun tearDown() { proxy.close(); upstream.close() }

    private fun serve(socket: Socket) {
        try {
            val input = socket.getInputStream()
            val bytes = ByteArrayOutputStream()
            var state = 0
            while (state < 4) {
                val next = input.read(); if (next < 0) return
                bytes.write(next)
                state = when { next == 13 && (state == 0 || state == 2) -> state + 1; next == 10 && (state == 1 || state == 3) -> state + 1; else -> 0 }
            }
            val head = String(bytes.toByteArray(), Charsets.ISO_8859_1)
            heads.add(head)
            val out = socket.getOutputStream()
            out.write(reply(head)); out.flush()
            if (head.contains("Upgrade: websocket", ignoreCase = true)) {
                // an echo channel: what arrives is sent back in upper case until the client closes
                val buffer = ByteArray(1024)
                while (true) { val count = input.read(buffer); if (count < 0) break; out.write(String(buffer, 0, count).uppercase().toByteArray()); out.flush() }
            }
        } catch (_: Exception) {} finally { try { socket.close() } catch (_: Exception) {} }
    }

    private fun parse(origin: String): Pair<String, Int> = origin.removePrefix("http://").let { it.substringBefore(':') to it.substringAfter(':').toInt() }
    private fun raw(port: Int, request: String): String {
        Socket(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), port).use { socket ->
            socket.soTimeout = 5_000
            socket.getOutputStream().apply { write(request.toByteArray(Charsets.ISO_8859_1)); flush() }
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(4096)
            try { while (true) { val count = socket.getInputStream().read(buffer); if (count < 0) break; out.write(buffer, 0, count) } } catch (_: java.net.SocketTimeoutException) {}
            return String(out.toByteArray(), Charsets.ISO_8859_1)
        }
    }
    /** The host of a site (`p<site port>-<secret>.localhost:<port>`) of the proxy that is open. */
    private fun siteHost(sitePort: Int = 5173): Pair<String, Int> { val (name, port) = parse(proxy.open()); return "p$sitePort${name.removePrefix("p")}:$port" to port }
    private fun get(path: String, host: String? = null, extra: String = "", sitePort: Int = 5173): String {
        val (own, port) = siteHost(sitePort)
        return raw(port, "GET $path HTTP/1.1\r\nHost: ${host ?: own}\r\n$extra\r\n")
    }
    private fun status(response: String) = response.substringBefore("\r\n").split(' ')[1].toInt()

    @Test fun listensOnLoopbackWithTheSecretInTheHostName() {
        val origin = proxy.open()
        assertTrue(origin, Regex("http://p-[a-z2-7]{26}\\.localhost:\\d+").matches(origin))
        assertTrue(proxy.originFor(5173), Regex("http://p5173-[a-z2-7]{26}\\.localhost:\\d+").matches(proxy.originFor(5173)))
        assertTrue(proxy.isOpen)
    }

    @Test fun aForeignHostIsRefusedAndNothingReachesTheServer() {
        val (_, port) = parse(proxy.open())
        val own = siteHost().first
        for (host in listOf("evil.example:$port", "127.0.0.1:$port", "localhost:$port", "p5173-aaaaaaaaaaaaaaaaaaaaaaaaaa.localhost:$port", own.replace(":$port", ":1"),
            "p-${own.substringAfter('-')}", "p0-${own.substringAfter('-')}", "p70000-${own.substringAfter('-')}", "x$own", "$own.evil.example")) {
            val response = raw(port, "GET /preview/5173/ HTTP/1.1\r\nHost: $host\r\n\r\n")
            assertEquals(host, 403, status(response))
        }
        assertEquals(403, status(raw(port, "GET /preview/5173/ HTTP/1.0\r\n\r\n")))
        assertTrue(heads.isEmpty())
    }

    @Test fun everyPathIsForcedUnderThePreviewPrefixOfTheHostsPort() {
        // the page is at the root of its own origin; the server only ever sees /preview/<port of the host>/...
        for ((path, wanted) in listOf("/" to "/preview/5173/", "/@vite/client" to "/preview/5173/@vite/client", "/trpc/projects.list" to "/preview/5173/trpc/projects.list",
            "/files/raw?path=/etc/passwd" to "/preview/5173/files/raw?path=/etc/passwd", "/preview/9999/x" to "/preview/5173/preview/9999/x")) {
            heads.clear()
            assertEquals(path, 200, status(get(path)))
            assertTrue(heads.single(), heads.single().startsWith("GET $wanted HTTP/1.1\r\n"))
        }
        heads.clear()
        assertEquals(200, status(get("/a", sitePort = 3000)))
        assertTrue(heads.single().startsWith("GET /preview/3000/a HTTP/1.1\r\n"))
    }

    @Test fun malformedPathsAreRefused() {
        for (path in listOf("/../../trpc/x", "/%2e%2e/secret", "/%2E%2e/secret", "/a%2fb", "/a%5cb", "/a\\b", "/./x", "/a/../b", "//evil.example/x"))
            assertEquals(path, 400, status(get(path)))
        assertEquals(400, status(get("http://evil.example/")))
        assertTrue(heads.isEmpty())
    }

    @Test fun setsTheAuthorisationHereAndCarriesThePagesOwnForTheSite() {
        val response = get("/app?x=1", extra = "Authorization: Bearer page-own\r\nx-gora-preview-authorization: Bearer page-forged\r\nX-Gora-Protocol-Version: 9\r\nx-gora-preview-mode: prefix\r\nCookie: a=b\r\nConnection: keep-alive\r\n")
        assertEquals(200, status(response)); assertTrue(response.endsWith("hi"))
        val head = heads.single()
        assertTrue(head, head.startsWith("GET /preview/5173/app?x=1 HTTP/1.1\r\n"))
        assertTrue(head, head.contains("\r\nAuthorization: Bearer $token\r\n"))
        assertFalse(head, head.contains("page-forged"))
        assertEquals(1, Regex("(?im)^authorization:").findAll(head).count())
        assertTrue(head, head.contains("x-gora-preview-authorization: Bearer page-own\r\n"))
        assertEquals(1, Regex("(?im)^x-gora-preview-authorization:").findAll(head).count())
        assertTrue(head.contains("X-Gora-Protocol-Version: 1\r\n")); assertFalse(head.contains("Version: 9"))
        assertEquals(1, Regex("(?i)x-gora-preview-mode:").findAll(head).count()); assertTrue(head.contains("x-gora-preview-mode: root\r\n"))
        assertTrue(head.contains("Host: 127.0.0.1:$tunnelPort\r\n"))
        assertTrue(head.contains("Cookie: a=b\r\n"))
        assertTrue(head.contains("Connection: close\r\n")); assertFalse(head.contains("keep-alive"))
    }

    @Test fun theResponseIsClosedAndTurnsTheCameraMicrophoneAndLocationOff() {
        val response = get("/")
        assertTrue(response, response.contains("Permissions-Policy: camera=(), microphone=(), geolocation=()"))
        assertTrue(response.contains("Connection: close")); assertFalse(response.contains("keep-alive"))
        assertTrue(response.contains("Content-Type: text/html"))
    }

    @Test fun theTokenNeverReachesThePageOrTheJsFacingStrings() {
        val origin = proxy.open()
        assertFalse(origin.contains(token)); assertFalse(PreviewUpstream(1234, token).toString().contains(token))
        assertFalse(com.gora.mobile.native.PreviewBridge.openJson(origin).contains(token))
        assertEquals("""{"base":"$origin"}""", com.gora.mobile.native.PreviewBridge.openJson(origin))
        val answers = listOf(get("/"), get("/trpc/x"), get("/", host = "evil.example"))
        answers.forEach { assertFalse(it.contains(token)) }
    }

    @Test fun aWebSocketIsAByteChannelWithTheAuthorisationSetHere() {
        reply = { _ -> "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n".toByteArray() }
        val (own, port) = siteHost()
        Socket(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), port).use { socket ->
            socket.soTimeout = 5_000
            val out = socket.getOutputStream(); val input = socket.getInputStream()
            out.write("GET /?token=x HTTP/1.1\r\nHost: $own\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\nAuthorization: Bearer forged\r\n\r\n".toByteArray()); out.flush()
            val head = StringBuilder()
            while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
            assertTrue(head.toString(), head.startsWith("HTTP/1.1 101"))
            out.write("hello".toByteArray()); out.flush()
            val echoed = ByteArray(5); var read = 0
            while (read < 5) { val count = input.read(echoed, read, 5 - read); if (count < 0) break; read += count }
            assertEquals("HELLO", String(echoed, 0, read))
        }
        val seen = heads.single()
        assertTrue(seen, seen.contains("\r\nAuthorization: Bearer $token")); assertTrue(seen, seen.contains("x-gora-preview-authorization: Bearer forged"))
        assertTrue(seen.contains("Upgrade: websocket")); assertTrue(seen.contains("Connection: Upgrade"))
        assertTrue(seen.startsWith("GET /preview/5173/?token=x HTTP/1.1")); assertTrue(seen.contains("x-gora-preview-mode: root"))
    }

    @Test fun theSecretChangesWhenTheProxyIsClosedAsOnLock() {
        val first = proxy.open(); val (firstName, _) = parse(first); val firstHost = "p5173${firstName.removePrefix("p")}"
        assertEquals(first, proxy.open())
        proxy.close()
        assertFalse(proxy.isOpen); assertEquals("", proxy.origin)
        val second = proxy.open(); val (secondName, secondPort) = parse(second)
        assertNotEquals(firstName, secondName)
        // the old host name is a foreign host for the new listener
        assertEquals(403, status(raw(secondPort, "GET / HTTP/1.1\r\nHost: $firstHost:$secondPort\r\n\r\n")))
        assertTrue(heads.isEmpty())
    }

    @Test fun closingDropsOpenConnections() {
        reply = { _ -> "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n".toByteArray() }
        val (own, port) = siteHost()
        val socket = Socket(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), port)
        socket.soTimeout = 5_000
        socket.getOutputStream().apply { write("GET / HTTP/1.1\r\nHost: $own\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n".toByteArray()); flush() }
        val input = socket.getInputStream()
        val head = StringBuilder(); while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
        proxy.close()
        val end = try { input.read() } catch (_: Exception) { -1 }
        assertEquals(-1, end)
        socket.close()
    }

    @Test fun aClosedTunnelGivesACalm502() {
        unavailable = true
        val response = get("/")
        assertEquals(502, status(response)); assertTrue(response.contains("X-Gora-Preview-Error: tunnel-closed"))
        assertFalse(response.contains("Exception"))
        assertTrue(heads.isEmpty())
    }

    @Test fun theTunnelPortIsAskedForOnEveryConnection() {
        assertEquals(200, status(get("/")))
        val other = ServerSocket(0, 5, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)))
        val seen = CountDownLatch(1)
        Thread { try { other.accept().use { it.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nx".toByteArray()); seen.countDown(); Thread.sleep(200) } } catch (_: Exception) {} }.apply { isDaemon = true }.start()
        tunnelPort = other.localPort // the tunnel was rebuilt on another port
        val response = get("/")
        assertTrue(seen.await(2, TimeUnit.SECONDS)); assertEquals(200, status(response)); assertTrue(response.endsWith("x"))
        other.close()
    }

    @Test fun aNavigationToADownloadIsAnswered204AndReported() {
        reply = { _ -> "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Disposition: attachment; filename=a.zip\r\n\r\nPK".toByteArray() }
        val response = get("/a.zip", extra = "Sec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n")
        assertEquals(204, status(response)); assertFalse(response.contains("PK"))
        assertEquals(listOf("download"), blocked.toList())
    }

    @Test fun aScriptFetchOfAFileIsNotABlockedDownload() {
        reply = { _ -> "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment\r\n\r\nPK".toByteArray() }
        val response = get("/data.bin", extra = "Sec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\n")
        assertEquals(200, status(response)); assertTrue(response.endsWith("PK")); assertTrue(blocked.isEmpty())
    }

    @Test fun theLeaseClosesTheProxyAfterSixtySecondsWithoutRenewal() {
        proxy.open()
        now.addAndGet(59_000); proxy.sweep(); assertTrue(proxy.isOpen)
        proxy.open() // renewed
        now.addAndGet(59_000); proxy.sweep(); assertTrue(proxy.isOpen)
        now.addAndGet(2_000); proxy.sweep(); assertFalse(proxy.isOpen)
    }
}
