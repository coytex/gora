package com.gora.mobile.live

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ContractV1Test {
    private fun fixture(name: String) = javaClass.getResource("/protocol/v1/$name")!!.readText()
    @Test fun healthAndWhoamiBindActualDeviceIdentity() {
        val health = ContractV1.health(fixture("health.json"))
        val identity = BoundIdentity("server-a", "profile-a", "phone-a")
        ContractV1.verifyWhoami(ContractV1.batchResults(fixture("whoami-batch.json"), 1).single(), identity)
        assertEquals(7L, health.leaseEpoch)
        assertThrows(ProtocolFailure::class.java) {
            ContractV1.verifyWhoami(ContractV1.batchResults(fixture("whoami-batch.json"), 1).single(), identity.copy(profileId = "other"))
        }
    }
    @Test fun wsConnectionTokenLivesOnlyInFirstMessageAndVersionIsString() {
        val message = Json.parseToJsonElement(ContractV1.connectionParams("fixture-token")).jsonObject
        assertEquals("connectionParams", message["method"]!!.jsonPrimitive.content)
        assertEquals(JsonPrimitive("1"), message["data"]!!.jsonObject["protocolVersion"])
        assertEquals("fixture-token", message["data"]!!.jsonObject["token"]!!.jsonPrimitive.content)
    }
    @Test fun attachUsesActualSubprotocolAndSuperJson() {
        val attach = Json.parseToJsonElement(ContractV1.attachRequest(1, "run-a", 2)).jsonObject
        assertEquals("subscription", attach["method"]!!.jsonPrimitive.content)
        val params = attach["params"]!!.jsonObject
        assertEquals("runs.attach", params["path"]!!.jsonPrimitive.content)
        assertEquals(2, params["input"]!!.jsonObject["json"]!!.jsonObject["afterSeq"]!!.jsonPrimitive.int)
    }
    @Test fun snapshotMetadataDoesNotPretendTextOrCursorApplied() {
        val frame = ContractV1.wsFrame(fixture("ws-snapshot.json"), 1) as ViewerFrame.Snapshot
        assertEquals(4L, frame.run.lastSeq)
        assertEquals("completed", frame.run.status)
    }
    @Test fun batchErrorExposesOnlySafeCode() {
        val failure = assertThrows(ProtocolFailure::class.java) { ContractV1.batchResults(fixture("conflict-batch.json"),1) }
        assertEquals("CONFLICT", failure.code)
        assertFalse(failure.toString().contains("not for logs"))
    }
    @Test fun batchCountAndSubscriptionIdAreStrict() {
        assertThrows(ProtocolFailure::class.java) { ContractV1.batchResults(fixture("start-ack-batch.json"),2) }
        assertThrows(ProtocolFailure::class.java) { ContractV1.wsFrame(fixture("ws-snapshot.json"),9) }
    }
    @Test fun unsupportedVersionIsRejectedBeforeUse() {
        assertThrows(ProtocolFailure::class.java) { ContractV1.health(fixture("health.json").replace("protocolVersion\":1", "protocolVersion\":2")) }
    }
    @Test fun unauthenticatedConnectionErrorWithNullIdIsClassifiedBeforeSubscriptionId() {
        val body="""{"id":null,"error":{"json":{"message":"not for logs","code":-32001,"data":{"code":"UNAUTHORIZED","httpStatus":401}}}}"""
        val failure=assertThrows(ProtocolFailure::class.java) { ContractV1.wsFrame(body,1) }
        assertEquals("UNAUTHORIZED",failure.code)
    }
    @Test fun lockedTokenWhoamiIsAnAgentBoundToOurDeviceAndSubChat() {
        val identity=BoundIdentity("server-a","profile-a","device-a")
        val who=Json.parseToJsonElement("""{"identity":{"kind":"agent","tokenId":"t1","scopes":[],"deviceId":"device-a","lockedSubChatId":"lock"},"serverId":"server-a","profileId":"profile-a","protocolVersion":1,"leaseEpoch":3}""")
        ContractV1.verifyWhoami(who,identity,"agent","lock")
        assertEquals("DEVICE_MISMATCH",assertThrows(ProtocolFailure::class.java) {ContractV1.verifyWhoami(who,identity)}.code)
        assertEquals("DEVICE_MISMATCH",assertThrows(ProtocolFailure::class.java) {ContractV1.verifyWhoami(who,identity,"agent","other")}.code)
        assertEquals("DEVICE_MISMATCH",assertThrows(ProtocolFailure::class.java) {ContractV1.verifyWhoami(who,identity.copy(deviceId="device-b"),"agent","lock")}.code)
    }
    @Test fun lockedUnsupportedMessageBecomesItsOwnCodeWithoutServerText() {
        val body="""[{"error":{"json":{"message":"LOCKED_UNSUPPORTED: Разблокируйте телефон, чтобы продолжить","code":-32003,"data":{"code":"FORBIDDEN","httpStatus":403}}}}]"""
        assertEquals("LOCKED_UNSUPPORTED",assertThrows(ProtocolFailure::class.java) {ContractV1.batchResults(body,1)}.code)
        val plain="""[{"error":{"json":{"message":"Locked-assistant token is limited to its lock-screen chat","code":-32003,"data":{"code":"FORBIDDEN","httpStatus":403}}}}]"""
        assertEquals("FORBIDDEN",assertThrows(ProtocolFailure::class.java) {ContractV1.batchResults(plain,1)}.code)
    }
    /** N1: a refused role is its own code with the area, reason and role, and it is not one of the sign-out codes. */
    @Test fun roleRefusalInABatchItemIsItsOwnCodeWithMachineFields() {
        val body="""[{"error":{"json":{"message":"Device role viewer cannot call terminal.write","code":-32003,"data":{"code":"FORBIDDEN","httpStatus":403,"cause":"DEVICE_ROLE_FORBIDDEN","reason":"area","area":"terminal","role":"viewer"}}}}]"""
        val failure=assertThrows(ProtocolFailure::class.java) {ContractV1.batchResults(body,1)}
        assertEquals("DEVICE_ROLE_FORBIDDEN",failure.code)
        assertEquals("area=terminal;reason=area;role=viewer",failure.detail)
        assertFalse(failure.code in com.gora.mobile.native.authFailures)
    }
    @Test fun roleRefusalInA403BodyIsReadFromBothShapes() {
        val trpc="""[{"error":{"json":{"message":"x","code":-32003,"data":{"code":"FORBIDDEN","cause":"DEVICE_ROLE_FORBIDDEN","reason":"path","area":"files","role":"viewer"}}}}]"""
        assertEquals("area=files;reason=path;role=viewer",ContractV1.roleForbiddenFailure(trpc)?.detail)
        val flat="""{"error":"forbidden","cause":"DEVICE_ROLE_FORBIDDEN","reason":"area","area":"mac","role":"projects","message":"Роль не разрешает"}"""
        val failure=ContractV1.roleForbiddenFailure(flat)!!
        assertEquals("DEVICE_ROLE_FORBIDDEN",failure.code)
        assertEquals("area=mac;reason=area;role=projects",failure.detail)
    }
    @Test fun otherForbiddenBodiesStayForbiddenAndOddFieldValuesNeverTravel() {
        assertNull(ContractV1.roleForbiddenFailure("""[{"error":{"json":{"message":"Locked-assistant token is limited","code":-32003,"data":{"code":"FORBIDDEN","httpStatus":403}}}}]"""))
        assertNull(ContractV1.roleForbiddenFailure("not json"))
        assertNull(ContractV1.roleForbiddenFailure(""))
        val odd="""{"error":"forbidden","cause":"DEVICE_ROLE_FORBIDDEN","reason":"area; role=owner","area":"Файлы","role":"viewer"}"""
        assertEquals("role=viewer",ContractV1.roleForbiddenFailure(odd)?.detail)
    }
    /** 2.0.0-beta.24: `voice.voices` with an English Piper voice (no gender in its label) → `gender: undefined` in SuperJSON meta. */
    @Test fun undefinedOptionalPropertiesAreAbsentNotFatal() {
        val wrapped = Json.parseToJsonElement("""{"json":{"engine":"local","voices":[{"id":"ru_RU-irina-medium","gender":"female"},{"id":"en_US-lessac-medium"}]},"meta":{"values":{"voices.1.gender":["undefined"],"at":["Date"]}}}""")
        val voices = ContractV1.unwrap(wrapped).jsonObject["voices"]!!.jsonArray
        assertEquals(2, voices.size)
        assertNull(voices[1].jsonObject["gender"])
        assertEquals("SUPERJSON_TYPE_UNSUPPORTED", assertThrows(ProtocolFailure::class.java) {
            ContractV1.unwrap(Json.parseToJsonElement("""{"json":{"a":"1"},"meta":{"values":{"a":["bigint"]}}}"""))
        }.code)
    }
    @Test fun subChatAcceptsEmptyAndMissingMessagesForLeanChatsGet() {
        val base="""{"id":"s1","chatId":"c1","name":"Беседа","mode":"agent","messages":%s}"""
        assertTrue(ContractV1.subChat(Json.parseToJsonElement(base.format("\"[]\""))).messages.isEmpty())
        assertTrue(ContractV1.subChat(Json.parseToJsonElement(base.format("[]"))).messages.isEmpty())
        assertTrue(ContractV1.subChat(Json.parseToJsonElement("""{"id":"s1","chatId":"c1","mode":"agent"}""")).messages.isEmpty())
    }
    @Test fun compactPageReadsNextBeforeAndTruncationMarkers() {
        val page=ContractV1.historyPage(Json.parseToJsonElement("""{"messages":[{"id":"m1","role":"assistant","parts":[
            {"type":"text","text":"начало","goraTruncated":{"bytes":200000,"head":"начало"}},
            {"type":"tool-Bash","toolCallId":"t1","state":"output-available","input":{"command":"ls"},"output":{"__goraTruncated":true,"bytes":9000,"head":"первые строки"}},
            {"type":"data-image","data":{"base64Data":{"__goraTruncated":true,"bytes":5000000},"mediaType":"image/png"}}]}],"start":12,"nextBefore":12,"hasMore":true,"revision":7}"""))
        assertEquals(12,page.page.nextBefore);assertEquals(7L,page.page.revision);assertTrue(page.page.hasMore)
        val message=page.messages.single()
        assertTrue(message.text.startsWith("начало"));assertTrue(message.text.contains("текст обрезан, всего 196 КБ"))
        val tool=message.details.first { it.kind=="tool" }
        // The marker stays in the detail as the server wrote it: the phone shows its head and fetches the part on demand (getSubChatToolPart).
        assertTrue(tool.text.contains("\"__goraTruncated\":true"));assertTrue(tool.text.contains("\"bytes\":9000"));assertTrue(tool.text.contains("первые строки"))
        assertEquals(1,tool.part)
    }
    @Test fun pageWithoutNextBeforeStillReadsStart() {
        assertEquals(3,ContractV1.historyPage(Json.parseToJsonElement("""{"messages":[],"start":3,"hasMore":false}""")).page.nextBefore)
    }
    /** A replay produced by the server's own compactor (src/main/lib/runs/replay.ts): seq is monotonic, not dense. */
    @Test fun realCompactedReplayParsesAndItsSeqSkipsRows() {
        val doc = Json.parseToJsonElement(fixture("replay-compacted.json")).jsonObject
        val events = doc["frames"]!!.jsonArray.map { ContractV1.wsFrame(it.toString(), 1) as ViewerFrame.Event }
        val rows = doc["rows"]!!.jsonPrimitive.long
        assertTrue("fewer frames than persisted rows", events.size < rows)
        assertEquals(rows, events.last().seq)
        assertEquals(events.map { it.seq }.sorted(), events.map { it.seq })
        assertTrue(events.zipWithNext().any { (a, b) -> b.seq > a.seq + 1 })
        var projection = StreamProjection("run-a")
        events.forEach { projection = projection.apply(it) }
        assertEquals(rows, projection.cursor)
        assertTrue(projection.finished)
        assertEquals("Смотрю проект, сейчас вернусь.\n\nГотово: файл прочитан, ошибок нет.", projection.text)
    }
    @Test fun aSeqAboveTheCursorIsAcceptedAndOlderOnesAreIgnored() {
        val start = ViewerFrame.Event(1, Json.parseToJsonElement("""{"type":"text-start","id":"p"}""").jsonObject)
        val jump = ViewerFrame.Event(40, Json.parseToJsonElement("""{"type":"text-delta","id":"p","delta":"x"}""").jsonObject)
        val projection = StreamProjection("run-a").apply(start).apply(jump)
        assertEquals(40L, projection.cursor)
        assertSame(projection, projection.apply(start))
        assertEquals("x", projection.text)
    }
}
