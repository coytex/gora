package com.gora.mobile.live

import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress
import kotlinx.serialization.json.*

/** mobile/agent-log: what the phone keeps of a tool call, the transcript-size contract (C1) and the on-demand full part. */
class AgentLogTest {
    private fun fixture(name:String)=javaClass.getResource("/protocol/v1/$name")!!.readText()
    private fun parts(json:String)=Json.parseToJsonElement(json).jsonArray
    private fun ok(json:String)=MockResponse().setBody("""[{"result":{"data":{"json":$json}}}]""")
    private fun client(server:MockWebServer):OkHttpGoraClient {
        server.start(InetAddress.getByName("127.0.0.1"),0)
        server.enqueue(MockResponse().setBody(fixture("health.json")));server.enqueue(MockResponse().setBody(fixture("whoami-batch.json")))
        return OkHttpGoraClient(LoopbackEndpoint(server.port){true},DeviceCredential(BoundIdentity("server-a","profile-a","phone-a"),"fixture-token")).also {it.connect();server.takeRequest();server.takeRequest()}
    }

    @Test fun aLongBashResultSurvivesTheInlineCap() {
        val stdout="line of output\n".repeat(900)   // ~13 KB: used to be cut at 4096 characters
        val detail=MessageDetails.history(parts("""[{"type":"tool-Bash","toolCallId":"c1","state":"output-available","input":{"command":"ls"},"output":{"stdout":${JsonPrimitive(stdout)},"exitCode":0}}]""")).single()
        assertEquals("tool",detail.kind);assertEquals(0,detail.part)
        assertTrue(detail.text.contains("line of output\\nline of output"))
        assertTrue("whole 13 KB reaches the phone",detail.text.length>13000)
        assertFalse(detail.text.contains("детали ограничены"))
    }
    @Test fun capsMoveTogetherAndStillCutVeryLongValues() {
        val huge=JsonPrimitive("x".repeat(100_000))
        val inline=DisplayMetadata.safe(huge)
        assertTrue(inline.length<=DisplayMetadata.INLINE.total+30)
        assertTrue(inline.contains("детали ограничены") || inline.length<=DisplayMetadata.INLINE.string+2)
        assertTrue(DisplayMetadata.safe(huge,DisplayMetadata.FULL).length>100_000)
        // a 100-key object keeps 64 keys, a 100-item array 64 items
        val keys=JsonObject((0 until 100).associate {"k$it" to JsonPrimitive(it)})
        assertEquals(64,Json.parseToJsonElement(DisplayMetadata.safe(keys)).jsonObject.size)
        assertEquals(64,Json.parseToJsonElement(DisplayMetadata.safe(JsonArray((0 until 100).map {JsonPrimitive(it)}))).jsonArray.size)
    }
    @Test fun redactionStillHidesSecretsButNotTheFilePath() {
        val text=DisplayMetadata.safe(Json.parseToJsonElement("""{"file_path":"/srv/app/a.ts","apiKey":"abc","cwd":"/srv","command":"curl -H 'Authorization: Bearer sk-123456' x","note":"password=hunter2 ok"}"""))
        assertTrue(text.contains("/srv/app/a.ts"))
        assertFalse(text.contains("abc\""));assertFalse(text.contains("sk-123456"));assertFalse(text.contains("hunter2"))
        assertTrue(text.contains("\"cwd\":\"[скрыто]\""))
    }
    @Test fun codexResultFieldIsReadWhenOutputIsMissing() {
        val detail=MessageDetails.history(parts("""[{"type":"dynamic-tool","toolName":"exec_command","toolCallId":"c2","state":"output-available","input":{"cmd":"ls"},"result":{"stdout":"a.txt","exit_code":0}}]""")).single()
        assertTrue(detail.text.contains("Результат: "));assertTrue(detail.text.contains("a.txt"))
        val none=MessageDetails.history(parts("""[{"type":"tool-Bash","toolCallId":"c3","state":"output-available","input":{"command":"ls"},"output":null}]""")).single()
        assertFalse(none.text.contains("Результат"))
    }
    @Test fun truncationMarkerAndPartIndexAndParentArePassedThrough() {
        val detail=MessageDetails.history(parts("""[{"type":"text","text":"hi"},{"type":"tool-Bash","toolCallId":"c4","parentToolCallId":"task1","state":"output-available","input":{"command":"cat big"},"output":{"__goraTruncated":true,"bytes":184320,"head":"first 2000 chars"}}]""")).single()
        assertEquals(1,detail.part);assertEquals("task1",detail.parent)
        assertTrue(detail.text.contains("\"__goraTruncated\":true"));assertTrue(detail.text.contains("\"bytes\":184320"));assertTrue(detail.text.contains("first 2000 chars"))
    }
    @Test fun reasoningKeepsItsPartAndNotesAServerCut() {
        val detail=MessageDetails.history(parts("""[{"type":"reasoning","text":"think","goraTruncated":{"bytes":90000,"head":"think"}}]""")).single()
        assertEquals("reasoning",detail.kind);assertEquals(0,detail.part);assertTrue(detail.text.contains("обрезан на сервере"))
    }
    @Test fun streamingReasoningAllowsSixtyFiveThousandCharacters() {
        var items=MessageDetails.apply(emptyList(),Json.parseToJsonElement("""{"type":"reasoning-start","id":"r"}""").jsonObject)
        items=MessageDetails.apply(items,Json.parseToJsonElement("""{"type":"reasoning-delta","id":"r","delta":${JsonPrimitive("a".repeat(60_000))}}""").jsonObject)
        assertEquals(60_000,items.single().text.length)
    }
    @Test fun aStreamedToolStaysWithinTheLiveCap() {
        val big=JsonPrimitive("y".repeat(100_000))
        val items=MessageDetails.apply(emptyList(),buildJsonObject {put("type","tool-output-available");put("toolCallId","s1");put("toolName","Bash");put("input",buildJsonObject {put("command","ls")});put("output",big)})
        val text=items.single().text
        assertTrue(text.length<=DisplayMetadata.LIVE.total+60)
    }
    @Test fun detailsRoundTripWithPartAndParent() {
        val items=listOf(MessageDetail("a","tool","Bash","Вход: {}","output-available",3,"p"))
        assertEquals(items,MessageDetails.decode(MessageDetails.encode(items)))
        assertEquals(-1,MessageDetails.decode(Json.parseToJsonElement("""[{"id":"a","kind":"tool","label":"x","text":"","state":""}]""")).single().part)
    }
    @Test fun messageTimeIsReadFromTheServerWhenItSendsOne() {
        val messages=ContractV1.transcript(Json.parseToJsonElement("""[{"id":"1","role":"user","parts":[{"type":"text","text":"a"}],"createdAt":"2026-11-18T10:00:00.000Z"},{"id":"2","role":"assistant","parts":[],"metadata":{"createdAt":1731924000000}},{"id":"3","role":"user","parts":[]}]"""))
        assertEquals("2026-11-18T10:00:00.000Z",messages[0].at);assertEquals("1731924000000",messages[1].at);assertEquals("",messages[2].at)
    }

