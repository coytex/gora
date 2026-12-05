package com.gora.mobile.preview

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Where one connection of the proxy goes: the CURRENT port of the SSH tunnel (it changes at every reconnect, so it is asked for on every
 * connection) and the device token. The token exists only in native code: it is never part of a URL, of an event or of a string that JS sees.
 */
class PreviewUpstream(val port: Int, private val token: String) {
    init { require(port in 1..65535) }
    internal fun authorization() = "Bearer $token"
    override fun toString() = "PreviewUpstream(port=$port)"
}

/** The tunnel is closed or the app is locked: the proxy answers a calm 502 page instead of a raw error. */
class PreviewUnavailable(val code: String) : IOException("preview upstream unavailable: $code")

/**
 * The loopback proxy of «Превью» (area B 0.7, the spike verdict of 00-architecture): a site opens in a WebView at the ROOT of its own origin,
 * `http://p<site port>-<secret>.localhost:<port>/` (like the desktop proxy: `/@vite/client`, `/_next/...`, root-relative links and fetches of the page
 * work as they are), and the proxy forces every path under `/preview/<site port>/` of gora-server, adds the device authorisation and passes the
 * bytes through the pinned SSH tunnel. Rules (all covered by PreviewLoopbackProxyTest):
 *  1. listens on 127.0.0.1 only, a random port per start;
 *  2. the secret is a label of the host name (130 random bits) next to the site port; a request with another `Host` gets 403, so another app on
 *     the phone and a DNS rebinding page reach nothing; the secret is new at every start, so it changes when the proxy is closed on lock;
 *  3. whatever the page asks for, the upstream path is `/preview/<site port of the host>` + the path, so nothing but the preview of that port is
 *     reachable (a malformed path is 400: `..`, encoded dots/slashes, absolute-form); the server's other routes cannot be named;
 *  4. `Authorization`, `X-Gora-Protocol-Version` and `x-gora-preview-mode: root` (the server then leaves paths and HTML alone) are set here; those of the page are dropped,
 *     except the page's own `Authorization`, which rides in `x-gora-preview-authorization` and the server restores it for the site only
 *     (apps that keep a Bearer token in the page otherwise got 401 on every request after login);
 *  5. a lease (renewed by [open]) closes the proxy 60 s after the last renewal.
 * A WebSocket (Vite HMR) is the same byte channel after the `101`. Every other request is one request per connection (`Connection: close`),
 * which keeps the rewritten head the only head the server ever sees on that connection.
 * Responses get `Permissions-Policy` that turns the camera, microphone and location of the page off, and a navigation to a download is
 * answered with 204 (the page stays where it is) and reported through [onBlocked] («Скачивание в превью не поддерживается»).
 */
