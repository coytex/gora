package com.gora.mobile.live

import org.junit.Assert.*
import org.junit.Test
import okhttp3.mockwebserver.*
import java.net.InetAddress
import kotlinx.serialization.json.*

class CompatibleAttachmentPeerTest {
    private fun fixture(name:String)=javaClass.getResource("/protocol/v1/$name")!!.readText()
    @Test fun exactInlineBytesRetryNoUploadAnd401OrLockStopsFurtherSend() {
        MockWebServer().use {server->
            server.start(InetAddress.getByName("127.0.0.1"),0)
            server.enqueue(MockResponse().setBody(fixture("health.json")));server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
            server.enqueue(MockResponse().setResponseCode(503))
            server.enqueue(MockResponse().setBody("""[{"result":{"data":{"json":{"runId":"run-a","status":"accepted","lastSeq":0,"deduplicated":true}}}}]"""))
            server.enqueue(MockResponse().setBody("""[{"result":{"data":{"json":{"cancelled":true}}}}]"""))
            server.enqueue(MockResponse().setResponseCode(401))
            var open=true
            val identity=BoundIdentity("server-a","profile-a","phone-a")
            val selection=ChatSelection(identity,"chat-a","sub-a","openai:fixture","organization/exact:model")
            val sub=ServerSubChat("sub-a","chat-a","",emptyList(),TurnContext("/test",null,"agent",null,null,null,null))
            val image=InlineImage.create("own.png","image/png",ComposerDraftTest.png())
            val pending=PendingTurn.freeze(selection,InlineImages.attach("openai:fixture",VerifiedProviderTurnAdapter.prepare(selection,sub,"Describe"),listOf(image)))
            OkHttpGoraClient(LoopbackEndpoint(server.port){open},DeviceCredential(identity,"fixture-token")).use {client->
                client.connect()
                assertThrows(ProtocolFailure::class.java){client.start(pending.envelope)}
                val restored=JournalCodec.decode(selection,JournalCodec.encode(selection,SavedConversation(pending))).pending!!
                assertTrue(client.start(restored.envelope).deduplicated)
                assertTrue(client.cancel("run-a"))
                assertThrows(ProtocolFailure::class.java){client.start(restored.envelope)}
                assertThrows(ProtocolFailure::class.java){client.start(restored.envelope)}
                open=false;assertThrows(ProtocolFailure::class.java){client.start(restored.envelope)}
                val requests=List(server.requestCount){server.takeRequest()}
                val starts=requests.filter {it.path!!.contains("runs.start")}
                assertEquals(3,starts.size);assertEquals(starts[0].body.clone().readUtf8(),starts[1].body.clone().readUtf8())
                assertTrue(starts[0].body.clone().readUtf8().contains(image.base64));assertFalse(requests.any{it.path!!.contains("uploads")})
                assertEquals(6,requests.size)
            }
        }
    }
}
