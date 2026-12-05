package com.gora.mobile.live

import com.gora.mobile.native.FailureCodes
import com.gora.mobile.native.authFailures
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** 2026-12-02 chat flow: the decoders take what a newer server sends (unknown part types, excluded messages, odd columns), a 403 is one call's refusal. */
class ChatFlowToleranceTest {
    private fun json(text:String)=Json.parseToJsonElement(text)
    private fun parts(text:String)=json(text).jsonArray

    // ---- unknown message parts ----------------------------------------------------------------------------------------------
    @Test fun anUnknownPartTypeIsAQuietGenericRowNotAnError() {
        val details=MessageDetails.history(parts("""[
            {"type":"text","text":"hi"},
            {"type":"step-start"},
            {"type":"data-routing","title":"Модель выбрана автоматически","extra":{"deep":[1,2,3]}},
            {"type":"source-url","url":"https://example.com/a","sourceId":"s1"},
            {"type":"brand-new-part-2027","payload":{"a":1}},
            {"type":123},
            "not an object",
            {"type":"tool-Bash","toolCallId":"c1","state":"output-available","input":{"command":"ls"},"output":{"stdout":"a","exitCode":0}}
        ]"""))
        assertEquals(listOf("note","note","note","tool"),details.map {it.kind})
        val routing=details[0]
        assertEquals("routing",routing.label);assertEquals("Модель выбрана автоматически",routing.text);assertEquals("complete",routing.state);assertEquals(2,routing.part)
        assertEquals("https://example.com/a",details[1].text);assertEquals("source-url",details[1].label)
        assertEquals("brand-new-part-2027",details[2].label);assertEquals("",details[2].text)
        assertEquals(7,details[3].part)
    }
    @Test fun anUnknownPartDoesNotTouchTheMessageTextOrFailTheTranscript() {
        val messages=ContractV1.transcript(json("""[{"id":"m1","role":"assistant","parts":[{"type":"text","text":"ответ"},{"type":"data-future","x":{"y":[]}},{"type":"text","text":"ещё"}],"metadata":{"createdAt":1700000000000}}]"""))
        assertEquals("ответ\nещё",messages.single().text)
        assertEquals("data-future".removePrefix("data-"),messages.single().details.single().label)
    }

    // ---- excluded messages and kind=agent -------------------------------------------------------------------------------------
    @Test fun contextExcludedReachesTheScreenAndOnlyWhenTrue() {
        val messages=ContractV1.transcript(json("""[
            {"id":"a","role":"user","parts":[],"metadata":{"contextExcluded":true,"sessionId":"s-1"}},
            {"id":"b","role":"assistant","parts":[],"metadata":{"contextExcluded":false}},
            {"id":"c","role":"assistant","parts":[],"metadata":{"contextExcluded":"yes"}}
        ]"""))
        assertEquals(JsonPrimitive(true),messages[0].metadata!!["contextExcluded"])
        assertNull(messages[1].metadata);assertNull(messages[2].metadata)
        assertTrue(com.gora.mobile.native.Views.message(messages[0]).toString().contains("\"contextExcluded\":true"))
    }
    @Test fun anAgentChatKeepsItsKindAndOpensAsAWorkspaceChat() {
        val sub=ContractV1.subChat(json("""{"id":"s1","chatId":"c1","name":null,"mode":"plan","provider":"claude-code","model":null,"sessionId":null,"workingDir":null,
            "chat":{"id":"c1","kind":"agent","agentId":"ag-1","worktreePath":"/srv/agents/ag-1","project":{"id":"p","path":"/srv/agents"}},"messages":"[]"}"""))
        assertEquals("agent",sub.context!!.chatKind);assertEquals("plan",sub.context!!.mode);assertEquals("/srv/agents/ag-1",sub.context!!.cwd);assertEquals("Беседа",sub.name)
        val state=com.gora.mobile.native.OwnerState(selectedChatKind="agent")
        assertEquals("workspace",com.gora.mobile.native.Views.role(state))
    }

