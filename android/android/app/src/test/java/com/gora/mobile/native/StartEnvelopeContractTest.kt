package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

/**
 * Contract of the `runs.start` envelope the phone builds, per provider kind, against the REQUIRED keys of the server's input schemas.
 * D6 (2026-12-02): a hub turn on an OpenAI-compatible model went out as provider "auto" without `cwd` and the server answered 400 `input.cwd Required`.
 *
 * [Server] is copied from gora `src/main/lib/trpc/routers/runs.ts` (`startClaudeSchema`, `startCodexSchema`, `startAcpSchema`, `startOpenAICompatibleSchema`,
 * `startAutoSchema`) with `claudeChatInputSchema` (src/main/lib/engines/claude/adapter.ts), `acpChatInputSchema` (engines/acp/adapter.ts),
 * `openaiCompatibleChatInputSchema` (openai-compatible/chat.ts) and `engineTurnInputSchema` (runs/engine.ts: `mode` defaults, `runId`/`cwd`/`model` optional there).
 * Keys with a default or `.optional()` are NOT listed. When the server changes a schema, change this list in the same step.
 */
class StartEnvelopeContractTest {
    private object Server {
        /** provider kind -> keys of `input` that have no default and are not optional */
        val required = mapOf(
            "claude-code" to setOf("chatId", "subChatId", "prompt", "cwd"),
            "codex" to setOf("chatId", "subChatId", "prompt", "cwd", "runId"),
            "acp" to setOf("chatId", "subChatId", "prompt", "cwd", "runId"),
            "openai" to setOf("chatId", "subChatId", "prompt", "runId", "model"),
            "auto" to setOf("chatId", "subChatId", "prompt", "cwd"),
        )
        val acpEngines = setOf("cursor", "kimi", "opencode", "qwen")
        fun kind(provider: String) = when {
            provider == "auto" -> "auto"
            provider == "claude-code" -> "claude-code"
            provider == "codex" -> "codex"
            provider in acpEngines || provider.startsWith("acp:") -> "acp"
            provider.startsWith("openai:") -> "openai"
            else -> throw IllegalStateException("provider the server does not know: $provider")
        }
        /** The `startAutoSchema` omits these (a stored model never overrides the owner's settings). */
        val autoOmits = setOf("model", "maxThinkingTokens")
        fun check(envelope: JsonObject) {
            val provider = envelope.getValue("provider").jsonPrimitive.content
            if (envelope.getValue("clientMessageId").jsonPrimitive.content.isEmpty()) throw AssertionError("clientMessageId Required")
            val input = envelope.getValue("input").jsonObject
            val missing = required.getValue(kind(provider)).filter { (input[it] as? JsonPrimitive)?.contentOrNull.isNullOrEmpty() }
            if (missing.isNotEmpty()) throw AssertionError("provider $provider: input.${missing.joinToString()} Required")
            if (provider == "auto" && input.keys.any { it in autoOmits }) throw AssertionError("auto must not carry the model fields")
            if (kind(provider) != "openai" && !input.getValue("cwd").jsonPrimitive.content.startsWith("/")) throw AssertionError("cwd is an absolute server path")
        }
    }

    private val identity = BoundIdentity("server-a", "profile-a", "device-a")
    private val providers = listOf("claude-code", "codex", "cursor", "kimi", "opencode", "qwen", "acp:owner-agent", "openai:dcbad59c")
    private fun scope(provider: String, model: String = "some-model") = ChatSelection(identity, "chat", "sub", provider, model)
    private fun sub(kind: String = "workspace", extra: String = "") = ContractV1.subChat(ContractV1.parse("""{
        "id":"sub","chatId":"chat","name":"c","messages":"[]","mode":"agent","provider":null,"model":null,
        "chat":{"id":"chat","worktreePath":"/workspace/worktree","kind":"$kind","project":{"path":"/workspace/project"}} $extra }"""))

    private val sink = RecordingSink()
    private val platform = FakePlatform().also { it.seedEnrollment() }
    private val session = SessionOwner(platform, sink, emitIntervalMs = 10)
    private val chat = ChatSessionOwner(session, providersWaitMs = 300)
    @After fun cleanup() { ServerRouting.auto = false; session.close() }