    // JSON below is what the server code produces (transform.ts chunks, stream.ts stored part, stampCreatedAt), copied from running them in gora-dev.
    @Test fun serverStampedMessageTimeIsEpochMillisAsANumber() {
        val messages=ContractV1.transcript(Json.parseToJsonElement("""[{"id":"m1","role":"assistant","parts":[{"type":"text","text":"hi"}],"metadata":{"createdAt":1731924000000}},{"id":"m2","role":"user","parts":[],"metadata":{"provider":"x","createdAt":1731924000000.0}}]"""))
        assertEquals("1731924000000",messages[0].at);assertEquals("1731924000000",messages[1].at)
    }
    @Test fun aStoredSubagentToolPartCarriesItsParentOnThePartItself() {
        val parts=parts("""[{"type":"tool-Task","toolCallId":"toolu_task","toolName":"Task","input":{"prompt":"go"},"state":"call","startedAt":1},{"type":"tool-Read","toolCallId":"toolu_task:toolu_read","toolName":"Read","input":{"file_path":"/a"},"state":"call","startedAt":1,"parentToolCallId":"toolu_task"}]""")
        val items=MessageDetails.history(parts)
        assertEquals("",items[0].parent);assertEquals("toolu_task",items[1].parent);assertEquals(items[0].id,items[1].parent)
    }
    @Test fun aLiveSubagentToolChunkCarriesItsParentInProviderMetadata() {
        var items=MessageDetails.apply(emptyList(),Json.parseToJsonElement("""{"type":"tool-input-available","toolCallId":"toolu_task","toolName":"Task","input":{"prompt":"go"},"providerMetadata":{"custom":{"startedAt":1794958756444}}}""").jsonObject)
        // tool-input-start has no metadata, tool-input-available names the parent; a later result chunk (no metadata) keeps it.
        items=MessageDetails.apply(items,Json.parseToJsonElement("""{"type":"tool-input-start","toolCallId":"toolu_task:toolu_bash","toolName":"Bash"}""").jsonObject)
        assertEquals("",items.last().parent)
        items=MessageDetails.apply(items,Json.parseToJsonElement("""{"type":"tool-input-available","toolCallId":"toolu_task:toolu_bash","toolName":"Bash","input":{"command":"ls"},"providerMetadata":{"custom":{"startedAt":1794958756444,"parentToolCallId":"toolu_task"}}}""").jsonObject)
        assertEquals("toolu_task",items.last().parent)
        items=MessageDetails.apply(items,Json.parseToJsonElement("""{"type":"tool-output-available","toolCallId":"toolu_task:toolu_bash","output":"a"}""").jsonObject)
        assertEquals("toolu_task",items.last().parent);assertEquals("",items.first().parent)
    }

