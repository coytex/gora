package com.gora.mobile.live

import kotlinx.serialization.json.*

/** [detail]: 2.0.0-beta.38, the server's own Russian message for the owner (tRPC `message`, Cyrillic only), passed to JS as the rejection message. */
class ProtocolFailure(val code: String, val detail: String? = null) : IllegalStateException("Gora protocol: $code")
data class BoundIdentity(val serverId: String, val profileId: String, val deviceId: String) {
    init { require(listOf(serverId, profileId, deviceId).all { it.isNotBlank() }) }
}
data class ServerHealth(val serverId: String, val profileId: String, val protocolVersion: Int, val leaseEpoch: Long)
class DeviceCredential(val identity: BoundIdentity, internal val token: String) {
    init { require(token.matches(Regex("[A-Za-z0-9_-]{1,512}"))) }
    override fun toString() = "DeviceCredential(<redacted>)"
}
data class StartAcknowledgement(val runId: String, val status: String, val lastSeq: Long, val deduplicated: Boolean)
data class WireRun(val id: String, val clientMessageId: String, val subChatId: String, val chatId: String,
                   val provider: String, val status: String, val lastSeq: Long, val ownerEpoch: Long,
                   val uncertainty: String? = null) {
    val terminal get() = status in ContractV1.terminalStatuses
}
sealed interface ViewerFrame {
    data class Snapshot(val run: WireRun, val messageRevision: Long) : ViewerFrame
    data class Event(val seq: Long, val chunk: JsonObject) : ViewerFrame
    data object Started : ViewerFrame
    data object Stopped : ViewerFrame
    data object Reconnect : ViewerFrame
}
/** Generic subscription frame: data stays an opaque SuperJSON-unwrapped element (projectOrchestrator.onEvent etc.). */
sealed interface RawFrame {
    data class Data(val value: JsonElement) : RawFrame
    data object Started : RawFrame
    data object Stopped : RawFrame
    data object Reconnect : RawFrame
}
data class ServerProject(val id: String, val name: String)
data class ServerChat(val id: String, val name: String, val projectId: String?)
data class TurnContext(val cwd:String,val projectPath:String?,val mode:String,val provider:String?,val model:String?,val sessionId:String?,val workingDir:String?,val chatKind:String?=null,val documentSpaceId:String?=null)
data class ServerSubChat(val id: String, val chatId: String, val name: String, val messages: List<TranscriptMessage>,val context:TurnContext?=null,val page:HistoryPage=HistoryPage())
/** Where [ServerSubChat.messages] sits in the transcript: index of its first message, whether older ones exist, the transcript revision. */
data class HistoryPage(val start:Int=0,val hasMore:Boolean=false,val revision:Long=0) {
    /** 2.0.0-beta.40: the `before` for the next older page (`nextBefore` equals [start]). */
    val nextBefore get()=start
}
/** One page of older messages (`chats.getSubChatMessagesPage`). */
data class OlderMessages(val messages:List<TranscriptMessage>,val page:HistoryPage)
/** [at]: the message time as the server stores it (ISO text or epoch milliseconds), "" when the server sends none. */
/** [metadata]: 2.0.0-beta.62, the message metadata the phone shows (origin, gora, serviceJob, usage numbers; see [ContractV1.displayMetadata]), null when it has none. */
data class TranscriptMessage(val id: String, val role: String, val text: String,val details:List<MessageDetail> = emptyList(),val at:String="",val metadata:JsonObject?=null)
data class DynamicModel(val id: String, val name: String)
data class DynamicProvider(val id: String, val label: String, val available: Boolean, val stale: Boolean,
                           val modelSource: String, val models: List<DynamicModel>,val supportsProviderDefault:Boolean=false,val durable:Boolean=true,val defaultModelId:String?=null)

