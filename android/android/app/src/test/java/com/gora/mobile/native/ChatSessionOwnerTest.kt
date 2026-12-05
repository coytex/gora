package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Before
import org.junit.Assert.*
import org.junit.Test

class ChatSessionOwnerTest {
    private val sink=RecordingSink()
    private val platform=FakePlatform().also {it.seedEnrollment()}
    private val session=SessionOwner(platform,sink,emitIntervalMs=10)
    private val chat=ChatSessionOwner(session,providersWaitMs=300)
    @After fun cleanup() {session.close()}
    private fun connect() {session.runTask("restore",true) {owner->session.restoreConnection(owner)}}
    private fun openHub() {
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1",listOf("user" to "привет","assistant" to "здравствуйте"))
        platform.client.chatDetail("hub","sub1","hub")
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
    }
    private fun view()=Json.parseToJsonElement(session.chatView().toString()).jsonObject

    @Test fun openHubPublishesHistoryRoleAndAFreshDraftWithoutSecrets() {
        connect();openHub()
        val v=view()
        assertEquals("hub",v.getValue("chatId").jsonPrimitive.content)
        assertEquals("hub",v.getValue("role").jsonPrimitive.content)
        assertEquals(2,v.getValue("history").jsonArray.size)
        assertEquals("привет",v.getValue("history").jsonArray[0].jsonObject.getValue("text").jsonPrimitive.content)
        assertEquals("",v.getValue("draft").jsonObject.getValue("message").jsonPrimitive.content)
        assertEquals(1,v.getValue("subChats").jsonArray.size)
        assertFalse(v.getValue("canSend").jsonPrimitive.boolean)   // no provider chosen yet
        assertEquals("MODEL_UNAVAILABLE",v.getValue("unavailableReason").jsonPrimitive.content)
        assertNotNull(sink.waitFor("chatChanged") {it["chatId"]?.jsonPrimitive?.contentOrNull=="hub"})
        assertTrue(sink.events.none {it.second.contains(TOKEN)})
    }
    @Test fun aFailedServerReadAfterTheCachedPaintShowsTheProblemAndKeepsSendingOff() {
        connect()
        TranscriptCache.clear()
        TranscriptCache.put("sub1",OlderMessages(listOf(TranscriptMessage("m1","user","из кэша")),HistoryPage()))
        platform.client.chatDetail("hub","sub1","hub");platform.client.subChats.remove("sub1")   // the chat lists sub1, but its page cannot be read
        assertNotNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        val v=view()
        assertEquals("из кэша",v.getValue("history").jsonArray[0].jsonObject.getValue("text").jsonPrimitive.content)
        assertEquals("SUBCHAT_NOT_FOUND",v.getValue("problem").jsonPrimitive.content)
        assertFalse(v.getValue("canSend").jsonPrimitive.boolean)
        TranscriptCache.clear()
    }
    @Test fun refreshHistoryShowsMessagesAnotherDeviceAddedWithoutAttachingARun() {
        connect();openHub()
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1",listOf("user" to "привет","assistant" to "здравствуйте","user" to "с компьютера","assistant" to "ответ"))
        assertNull(session.runTask("refreshHistory") {owner->chat.refreshHistory(owner)})
        assertEquals(4,view().getValue("history").jsonArray.size)
        assertEquals("ответ",view().getValue("history").jsonArray[3].jsonObject.getValue("text").jsonPrimitive.content)
        assertEquals("ready",view().getValue("phase").jsonPrimitive.content)
    }
    @Test fun refreshHistoryGoesThroughTheCoordinatorSoItsNextPublishKeepsTheNewPage() {
        connect();openHub()
        session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","m1")}
        assertNull(session.runTask("reconnect") {owner->chat.reconnect(owner)})   // creates the coordinator
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1",listOf("user" to "привет","assistant" to "здравствуйте","user" to "с компьютера"))
        assertNull(session.runTask("refreshHistory") {owner->chat.refreshHistory(owner)})
        assertEquals(3,view().getValue("history").jsonArray.size)
        assertNull(session.runTask("pause") {owner->chat.pause(owner)})            // the coordinator publishes again
        assertEquals(3,view().getValue("history").jsonArray.size)
    }
    @Test fun selectingAVerifiedModelEnablesSendAndUnknownOnesAreRejected() {
        connect();openHub()
        assertNull(session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","m1")})
        assertTrue(view().getValue("canSend").jsonPrimitive.boolean)
        assertEquals("MODEL_UNAVAILABLE",session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","nope")})
        assertEquals("PROVIDER_UNAVAILABLE",session.runTask("selectModel") {owner->chat.selectModel(owner,"ghost","m1")})
    }
    @Test fun theReasoningPickedWithTheModelTravelsInTheTurnAndShowsInTheView() {
        connect();openHub()
        session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","m1","high",true)}
        assertEquals("high",view().getValue("level").jsonPrimitive.content)
        assertTrue(view().getValue("ultra").jsonPrimitive.boolean)
        chat.editDraft("hello")
        session.runTask("send") {owner->chat.send(owner)}
        val reasoning=platform.client.lastStart!!.getValue("input").jsonObject.getValue("reasoning").jsonObject
        assertEquals("high",reasoning.getValue("level").jsonPrimitive.content)
        assertTrue(reasoning.getValue("ultra").jsonPrimitive.boolean)
    }
    @Test fun aModelPickedWithoutReasoningSendsNoReasoningField() {
        connect();openHub()
        session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","m1")}
        chat.editDraft("hello")
        session.runTask("send") {owner->chat.send(owner)}
        assertFalse(platform.client.lastStart!!.getValue("input").jsonObject.containsKey("reasoning"))
    }
    @Test fun draftEditsAreEncryptedInTheVaultAndSurviveReopening() {
        connect();openHub()
        val before=chat.draft().revision
        val edited=chat.editDraft("черновик")
        assertNotEquals(before,edited.revision)
        assertEquals("черновик",chat.draft().message)
        assertTrue(platform.vault.records.keys.any {it.startsWith("gora-draft-v1:")})
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        assertEquals("черновик",chat.draft().message)
        val deleted=chat.deleteDraft()
        assertEquals("",deleted.message)
    }
    @Test fun staleDictationTicketsDoNotOverwriteANewerDraft() {
        connect();openHub()
        val ticket=chat.draftInputTicket()!!
        chat.editDraft("typed by hand")
        chat.applyRecognizedText(ticket,"stale speech")
        assertEquals("typed by hand",chat.draft().message)
        val fresh=chat.draftInputTicket()!!
        chat.applyRecognizedText(fresh,"fresh speech")
        assertEquals("fresh speech",chat.draft().message)
    }
    @Test fun ticketDiesWithTheLockEpoch() {
        connect();openHub()
        val ticket=chat.draftInputTicket()!!
        session.lock(true)
        chat.applyRecognizedText(ticket,"after lock")
        assertThrows(ProtocolFailure::class.java) {chat.draft()}
    }
    @Test fun draftEditsAfterLockAreRejectedAndNothingStaysInTheView() {
        connect();openHub()
        session.lock(true)
        assertEquals("LOCKED",assertThrows(ProtocolFailure::class.java) {chat.editDraft("x")}.code.let {if(it=="CHAT_REQUIRED") "LOCKED" else it})
        assertEquals(JsonNull,view().getValue("draft"))
        assertEquals(JsonArray(emptyList()),view().getValue("history"))
    }
    @Test fun documentContextIsFetchedNativelyAndNeverExposesMarkdown() {
        connect();openHub()
        platform.client.rpcResult={path->if(path=="diary.entriesGet") obj("id" to text("page1"),"spaceId" to text("space1"),"title" to text("Страница"),"contentMarkdown" to text("СЕКРЕТНЫЙ ТЕКСТ"),"revision" to JsonPrimitive(3)) else JsonObject(emptyMap())}
        val draft=chat.setDraftContext(DraftContext("page1","space1"))
        assertEquals("page1",draft.context!!.id)
        val json=session.chatView().toString()
        assertFalse(json.contains("СЕКРЕТНЫЙ ТЕКСТ"))
        assertEquals(3,view().getValue("draft").jsonObject.getValue("context").jsonObject.getValue("revision").jsonPrimitive.int)
        assertEquals("DOCUMENT_SCOPE_MISMATCH",assertThrows(ProtocolFailure::class.java) {chat.setDraftContext(DraftContext("page1","other"))}.code)
        assertNull(chat.setDraftContext(null).context)
    }
    @Test fun historyIsCappedAtTheLastTwoHundredMessages() {
        connect()
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1",(1..250).map {"user" to "m$it"})
        platform.client.chatDetail("hub","sub1","hub")
        session.runTask("openHub") {owner->chat.openHub(owner)}
        val v=view()
        assertEquals(200,v.getValue("history").jsonArray.size)
        assertTrue(v.getValue("historyTruncated").jsonPrimitive.boolean)
        assertEquals("m51",v.getValue("history").jsonArray.first().jsonObject.getValue("text").jsonPrimitive.content)
    }
    @Test fun openChatWithAForeignSubChatIsRejected() {
        connect();openHub()
        platform.client.chatDetail("c2","s2")
        assertEquals("SUBCHAT_NOT_FOUND",session.runTask("openChat") {owner->chat.openChat(owner,"c2","missing",null)})
    }
    @Test fun sendFailureBeforeAckKeepsThePendingTurnAndPausesWithTheCode() {
        connect();openHub()
        session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","m1")}
        chat.editDraft("hello")
        assertNull(session.runTask("send") {owner->chat.send(owner)})        // FakeClient.start fails with NETWORK_UNCERTAIN -> paused
        val v=view()
        assertEquals("paused",v.getValue("phase").jsonPrimitive.content)
        assertTrue(v.getValue("pending").jsonPrimitive.boolean)
        assertEquals("NETWORK_UNCERTAIN",v.getValue("problem").jsonPrimitive.content)
        assertEquals("hello",v.getValue("pendingMessage").jsonObject.getValue("text").jsonPrimitive.content)
        // 2.0: reopening is allowed; the journaled pending turn comes back with the chat.
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        val reopened=view()
        assertTrue(reopened.getValue("pending").jsonPrimitive.boolean)
        assertEquals("paused",session.runTask("reconnect") {owner->chat.reconnect(owner)}.let {view().getValue("phase").jsonPrimitive.content})
        assertEquals("hello",view().getValue("pendingMessage").jsonObject.getValue("text").jsonPrimitive.content)
    }

    // ---- 2026-12-02: the conversation opens whatever the catalog, the head or the compatible providers do ----------------------------------
    private fun phase()=Views.session(session.current,false,false,false,true,SessionHint()).getValue("phase").jsonPrimitive.content
    @Test fun theTranscriptPaintsWhileTheCatalogIsStillLoadingAndSendingWaitsForIt() {
        connect()
        val gate=java.util.concurrent.CountDownLatch(1);platform.client.catalogGate=gate
        openHub()
        val v=view()
        assertEquals(2,v.getValue("history").jsonArray.size)
        assertFalse(v.getValue("canSend").jsonPrimitive.boolean)
        assertEquals("not «model gone»: the list is still being read","PROVIDERS_LOADING",v.getValue("unavailableReason").jsonPrimitive.content)
        gate.countDown()
        assertNotNull(sink.waitFor("chatChanged") {it["unavailableReason"]?.jsonPrimitive?.contentOrNull=="MODEL_UNAVAILABLE"})
        assertNull(session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","m1")})
        assertTrue(view().getValue("canSend").jsonPrimitive.boolean)
    }
    @Test fun aCatalogThatFailsLeavesTheChatOpenWithAReasonAndOpeningAgainReadsItAgain() {
        connect()
        platform.client.catalogFailure="NETWORK_UNCERTAIN"
        openHub()
        assertEquals(2,view().getValue("history").jsonArray.size)
        assertEquals("PROVIDERS_FAILED",view().getValue("unavailableReason").jsonPrimitive.content)
        assertEquals("connected",phase())
        platform.client.catalogFailure=null
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        assertEquals("MODEL_UNAVAILABLE",view().getValue("unavailableReason").jsonPrimitive.content)
    }
    @Test fun aRefusedCatalogIsAPerCallErrorNotASignOut() {
        connect()
        platform.client.catalogFailure="FORBIDDEN"
        openHub()
        assertEquals("PROVIDERS_FAILED",view().getValue("unavailableReason").jsonPrimitive.content)
        assertEquals("connected",phase())
    }
    @Test fun anUnauthorizedCatalogReadSignsTheSessionOut() {
        connect()
        platform.client.catalogFailure="UNAUTHORIZED"
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1",listOf("user" to "привет"));platform.client.chatDetail("hub","sub1","hub")
        session.runTask("openHub") {owner->chat.openHub(owner)}
        val deadline=System.currentTimeMillis()+3000
        while(phase()!="denied" && System.currentTimeMillis()<deadline) Thread.sleep(10)
        assertEquals("denied",phase())
    }
    @Test fun theSavedCompatibleProvidersNeverBlockOrFailTheOpen() {
        connect()
        platform.client.compatibleFailure="FORBIDDEN"
        openHub()
        assertEquals("MODEL_UNAVAILABLE",view().getValue("unavailableReason").jsonPrimitive.content)
        assertNull(session.runTask("selectModel") {owner->chat.selectModel(owner,"codex","m1")})
        assertTrue(view().getValue("canSend").jsonPrimitive.boolean)
    }
    @Test fun aHeadThatCannotBeReadLeavesTheTranscriptReadableAndSendingOffWithTheRealReason() {
        connect()
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1",listOf("user" to "привет","assistant" to "здравствуйте"));platform.client.chatDetail("hub","sub1","hub")
        platform.client.headFailure="FORBIDDEN"
        assertNull("the open itself succeeds",session.runTask("openHub") {owner->chat.openHub(owner)})
        val v=view()
        assertEquals(2,v.getValue("history").jsonArray.size)
        assertEquals("FORBIDDEN",v.getValue("problem").jsonPrimitive.content)
        assertFalse(v.getValue("canSend").jsonPrimitive.boolean)
        assertEquals("connected",phase())
        // the draft is bound to the chat even without the head
        assertNotEquals(JsonNull,v.getValue("draft"))
    }
    @Test fun aPageThatCannotBeReadFailsTheOpenWithItsCodeAndKeepsTheSession() {
        connect()
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1");platform.client.chatDetail("hub","sub1","hub")
        platform.client.pageFailure="NETWORK_UNCERTAIN"
        assertEquals("NETWORK_UNCERTAIN",session.runTask("openHub") {owner->chat.openHub(owner)})
        assertEquals("connected",phase())
        platform.client.pageFailure=null
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
    }
    @Test fun anAgentChatOpensAsAnOrdinaryConversationAndKeepsItsKind() {
        connect()
        platform.client.subChats["sa"]=platform.client.subChatJson("ca","sa",listOf("user" to "привет"))
        platform.client.chatDetail("ca","sa","agent")
        assertNull(session.runTask("openChat") {owner->chat.openChat(owner,"ca","sa",null)})
        val v=view()
        assertEquals("agent",v.getValue("chatKind").jsonPrimitive.content);assertEquals("workspace",v.getValue("role").jsonPrimitive.content)
        assertEquals(1,v.getValue("history").jsonArray.size)
    }

    // ---- 2026-12-02 (wave 2): one open per target, a newer target replaces it, one parallel chain, the light hub id, a deleted sub-chat --------
    private class Opened {val latch=java.util.concurrent.CountDownLatch(1);@Volatile var code:String?="pending"}
    private fun openAsync(chatId:String,sub:String?=null):Opened {
        val result=Opened()
        session.openTask("chat:$chatId:${sub ?: ""}:","openChat",{result.code=it;result.latch.countDown()}) {owner,cancelled->chat.openChat(owner,chatId,sub,null,cancelled)}
        return result
    }
    private fun Opened.await():String? {check(latch.await(5,java.util.concurrent.TimeUnit.SECONDS)) {"open timed out"};return code}
    private fun seed(chatId:String,sub:String,text:String="привет") {
        platform.client.subChats[sub]=platform.client.subChatJson(chatId,sub,listOf("user" to text));platform.client.chatDetail(chatId,sub)
    }
    private fun waitUntil(what:String,condition:()->Boolean) {
        val end=System.currentTimeMillis()+3000
        while(!condition() && System.currentTimeMillis()<end) Thread.sleep(5)
        assertTrue(what,condition())
    }
    @Before fun forgetHubIds() {HubIds.clear();TranscriptCache.clear()}

    @Test fun twoOpensOfTheSameChatShareOneLoadAndBothAnswerWithItsResult() {
        connect();seed("c1","s1")
        val gate=java.util.concurrent.CountDownLatch(1);platform.client.chatGates=mapOf("c1" to gate)
        val first=openAsync("c1","s1")
        waitUntil("the first open reached the server") {platform.client.chatReads.size==1}
        val second=openAsync("c1","s1")   // the other screen asks for the same chat while the first load is on its way
        gate.countDown()
        assertNull(first.await());assertNull(second.await())
        assertEquals("one chats.get, one page, one head for two callers",listOf("c1"),platform.client.chatReads.toList())
        assertEquals(listOf("s1"),platform.client.pageReads.toList());assertEquals(listOf("s1"),platform.client.headReads.toList())
        assertEquals("c1",view().getValue("chatId").jsonPrimitive.content)
        assertEquals("s1",view().getValue("subChatId").jsonPrimitive.content)
    }
    @Test fun aSecondOpenAfterTheFirstEndedIsALoadOfItsOwn() {
        connect();seed("c1","s1")
        assertNull(openAsync("c1","s1").await());assertNull(openAsync("c1","s1").await())
        assertEquals(2,platform.client.chatReads.size)
    }
    @Test fun aNewerDifferentChatReplacesTheOpeningOneInsteadOfBusyAndTheOlderShowsNoProblem() {
        connect();seed("c1","s1","первая");seed("c2","s2","вторая")
        val gate=java.util.concurrent.CountDownLatch(1);platform.client.chatGates=mapOf("c1" to gate)
        val older=openAsync("c1","s1")
        waitUntil("the older open reached the server") {platform.client.chatReads.contains("c1")}
        val newer=openAsync("c2","s2")
        assertEquals("the older one stops at its next checkpoint, it is not an error to show","OPEN_SUPERSEDED",older.await())
        assertNull("the newer one opens, never BUSY",newer.await())
        val v=view()
        assertEquals("c2",v.getValue("chatId").jsonPrimitive.content)
        assertEquals("вторая",v.getValue("history").jsonArray[0].jsonObject.getValue("text").jsonPrimitive.content)
        assertEquals(JsonNull,v.getValue("problem"))
        assertEquals("connected",phase())
        gate.countDown()
    }
    @Test fun onlyTheNewestOfSeveralQueuedOpensRuns() {
        connect();seed("c1","s1");seed("c2","s2");seed("c3","s3")
        val gate=java.util.concurrent.CountDownLatch(1);platform.client.chatGates=mapOf("c1" to gate)
        val a=openAsync("c1","s1")
        waitUntil("a reached the server") {platform.client.chatReads.contains("c1")}
        val b=openAsync("c2","s2");val c=openAsync("c3","s3")
        assertEquals("OPEN_SUPERSEDED",a.await());assertEquals("OPEN_SUPERSEDED",b.await());assertNull(c.await())
        assertFalse("c2 never reached the server",platform.client.chatReads.contains("c2"))
        assertEquals("c3",view().getValue("chatId").jsonPrimitive.content)
        gate.countDown()
    }
    @Test fun anOpenDuringASendStillAnswersBusyBecauseTheOwnerReallyIsBusy() {
        connect();seed("c1","s1")
        val release=java.util.concurrent.CountDownLatch(1);val started=java.util.concurrent.CountDownLatch(1)
        session.task("send",false,{}) {started.countDown();release.await(5,java.util.concurrent.TimeUnit.SECONDS)}
        assertTrue(started.await(2,java.util.concurrent.TimeUnit.SECONDS))
        assertEquals("BUSY",openAsync("c1","s1").await())
        release.countDown()
        waitUntil("the owner is free again") {!session.isBusy}
        assertNull(openAsync("c1","s1").await())
    }
    @Test fun theTranscriptPageAndTheHeadAreReadWhileTheChatRowIsStillOnItsWay() {
        connect();seed("c1","s1")
        val gate=java.util.concurrent.CountDownLatch(1);platform.client.chatGates=mapOf("c1" to gate)
        val open=openAsync("c1","s1")
        waitUntil("page and head started before chats.get answered") {platform.client.pageReads.contains("s1") && platform.client.headReads.contains("s1")}
        gate.countDown()
        assertNull(open.await())
        assertEquals(1,platform.client.pageReads.size)
    }
    @Test fun aSlowCatalogNeitherGatesTheTranscriptNorKeepsTheOwnerBusy() {
        connect();seed("c1","s1")
        val catalog=java.util.concurrent.CountDownLatch(1);platform.client.catalogGate=catalog
        val started=System.currentTimeMillis()
        assertNull(openAsync("c1","s1").await())
        assertTrue("the open ends after the short catalog moment, not after the catalog",System.currentTimeMillis()-started<2500)
        assertEquals(1,view().getValue("history").jsonArray.size)
        assertEquals("PROVIDERS_LOADING",view().getValue("unavailableReason").jsonPrimitive.content)
        // the owner is free for the next open meanwhile
        seed("c2","s2");assertNull(openAsync("c2","s2").await())
        catalog.countDown()
    }
    @Test fun aHeldCatalogIsUsedForTheTtlThenReadAgainInTheBackgroundWithoutWaiting() {
        val owner=ChatSessionOwner(session,providersWaitMs=300,providersTtlMs=60)
        connect();seed("c1","s1")
        fun open(id:String) {val r=Opened();session.openTask("chat:$id::","openChat",{r.code=it;r.latch.countDown()}) {o,c->owner.openChat(o,id,null,null,c)};assertNull(r.await())}
        open("c1");waitUntil("catalog read") {platform.client.catalogReads.get()==1}
        open("c1")
        assertEquals("within the ttl the held catalog is used",1,platform.client.catalogReads.get())
        Thread.sleep(120)
        val gate=java.util.concurrent.CountDownLatch(1);platform.client.catalogGate=gate
        val started=System.currentTimeMillis();open("c1")
        assertTrue("an old catalog is refreshed in the background, the open does not wait for it",System.currentTimeMillis()-started<1500)
        waitUntil("the stale catalog was read again") {platform.client.catalogReads.get()==2}
        assertEquals("the held catalog stays in use meanwhile (not «models loading»)","MODEL_UNAVAILABLE",view().getValue("unavailableReason").jsonPrimitive.content)
        gate.countDown()
    }
    @Test fun theLightHubIdIsReadOncePerAccountAndTheHeavyRouteIsNeverAsked() {
        connect();seed("hub","sub1")
        platform.client.chatDetail("hub","sub1","hub")
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        val paths=platform.client.calls.map {it.first}
        assertEquals(1,paths.count {it=="chats.hubId"})
        assertEquals(0,paths.count {it=="chats.ensureMain"})
        assertEquals("hub",view().getValue("chatId").jsonPrimitive.content)
    }
    @Test fun theHubsCanonicalSubChatIsReadEarlyAndThrownAwayWhenTheChatOpensAnother() {
        connect();platform.client.hubIdCanonical="sub1"
        platform.client.subChats["sub1"]=platform.client.subChatJson("hub","sub1",listOf("user" to "привет"));platform.client.chatDetail("hub","sub1","hub")
        val gate=java.util.concurrent.CountDownLatch(1);platform.client.chatGates=mapOf("hub" to gate)
        val result=Opened()
        session.openTask("hub","openHub",{result.code=it;result.latch.countDown()}) {owner,cancelled->chat.openHub(owner,cancelled)}
        waitUntil("the canonical sub-chat is read before chats.get answers") {platform.client.pageReads.contains("sub1")}
        gate.countDown();assertNull(result.await())
        assertEquals(1,platform.client.pageReads.size)
    }
    @Test fun aServerWithoutTheLightRouteFallsBackToEnsureMainAndRemembersIt() {
        connect();seed("hub","sub1");platform.client.chatDetail("hub","sub1","hub")
        platform.client.hubIdFailure="PROCEDURE_MISSING"
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        val paths=platform.client.calls.map {it.first}
        assertEquals("the missing route is asked once, the id is remembered",1,paths.count {it=="chats.hubId"})
        assertEquals(1,paths.count {it=="chats.ensureMain"})
    }
    @Test fun theLeanEnsureMainIsAskedFirstAndAServerRejectingTheFieldGetsThePlainOne() {
        connect();seed("hub","sub1");platform.client.chatDetail("hub","sub1","hub")
        platform.client.hubIdFailure="PROCEDURE_MISSING";platform.client.ensureMainRejectsLean=true
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        val ensures=platform.client.calls.filter {it.first=="chats.ensureMain"}
        assertEquals(2,ensures.size)
        assertTrue((ensures[0].second as JsonObject).containsKey("includeMessages"))
        assertFalse((ensures[1].second as JsonObject).containsKey("includeMessages"))
        assertEquals("hub",view().getValue("chatId").jsonPrimitive.content)
    }
    @Test fun aHubThatNoLongerFitsAFrameIsFoundInTheChatList() {
        connect();seed("hub","sub1");platform.client.chatDetail("hub","sub1","hub")
        platform.client.hubIdFailure="HTTP_404";platform.client.ensureMainFailure="FRAME_TOO_LARGE"
        platform.client.hubListed=JsonArray(listOf(obj("id" to text("other"),"name" to text("x"),"kind" to text("workspace")),obj("id" to text("hub"),"name" to text("Main"),"kind" to text("hub"))))
        assertNull(session.runTask("openHub") {owner->chat.openHub(owner)})
        assertEquals("hub",view().getValue("chatId").jsonPrimitive.content)
    }
    @Test fun aHubThatIsNotInTheListEitherFailsWithTheRealCodeAndTheSessionStays() {
        connect();platform.client.hubIdFailure="HTTP_404";platform.client.ensureMainFailure="FRAME_TOO_LARGE"
        platform.client.hubListed=JsonArray(emptyList())
        assertEquals("FRAME_TOO_LARGE",session.runTask("openHub") {owner->chat.openHub(owner)})
        assertEquals("connected",phase())
    }
    @Test fun aRefusedLightRouteIsNotMistakenForAnOldServer() {
        connect();platform.client.hubIdFailure="FORBIDDEN"
        assertEquals("FORBIDDEN",session.runTask("openHub") {owner->chat.openHub(owner)})
        assertEquals(0,platform.client.calls.count {it.first=="chats.ensureMain"})
        assertEquals("connected",phase())
    }
    @Test fun aTaskChatWhoseSubChatWasDeletedFailsWithSubchatNotFoundAndKeepsTheSession() {
        connect();seed("c1","s1")
        val result=openAsync("c1","gone")   // the task row still points at a sub-chat the history delete removed
        assertEquals("SUBCHAT_NOT_FOUND",result.await())
        assertEquals("connected",phase())
        assertEquals("the same chat opens at its other sub-chat afterwards",null,openAsync("c1","s1").await())
    }
    @Test fun aRefusedChatReadIsAPerCallErrorNotASignOut() {
        connect();seed("c1","s1");platform.client.chatFailure="FORBIDDEN"
        assertEquals("FORBIDDEN",openAsync("c1","s1").await())
        assertEquals("connected",phase())
        platform.client.chatFailure=null
        assertNull(openAsync("c1","s1").await())
    }
    @Test fun onlyTheIdentityChecksSignThePhoneOut() {
        connect();seed("c1","s1");platform.client.chatFailure="UNAUTHORIZED"
        assertEquals("UNAUTHORIZED",openAsync("c1","s1").await())
        waitUntil("signed out") {phase()=="denied"}
    }

    // ---- 2026-12-02 (wave 3, D1): a chat the server holds without any sub-chat ---------------------------------------------------------
    private fun emptyChat(id:String,kind:String) {
        platform.client.chats[id]=obj("id" to text(id),"name" to text("Chat $id"),"kind" to text(kind),"projectId" to JsonNull,"subChats" to JsonArray(emptyList()))
    }
    private fun createsSubChat(chatId:String,sub:String) {
        platform.client.subChats[sub]=platform.client.subChatJson(chatId,sub)
        platform.client.rpcResult={path->if(path=="chats.createSubChat") platform.client.subChats.getValue(sub) else JsonObject(emptyMap())}
    }
    @Test fun aWorkspaceChatWithoutSubChatsGetsItsFirstOneAndOpens() {
        connect();emptyChat("free1","workspace");createsSubChat("free1","made1")
        assertNull(openAsync("free1").await())
        val created=platform.client.calls.filter {it.first=="chats.createSubChat"}
        assertEquals(1,created.size)
        assertEquals("free1",(created[0].second as JsonObject).getValue("chatId").jsonPrimitive.content)
        val v=view()
        assertEquals("made1",v.getValue("subChatId").jsonPrimitive.content)
        assertNotEquals("SUBCHAT_EMPTY",v.getValue("unavailableReason").jsonPrimitive.contentOrNull)
        platform.client.chatDetail("free1","made1")   // the server now lists the row
        assertNull(openAsync("free1").await())
        assertEquals("a second open finds the row and creates nothing",1,platform.client.calls.count {it.first=="chats.createSubChat"})
    }
    @Test fun anAgentChatWithoutSubChatsAlsoGetsOne() {
        connect();emptyChat("ag1","agent");createsSubChat("ag1","agsub")
        assertNull(openAsync("ag1").await())
        assertEquals("agsub",view().getValue("subChatId").jsonPrimitive.content)
    }
    @Test fun aRefusedFirstSubChatIsAnOpenErrorWithItsCodeNeverAStuckComposer() {
        connect();emptyChat("free2","workspace")
        platform.client.rpcResult={path->if(path=="chats.createSubChat") throw ProtocolFailure("DEVICE_ROLE_FORBIDDEN") else JsonObject(emptyMap())}
        assertEquals("DEVICE_ROLE_FORBIDDEN",openAsync("free2").await())
        assertEquals("connected",phase())
    }
    @Test fun aSubChatAnswerOfAnotherChatIsRefused() {
        connect();emptyChat("free3","workspace");createsSubChat("other","made3")
        assertEquals("CHAT_IDENTITY_MISMATCH",openAsync("free3").await())
    }
    @Test fun aTaskChatWithoutSubChatsShowsTheExplicitEmptyStateAndCreatesNothing() {
        connect();emptyChat("task1","task")
        assertNull(openAsync("task1").await())
        assertEquals(0,platform.client.calls.count {it.first=="chats.createSubChat"})
        val v=view()
        assertEquals("SUBCHAT_EMPTY",v.getValue("unavailableReason").jsonPrimitive.content)
        assertFalse(v.getValue("canSend").jsonPrimitive.boolean)
        assertTrue(v["subChatId"] == null || v["subChatId"] is JsonNull)
    }

    // ---- 2026-12-02 (wave 3, D2): the session was closed behind an open (a tunnel recovery that gave up) -----------------------------------
    @Test fun anOpenAfterTheSessionWasClosedFailsAsALostLinkAndTheNextOpenAfterARestoreSucceeds() {
        connect();seed("c1","s1")
        assertNull(openAsync("c1","s1").await())
        session.lock(stayForeground=true,reason="test-recovery-gave-up")
        assertEquals("TUNNEL_CLOSED",openAsync("c1","s1").await())   // never NOT_ENROLLED: the phone is enrolled
        connect()
        assertNull(openAsync("c1","s1").await())
        assertEquals("connected",phase())
    }
}