    @Test fun toolPartIsFetchedRedactedAndTagged() {
        MockWebServer().use { server ->
            client(server).use { client ->
                server.enqueue(ok("""{"part":{"type":"tool-Bash","toolCallId":"c5","state":"output-available","input":{"command":"cat big","token":"secret-1"},"output":{"stdout":${JsonPrimitive("z".repeat(50_000))}}},"truncated":true}"""))
                val result=client.toolPart("sub-1",3,7)
                assertTrue(result.truncated);assertEquals(7,result.detail.part)
                assertTrue(result.detail.text.length>50_000)
                assertFalse(result.detail.text.contains("secret-1"))
                val request=server.takeRequest()
                assertTrue(request.path!!.contains("chats.getSubChatToolPart"))
                assertTrue(request.path!!.contains("messageIndex"));assertTrue(request.path!!.contains("partIndex"))
            }
        }
    }
    @Test fun toolPartOnAnOlderServerSaysUnavailableAndAMissingPartSaysNotFound() {
        MockWebServer().use { server ->
            client(server).use { client ->
                server.enqueue(MockResponse().setResponseCode(404).setBody("""[{"error":{"json":{"message":"No procedure","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}}}]"""))
                assertEquals("TOOL_PART_UNAVAILABLE",assertThrows(ProtocolFailure::class.java) {client.toolPart("sub-1",0,0)}.code)
                server.enqueue(ok("null"))
                assertEquals("TOOL_PART_NOT_FOUND",assertThrows(ProtocolFailure::class.java) {client.toolPart("sub-1",0,0)}.code)
            }
        }
    }
    @Test fun transcriptSizeKeysAreSentAndDroppedForAServerThatRejectsThem() {
        MockWebServer().use { server ->
            client(server).use { client ->
                server.enqueue(ok("""{"id":"c1","name":"x","subChats":[]}"""))
                client.chat("c1")
                assertTrue(server.takeRequest().path!!.contains("includeMessages"))
                // an old server rejects the unknown key: asked again without it, remembered for the connection
                server.enqueue(MockResponse().setResponseCode(400).setBody("""[{"error":{"json":{"message":"bad input","code":-32600,"data":{"code":"BAD_REQUEST","httpStatus":400}}}}]"""))
                server.enqueue(ok("""{"messages":[],"start":0,"hasMore":false,"revision":1}"""))
                server.enqueue(ok("""{"id":"s1","chatId":"c1","name":"Основная","messages":"[]"}"""))
                client.subChat("s1")
                val first=server.takeRequest();val second=server.takeRequest()
                assertTrue(first.path!!.contains("compact"));assertFalse(second.path!!.contains("compact"))
            }
        }
    }
}