internal fun JsonElement.objectValue(): JsonObject = this as? JsonObject ?: throw ProtocolFailure("EXPECTED_OBJECT")
internal fun JsonElement.arrayValue(): JsonArray = this as? JsonArray ?: throw ProtocolFailure("EXPECTED_ARRAY")
internal fun JsonObject.string(name: String): String = (get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
    ?.takeIf { it.isNotBlank() } ?: throw ProtocolFailure("MISSING_$name")
internal fun JsonObject.optionalString(name: String): String? = when(val item = get(name)) {
    null, JsonNull -> null
    else -> (item as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw ProtocolFailure("INVALID_$name")
}
/** Like [optionalString] but never throws (a non-string value is treated as absent). */
internal fun JsonObject.optionalStringOrNull(name: String): String? = (get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
internal fun JsonObject.number(name: String): Long = (get(name) as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
    ?.takeIf { it in 0..9_007_199_254_740_991L } ?: throw ProtocolFailure("INVALID_$name")
internal fun JsonObject.optionalLong(name: String): Long? = (get(name) as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull?.takeIf { it in 0..9_007_199_254_740_991L }
internal fun JsonObject.flag(name: String): Boolean = (get(name) as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: throw ProtocolFailure("INVALID_$name")
internal fun obj(vararg entries: Pair<String, JsonElement>): JsonObject = JsonObject(mapOf(*entries))
internal fun text(value: String): JsonPrimitive = JsonPrimitive(value)

/** Exact envelope subset verified against server v1 source, never guessed REST routes. */
object ContractV1 {
    const val version = 1
    const val maxFrameBytes = 4 * 1024 * 1024
    val terminalStatuses = setOf("completed", "failed", "cancelled", "interrupted", "uncertain")
    fun parse(body: String): JsonElement {
        if (body.toByteArray(Charsets.UTF_8).size > maxFrameBytes) throw ProtocolFailure("FRAME_TOO_LARGE")
        return try { Json.parseToJsonElement(body) } catch (_: Exception) { throw ProtocolFailure("INVALID_JSON") }
    }
    fun health(body: String): ServerHealth {
        val value = parse(body).objectValue()
        if (value.number("protocolVersion") != version.toLong()) throw ProtocolFailure("PROTOCOL_VERSION")
        return ServerHealth(value.string("serverId"), value.string("profileId"), version, value.number("leaseEpoch"))
    }
    fun verifyServer(health: ServerHealth, serverId: String, profileId: String) {
        if (health.serverId != serverId || health.profileId != profileId || health.protocolVersion != version)
            throw ProtocolFailure("SERVER_PROFILE_MISMATCH")
    }
    /**
     * [kind] "device" for the device token; "agent" for the lock-screen `gla_` token (server auth.ts: agent identity carrying the
     * paired [BoundIdentity.deviceId] and its bound [lockedSubChatId], which must match when given).
     */
    fun verifyWhoami(value: JsonElement, expected: BoundIdentity, kind: String = "device", lockedSubChatId: String? = null) {
        val body = value.objectValue(); val caller = body["identity"]?.objectValue() ?: throw ProtocolFailure("MISSING_IDENTITY")
        verifyServer(health(body.toString()), expected.serverId, expected.profileId)
        if (caller.string("kind") != kind || caller.string("deviceId") != expected.deviceId) throw ProtocolFailure("DEVICE_MISMATCH")
        if (lockedSubChatId != null && caller.optionalString("lockedSubChatId") != lockedSubChatId) throw ProtocolFailure("DEVICE_MISMATCH")
    }
    fun superJson(value: JsonElement): JsonObject = obj("json" to value)
    fun unwrap(value: JsonElement): JsonElement {
        val wrapped = value.objectValue()
        val metadata = wrapped["meta"]?.objectValue()
        if (metadata != null) {
            if (metadata["values"] is JsonArray && metadata["values"] == JsonArray(listOf(text("undefined")))) return JsonNull
            fun checkMeta(element: JsonElement) {
                when (element) {
                    is JsonObject -> element.values.forEach(::checkMeta)
                    is JsonArray -> {
                        // "undefined" (2.0.0-beta.24): an optional property the server left undefined — it is simply absent from `json`,
                        // which our projections already read as "not given" (e.g. `gender` of a voice whose label has none).
                        if (element.size != 1 || (element.single() != text("Date") && element.single() != text("undefined"))) throw ProtocolFailure("SUPERJSON_TYPE_UNSUPPORTED")
                    }
                    else -> throw ProtocolFailure("SUPERJSON_METADATA")
                }
            }
            metadata["values"]?.let(::checkMeta) // Date ISO strings remain strings in our typed projections.
        }
        return wrapped["json"] ?: throw ProtocolFailure("MISSING_SUPERJSON")
    }
    fun batchInput(inputs: List<JsonElement>): JsonObject = JsonObject(inputs.mapIndexed { index, input -> index.toString() to superJson(input) }.toMap())
    fun batchResults(body: String, expectedCount: Int): List<JsonElement> {
        val results = parse(body).arrayValue()
        if (results.size != expectedCount) throw ProtocolFailure("BATCH_COUNT")
        return results.map { entry ->
            val item = entry.objectValue()
            if (item.containsKey("error")) throw error(item.getValue("error"))
            unwrap(item["result"]?.objectValue()?.get("data") ?: throw ProtocolFailure("MISSING_RESULT"))
        }
    }
    private fun error(wrapped: JsonElement): ProtocolFailure {
        val data = unwrap(wrapped).objectValue()["data"]?.objectValue()
        // A locked turn the server cannot restrict (add-locked-assistant-token): the message, not the code, carries the marker.
        if (lockedUnsupported(unwrap(wrapped).objectValue().optionalStringOrNull("message"))) return ProtocolFailure("LOCKED_UNSUPPORTED")
        roleForbiddenDetail(data)?.let { return ProtocolFailure(ROLE_FORBIDDEN, it) }
        if (procedureMissingText(unwrap(wrapped).objectValue().optionalStringOrNull("message"))) return ProtocolFailure(PROCEDURE_MISSING)
        val code = data?.optionalString("code") ?: "RPC_ERROR"
        return ProtocolFailure(code.takeIf { it.matches(Regex("[A-Z_]{1,80}")) } ?: "RPC_ERROR", ownerMessage(unwrap(wrapped).objectValue().optionalStringOrNull("message")))
    }
    /**
     * The server has no such procedure (tRPC: the text "No procedure found on path", answered with NOT_FOUND / 404). A real item that is gone answers
     * NOT_FOUND too, so the phone tells the two apart by this text and never by the bare code (feature detection, gora/capabilities.ts).
     */
    const val PROCEDURE_MISSING = "PROCEDURE_MISSING"
    fun procedureMissingText(text: String?): Boolean = text?.contains("No procedure found on path") == true
    /** A server message worth showing the owner: Russian text (the server's own errors are), one paragraph, at most 400 characters. */
    fun ownerMessage(message: String?): String? = message?.trim()?.takeIf { it.isNotEmpty() && it.length <= 400 && it.any { c -> c in 'А'..'я' || c == 'Ё' || c == 'ё' } }
    /** N1: a device role that does not allow the call. Not a sign-out: this code is outside `authFailures` and `verified` stays true. */
    const val ROLE_FORBIDDEN = "DEVICE_ROLE_FORBIDDEN"
    private val roleField = Regex("[a-z][a-z0-9_-]{0,31}")
    /**
     * `area=files;reason=path;role=viewer` from a refusal's `data`; null when [data] is not a role refusal (`cause: DEVICE_ROLE_FORBIDDEN`).
     * Only short lowercase words pass: the server's own message never travels with this code, the page words it itself.
     */
    fun roleForbiddenDetail(data: JsonObject?): String? {
        if (data == null || data.optionalStringOrNull("cause") != ROLE_FORBIDDEN) return null
        return listOf("area", "reason", "role").mapNotNull { name -> data.optionalStringOrNull(name)?.takeIf { roleField.matches(it) }?.let { "$name=$it" } }.joinToString(";")
    }
    /** The refusal in a failed response body: a tRPC batch `[{"error":{"json":{"data":{…}}}}]` or the flat `{error:"forbidden",cause,…}`; null for any other 403. */
    fun roleForbiddenFailure(body: String?): ProtocolFailure? {
        if (body.isNullOrBlank()) return null
        return try {
            val first = parse(body).let { if (it is JsonArray) it.firstOrNull() else it }?.objectValue() ?: return null
            val error = first["error"]
            val data = if (error is JsonObject) unwrap(error).objectValue()["data"]?.objectValue() else first
            roleForbiddenDetail(data)?.let { ProtocolFailure(ROLE_FORBIDDEN, it) }
        } catch (_: Exception) { null }
    }
    /**
     * The failure a tRPC error body carries, whatever the HTTP status (2026-12-02): the code is `data.code`, the text the server's own Russian
     * message (`ownerMessage`), a role refusal / the locked-turn marker / «No procedure found» keep their own codes. `TOO_MANY_REQUESTS` is
     * `RATE_LIMITED`. Null when the body is no tRPC error (an HTML page of a proxy, an empty body): the caller falls back to the HTTP status.
     */
    fun trpcFailure(body: String?): ProtocolFailure? {
        if (body.isNullOrBlank()) return null
        return try {
            val first = parse(body).let { if (it is JsonArray) it.firstOrNull() else it }?.objectValue() ?: return null
            val wrapped = first["error"] ?: return null
            val failure = error(wrapped)
            if (failure.code == "TOO_MANY_REQUESTS") ProtocolFailure("RATE_LIMITED", failure.detail) else failure
        } catch (_: Exception) { null }
    }
    /** The owner message of a failed tRPC batch body (`[{"error":{"json":{"message":…}}}]`), or null. */
    fun errorBodyMessage(body: String): String? = try {
        val first = parse(body).let { if (it is JsonArray) it.firstOrNull() else it }?.objectValue()
        first?.get("error")?.let { ownerMessage(unwrap(it).objectValue().optionalStringOrNull("message")) }
    } catch (_: Exception) { null }
    /**
     * A refused `POST /files/zip`. An old server answers 405 (or a bare 404): it cannot zip yet. The files-manager server answers
     * `{error:"not_found", message}` for a path gone since the list loaded, and passes its Russian message on other refusals too.
     */
    fun zipFailure(status: Int, body: String?): ProtocolFailure {
        val data = try { body?.let { parse(it).objectValue() } } catch (_: Exception) { null }
        val error = try { data?.optionalStringOrNull("error") } catch (_: Exception) { null }
        val message = ownerMessage(try { data?.optionalStringOrNull("message") } catch (_: Exception) { null })
        return when {
            status == 401 -> ProtocolFailure("UNAUTHORIZED")
            status == 405 || (status == 404 && message == null) -> ProtocolFailure("ZIP_UNAVAILABLE")
            status == 404 -> ProtocolFailure("ITEM_NOT_FOUND", message)
            status == 403 -> ProtocolFailure("FORBIDDEN", message)
            status == 400 && error == "invalid_request" -> ProtocolFailure("ZIP_INVALID")
            status == 400 -> ProtocolFailure("ZIP_INVALID", message)
            else -> ProtocolFailure("HTTP_$status", message)
        }
    }
    /** `LOCKED_UNSUPPORTED: …` (server life/locked-turn.ts), also when wrapped as «Error: LOCKED_UNSUPPORTED: …». */
    fun lockedUnsupported(message: String?): Boolean = message?.contains("LOCKED_UNSUPPORTED:") == true
    fun acknowledgement(value: JsonElement): StartAcknowledgement {
        // An unknown status (a future "queued", "waiting") is not terminal, so the run is simply followed: it never fails the read.
        val data=value.objectValue(); val status=data.string("status")
        return StartAcknowledgement(data.string("runId"), status, data.number("lastSeq"), data.flag("deduplicated"))
    }
    fun run(value: JsonElement): WireRun {
        val data=value.objectValue(); val status=data.string("status")
        // A run the phone did not start (service job, task, orchestrator) may carry another provider or no client message id.
        return WireRun(data.string("id"), data.optionalStringOrNull("clientMessageId") ?: "", data.string("subChatId"), data.string("chatId"),
            data.optionalStringOrNull("provider") ?: "", status, data.optionalLong("lastSeq") ?: 0, data.optionalLong("ownerEpoch") ?: 0, data.optionalStringOrNull("uncertainty"))
    }
    fun connectionParams(token: String): String = obj("method" to text("connectionParams"),
        "data" to obj("token" to text(token), "protocolVersion" to text(version.toString()))).toString()
    fun attachRequest(id: Long, runId: String, afterSeq: Long): String {
        require(afterSeq >= 0)
        return obj("id" to JsonPrimitive(id), "method" to text("subscription"), "params" to obj(
            "path" to text("runs.attach"), "input" to superJson(obj("runId" to text(runId), "afterSeq" to JsonPrimitive(afterSeq))))).toString()
    }
    fun subscriptionRequest(id: Long, path: String, input: JsonElement): String {
        if (!path.matches(Regex("[A-Za-z0-9_]{1,64}(\\.[A-Za-z0-9_]{1,64}){0,3}"))) throw ProtocolFailure("INVALID_PATH")
        return obj("id" to JsonPrimitive(id), "method" to text("subscription"), "params" to obj("path" to text(path), "input" to superJson(input))).toString()
    }
    fun rawFrame(body: String, id: Long): RawFrame {
        val value=parse(body).objectValue()
        if (value.optionalString("method") == "reconnect") return RawFrame.Reconnect
        if (value.containsKey("error") && (value["id"]==JsonNull || value["id"]==null)) throw error(value.getValue("error"))
        if (value.number("id") != id) throw ProtocolFailure("SUBSCRIPTION_ID")
        if (value.containsKey("error")) throw error(value.getValue("error"))
        val result=value["result"]?.objectValue() ?: throw ProtocolFailure("MISSING_RESULT")
        return when(result.string("type")) {
            "started" -> RawFrame.Started
            "stopped" -> RawFrame.Stopped
            "data" -> RawFrame.Data(unwrap(result["data"] ?: throw ProtocolFailure("MISSING_DATA")))
            else -> RawFrame.Started // a frame type a newer server adds: nothing to show, nothing to fail

        }
    }
    fun stopRequest(id: Long): String = obj("id" to JsonPrimitive(id), "method" to text("subscription.stop")).toString()
    fun wsFrame(body: String, id: Long): ViewerFrame {
        val value=parse(body).objectValue()
        if (value.optionalString("method") == "reconnect") return ViewerFrame.Reconnect
        if (value.containsKey("error") && (value["id"]==JsonNull || value["id"]==null)) throw error(value.getValue("error"))
        if (value.number("id") != id) throw ProtocolFailure("SUBSCRIPTION_ID")
        if (value.containsKey("error")) throw error(value.getValue("error"))
        val result=value["result"]?.objectValue() ?: throw ProtocolFailure("MISSING_RESULT")
        // 2.0.0-beta.62: a frame this phone does not know (new result or data type, an event without a chunk or with seq 0) is skipped
        // (ViewerFrame.Started is a no-op for every consumer); it never fails the stream.
        return when(result.optionalStringOrNull("type")) {
            "started" -> ViewerFrame.Started
            "stopped" -> ViewerFrame.Stopped
            "data" -> {
                val data=unwrap(result["data"] ?: throw ProtocolFailure("MISSING_DATA")) as? JsonObject ?: return ViewerFrame.Started
                when(data.optionalStringOrNull("type")) {
                    "snapshot" -> ViewerFrame.Snapshot(run(data["run"] ?: throw ProtocolFailure("MISSING_RUN")), data.optionalLong("messageRevision") ?: 0)
                    "event" -> {
                        val seq=data.optionalLong("seq")?.takeIf { it>0 } ?: return ViewerFrame.Started
                        val chunk=data["event"] as? JsonObject ?: return ViewerFrame.Started
                        ViewerFrame.Event(seq,chunk)
                    }
                    else -> ViewerFrame.Started
                }
            }
            else -> ViewerFrame.Started
        }
    }
    private val seqPattern = Regex("\"seq\"\\s*:\\s*(\\d{1,16})")
    /**
     * A live frame above [maxFrameBytes] (a huge tool output, deltas the server merged): the cap exists so memory stays small, not to kill
     * the run. When it is an event frame the phone reads its seq from the first bytes and returns a placeholder event (type
     * [MessageDetails.FRAME_TOO_LARGE_CHUNK]) that moves the cursor past it and puts a quiet note on the card. Null: not oversize, or no seq.
     */
    fun oversizeEvent(body: String): ViewerFrame.Event? {
        if (body.length <= maxFrameBytes / 4 || body.toByteArray(Charsets.UTF_8).size <= maxFrameBytes) return null
        val head = body.take(4096)
        if (!head.contains("\"event\"")) return null
        val seq = seqPattern.find(head)?.groupValues?.get(1)?.toLongOrNull()?.takeIf { it > 0 } ?: return null
        return ViewerFrame.Event(seq, obj("type" to text(MessageDetails.FRAME_TOO_LARGE_CHUNK), "seq" to JsonPrimitive(seq)))
    }
    private val usageKeys = listOf("inputTokens", "outputTokens", "totalTokens", "cacheReadInputTokens", "cacheCreationInputTokens", "contextTokens", "modelContextWindow", "totalCostUsd")
    private fun capped(item: JsonObject, names: List<String>, limit: Int): MutableMap<String, JsonElement> {
        val out = linkedMapOf<String, JsonElement>()
        names.forEach { name -> item.optionalStringOrNull(name)?.let { out[name] = JsonPrimitive(it.take(limit)) } }
        return out
    }
    /**
     * What of a message's `metadata` goes to the screen (2.0.0-beta.62): the marker of a message no person typed (`gora`, `origin`), `contextExcluded`, the
     * background-job note (`serviceJob`) and the usage numbers the context meter reads. Strings are capped, every other key is dropped
     * (the transcript can carry large provider data). Null when nothing of it is present.
     */
    fun displayMetadata(raw: JsonElement?): JsonObject? {
        val meta = raw as? JsonObject ?: return null
        val out = linkedMapOf<String, JsonElement>()
        meta.optionalStringOrNull("gora")?.let { out["gora"] = JsonPrimitive(it.take(40)) }
        // The owner took this message out of the agent's context (`metadata.contextExcluded`, server shared/chat-context.ts): it stays in the transcript, dimmed.
        if ((meta["contextExcluded"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true) out["contextExcluded"] = JsonPrimitive(true)
        (meta["origin"] as? JsonObject)?.let { origin -> capped(origin, listOf("kind", "from", "taskId", "status", "summary"), 400).takeIf { it.isNotEmpty() }?.let { out["origin"] = JsonObject(it) } }
        (meta["serviceJob"] as? JsonObject)?.let { job ->
            val fields = capped(job, listOf("runId", "kind", "title", "status"), 200)
            job.optionalStringOrNull("reason")?.let { fields["reason"] = JsonPrimitive(it.take(400)) }
            job.optionalStringOrNull("summary")?.let { fields["summary"] = JsonPrimitive(it.take(2000)) }
            if (fields.isNotEmpty()) out["serviceJob"] = JsonObject(fields)
        }
        usageKeys.forEach { key -> (meta[key] as? JsonPrimitive)?.takeIf { !it.isString && it.doubleOrNull?.isFinite() == true }?.let { out[key] = it } }
        return out.takeIf { it.isNotEmpty() }?.let(::JsonObject)
    }
    fun projects(value: JsonElement): List<ServerProject> = value.arrayValue().map { it.objectValue().let { d -> ServerProject(d.string("id"),d.string("name")) } }
    /** One unreadable row is skipped, never the list (a newer server may add rows of a shape this phone does not know). */
    fun chats(value: JsonElement): List<ServerChat> = value.arrayValue().mapNotNull { item ->
        val d = item as? JsonObject ?: return@mapNotNull null
        val id = d.optionalStringOrNull("id")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
        ServerChat(id, d.optionalStringOrNull("name")?.takeIf { it.isNotBlank() } ?: "Без названия", d.optionalStringOrNull("projectId"))
    }
    fun subChat(value: JsonElement): ServerSubChat {
        val d=value.objectValue()
        val chat=d["chat"]?.takeIf { it!=JsonNull }?.objectValue()
        if(chat!=null && chat.string("id")!=d.string("chatId")) throw ProtocolFailure("CHAT_IDENTITY_MISMATCH")
        val project=chat?.get("project")?.takeIf { it!=JsonNull }?.objectValue()
        val root=chat?.optionalStringOrNull("worktreePath")?.takeIf { it.isNotBlank() } ?: project?.optionalStringOrNull("path")?.takeIf { it.isNotBlank() }
        // Fields other than the ids are read leniently (2026-12-02): a column a newer server fills with another type or leaves out must not make
        // the whole chat unopenable. `mode` is "agent" unless the server says "plan" (a mode this phone does not know is taken as "agent").
        val mode=if(d.optionalStringOrNull("mode")=="plan") "plan" else "agent"
        val context=root?.let { TurnContext(it,project?.optionalStringOrNull("path"),mode,d.optionalStringOrNull("provider"),d.optionalStringOrNull("model"),d.optionalStringOrNull("sessionId"),d.optionalStringOrNull("workingDir"),chat?.optionalStringOrNull("kind"),chat?.optionalStringOrNull("documentSpaceId")) }
        return ServerSubChat(d.string("id"),d.string("chatId"),d.optionalStringOrNull("name")?.takeIf { it.isNotBlank() } ?: "Беседа",// `chats.get {includeMessages:false}` / `getSubChat {includeMessages:false}` answer messages "[]" (or omit it): an empty transcript, not a protocol error.
            d["messages"]?.takeIf { it!=JsonNull }?.let(::transcript) ?: emptyList(),context)
    }
    fun historyPage(value: JsonElement): OlderMessages {
        val d=value.objectValue()
        // 2.0.0-beta.40 (contract C1): a compact page names the next older page in `nextBefore` (== start); an older server has only `start`.
        val start=d.optionalLong("nextBefore") ?: d.number("start")
        // `hasMore` and `revision` are read leniently: a page without them is still a page (older ones follow while `start` is above 0).
        val hasMore=(d["hasMore"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: (start>0)
        return OlderMessages(transcript(d["messages"] ?: throw ProtocolFailure("MISSING_MESSAGES")),HistoryPage(start.toInt(),hasMore,d.optionalLong("revision") ?: 0))
    }
    /** One unreadable message (no id, a part that is not an object) is skipped, never the whole page: role defaults to assistant, parts to none. */
    fun transcript(value: JsonElement): List<TranscriptMessage> {
        val messages = if(value is JsonPrimitive && value.isString) parse(value.content) else value
        return messages.arrayValue().mapNotNull { item ->
            val d=item as? JsonObject ?: return@mapNotNull null
            val id=d.optionalStringOrNull("id")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val role=d.optionalStringOrNull("role")?.takeIf { it.isNotBlank() } ?: "assistant"
            val parts=(d["parts"] as? JsonArray) ?: JsonArray(emptyList())
            val text=parts.mapNotNull { part -> (part as? JsonObject)?.let { if(it.optionalStringOrNull("type")=="text") truncatedText(it) else null } }.joinToString("\n")
            TranscriptMessage(id, role, text,MessageDetails.history(parts),stamp(d),displayMetadata(d["metadata"]))
        }
    }
    /** A text part the server cut to 64 KB carries `goraTruncated {bytes, head}`: keep the text and say so (contract C1). */
    private fun truncatedText(part:JsonObject):String? {
        val text=part.optionalStringOrNull("text") ?: return null
        val marker=part["goraTruncated"] as? JsonObject ?: return text
        val bytes=(marker["bytes"] as? JsonPrimitive)?.longOrNull
        return text+"\n\n… [текст обрезан"+(bytes?.let { ", всего ${(it+1023)/1024} КБ" } ?: "")+"]"
    }
    /** Message time: the server stamps `metadata.createdAt` as epoch milliseconds (a NUMBER); an ISO string or a top-level `createdAt` is read too. Epoch ms are kept as digits (the JS side parses both). */
    private fun stamp(d:JsonObject):String {
        fun of(o:JsonObject?):String? {
            val p=(o?.get("createdAt") as? JsonPrimitive)?.takeIf { it !is JsonNull } ?: return null
            if(p.isString) return p.content.take(40)
            return (p.longOrNull ?: p.doubleOrNull?.takeIf { it.isFinite() }?.toLong())?.toString() ?: p.content.take(40)
        }
        return of(d) ?: of(d["metadata"] as? JsonObject) ?: ""
    }
    /**
     * The provider catalog. One provider that cannot be read (a field a newer server changed) is left out, never the whole catalog: the chat
     * opens with the others. Missing flags default to «not available»; a model without a name is shown by its id.
     */
    fun catalog(value: JsonElement): List<DynamicProvider> {
        val list = value.objectValue()["providers"]?.arrayValue() ?: throw ProtocolFailure("MISSING_PROVIDERS")
        return list.mapNotNull { item ->
            val d = item as? JsonObject ?: return@mapNotNull null
            val id = d.optionalStringOrNull("id")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val models = (d["models"] as? JsonArray)?.mapNotNull { m ->
                val o = m as? JsonObject ?: return@mapNotNull null
                val mid = o.optionalStringOrNull("id")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                DynamicModel(mid, o.optionalStringOrNull("name")?.takeIf { it.isNotBlank() } ?: mid)
            } ?: emptyList()
            fun flag(name: String) = (d[name] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
            DynamicProvider(id, d.optionalStringOrNull("label")?.takeIf { it.isNotBlank() } ?: id, flag("available") ?: false, flag("stale") ?: false,
                d.optionalStringOrNull("modelSource") ?: "", models, flag("supportsProviderDefault") ?: false)
        }
    }
}
