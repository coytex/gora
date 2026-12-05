package com.gora.mobile.live

import okhttp3.mockwebserver.*
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.Response
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.*

class OkHttpGoraClientTest {
    private fun fixture(name: String)=javaClass.getResource("/protocol/v1/$name")!!.readText()
    @Test fun validatesHealthAndDeviceBeforeQueryAndNeverPutsTokenInUrl() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            server.enqueue(MockResponse().setBody("[{\"result\":{\"data\":{\"json\":[]}}}]"))
            val endpoint=LoopbackEndpoint(server.port) { true }
            OkHttpGoraClient(endpoint,DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).use { client ->
                client.connect(); assertTrue(client.projects().isEmpty())
                val health=server.takeRequest(); assertNull(health.getHeader("Authorization"))
                repeat(2) {
                    val request=server.takeRequest()
                    assertEquals("Bearer fixture-token",request.getHeader("Authorization"))
                    assertFalse(request.path!!.contains("fixture-token"))
                    assertEquals("1",request.getHeader("X-Gora-Protocol-Version"))
                }
            }
        }
    }
    @Test fun aDroppedConnectionIsRetriedOnceForQueriesButNeverForMutations() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setBody("[{\"result\":{\"data\":{\"json\":[]}}}]"))
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setBody("[{\"result\":{\"data\":{\"json\":{\"id\":\"c1\"}}}}]"))
            val endpoint=LoopbackEndpoint(server.port) { true }
            OkHttpGoraClient(endpoint,DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).use { client ->
                client.connect()
                assertTrue(client.projects().isEmpty()) // dropped once, retried, answered
                // A retried mutation would have reached the queued success; it must surface the unknown outcome instead.
                assertEquals("NETWORK_UNCERTAIN",assertThrows(ProtocolFailure::class.java) {client.call("chats.create",JsonObject(emptyMap()),true)}.code)
            }
        }
    }
    @Test fun profileMismatchSendsNoTokenToUnexpectedProfile() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            OkHttpGoraClient(LoopbackEndpoint(server.port){true},DeviceCredential(BoundIdentity("server-a","wrong","phone-a"),"fixture-token")).use { client ->
                assertThrows(ProtocolFailure::class.java) { client.connect() }
                assertEquals(1,server.requestCount)
            }
        }
    }
    @Test fun clientDoesNotFollowRedirectWithBearerToken() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location","http://127.0.0.1:1/steal"))
            OkHttpGoraClient(LoopbackEndpoint(server.port){true},DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).use { client ->
                assertThrows(ProtocolFailure::class.java) { client.connect() }
                assertEquals(1,server.requestCount)
            }
        }
    }
    @Test fun websocketUsesConnectionParamsThenAttachAndHandlesPing() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            val messages=java.util.concurrent.CopyOnWriteArrayList<String>();val complete=CountDownLatch(1)
            server.enqueue(MockResponse().withWebSocketUpgrade(object:WebSocketListener(){
                override fun onClosing(webSocket:WebSocket,code:Int,reason:String) { webSocket.close(code,"peer closed") }
                override fun onMessage(webSocket:WebSocket,text:String) {
                    messages.add(text)
                    if(messages.size==2) { webSocket.send("PING");webSocket.send(fixture("ws-snapshot.json"));webSocket.send("{\"id\":1,\"result\":{\"type\":\"stopped\"}}") }
                }
            }))
            OkHttpGoraClient(LoopbackEndpoint(server.port){true},DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).use { client ->
                client.connect()
                val subscription=client.attach("run-a",0,object:RunObserver {
                    override fun onFrame(frame:ViewerFrame) { }
                    override fun onComplete() { complete.countDown() }
                    override fun onFailure(code:String) { throw AssertionError(code) }
                })
                assertTrue(complete.await(5,TimeUnit.SECONDS));subscription.close()
                assertTrue(messages[0].contains("connectionParams"));assertTrue(messages[1].contains("runs.attach"))
                server.takeRequest();server.takeRequest();val upgrade=server.takeRequest()
                assertEquals("/trpc-ws?connectionParams=1",upgrade.path)
                assertFalse(upgrade.path!!.contains("fixture-token"))
            }
        }
    }
    @Test fun unknownRunGetReturnsNullRatherThanFabricatingRun() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            server.enqueue(MockResponse().setBody("""[{"result":{"data":{"json":null}}}]"""))
            OkHttpGoraClient(LoopbackEndpoint(server.port){true},DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).use { client ->
                client.connect();assertNull(client.run("missing"))
            }
        }
    }
    @Test fun revokedTokenInvalidatesSessionBeforeAnyFurtherRpc() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            server.enqueue(MockResponse().setResponseCode(401))
            // Sentinel reply prevents a broken implementation hanging on the forbidden second RPC.
            server.enqueue(MockResponse().setBody("""[{"result":{"data":{"json":[]}}}]"""))
            OkHttpGoraClient(LoopbackEndpoint(server.port){true},DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).use { client ->
                client.connect();assertThrows(ProtocolFailure::class.java) { client.projects() }
                val failure=assertThrows(ProtocolFailure::class.java) { client.projects() }
                assertEquals("IDENTITY_UNVERIFIED",failure.code);assertEquals(3,server.requestCount)
            }
        }
    }
    private fun <T> withClient(replies:List<MockResponse>,block:(OkHttpGoraClient,MockWebServer)->T):T {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            replies.forEach { server.enqueue(it) }
            OkHttpGoraClient(LoopbackEndpoint(server.port){true},DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).use { client ->
                client.connect();server.takeRequest();server.takeRequest()
                return block(client,server)
            }
        }
    }
    private fun ok(json:String)=MockResponse().setBody("""[{"result":{"data":{"json":$json}}}]""")
    private fun bad(code:Int)=MockResponse().setResponseCode(code).setBody("""[{"error":{"json":{"message":"x","code":-32600}}}]""")
    private val leanSub="""{"id":"s1","chatId":"c1","name":"N","mode":"agent","messages":"[]"}"""
    // ---- 2026-12-02 (wave 2): the server gzips tRPC replies of 1 KiB and more; the frame cap counts the DECODED bytes ------------------------------
    private fun gzipped(json:String):MockResponse {
        val packed=java.io.ByteArrayOutputStream().also {out->java.util.zip.GZIPOutputStream(out).use {it.write(json.toByteArray(Charsets.UTF_8))}}.toByteArray()
        return MockResponse().setHeader("Content-Encoding","gzip").setBody(okio.Buffer().write(packed))
    }
    @Test fun aGzippedReplyIsDecodedAndTheClientAsksForGzip() {
        val rows=(1..40).joinToString(",") {"""{"id":"c$it","name":"Беседа номер $it, достаточно длинное имя","projectId":null}"""}
        withClient(listOf(gzipped("""[{"result":{"data":{"json":[$rows]}}}]"""))) { client,server ->
            assertEquals(40,client.chats(null).size)
            assertTrue(server.takeRequest().getHeader("Accept-Encoding")!!.contains("gzip"))
        }
    }
    @Test fun aSmallGzipThatInflatesPastTheFrameCapIsStillFrameTooLarge() {
        val big="""[{"result":{"data":{"json":"${"x".repeat(ContractV1.maxFrameBytes+1024)}"}}}]"""
        withClient(listOf(gzipped(big))) { client,_ ->
            assertEquals("FRAME_TOO_LARGE",assertThrows(ProtocolFailure::class.java) { client.chats(null) }.code)
        }
    }
    @Test fun chatsGetAsksForNoTranscriptsAndFallsBackOnLegacyServer() {
        withClient(listOf(ok("""{"id":"c1","subChats":[$leanSub]}"""))) { client,server ->
            assertEquals("c1",client.chat("c1")!!.getValue("id").jsonPrimitive.content)
            assertTrue(java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8").contains("\"includeMessages\":false"))
        }
        withClient(listOf(bad(400),ok("""{"id":"c1","subChats":[$leanSub]}"""),ok("""{"id":"c1","subChats":[]}"""))) { client,server ->
            client.chat("c1");client.chat("c1")
            val first=java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8");val second=java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8")
            assertTrue(first.contains("includeMessages"));assertFalse(second.contains("includeMessages"))
            assertFalse(java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8").contains("includeMessages")) // remembered
        }
    }
    @Test fun newestPageIsCompactAndOlderPagesUseNextBefore() {
        val page="""{"messages":[{"id":"m9","role":"user","parts":[{"type":"text","text":"привет"}]}],"start":9,"nextBefore":9,"hasMore":true,"revision":4}"""
        withClient(listOf(ok(page),ok(leanSub),ok(page))) { client,server ->
            TranscriptCache.clear()
            val sub=client.subChat("s1")
            assertEquals(9,sub.page.nextBefore);assertEquals(4L,sub.page.revision)
            assertEquals("m9",TranscriptCache.peek("s1")!!.messages.single().id)
            val request=java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8")
            assertTrue(request.contains("\"compact\":true"));assertTrue(request.contains("\"maxBytes\":524288"))
            server.takeRequest()
            client.olderMessages("s1",sub.page.nextBefore,200)
            val older=java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8")
            assertTrue(older.contains("\"before\":9"));assertTrue(older.contains("\"compact\":true"))
        }
    }
    @Test fun serverRejectingCompactGetsThePlainPageAndTooBigFramesAreRetriedSmaller() {
        val page="""{"messages":[],"start":0,"hasMore":false,"revision":1}"""
        withClient(listOf(bad(400),ok(page),ok(leanSub))) { client,server ->
            assertEquals(0,client.subChat("s1").page.start)
            assertTrue(java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8").contains("compact"))
            assertFalse(java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8").contains("compact"))
        }
        val huge=MockResponse().setBody("x".repeat(ContractV1.maxFrameBytes+10))
        withClient(listOf(bad(400),huge,ok(page),ok(leanSub))) { client,server ->
            client.subChat("s1")
            val urls=(1..4).map { java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8") }
            assertTrue(urls[1].contains("\"limit\":40"));assertTrue(urls[2].contains("\"limit\":10"))
        }
    }
    @Test fun aServerThatSilentlyIgnoresCompactStillGetsShrinkingPagesAndRemembersTheFit() {
        val page="""{"messages":[],"start":0,"hasMore":false,"revision":1}"""
        fun huge()=MockResponse().setBody("x".repeat(ContractV1.maxFrameBytes+10))
        withClient(listOf(huge(),huge(),ok(page),ok(leanSub),ok(page),ok(leanSub))) { client,server ->
            TranscriptCache.clear()
            client.subChat("s1")
            val urls=(1..4).map { java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8") }
            assertTrue(urls[0].contains("compact") && urls[0].contains("\"limit\":40"))
            assertTrue(urls[1].contains("compact") && urls[1].contains("\"limit\":10"))
            assertTrue(urls[2].contains("compact") && urls[2].contains("\"limit\":2"))
            client.subChat("s1")   // the fitting count is remembered: no new 4 MiB downloads
            assertTrue(java.net.URLDecoder.decode(server.takeRequest().path!!,"UTF-8").contains("\"limit\":2"))
        }
    }

    // ---- 2026-12-02: one call's 403 is not a sign-out; every call has a hard deadline ------------------------------------------------------
    private fun forbidden(message:String)=MockResponse().setResponseCode(403).setBody("""[{"error":{"json":{"message":"$message","code":-32003,"data":{"code":"FORBIDDEN","httpStatus":403}}}}]""")
    @Test fun aPlainForbiddenKeepsItsServerTextAndTheClientStaysVerified() {
        withClient(listOf(forbidden("Только владелец может это сделать"),ok("[]"))) { client,_ ->
            val failure=assertThrows(ProtocolFailure::class.java) { client.projects() }
            assertEquals("FORBIDDEN",failure.code);assertEquals("Только владелец может это сделать",failure.detail)
            assertTrue("a refusal of one call is no reason to distrust the client",client.projects().isEmpty())
        }
    }
    @Test fun theErrorCodeOfAnErrorBodyBeatsTheHttpStatus() {
        val internal=MockResponse().setResponseCode(500).setBody("""[{"error":{"json":{"message":"boom","code":-32603,"data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":500}}}}]""")
        val missing=MockResponse().setResponseCode(404).setBody("""[{"error":{"json":{"message":"No procedure found on path \"runs.ownerQueue\"","code":-32004,"data":{"code":"NOT_FOUND"}}}}]""")
        val html=MockResponse().setResponseCode(502).setBody("<html>Bad gateway</html>")
        withClient(listOf(internal,missing,html)) { client,_ ->
            assertEquals("INTERNAL_SERVER_ERROR",assertThrows(ProtocolFailure::class.java) { client.projects() }.code)
            assertEquals(ContractV1.PROCEDURE_MISSING,assertThrows(ProtocolFailure::class.java) { client.projects() }.code)
            assertEquals("HTTP_502",assertThrows(ProtocolFailure::class.java) { client.projects() }.code)
        }
    }
    @Test fun aServerThatNeverAnswersEndsAtTheCallDeadlineWithoutASecondTry() {
        val saved=Budgets.requestMs
        try {
            withClient(listOf(ok("[]").setBodyDelay(3,TimeUnit.SECONDS))) { client,server ->
                Budgets.requestMs=300
                val started=System.currentTimeMillis()
                val failure=assertThrows(ProtocolFailure::class.java) { client.projects() }
                assertEquals("NETWORK_UNCERTAIN",failure.code);assertEquals("a timeout, not a dropped connection","timeout",failure.detail)
                assertTrue("one deadline, not two",System.currentTimeMillis()-started<2000)
                assertEquals("no retry of a timed out query",3,server.requestCount)
            }
        } finally {Budgets.requestMs=saved}
    }
    @Test fun aWholeCallIsBoundedEvenWhenBytesTrickleIn() {
        val saved=Budgets.requestMs
        try {
            withClient(listOf(ok("[]").throttleBody(2,200,TimeUnit.MILLISECONDS))) { client,_ ->
                Budgets.requestMs=300
                val started=System.currentTimeMillis()
                assertEquals("NETWORK_UNCERTAIN",assertThrows(ProtocolFailure::class.java) { client.projects() }.code)
                assertTrue(System.currentTimeMillis()-started<2500)
            }
        } finally {Budgets.requestMs=saved}
    }
}
