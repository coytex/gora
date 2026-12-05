package com.gora.mobile.native

import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.net.URLDecoder

/**
 * N2: the loopback receiver of the MCP sign-in on the phone (area spec C28). The server fixes the redirect address to
 * `http://127.0.0.1:21321/callback`; the phone's browser returns there, this one-shot listener reads `code` and `state` (or `error`)
 * and answers the browser with a plain «you can go back» page. It lives only while the sign-in sheet is open: [stop] closes it.
 * Only the loopback interface is bound, so nothing else on the network can reach it.
 */
class OAuthLoopback(private val port: Int = PORT) {
    data class Callback(val code: String?, val state: String?, val error: String?)

    @Volatile private var socket: ServerSocket? = null

    /** Binds 127.0.0.1:[port]; throws [java.net.BindException] when another app holds it. */
    fun start() {
        stop()
        socket = ServerSocket(port, 1, InetAddress.getByName("127.0.0.1"))
    }

    /** Blocks until a valid callback arrives (null on timeout or [stop]). Other requests get a 404 and are ignored. */
    fun await(timeoutMs: Long): Callback? {
        val server = socket ?: return null
        val deadline = System.currentTimeMillis() + timeoutMs
        while (true) {
            val left = deadline - System.currentTimeMillis()
            if (left <= 0) return null
            try {
                server.soTimeout = left.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                server.accept().use { client ->
                    client.soTimeout = 3000
                    val line = try { BufferedReader(InputStreamReader(client.getInputStream(), Charsets.ISO_8859_1)).readLine() } catch (_: Exception) { null }
                    val callback = line?.let { parseRequestLine(it) }
                    val out = client.getOutputStream()
                    out.write((if (callback != null) PAGE_OK else PAGE_NOT_FOUND).toByteArray(Charsets.UTF_8))
                    out.flush()
                    if (callback != null) return callback
                }
            } catch (_: SocketTimeoutException) {
                return null
            } catch (_: Exception) {
                if (socket == null || server.isClosed) return null
            }
        }
    }

    fun stop() {
        val server = socket ?: return
        socket = null
        try { server.close() } catch (_: Exception) {}
    }

    companion object {
        const val PORT = 21321
        const val PATH = "/callback"
        private const val PAGE_OK = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n" +
            "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>Gora</title>" +
            "<body style=\"font-family:sans-serif;padding:32px;text-align:center\"><h2>Можно вернуться в Gora</h2></body>"
        private const val PAGE_NOT_FOUND = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"

        /** `GET /callback?code=…&state=… HTTP/1.1` → the pair; any other path or a request without code+state (or error) → null. */
        fun parseRequestLine(line: String): Callback? {
            val parts = line.trim().split(' ')
            if (parts.size < 2 || parts[0] != "GET") return null
            val target = parts[1]
            val path = target.substringBefore('?')
            if (path != PATH || !target.contains('?')) return null
            val query = target.substringAfter('?').substringBefore('#')
            val values = query.split('&').filter { it.contains('=') }.associate {
                val key = it.substringBefore('=')
                val value = try { URLDecoder.decode(it.substringAfter('='), "UTF-8") } catch (_: Exception) { it.substringAfter('=') }
                key to value
            }
            val code = values["code"]?.takeIf { it.isNotEmpty() }
            val state = values["state"]?.takeIf { it.isNotEmpty() }
            val error = values["error"]?.takeIf { it.isNotEmpty() }
            if (error == null && (code == null || state == null)) return null
            return Callback(code, state, error)
        }
    }
}
