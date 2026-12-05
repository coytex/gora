package com.gora.mobile.live

import okhttp3.mockwebserver.*
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.net.InetAddress

/** The update route through the real OkHttp client: bearer token + protocol header, Range resume (206 append / 200 restart), error codes, path allow-list. */
class UpdateDownloadTest {
    private val data = ByteArray(200_000) { (it % 251).toByte() }
    private val path = "updates/android-arm64/beta/2.0.0-beta.39-2000040/gora.apk"
    private fun fixture(name: String) = javaClass.getResource("/protocol/v1/$name")!!.readText()
    private fun <T> withClient(responses: List<MockResponse>, block: (OwnerClient, MockWebServer) -> T): T = MockWebServer().use { server ->
        server.start(InetAddress.getByName("127.0.0.1"), 0)
        server.enqueue(MockResponse().setBody(fixture("health.json"))); server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
        responses.forEach { server.enqueue(it) }
        OkHttpGoraClient(LoopbackEndpoint(server.port) { true }, DeviceCredential(BoundIdentity("server-a", "profile-a", "phone-a"), "fixture-token")).use { client -> client.connect(); block(client, server) }
    }
    private fun body(from: Int) = Buffer().write(data, from, data.size - from)

    @Test fun downloadsTheWholeFileWithTheDeviceToken() {
        withClient(listOf(MockResponse().setBody(body(0)))) { client, server ->
            val out = ByteArrayOutputStream(); var resumedSeen: Boolean? = null; var last = 0L
            val n = client.updateStream(path, 0, { resumedSeen = it; out }, progress = { done, _ -> last = done })
            assertEquals(data.size.toLong(), n); assertArrayEquals(data, out.toByteArray()); assertEquals(false, resumedSeen); assertEquals(data.size.toLong(), last)
            server.takeRequest(); server.takeRequest(); val get = server.takeRequest()
            assertEquals("/$path", get.path); assertEquals("Bearer fixture-token", get.getHeader("Authorization")); assertEquals("1", get.getHeader("X-Gora-Protocol-Version")); assertNull(get.getHeader("Range"))
        }
    }
    @Test fun resumesWithRangeAndAppendsOn206() {
        withClient(listOf(MockResponse().setResponseCode(206).setHeader("Content-Range", "bytes 50000-199999/200000").setBody(body(50_000)))) { client, server ->
            val out = ByteArrayOutputStream(); var resumedSeen: Boolean? = null
            val n = client.updateStream(path, 50_000, { resumedSeen = it; out }); assertEquals(true, resumedSeen)
            assertEquals(150_000, out.size()); assertEquals(data.size.toLong(), n)
            server.takeRequest(); server.takeRequest(); assertEquals("bytes=50000-", server.takeRequest().getHeader("Range"))
        }
    }
    @Test fun aServerThatIgnoresRangeRestartsFromZero() {
        withClient(listOf(MockResponse().setBody(body(0)))) { client, _ ->
            var resumedSeen: Boolean? = null; val out = ByteArrayOutputStream()
            client.updateStream(path, 50_000, { resumedSeen = it; out }); assertEquals(false, resumedSeen); assertEquals(data.size, out.size())
        }
    }
    @Test fun mapsStatusesToUpdaterCodes() {
        fun code(status: Int) = withClient(listOf(MockResponse().setResponseCode(status))) { client, _ -> assertThrows(ProtocolFailure::class.java) { client.updateStream(path, 0, { ByteArrayOutputStream() }) }.code }
        assertEquals("UPDATE_UNAVAILABLE", code(404)); assertEquals("UPDATE_RANGE", code(416)); assertEquals("UNAUTHORIZED", code(401)); assertEquals("FORBIDDEN", code(403)); assertEquals("HTTP_500", code(500))
    }
    @Test fun aShortBodyIsAnUncertainNetworkNotASuccess() {
        withClient(listOf(MockResponse().setBody(body(0)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))) { client, _ ->
            assertEquals("NETWORK_UNCERTAIN", assertThrows(ProtocolFailure::class.java) { client.updateStream(path, 0, { ByteArrayOutputStream() }) }.code)
        }
    }
    @Test fun onlyReleaseRoutesAreFetched() {
        withClient(emptyList()) { client, server ->
            for (bad in listOf("models/x", "trpc/runtime.whoami", "updates/../files/raw", "updates", "bootstrap", "http://evil/updates/a/b", "updates/a b"))
                assertEquals("UPDATE_UNAVAILABLE", assertThrows(ProtocolFailure::class.java) { client.updateStream(bad, 0, { ByteArrayOutputStream() }) }.code)
            assertEquals(2, server.requestCount)   // health + whoami only: nothing else left the phone
        }
    }
    @Test fun cancelStopsTheStream() {
        withClient(listOf(MockResponse().setBody(body(0)))) { client, _ ->
            var polls = 0
            assertEquals("DOWNLOAD_CANCELLED", assertThrows(ProtocolFailure::class.java) { client.updateStream(path, 0, { ByteArrayOutputStream() }, cancelled = { ++polls > 1 }) }.code)
        }
    }
}
