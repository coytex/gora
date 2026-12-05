package com.gora.mobile.live

import kotlinx.serialization.json.*

/**
 * 2.0.0-beta.36 (model-routing-20261029-v1): the server routes every hub turn itself — the chat's own pick, then «Голосовой режим» /
 * «Ассистент», then the default. The phone then sends `provider: "auto"` with no model (a stored selection never overrides the owner's
 * settings). Only when the server can do it ([refresh] on connect: `models.config` reports `effective.*.usable`); an older server gets
 * the explicit selection as before.
 */
object ServerRouting {
    @Volatile var auto = false
    fun refresh(client: OwnerClient) {
        auto = try { (((client.call("models.config", JsonObject(emptyMap()), false) as? JsonObject)?.get("effective") as? JsonObject)?.get("hub") as? JsonObject)?.containsKey("usable") == true } catch (_: Exception) { false }
    }
    /**
     * `provider: "auto"` is validated by the server's `startAutoSchema` (gora src/main/lib/trpc/routers/runs.ts) = `claudeChatInputSchema` minus the model
     * fields, and that schema REQUIRES `cwd`. A turn prepared for an OpenAI-compatible model carries none (the server runs those in the chat's own folder),
     * so wrapping it as "auto" without a folder was refused with `input.cwd Required` (D6, 2026-12-02). The folder is the sub-chat's own server working
     * path, checked exactly like the Claude/Codex/ACP branch of [VerifiedProviderTurnAdapter]; a missing or unsupported context still fails closed.
     */
    fun withCwd(input: JsonObject, context: TurnContext?): JsonObject {
        if ((input["cwd"] as? JsonPrimitive)?.contentOrNull?.startsWith("/") == true) return input
        val turn = context ?: throw ProtocolFailure("SERVER_WORKING_PATH_REQUIRED")
        if (!turn.workingDir.isNullOrBlank()) throw ProtocolFailure("SUBCHAT_WORKING_DIRECTORY_UNSUPPORTED")
        if (!turn.cwd.startsWith("/")) throw ProtocolFailure("SERVER_TURN_CONTEXT_INVALID")
        return JsonObject(input + ("cwd" to JsonPrimitive(turn.cwd)))
    }
    /** The turn input without the model fields the server would strip for "auto" anyway, plus the purpose when known. */
    fun autoInput(input: JsonObject, purpose: String? = null): JsonObject =
        JsonObject(input.filterKeys { it != "model" && it != "maxThinkingTokens" } + (purpose?.let { mapOf("purpose" to JsonPrimitive(it)) } ?: emptyMap()))
}