class PreviewLoopbackProxy(
    private val upstream: () -> PreviewUpstream,
    private val onBlocked: (String) -> Unit = {},
    private val leaseMs: Long = 60_000,
    private val clock: () -> Long = System::currentTimeMillis,
) : Closeable {
    private val random = SecureRandom()
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    private val pool = Executors.newCachedThreadPool { runnable -> Thread(runnable, "gora-preview-proxy").apply { isDaemon = true } }
    private var server: ServerSocket? = null
    private var sweeper: ScheduledExecutorService? = null
    private var sweeping: ScheduledFuture<*>? = null
    @Volatile private var secret = ""
    @Volatile private var leaseAt = 0L
    @Volatile private var hostLabel = ByteArray(0)

    val isOpen get() = server?.isClosed == false
    /** `http://p-<secret>.localhost:<port>` while open; the page URL is this plus `/preview/<site port>/`. */
    val origin: String @Synchronized get() = server?.takeIf { !it.isClosed }?.let { "http://p-$secret.localhost:${it.localPort}" } ?: ""
    /** The origin of one site: `http://p<site port>-<secret>.localhost:<port>`; the page URL is this plus a path. */
    @Synchronized fun originFor(sitePort: Int): String = server?.takeIf { !it.isClosed }?.let { "http://p$sitePort-$secret.localhost:${it.localPort}" } ?: ""
    val activeConnections get() = sockets.size

    /** Starts the listener (once) and renews the lease; returns [origin]. Opening again returns the same origin. */
    @Synchronized fun open(): String {
        leaseAt = clock()
        if (server?.isClosed == false) return origin
        val fresh = ServerSocket(0, 50, loopback())
        secret = newSecret()
        server = fresh
        hostLabel = "-$secret.localhost:${fresh.localPort}".toByteArray()
        pool.execute { acceptLoop(fresh) }
        val timer = Executors.newSingleThreadScheduledExecutor { runnable -> Thread(runnable, "gora-preview-lease").apply { isDaemon = true } }
        sweeper = timer
        sweeping = timer.scheduleWithFixedDelay({ sweep() }, 5, 5, TimeUnit.SECONDS)
        return origin
    }

    /** Closes the listener and every connection; the secret is forgotten (the next [open] makes a new one). */
    @Synchronized override fun close() {
        sweeping?.cancel(false); sweeping = null
        sweeper?.shutdownNow(); sweeper = null
        server?.let { try { it.close() } catch (_: IOException) {} }
        server = null; secret = ""; hostLabel = ByteArray(0)
        sockets.toList().forEach { closeQuietly(it) }
        sockets.clear()
    }

    /** Closes the proxy when the lease ran out (no [open] for [leaseMs]). Called by the timer; public for the test. */
    fun sweep() { if (isOpen && clock() - leaseAt > leaseMs) close() }

    private fun loopback() = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))

    private fun newSecret(): String {
        // 26 characters of base32 = 130 bits; a DNS label allows 63.
        val alphabet = "abcdefghijklmnopqrstuvwxyz234567"
        return buildString { repeat(26) { append(alphabet[random.nextInt(32)]) } }
    }

    private fun acceptLoop(listener: ServerSocket) {
        while (!listener.isClosed) {
            val client = try { listener.accept() } catch (_: IOException) { return }
            sockets.add(client)
            try { pool.execute { try { handle(client) } finally { sockets.remove(client); closeQuietly(client) } } } catch (_: Exception) { closeQuietly(client) }
        }
    }

    private class Head(val first: String, val headers: List<Pair<String, String>>) {
        fun value(name: String) = headers.firstOrNull { it.first.equals(name, ignoreCase = true) }?.second
    }
    private class HeadTooLarge : IOException()

    private fun handle(client: Socket) {
        client.tcpNoDelay = true
        client.soTimeout = 30_000
        val input = BufferedInputStream(client.getInputStream(), 16 * 1024)
        val output = client.getOutputStream()
        val head: Head? = try { readHead(input) } catch (_: HeadTooLarge) {
            return respond(output, 431, "Request Header Fields Too Large", "Gora Preview Request Too Large")
        } catch (_: IOException) { return }
        if (head == null) return respond(output, 400, "Bad Request", "Gora Preview Bad Request")
        val parts = head.first.split(' ')
        if (parts.size != 3 || !parts[0].matches(METHOD) || !parts[2].startsWith("HTTP/1.")) return respond(output, 400, "Bad Request", "Gora Preview Bad Request")
        val method = parts[0]; val target = parts[1]
        // 2. The host carries the site port and the secret: `p<port>-<secret>.localhost:<local port>`.
        val host = head.value("host")?.lowercase() ?: ""
        val expected = hostLabel
        val match = HOST.matchEntire(host)
        val port = match?.groupValues?.get(1)?.toIntOrNull()
        if (match == null || port == null || port !in 1..65535 || expected.isEmpty() || !MessageDigest.isEqual(host.substring(match.groups[1]!!.range.last + 1).toByteArray(), expected))
            return respond(output, 403, "Forbidden", "Gora Preview Host Refused")
        // 3. Whatever is asked for goes under /preview/<site port>/ of the server (origin-form only; nothing can leave that prefix).
        if (!target.startsWith("/") || target.startsWith("//")) return respond(output, 400, "Bad Request", "Gora Preview Bad Path")
        val path = target.substringBefore('?').substringBefore('#')
        if (!safePath(path) || !safeQuery(target)) return respond(output, 400, "Bad Request", "Gora Preview Bad Path")
        val upstreamTarget = "/preview/$port$target"

        val route = try { upstream() } catch (failure: Exception) {
            return respond(output, 502, "Bad Gateway", "Нет связи с сервером", mapOf("X-Gora-Preview-Error" to ((failure as? PreviewUnavailable)?.code ?: "tunnel-closed")))
        }
        val remote = Socket()
        sockets.add(remote)
        try {
            try { remote.connect(InetSocketAddress(loopback(), route.port), 10_000) } catch (_: IOException) {
                return respond(output, 502, "Bad Gateway", "Нет связи с сервером", mapOf("X-Gora-Preview-Error" to "tunnel-closed"))
            }
            remote.tcpNoDelay = true
            val socketUpgrade = head.value("upgrade")?.trim().equals("websocket", ignoreCase = true) && head.value("connection")?.lowercase()?.contains("upgrade") == true
            remote.getOutputStream().apply { write(rewriteRequest(method, upstreamTarget, parts[2], head, route, socketUpgrade)); flush() }
            val navigates = head.value("sec-fetch-mode").equals("navigate", ignoreCase = true)
            // The client's body (if any) and, after a 101, its frames go on the same connection.
            client.soTimeout = 0
            val upload = pool.submit { try { pump(input, remote.getOutputStream(), flush = false) } catch (_: IOException) {} finally { try { remote.shutdownOutput() } catch (_: IOException) {} } }
            try { relayResponse(BufferedInputStream(remote.getInputStream(), 16 * 1024), output, navigates) } finally { upload.cancel(true) }
        } catch (_: IOException) {
            // a reset of either side ends the exchange
        } finally { sockets.remove(remote); closeQuietly(remote) }
    }

    /** Reads a head up to the empty line (at most 64 KiB, at most 100 headers); null for a malformed one. The body stays in [input]. */
    private fun readHead(input: InputStream): Head? {
        val bytes = ByteArrayOutputStream()
        var state = 0
        while (true) {
            val next = input.read()
            if (next < 0) return null
            bytes.write(next)
            if (bytes.size() > MAX_HEAD) throw HeadTooLarge()
            state = when {
                next == '\r'.code && (state == 0 || state == 2) -> state + 1
                next == '\n'.code && (state == 1 || state == 3) -> state + 1
                else -> 0
            }
            if (state == 4) break
        }
        val lines = String(bytes.toByteArray(), Charsets.ISO_8859_1).split("\r\n").dropLast(2)
        if (lines.isEmpty() || lines.size > 101) return null
        val headers = ArrayList<Pair<String, String>>()
        for (line in lines.drop(1)) {
            if (line.startsWith(" ") || line.startsWith("\t")) return null
            val colon = line.indexOf(':')
            if (colon <= 0) return null
            val name = line.substring(0, colon)
            if (!name.matches(TOKEN)) return null
            headers.add(name to line.substring(colon + 1).trim())
        }
        return Head(lines[0], headers)
    }

    /** The same checks as `previewUpstreamPath` of the desktop: no `..`, no encoded dots or slashes, no backslash, no controls. */
    private fun safePath(path: String): Boolean {
        val lower = path.lowercase()
        if (lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") || lower.contains("%00") || path.contains('\\')) return false
        if (path.any { it.code < 0x21 || it.code == 0x7f }) return false
        return path.split('/').none { it == ".." || it == "." }
    }
    private fun safeQuery(target: String) = target.none { it.code < 0x21 || it.code == 0x7f } && !target.contains('\\')

    private fun rewriteRequest(method: String, target: String, version: String, head: Head, route: PreviewUpstream, socketUpgrade: Boolean): ByteArray {
        val text = StringBuilder("$method $target $version\r\n")
        text.append("Host: 127.0.0.1:${route.port}\r\n")
        text.append("Authorization: ").append(route.authorization()).append("\r\n")
        text.append("X-Gora-Protocol-Version: 1\r\n")
        text.append("x-gora-preview-mode: root\r\n")
        for ((name, value) in head.headers) {
            val key = name.lowercase()
            if (key == "authorization") { text.append("x-gora-preview-authorization: ").append(value).append("\r\n"); continue }
            if (key == "host" || key.startsWith("x-gora-") || key in HOP_BY_HOP) continue
            text.append(name).append(": ").append(value).append("\r\n")
        }
        if (socketUpgrade) text.append("Connection: Upgrade\r\nUpgrade: websocket\r\n") else text.append("Connection: close\r\n")
        text.append("\r\n")
        return text.toString().toByteArray(Charsets.ISO_8859_1)
    }

    private fun relayResponse(from: BufferedInputStream, to: OutputStream, navigates: Boolean) {
        val head = readHead(from) ?: return respond(to, 502, "Bad Gateway", "Сайт не ответил", mapOf("X-Gora-Preview-Error" to "bad-response"))
        val status = head.first.split(' ').getOrNull(1)?.toIntOrNull() ?: 502
        if (status == 101) {
            writeHead(to, head.first, head.headers)
            pump(from, to, flush = true)
            return
        }
        if (navigates && isDownload(head)) {
            onBlocked("download")
            return respond(to, 204, "No Content", "")
        }
        val kept = head.headers.filter { val key = it.first.lowercase(); key != "connection" && key != "keep-alive" && key != "permissions-policy" }
        writeHead(to, head.first, kept + listOf("Connection" to "close", "Permissions-Policy" to POLICY))
        pump(from, to, flush = true)
    }

    private fun isDownload(head: Head): Boolean {
        if (head.value("content-disposition")?.trimStart()?.startsWith("attachment", ignoreCase = true) == true) return true
        val type = head.value("content-type")?.substringBefore(';')?.trim()?.lowercase() ?: return false
        return type in DOWNLOAD_TYPES || type.startsWith("application/vnd.")
    }

    private fun pump(from: InputStream, to: OutputStream, flush: Boolean) {
        val buffer = ByteArray(16 * 1024)
        while (true) {
            val count = from.read(buffer)
            if (count < 0) return
            to.write(buffer, 0, count)
            if (flush) to.flush()
        }
    }

    private fun writeHead(to: OutputStream, first: String, headers: List<Pair<String, String>>) {
        val text = StringBuilder(first).append("\r\n")
        for ((name, value) in headers) text.append(name).append(": ").append(value).append("\r\n")
        text.append("\r\n")
        to.write(text.toString().toByteArray(Charsets.ISO_8859_1)); to.flush()
    }

    private fun respond(output: OutputStream, code: Int, reason: String, body: String, extra: Map<String, String> = emptyMap()) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val text = StringBuilder("HTTP/1.1 $code $reason\r\n")
        text.append("Content-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nPermissions-Policy: $POLICY\r\n")
        extra.forEach { (name, value) -> text.append(name).append(": ").append(value).append("\r\n") }
        if (code != 204) text.append("Content-Length: ${bytes.size}\r\n")
        text.append("\r\n")
        try { output.write(text.toString().toByteArray(Charsets.ISO_8859_1)); if (code != 204) output.write(bytes); output.flush() } catch (_: IOException) {}
    }

    private fun closeQuietly(socket: Socket) { try { socket.close() } catch (_: IOException) {} }

    companion object {
        const val MAX_HEAD = 64 * 1024
        const val POLICY = "camera=(), microphone=(), geolocation=(), display-capture=()"
        private val METHOD = Regex("[A-Z]{1,16}")
        private val HOST = Regex("p(\\d{1,5})-[a-z2-7]{26}\\.localhost:\\d{1,5}")
        private val TOKEN = Regex("[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}")
        private val HOP_BY_HOP = setOf("connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "upgrade")
        private val DOWNLOAD_TYPES = setOf("application/octet-stream", "application/zip", "application/gzip", "application/x-gzip", "application/x-tar", "application/x-7z-compressed",
            "application/x-rar-compressed", "application/pdf", "application/msword", "application/x-msdownload")
    }
}
