package com.gora.mobile.live

import kotlinx.serialization.json.*
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Generic server subscription over trpc-ws (projectOrchestrator.onEvent): same handshake as runs.attach, data passed through untouched. */
class SubscribeTest {
    private fun fixture(name:String)=javaClass.getResource("/protocol/v1/$name")!!.readText()
    private val credential=DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")
    private fun data(json:String)="""{"id":1,"result":{"type":"data","data":{"json":$json}}}"""

    @Test fun framesAreConnectionParamsThenSubscriptionAndDataArrivesUnparsed() {
        MockWebServer().use {server->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")))
            server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            val sent=CopyOnWriteArrayList<String>()
            server.enqueue(MockResponse().withWebSocketUpgrade(object:WebSocketListener() {
                override fun onClosing(webSocket:WebSocket,code:Int,reason:String) {webSocket.close(code,"peer closed")}
                override fun onMessage(webSocket:WebSocket,text:String) {
                    sent.add(text)
                    if(sent.size==2) {
                        webSocket.send("""{"id":1,"result":{"type":"started"}}""")
                        webSocket.send(data("""{"type":"tasks-changed","taskId":"t1","projectId":"p1","orchestratorChatId":"c1"}"""))
                        webSocket.send("PING")
                        webSocket.send(data("""{"type":"whatever","n":2}"""))
                    }
                }
            }))
            val received=CopyOnWriteArrayList<JsonElement>();val two=CountDownLatch(2)
            OkHttpGoraClient(LoopbackEndpoint(server.port) {true},credential).use {client->
                client.connect()
                val handle=client.subscribe("projectOrchestrator.onEvent",obj("projectId" to text("p1")),object:SubscriptionObserver {
                    override fun onData(data:JsonElement) {received.add(data);two.countDown()}
                    override fun onComplete() {}
                    override fun onFailure(code:String) {throw AssertionError(code)}
                })
                assertTrue(two.await(5,TimeUnit.SECONDS))
                handle.close()
                val deadline=System.currentTimeMillis()+3000
                while(sent.none {it.contains("subscription.stop")} && System.currentTimeMillis()<deadline) Thread.sleep(10)
            }
            assertTrue(sent[0].contains("connectionParams") && sent[0].contains("fixture-token"))
            val request=Json.parseToJsonElement(sent[1]).jsonObject
            assertEquals("subscription",request.getValue("method").jsonPrimitive.content)
            assertEquals("projectOrchestrator.onEvent",request.getValue("params").jsonObject.getValue("path").jsonPrimitive.content)
            assertEquals("p1",request.getValue("params").jsonObject.getValue("input").jsonObject.getValue("json").jsonObject.getValue("projectId").jsonPrimitive.content)
            assertEquals("tasks-changed",received[0].jsonObject.getValue("type").jsonPrimitive.content)
            assertEquals(2,received[1].jsonObject.getValue("n").jsonPrimitive.int)
            server.takeRequest();server.takeRequest()
            val upgrade=server.takeRequest()
            assertEquals("/trpc-ws?connectionParams=1",upgrade.path)
            assertFalse(upgrade.path!!.contains("fixture-token"))
            assertTrue("detach sends subscription.stop",sent.any {it.contains("subscription.stop")})
        }
    }
    @Test fun serverStopCompletesAndAServerErrorFailsWithItsCode() {
        MockWebServer().use {server->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")));server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            fun upgrade(final:String) = MockResponse().withWebSocketUpgrade(object:WebSocketListener() {
                var count=0
                override fun onClosing(webSocket:WebSocket,code:Int,reason:String) {webSocket.close(code,"peer closed")}
                override fun onMessage(webSocket:WebSocket,text:String) {if(++count==2) webSocket.send(final)}
            })
            server.enqueue(upgrade("""{"id":1,"result":{"type":"stopped"}}"""))
            val done=CountDownLatch(1)
            OkHttpGoraClient(LoopbackEndpoint(server.port) {true},credential).use {client->
                client.connect()
                client.subscribe("providers.onChanged",JsonObject(emptyMap()),object:SubscriptionObserver {
                    override fun onData(data:JsonElement) {}
                    override fun onComplete() {done.countDown()}
                    override fun onFailure(code:String) {throw AssertionError(code)}
                })
                assertTrue(done.await(5,TimeUnit.SECONDS))
            }
        }
        MockWebServer().use {server->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")));server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            server.enqueue(MockResponse().withWebSocketUpgrade(object:WebSocketListener() {
                var count=0
                override fun onClosing(webSocket:WebSocket,code:Int,reason:String) {webSocket.close(code,"peer closed")}
                override fun onMessage(webSocket:WebSocket,text:String) {
                    if(++count==2) webSocket.send("""{"id":1,"error":{"json":{"message":"x","code":-32001,"data":{"code":"UNAUTHORIZED"}}}}""")
                }
            }))
            val code=java.util.concurrent.atomic.AtomicReference<String>();val failed=CountDownLatch(1)
            OkHttpGoraClient(LoopbackEndpoint(server.port) {true},credential).use {client->
                client.connect()
                client.subscribe("providers.onChanged",JsonObject(emptyMap()),object:SubscriptionObserver {
                    override fun onData(data:JsonElement) {}
                    override fun onComplete() {}
                    override fun onFailure(c:String) {code.set(c);failed.countDown()}
                })
                assertTrue(failed.await(5,TimeUnit.SECONDS))
                assertEquals("UNAUTHORIZED",code.get())
                assertEquals("IDENTITY_UNVERIFIED",assertThrows(ProtocolFailure::class.java) {client.subscribe("a.b",JsonObject(emptyMap()),object:SubscriptionObserver {
                    override fun onData(data:JsonElement) {}
                    override fun onComplete() {}
                    override fun onFailure(code:String) {}
                })}.code)
            }
        }
    }
    @Test fun pathsMustBeProcedureNames() {
        assertThrows(ProtocolFailure::class.java) {ContractV1.subscriptionRequest(1,"a/b",JsonObject(emptyMap()))}
        assertThrows(ProtocolFailure::class.java) {ContractV1.subscriptionRequest(1,"",JsonObject(emptyMap()))}
        assertTrue(ContractV1.subscriptionRequest(1,"projectOrchestrator.onEvent",JsonNull).contains("onEvent"))
    }
}