    // ---- columns a newer server fills differently ---------------------------------------------------------------------------------
    @Test fun aSubChatWithAnUnknownModeOrOddColumnsStillOpens() {
        val sub=ContractV1.subChat(json("""{"id":"s1","chatId":"c1","mode":"future","provider":7,"model":{"x":1},"sessionId":false,"workingDir":null,
            "chat":{"id":"c1","kind":5,"worktreePath":"/srv/w"},"messages":[]}"""))
        assertEquals("agent",sub.context!!.mode);assertNull(sub.context!!.provider);assertNull(sub.context!!.model);assertNull(sub.context!!.chatKind)
    }
    @Test fun aPageWithoutRevisionOrHasMoreIsStillAPage() {
        val page=ContractV1.historyPage(json("""{"messages":[],"start":12,"total":50,"nextBefore":12}"""))
        assertEquals(12,page.page.start);assertTrue(page.page.hasMore);assertEquals(0L,page.page.revision)
        val first=ContractV1.historyPage(json("""{"messages":[],"start":0,"revision":null,"hasMore":null}"""))
        assertFalse(first.page.hasMore);assertEquals(0L,first.page.revision)
    }
    @Test fun oneUnreadableProviderLeavesTheCatalogUsable() {
        val catalog=ContractV1.catalog(json("""{"providers":[
            {"id":"claude-code","label":"Claude","available":true,"stale":false,"modelSource":"live","models":[{"id":"m1","name":"M1"},{"id":"m2"},{"name":"no id"},5]},
            {"label":"no id at all"},
            "junk",
            {"id":"kimi","available":true}
        ]}"""))
        assertEquals(listOf("claude-code","kimi"),catalog.map {it.id})
        assertEquals(listOf("m1","m2"),catalog[0].models.map {it.id});assertEquals("m2",catalog[0].models[1].name)
        assertTrue(catalog[1].models.isEmpty());assertFalse(catalog[1].stale);assertEquals("",catalog[1].modelSource)
    }
    @Test fun savedCompatibleProvidersAreReadOneByOne() {
        val list=MobileContract.compatibleProviders(json("""[
            {"id":"openai:good","name":"Good","enabled":true,"models":["a","b"],"defaultModel":"c"},
            {"id":"not-openai","name":"x","enabled":true,"models":[]},
            {"id":"openai:odd","name":"Odd","models":[{"id":"x"},"y"]}
        ]"""))
        assertEquals(listOf("openai:good","openai:odd"),list.map {it.id})
        assertEquals(listOf("a","b","c"),list[0].models.map {it.id});assertEquals(listOf("y"),list[1].models.map {it.id});assertTrue(list[1].available)
    }
    @Test fun aListOfChatsSkipsARowItCannotRead() {
        val chats=ContractV1.chats(json("""[{"id":"c1","name":"A","projectId":"p"},{"name":"no id"},{"id":"c2","name":5,"projectId":{"x":1}},null]"""))
        assertEquals(listOf("c1","c2"),chats.map {it.id});assertEquals("Без названия",chats[1].name);assertNull(chats[1].projectId)
    }

    // ---- a plain 403 refuses one call ---------------------------------------------------------------------------------------------
    @Test fun aForbiddenBodyKeepsItsCodeAndTheServersRussianWords() {
        val failure=ContractV1.trpcFailure("""[{"error":{"json":{"message":"Только владелец может это сделать","code":-32003,"data":{"code":"FORBIDDEN","httpStatus":403}}}}]""")!!
        assertEquals("FORBIDDEN",failure.code);assertEquals("Только владелец может это сделать",failure.detail)
        assertFalse(failure.code in authFailures)
    }
    @Test fun aRoleRefusalAndTheOtherServerCodesStayThemselves() {
        assertEquals("DEVICE_ROLE_FORBIDDEN",ContractV1.trpcFailure("""[{"error":{"json":{"message":"x","code":-32003,"data":{"code":"FORBIDDEN","cause":"DEVICE_ROLE_FORBIDDEN","reason":"area","area":"files","role":"viewer"}}}}]""")!!.code)
        assertEquals("RATE_LIMITED",ContractV1.trpcFailure("""[{"error":{"json":{"message":"x","code":-32029,"data":{"code":"TOO_MANY_REQUESTS"}}}}]""")!!.code)
        assertEquals("INTERNAL_SERVER_ERROR",ContractV1.trpcFailure("""[{"error":{"json":{"message":"boom","code":-32603,"data":{"code":"INTERNAL_SERVER_ERROR"}}}}]""")!!.code)
        assertEquals(ContractV1.PROCEDURE_MISSING,ContractV1.trpcFailure("""[{"error":{"json":{"message":"No procedure found on path \"x.y\"","code":-32004,"data":{"code":"NOT_FOUND"}}}}]""")!!.code)
        assertNull(ContractV1.trpcFailure("<html>502 Bad Gateway</html>"));assertNull(ContractV1.trpcFailure(null));assertNull(ContractV1.trpcFailure("[]"))
    }
    @Test fun onlyAnUnauthorizedOrMismatchedServerEndsTheSession() {
        assertEquals(setOf("UNAUTHORIZED","PROTOCOL_VERSION","SERVER_PROFILE_MISMATCH","DEVICE_MISMATCH","IDENTITY_UNVERIFIED"),authFailures)
        assertFalse("FORBIDDEN" in authFailures);assertFalse("DEVICE_ROLE_FORBIDDEN" in authFailures)
    }

    // ---- an answer the phone cannot read is not a broken key --------------------------------------------------------------------------
    @Test fun anUnreadableAnswerIsADecodeProblemNeverAKeyOrStorageProblem() {
        assertEquals("DECODE_UNEXPECTED",FailureCodes.codeOf(NoSuchElementException("models")))
        assertEquals("DECODE_UNEXPECTED",FailureCodes.codeOf(ClassCastException()))
        assertEquals("DECODE_UNEXPECTED",FailureCodes.codeOf(kotlinx.serialization.SerializationException("bad")))
        assertEquals("DECODE_UNEXPECTED",ChatCoordinator.safeCode(NoSuchElementException("x")))
        assertEquals("NETWORK_UNCERTAIN",FailureCodes.codeOf(java.net.SocketTimeoutException()))
        assertEquals("LOCAL_STORAGE_OR_LOCK_REQUIRED",ChatCoordinator.safeCode(java.io.IOException("disk")))
        assertEquals("NETWORK_UNCERTAIN",ChatCoordinator.safeCode(ProtocolFailure("NETWORK_UNCERTAIN")))
    }
}