    @Test fun everyProviderKindBuildsAnEnvelopeThatSatisfiesItsOwnSchema() {
        for (provider in providers) for (kind in listOf("workspace", "project", "task", "agent")) {
            val input = VerifiedProviderTurnAdapter.prepare(scope(provider), sub(kind), "Привет")
            Server.check(PendingTurn.freeze(scope(provider), input).envelope)
        }
    }
    @Test fun everyProviderKindWrappedAsAutoSatisfiesTheAutoSchema() {
        for (provider in providers) for (kind in listOf("workspace", "project", "task", "agent")) {
            val subChat = sub(kind)
            val prepared = VerifiedProviderTurnAdapter.prepare(scope(provider), subChat, "Привет")
            val auto = ServerRouting.autoInput(ServerRouting.withCwd(prepared, subChat.context))
            Server.check(PendingTurn.freeze(scope(provider), auto, wireProvider = "auto").envelope)
        }
    }
    @Test fun theReportedDefectWasExactlyThis() {
        val subChat = sub()
        val openai = VerifiedProviderTurnAdapter.prepare(scope("openai:dcbad59c"), subChat, "Привет")
        assertFalse(openai.containsKey("cwd"))   // the explicit openai schema takes none: the server uses the chat's own folder
        val bare = PendingTurn.freeze(scope("openai:dcbad59c"), ServerRouting.autoInput(openai), wireProvider = "auto").envelope
        assertThrows(AssertionError::class.java) { Server.check(bare) }
        Server.check(PendingTurn.freeze(scope("openai:dcbad59c"), ServerRouting.autoInput(ServerRouting.withCwd(openai, subChat.context)), wireProvider = "auto").envelope)
    }
    @Test fun withCwdKeepsAnExistingFolderAndFailsClosedWithoutAUsableContext() {
        val own = buildJsonObject { put("prompt", "x"); put("cwd", "/already/set") }
        assertEquals("/already/set", ServerRouting.withCwd(own, null)["cwd"]!!.jsonPrimitive.content)
        val bare = buildJsonObject { put("prompt", "x") }
        assertEquals("SERVER_WORKING_PATH_REQUIRED", assertThrows(ProtocolFailure::class.java) { ServerRouting.withCwd(bare, null) }.code)
        assertEquals("SUBCHAT_WORKING_DIRECTORY_UNSUPPORTED", assertThrows(ProtocolFailure::class.java) { ServerRouting.withCwd(bare, sub(extra = ",\"workingDir\":\"nested\"").context) }.code)
        val relative = TurnContext("relative/dir", null, "agent", null, null, null, null)
        assertEquals("SERVER_TURN_CONTEXT_INVALID", assertThrows(ProtocolFailure::class.java) { ServerRouting.withCwd(bare, relative) }.code)
        assertEquals("/workspace/worktree", ServerRouting.withCwd(bare, sub().context)["cwd"]!!.jsonPrimitive.content)
    }

    // ---- through the real send path of the session owner (the hub with a saved OpenAI-compatible model, as on the QA stand) ----
    private fun sendFromTheHub(provider: String, model: String) {
        platform.client.providers = listOf(DynamicProvider(provider, "P", true, false, "live", listOf(DynamicModel(model, "M")), false))
        session.runTask("restore", true) { owner -> session.restoreConnection(owner) }
        platform.client.subChats["sub1"] = platform.client.subChatJson("hub", "sub1", listOf("user" to "привет"))
        platform.client.chatDetail("hub", "sub1", "hub")
        assertNull(session.runTask("openHub") { owner -> chat.openHub(owner) })
        assertNull(session.runTask("selectModel") { owner -> chat.selectModel(owner, provider, model) })
        chat.editDraft("hello")
        session.runTask("send") { owner -> chat.send(owner) }
    }
    @Test fun aHubTurnOnALocalModelCarriesTheFolderWhenTheServerRoutes() {
        ServerRouting.auto = true
        sendFromTheHub("openai:dcbad59c", "qwen3-24b")
        val envelope = platform.client.lastStart!!
        assertEquals("auto", envelope.getValue("provider").jsonPrimitive.content)
        assertEquals("/srv/w", envelope.getValue("input").jsonObject.getValue("cwd").jsonPrimitive.content)
        Server.check(envelope)
    }
    @Test fun aHubTurnOnALocalModelWithoutServerRoutingKeepsTheExplicitShape() {
        ServerRouting.auto = false
        sendFromTheHub("openai:dcbad59c", "qwen3-24b")
        val envelope = platform.client.lastStart!!
        assertEquals("openai:dcbad59c", envelope.getValue("provider").jsonPrimitive.content)
        assertEquals("qwen3-24b", envelope.getValue("input").jsonObject.getValue("model").jsonPrimitive.content)
        Server.check(envelope)
    }
    @Test fun aHubTurnOnAnAcpEngineWhenTheServerRoutesStillSatisfiesTheAutoSchema() {
        ServerRouting.auto = true
        sendFromTheHub("kimi", "kimi-k2")
        Server.check(platform.client.lastStart!!)
    }
}
