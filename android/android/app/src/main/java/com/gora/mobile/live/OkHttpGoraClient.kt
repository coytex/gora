package com.gora.mobile.live

import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.Closeable
import java.io.IOException
import java.io.OutputStream
import java.net.Proxy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Constructed by the pinned SSH tunnel; lifetime fence checked before each operation. */
class LoopbackEndpoint internal constructor(val port: Int, private val live: () -> Boolean) {
    init { require(port in 1..65535) }
    internal val base get() = "http://127.0.0.1:$port/".toHttpUrl()
    /** True while the underlying SSH session is connected. */
    val isLive get() = live()
    internal fun checkOpen() { if(!live()) throw ProtocolFailure("TUNNEL_CLOSED") }
}
interface RunObserver {
    fun onFrame(frame: ViewerFrame)
    fun onComplete()
    fun onFailure(code: String)
}
interface LiveGoraClient : Closeable {
    val identity: BoundIdentity
    fun connect()
    fun projects(): List<ServerProject>
    fun chats(projectId: String?): List<ServerChat>
    fun chat(id: String): JsonObject?
    fun subChat(id: String): ServerSubChat
    /** Sub-chat metadata and context only (no transcript): one small request. Old servers: the full [subChat]. */
    fun subChatHead(id: String): ServerSubChat = subChat(id)
    /** Newest transcript page only (compact), for re-reading history after a run. Default: through [subChat]. */
    fun newestMessages(id: String): OlderMessages = subChat(id).let { OlderMessages(it.messages,it.page) }
    /** Older transcript page ending before [before]; servers without paging answer HISTORY_PAGING_UNAVAILABLE. */
    fun olderMessages(subChatId: String, before: Int, limit: Int): OlderMessages = throw ProtocolFailure("HISTORY_PAGING_UNAVAILABLE")
    /** One full tool part (`chats.getSubChatToolPart`); servers without the route answer TOOL_PART_UNAVAILABLE. */
    fun toolPart(subChatId: String, messageIndex: Int, partIndex: Int): ToolPartResult = throw ProtocolFailure("TOOL_PART_UNAVAILABLE")
    fun catalog(): List<DynamicProvider>
    fun start(envelope: JsonObject): StartAcknowledgement
    fun run(id: String): WireRun?
    fun latest(subChatId: String): WireRun?
    fun active(subChatId: String): List<WireRun>
    /** The owner's messages waiting behind a busy project chat's turn (`runs.ownerQueue`); empty on servers without the route or for any other chat. */
    fun ownerQueue(subChatId: String): List<OwnerQueued> = emptyList()
    fun cancel(runId: String): Boolean
    fun attach(runId: String, afterSeq: Long, observer: RunObserver): Closeable
}
/** One message of the owner waiting on the server for a busy project chat (server `OwnerQueueEntry`): [preview] is its first 140 characters. */
data class OwnerQueued(val id: String, val preview: String, val at: Long)
interface SubscriptionObserver {
    fun onData(data: JsonElement)
    fun onComplete()
    fun onFailure(code: String)
}
/**
 * Server drive bytes (`GET /files/raw`, `/files/thumb`) with the device token. Failures: 403 FORBIDDEN, 404 ITEM_NOT_FOUND, 415 NO_THUMB,
 * other HTTP_<n>, transport NETWORK_UNCERTAIN.
 */
interface FileHttp {
    /** [route] "raw" or "thumb" (thumb takes [size] 64..1024); the whole body in memory, FILE_TOO_LARGE past [limit] bytes. */
    fun fileBytes(route: String, path: String, size: Int? = null, limit: Int): ByteArray = throw ProtocolFailure("FILES_UNAVAILABLE")
    /** Streams `files/raw?download=1` into [sink] (not closed); [progress] gets (done, total or -1); [cancelled] is polled per buffer. Returns bytes written. */
    fun fileStream(path: String, sink: OutputStream, cancelled: () -> Boolean = { false }, progress: (Long, Long) -> Unit = { _, _ -> }): Long = throw ProtocolFailure("FILES_UNAVAILABLE")
    /** 2.0.0-beta.40 (C2): streams `GET assets/<id>` (any chat file, up to the server's cap) into [sink] (not closed); 404 → ASSET_UNAVAILABLE. Returns bytes written. */
    fun assetStream(id: String, sink: OutputStream, cancelled: () -> Boolean = { false }, progress: (Long, Long) -> Unit = { _, _ -> }): Long = throw ProtocolFailure("FILES_UNAVAILABLE")
    /** 2.0.0-beta.38: `POST files/zip {paths,name}` streamed into [sink] (no Content-Length: total is -1). An older server answers 404 → ZIP_UNAVAILABLE. */
    fun zipStream(paths: List<String>, name: String, sink: OutputStream, cancelled: () -> Boolean = { false }, progress: (Long, Long) -> Unit = { _, _ -> }): Long = throw ProtocolFailure("FILES_UNAVAILABLE")
}
/** 2.0.0-beta.8: authenticated GET of a large model file from the owner's server (`/models/<file>`, device token), streamed into [sink]. 404 → MODEL_UNAVAILABLE. */
interface ModelHttp {
    /**
     * Resumable: [offset]>0 sends `Range: bytes=<offset>-`; [sink] gets `resumed` (true on 206 = append, false on 200 = the server restarted from 0 = truncate)
     * and returns the stream to write. [progress] gets (done including offset, full size or -1). Returns the file's total bytes written so far.
     */
    fun modelStream(path: String, offset: Long, sink: (resumed: Boolean) -> OutputStream, cancelled: () -> Boolean = { false }, progress: (Long, Long) -> Unit = { _, _ -> }): Long = throw ProtocolFailure("MODEL_UNAVAILABLE")
}
/** 2.0.0-beta.39 auto-update: authenticated GET of a release artifact (`updates/…`, device token), same resumable contract as [ModelHttp]. 404 → UPDATE_UNAVAILABLE, 416 → UPDATE_RANGE. */
interface UpdateHttp {
    fun updateStream(path: String, offset: Long, sink: (resumed: Boolean) -> OutputStream, cancelled: () -> Boolean = { false }, progress: (Long, Long) -> Unit = { _, _ -> }): Long = throw ProtocolFailure("UPDATE_UNAVAILABLE")
}
/**
 * 2.0.0-beta.13 voice (add-assistant-voice-pro): the server's recognizer and neural voice through the device tunnel, device token.
 * 404 → VOICE_UNAVAILABLE (older server), 401/403 as usual, other HTTP_<n>, transport NETWORK_UNCERTAIN.
 */
interface VoiceHttp {
    /** POSTs [body] to `<base>/<path>` and hands the (streamed, not yet read) response to [use] while it is open. */
    fun <T> voicePost(path: String, contentType: String, body: ByteArray, query: Map<String, String> = emptyMap(), headers: Map<String, String> = emptyMap(), use: (Response) -> T): T = throw ProtocolFailure("VOICE_UNAVAILABLE")
    /** 2.0.0-beta.35: a WebSocket to `<base>/<path>` (streaming ASR), the token in the upgrade's Authorization header. */
    fun voiceSocket(path: String, listener: okhttp3.WebSocketListener): okhttp3.WebSocket = throw ProtocolFailure("VOICE_UNAVAILABLE")
}
/**
 * 2.0.0-beta.23 media: where to stream server bytes from (`<base>/files/raw?path=`, `<base>/assets/<id>`, both answer Range with 206)
 * and the device token to send — for the in-app player's data source. Asked on every open, so a reconnected tunnel (new port) is used.
 */
data class StreamEndpoint(val base: HttpUrl, val token: String)
interface StreamHttp {
    fun streamEndpoint(): StreamEndpoint = throw ProtocolFailure("FILES_UNAVAILABLE")
}
/** Everything the native owner needs from a connected client; OkHttpGoraClient is the production implementation. */
interface OwnerClient : LiveGoraClient, FeatureRpc, AssetHttp, FileHttp, ModelHttp, UpdateHttp, VoiceHttp, StreamHttp {
    /** Raw authenticated tRPC call; returns the SuperJSON-unwrapped result. */
    fun call(path: String, input: JsonElement, mutation: Boolean): JsonElement
    fun revokeCurrentDevice(): JsonElement
    fun subscribe(path: String, input: JsonElement, observer: SubscriptionObserver): Closeable
}
private fun secureHttp() = OkHttpClient.Builder()
    .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
    .connectTimeout(15,TimeUnit.SECONDS).readTimeout(30,TimeUnit.SECONDS).writeTimeout(30,TimeUnit.SECONDS)
    // 2.0: the server (Node http) closes idle keep-alive sockets after 5 s; never reuse one older than 3 s, or a POST can hit a
    // just-closed socket and fail as NETWORK_UNCERTAIN (POSTs are not retried — their outcome would be unknown).
    .connectionPool(okhttp3.ConnectionPool(4,3,TimeUnit.SECONDS)).build()

private class HttpChannel(private val endpoint: LoopbackEndpoint) : Closeable {
    val client=secureHttp()
    private val calls=ConcurrentHashMap.newKeySet<Call>()
    @Volatile var closed=false
    /**
     * GETs (health, tRPC queries) are idempotent: one retry on a transport failure covers a pooled keep-alive connection the server
     * already closed (the client runs with retryOnConnectionFailure=false). POSTs never retry — their outcome stays explicitly unknown.
     */
    fun request(path: String, credential: DeviceCredential? = null, body: JsonObject? = null, query: JsonObject? = null): String {
        if(body != null) return requestOnce(path,credential,body,query)
        return try {requestOnce(path,credential,null,query)} catch(failure:ProtocolFailure) {
            // A timeout already spent its whole budget (Budgets.requestMs): a second try would double the wait on a dead tunnel.
            if(failure.code!="NETWORK_UNCERTAIN" || closed || failure.detail==TIMED_OUT) throw failure
            client.connectionPool.evictAll()
            requestOnce(path,credential,null,query)
        }
    }
    private fun requestOnce(path: String, credential: DeviceCredential?, body: JsonObject?, query: JsonObject?): String {
        endpoint.checkOpen(); if(closed) throw ProtocolFailure("CLIENT_CLOSED")
        val url=endpoint.base.newBuilder().addPathSegments(path)
        if(query != null) url.addQueryParameter("batch","1").addQueryParameter("input",query.toString())
        if(body != null && path.startsWith("trpc/")) url.addQueryParameter("batch","1")
        val builder=Request.Builder().url(url.build()).header("X-Gora-Protocol-Version","1")
        credential?.let { builder.header("Authorization","Bearer ${it.token}") }
        if(body != null) builder.post(body.toString().toRequestBody("application/json".toMediaType()))
        // 2026-12-02: every request has a HARD deadline for the whole call (connect + write + the answer's last byte), not only per read:
        // a tunnel that trickles bytes or stalls can no longer hold a screen (or the owner's worker) for minutes.
        val timed=client.newBuilder().callTimeout(if(body!=null) Budgets.mutationMs else Budgets.requestMs,TimeUnit.MILLISECONDS).build()
        val call=timed.newCall(builder.build()); calls.add(call)
        try {
            call.execute().use { response ->
                if(!response.isSuccessful) {
                    var detail:String?=null
                    if(path.startsWith("trpc/")) {
                        // The tRPC error body is the truth whatever the HTTP status: `data.code` (not the status), the server's own Russian message
                        // (2.0.0-beta.38), a role refusal (N1), the locked-turn marker and «No procedure found». A bare 403 stays a FORBIDDEN of THIS
                        // call (never a sign-out: `authFailures`).
                        val parsed=ContractV1.trpcFailure(try {response.peekBody(16_384).string()} catch(_:Exception) {null})
                        if(parsed!=null && parsed.code!="RPC_ERROR") throw parsed
                        // A body without a usable `data.code`: the HTTP status names it (legacy servers answer 400/404 for an unknown input or route).
                        detail=parsed?.detail
                    } else {
                        if(response.code==403 && lockedUnsupportedBody(response)) throw ProtocolFailure("LOCKED_UNSUPPORTED")
                        if(response.code==403) roleForbiddenBody(response)?.let {throw it}
                    }
                    throw ProtocolFailure(when(response.code){
                        401->"UNAUTHORIZED";403->"FORBIDDEN";409->"CONFLICT";426->"PROTOCOL_VERSION";429->"RATE_LIMITED";else->"HTTP_${response.code}"
                    },detail)
                }
                val source=response.body!!.source()
                if(source.request(ContractV1.maxFrameBytes.toLong()+1)) throw ProtocolFailure("FRAME_TOO_LARGE")
                return source.readUtf8()
            }
        } catch (failure:IOException) { throw ProtocolFailure("NETWORK_UNCERTAIN",if(failure is java.io.InterruptedIOException) TIMED_OUT else null) }
        finally { calls.remove(call) }
    }
    private fun roleForbiddenBody(response:Response):ProtocolFailure?=try {ContractV1.roleForbiddenFailure(response.peekBody(16_384).string())} catch(_:Exception) {null}
    private fun lockedUnsupportedBody(response:Response):Boolean=try {ContractV1.lockedUnsupported(response.peekBody(16_384).string())} catch(_:Exception) {false}
    fun binary(path:String,credential:DeviceCredential,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int):BinaryReply {
        endpoint.checkOpen();if(closed) throw ProtocolFailure("CLIENT_CLOSED")
        require(limit in 1..AssetTransfers.maxBytes)
        val builder=Request.Builder().url(endpoint.base.newBuilder().addPathSegments(path).build())
            .header("Authorization","Bearer ${credential.token}").header("X-Gora-Protocol-Version","1")
        headers.forEach { (name,value)->builder.header(name,value) }
        builder.method(method,body?.toRequestBody(headers["Content-Type"]?.toMediaType()))
        val call=client.newCall(builder.build());calls.add(call)
        try {
            call.execute().use { response ->
                if(response.code==401) throw ProtocolFailure("UNAUTHORIZED")
                if(response.code==403) throw (roleForbiddenBody(response) ?: ProtocolFailure("FORBIDDEN"))
                val source=response.body!!.source()
                if(source.request(limit.toLong()+1)) throw ProtocolFailure("ASSET_TOO_LARGE")
                return BinaryReply(response.code,source.readByteArray(),mapOf("ETag" to response.header("ETag").orEmpty()))
            }
        } catch(_:IOException) {throw ProtocolFailure("NETWORK_UNCERTAIN")}
        finally {calls.remove(call)}
    }
    /** Big downloads read slowly through the tunnel: the same pool and dispatcher, a longer read timeout. */
    private val longClient by lazy {client.newBuilder().readTimeout(120,TimeUnit.SECONDS).build()}
    fun <T> file(route:String,credential:DeviceCredential,path:String,size:Int?,download:Boolean,long:Boolean,use:(ResponseBody)->T):T {
        endpoint.checkOpen();if(closed) throw ProtocolFailure("CLIENT_CLOSED")
        val url=endpoint.base.newBuilder().addPathSegments("files/$route").addQueryParameter("path",path)
        size?.let {url.addQueryParameter("size",it.toString())}
        if(download) url.addQueryParameter("download","1")
        val request=Request.Builder().url(url.build()).header("Authorization","Bearer ${credential.token}").header("X-Gora-Protocol-Version","1").build()
        val call=(if(long) longClient else client).newCall(request);calls.add(call)
        try {
            call.execute().use { response ->
                if(response.code==403) roleForbiddenBody(response)?.let {throw it}
                if(!response.isSuccessful) throw ProtocolFailure(when(response.code){
                    401->"UNAUTHORIZED";403->"FORBIDDEN";404->"ITEM_NOT_FOUND";415->"NO_THUMB";else->"HTTP_${response.code}"
                })
                return use(response.body!!)
            }
        } catch(_:IOException) {throw ProtocolFailure("NETWORK_UNCERTAIN")}
        finally {calls.remove(call)}
    }
    /** `POST <base>/files/zip` with the device token (no Origin header: the server refuses browser origins). */
    fun <T> zip(credential:DeviceCredential,paths:List<String>,name:String,use:(ResponseBody)->T):T {
        endpoint.checkOpen();if(closed) throw ProtocolFailure("CLIENT_CLOSED")
        val body=obj("paths" to JsonArray(paths.map(::text)),"name" to text(name)).toString().toRequestBody("application/json".toMediaType())
        val request=Request.Builder().url(endpoint.base.newBuilder().addPathSegments("files/zip").build()).header("Authorization","Bearer ${credential.token}")
            .header("X-Gora-Protocol-Version","1").post(body).build()
        val call=longClient.newCall(request);calls.add(call)
        try {
            call.execute().use { response ->
                if(!response.isSuccessful) throw ContractV1.zipFailure(response.code,try {response.peekBody(16_384).string()} catch(_:Exception) {null})
                return use(response.body!!)
            }
        } catch(_:IOException) {throw ProtocolFailure("NETWORK_UNCERTAIN")}
        finally {calls.remove(call)}
    }
    /** `GET <base>/models/<file>` (optionally `Range`): streamed, long read timeout. [use] gets (body, resumed). */
    fun <T> model(path:String,credential:DeviceCredential,offset:Long,use:(ResponseBody,Boolean)->T):T = ranged(path,Regex("models/[A-Za-z0-9._-]{1,120}"),"MODEL",credential,offset,use)
    /** `GET <base>/updates/…` release artifact (Range resume), same transport as [model]; failures UPDATE_UNAVAILABLE / UPDATE_RANGE. */
    /** `GET <base>/assets/<id>` streamed (long read timeout); [use] gets the body. */
    fun <T> asset(id:String,credential:DeviceCredential,use:(ResponseBody)->T):T = ranged("assets/$id",Regex("assets/[a-z0-9]{8,64}"),"ASSET",credential,0) {body,_->use(body)}
    fun <T> update(path:String,credential:DeviceCredential,offset:Long,use:(ResponseBody,Boolean)->T):T = ranged(path,Regex("(updates|releases)(/[A-Za-z0-9._-]{1,120}){1,9}"),"UPDATE",credential,offset,use)
    private fun <T> ranged(path:String,allowed:Regex,kind:String,credential:DeviceCredential,offset:Long,use:(ResponseBody,Boolean)->T):T {
        endpoint.checkOpen();if(closed) throw ProtocolFailure("CLIENT_CLOSED")
        if(!path.matches(allowed) || path.split('/').any {it==".." || it=="."}) throw ProtocolFailure("${kind}_UNAVAILABLE")
        val builder=Request.Builder().url(endpoint.base.newBuilder().addPathSegments(path).build()).header("Authorization","Bearer ${credential.token}").header("X-Gora-Protocol-Version","1")
        if(offset>0) builder.header("Range","bytes=$offset-")
        val call=longClient.newCall(builder.build());calls.add(call)
        try {
            call.execute().use { response ->
                if(response.code!=200 && response.code!=206) throw ProtocolFailure(when(response.code){401->"UNAUTHORIZED";403->"FORBIDDEN";404->"${kind}_UNAVAILABLE";416->"${kind}_RANGE";else->"HTTP_${response.code}"})
                return use(response.body!!,response.code==206)
            }
        } catch(_:IOException) {throw ProtocolFailure("NETWORK_UNCERTAIN")}
        finally {calls.remove(call)}
    }
    private val voiceClient by lazy {client.newBuilder().readTimeout(70,TimeUnit.SECONDS).build()}
    private val socketClient by lazy {client.newBuilder().readTimeout(0,TimeUnit.SECONDS).pingInterval(15,TimeUnit.SECONDS).build()}
    fun voiceSocket(path:String,credential:DeviceCredential,listener:okhttp3.WebSocketListener):okhttp3.WebSocket {
        endpoint.checkOpen();if(closed) throw ProtocolFailure("CLIENT_CLOSED")
        if(!path.matches(Regex("voice/[a-z-]{1,40}(/[a-z-]{1,40})?"))) throw ProtocolFailure("VOICE_UNAVAILABLE")
        val request=Request.Builder().url(endpoint.base.newBuilder().addPathSegments(path).build()).header("Authorization","Bearer ${credential.token}").header("X-Gora-Protocol-Version","1").build()
        return socketClient.newWebSocket(request,listener)
    }
    fun <T> voicePost(path:String,credential:DeviceCredential,contentType:String,body:ByteArray,query:Map<String,String>,headers:Map<String,String>,use:(Response)->T):T {
        endpoint.checkOpen();if(closed) throw ProtocolFailure("CLIENT_CLOSED")
        if(!path.matches(Regex("voice/[a-z-]{1,40}(/[a-z-]{1,40})?"))) throw ProtocolFailure("VOICE_UNAVAILABLE")
        val url=endpoint.base.newBuilder().addPathSegments(path);query.forEach { (k,v)->url.addQueryParameter(k,v) }
        val builder=Request.Builder().url(url.build()).header("Authorization","Bearer ${credential.token}").header("X-Gora-Protocol-Version","1")
        headers.forEach { (k,v)->builder.header(k,v) }
        val call=voiceClient.newCall(builder.post(body.toRequestBody(contentType.toMediaType())).build());calls.add(call)
        try {
            call.execute().use { response ->
                if(!response.isSuccessful) throw ProtocolFailure(when(response.code){401->"UNAUTHORIZED";403->"FORBIDDEN";404,503->"VOICE_UNAVAILABLE";502->"ENGINE_FAILED";413->"TOO_LARGE";else->"HTTP_${response.code}"})
                return use(response)
            }
        } catch(_:IOException) {throw ProtocolFailure("NETWORK_UNCERTAIN")}
        finally {calls.remove(call)}
    }
    override fun close() { closed=true;calls.forEach { it.cancel() };client.connectionPool.evictAll();client.dispatcher.executorService.shutdown() }
}

/**
 * [callerKind]/[lockedSubChatId]: what `runtime.whoami` must report for [credential] — "device" for the device token, "agent" plus the
 * bound sub-chat for the lock-screen `gla_` token (native/locked/LockedRunner.kt).
 */
class OkHttpGoraClient(private val endpoint:LoopbackEndpoint, private val credential:DeviceCredential,
                       private val callerKind:String="device", private val lockedSubChatId:String?=null) : OwnerClient {
    override val identity get() = credential.identity
    private val channel=HttpChannel(endpoint)
    private val sockets=ConcurrentHashMap.newKeySet<WebSocket>()
    @Volatile private var verified=false
    override fun connect() {
        verified=false
        ContractV1.verifyServer(ContractV1.health(channel.request("health")),identity.serverId,identity.profileId)
        val who=rpc("runtime.whoami",JsonObject(emptyMap()),allowUnverified=true)
        ContractV1.verifyWhoami(who,identity,callerKind,lockedSubChatId);verified=true
    }
    private fun rpc(path:String,input:JsonElement,mutation:Boolean=false,allowUnverified:Boolean=false):JsonElement {
        if(!verified && !allowUnverified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        val encoded=ContractV1.batchInput(listOf(input))
        return try {
            ContractV1.batchResults(if(mutation) channel.request("trpc/$path",credential,body=encoded)
                else channel.request("trpc/$path",credential,query=encoded),1).single()
        } catch(failure:ProtocolFailure) {
            if(failure.code in identityLost) verified=false
            throw failure
        }
    }
    override fun assetRequest(path:String,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int):BinaryReply {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        if(!path.matches(Regex("(?:uploads(?:/[a-z0-9]{8,64}(?:/commit)?)?|assets/[a-z0-9]{8,64})")) || method !in setOf("GET","HEAD","POST","PUT","DELETE")) throw ProtocolFailure("ASSET_PATH_INVALID")
        return try {channel.binary(path,credential,method,body,headers,limit)} catch(failure:ProtocolFailure) {
            if(failure.code=="UNAUTHORIZED") verified=false
            throw failure
        }
    }
    override fun streamEndpoint():StreamEndpoint {endpoint.checkOpen();return StreamEndpoint(endpoint.base,credential.token)}
    override fun fileBytes(route:String,path:String,size:Int?,limit:Int):ByteArray {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        if(route!="raw" && route!="thumb") throw ProtocolFailure("ASSET_PATH_INVALID")
        return try {
            channel.file(route,credential,path,size,false,false) {body->
                if(body.contentLength()>limit) throw ProtocolFailure("FILE_TOO_LARGE")
                val source=body.source()
                if(source.request(limit.toLong()+1)) throw ProtocolFailure("FILE_TOO_LARGE")
                source.readByteArray()
            }
        } catch(failure:ProtocolFailure) {
            if(failure.code=="UNAUTHORIZED") verified=false
            throw failure
        }
    }
    override fun fileStream(path:String,sink:OutputStream,cancelled:()->Boolean,progress:(Long,Long)->Unit):Long {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        return try {
            channel.file("raw",credential,path,null,true,true) {body->
                val total=body.contentLength();val source=body.source();val buffer=ByteArray(64*1024);var done=0L
                progress(0,total)
                while(true) {
                    if(cancelled()) throw ProtocolFailure("DOWNLOAD_CANCELLED")
                    val n=source.read(buffer);if(n<0) break
                    sink.write(buffer,0,n);done+=n;progress(done,total)
                }
                if(total>=0 && done!=total) throw ProtocolFailure("NETWORK_UNCERTAIN")
                done
            }
        } catch(failure:ProtocolFailure) {
            if(failure.code=="UNAUTHORIZED") verified=false
            throw failure
        }
    }
    override fun assetStream(id:String,sink:OutputStream,cancelled:()->Boolean,progress:(Long,Long)->Unit):Long {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        return try {
            channel.asset(MobileContract.assetId(id),credential) {body->
                val total=body.contentLength();val source=body.source();val buffer=ByteArray(64*1024);var done=0L
                progress(0,total)
                while(true) {
                    if(cancelled()) throw ProtocolFailure("DOWNLOAD_CANCELLED")
                    val n=source.read(buffer);if(n<0) break
                    sink.write(buffer,0,n);done+=n;progress(done,total)
                }
                if(total>=0 && done!=total) throw ProtocolFailure("NETWORK_UNCERTAIN")
                done
            }
        } catch(failure:ProtocolFailure) {
            if(failure.code=="UNAUTHORIZED") verified=false
            throw failure
        }
    }
    override fun zipStream(paths:List<String>,name:String,sink:OutputStream,cancelled:()->Boolean,progress:(Long,Long)->Unit):Long {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        return try {
            channel.zip(credential,paths,name) {body->
                val source=body.source();val buffer=ByteArray(64*1024);var done=0L
                progress(0,-1)
                while(true) {
                    if(cancelled()) throw ProtocolFailure("DOWNLOAD_CANCELLED")
                    val n=source.read(buffer);if(n<0) break
                    sink.write(buffer,0,n);done+=n;progress(done,-1)
                }
                done
            }
        } catch(failure:ProtocolFailure) {
            if(failure.code=="UNAUTHORIZED") verified=false
            throw failure
        }
    }
    override fun <T> voicePost(path:String,contentType:String,body:ByteArray,query:Map<String,String>,headers:Map<String,String>,use:(Response)->T):T {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        return try {channel.voicePost(path,credential,contentType,body,query,headers,use)} catch(failure:ProtocolFailure) {if(failure.code=="UNAUTHORIZED") verified=false;throw failure}
    }
    override fun voiceSocket(path:String,listener:okhttp3.WebSocketListener):okhttp3.WebSocket {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        return channel.voiceSocket(path,credential,listener)
    }
    override fun modelStream(path:String,offset:Long,sink:(Boolean)->OutputStream,cancelled:()->Boolean,progress:(Long,Long)->Unit):Long =
        pump({use->channel.model(path,credential,offset,use)},offset,sink,cancelled,progress)
    override fun updateStream(path:String,offset:Long,sink:(Boolean)->OutputStream,cancelled:()->Boolean,progress:(Long,Long)->Unit):Long =
        pump({use->channel.update(path,credential,offset,use)},offset,sink,cancelled,progress)
    private fun pump(open:((ResponseBody,Boolean)->Long)->Long,offset:Long,sink:(Boolean)->OutputStream,cancelled:()->Boolean,progress:(Long,Long)->Unit):Long {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        return open {body,resumed->
            val base=if(resumed) offset else 0L
            val remaining=body.contentLength();val total=if(remaining>=0) base+remaining else -1L
            val buffer=ByteArray(64*1024);var done=base;val source=body.source()
            sink(resumed).use {out->
                progress(done,total)
                while(true) {
                    if(cancelled()) throw ProtocolFailure("DOWNLOAD_CANCELLED")
                    val n=source.read(buffer);if(n<0) break
                    out.write(buffer,0,n);done+=n;progress(done,total)
                }
            }
            if(total>=0 && done!=total) throw ProtocolFailure("NETWORK_UNCERTAIN")
            done
        }
    }
    override fun projects()=ContractV1.projects(rpc("projects.list",JsonObject(emptyMap())))
    override fun chats(projectId:String?)=ContractV1.chats(rpc("chats.list",if(projectId==null) JsonObject(emptyMap()) else obj("projectId" to text(projectId))))
    fun chats()=chats(null)
    /**
     * 2.0.0-beta.40 (contract C1): the chat's sub-chats come without transcripts (`includeMessages:false`); the open sub-chat's newest page
     * is read separately ([subChat]). A server that rejects the field (400/404) gets the old full `chats.get`, remembered for this connection.
     * (A server that silently ignores the field — one without fix/transcript-size, whose chats.get zod input strips it — answers full transcripts: still read, but a long chat's
     * answer passes the 4 MiB frame and fails FRAME_TOO_LARGE; only the server fix opens such a chat. There is no phone-side alternative route.)
     */
    @Volatile private var lean:Boolean?=null
    override fun chat(id:String):JsonObject? {
        if(lean!=false) try {
            val value=rpc("chats.get",obj("id" to text(id),"includeMessages" to JsonPrimitive(false)))
            lean=true
            return if(value==JsonNull) null else value.objectValue()
        } catch(failure:ProtocolFailure) { if(failure.code !in legacyServer) throw failure; lean=false }
        return rpc("chats.get",obj("id" to text(id))).let { if(it==JsonNull) null else it.objectValue() }
    }
    /** One full tool part (`chats.getSubChatToolPart`, answer `{part,truncated}` or null); servers without the route answer TOOL_PART_UNAVAILABLE. */
    override fun toolPart(subChatId:String,messageIndex:Int,partIndex:Int):ToolPartResult = try {
        ToolParts.parse(rpc("chats.getSubChatToolPart",obj("id" to text(subChatId),"messageIndex" to JsonPrimitive(messageIndex),"partIndex" to JsonPrimitive(partIndex))),partIndex)
    } catch(failure:ProtocolFailure) { throw if(failure.code in legacyServer) ProtocolFailure("TOOL_PART_UNAVAILABLE") else failure }
    /**
     * 2.0.0-beta.2: only the newest page of the transcript (`chats.getSubChatMessagesPage` + `chats.getSubChat {includeMessages:false}`);
     * a server without the paging route (404/400) gets the old full load, remembered for this connection.
     * 2.0.0-beta.40 (C1): pages are `compact` (server fills them up to [COMPACT_BYTES], heavy tool parts replaced by markers);
     * a server rejecting `compact`/`maxBytes` gets the plain page, and a plain page too big for a frame is retried smaller.
     */
    @Volatile private var paging:Boolean?=null
    @Volatile private var compact:Boolean?=null
    private fun fetchPage(id:String,before:Int?,limit:Int):JsonElement {
        fun input(withCompact:Boolean,count:Int)=JsonObject(buildMap {
            put("id",text(id));if(before!=null) put("before",JsonPrimitive(before.coerceAtLeast(0)));put("limit",JsonPrimitive(count))
            if(withCompact) {put("compact",JsonPrimitive(true));put("maxBytes",JsonPrimitive(COMPACT_BYTES))}
        })
        // A page can pass 4 MiB (one message up to 28 MB) — also from a server that silently ignores `compact`/`maxBytes` (zod strips unknown
        // fields): then the count shrinks (40 -> 10 -> 2 -> 1) whichever form was asked, and the size that fits is remembered for this connection.
        var count=minOf(limit,fitCount)
        while(true) {
            val withCompact=compact!=false
            try {
                val reply=rpc("chats.getSubChatMessagesPage",input(withCompact,count))
                if(withCompact) compact=true
                if(count<limit) fitCount=count
                return reply
            } catch(failure:ProtocolFailure) {
                if(withCompact && failure.code in legacyServer) {compact=false;continue}
                if(failure.code!="FRAME_TOO_LARGE" || count<=1) throw failure
                count=maxOf(1,count/4)
            }
        }
    }
    @Volatile private var fitCount=Int.MAX_VALUE
    private fun newestPage(id:String):OlderMessages {
        val page=fetchPage(id,null,PAGE_SIZE)
        if(page==JsonNull) throw ProtocolFailure("SUBCHAT_NOT_FOUND")
        return ContractV1.historyPage(page).also { paging=true }
    }
    override fun subChatHead(id:String):ServerSubChat=ContractV1.subChat(rpc("chats.getSubChat",obj("id" to text(id),"includeMessages" to JsonPrimitive(false))))
    override fun subChat(id:String):ServerSubChat {
        if(paging!=false) try {
            val older=newestPage(id)
            val head=subChatHead(id)
            TranscriptCache.put(id,older)
            return head.copy(messages=older.messages,page=older.page)
        } catch(failure:ProtocolFailure) { if(failure.code !in legacyServer) throw failure; paging=false }
        return ContractV1.subChat(rpc("chats.getSubChat",obj("id" to text(id))))
    }
    override fun newestMessages(id:String):OlderMessages {
        if(paging!=false) try { return newestPage(id).also { TranscriptCache.put(id,it) } }
        catch(failure:ProtocolFailure) { if(failure.code !in legacyServer) throw failure; paging=false }
        return subChat(id).let { OlderMessages(it.messages,it.page) }
    }
    override fun olderMessages(subChatId:String,before:Int,limit:Int):OlderMessages {
        if(paging==false) throw ProtocolFailure("HISTORY_PAGING_UNAVAILABLE")
        val page=fetchPage(subChatId,before,limit.coerceIn(1,200))
        if(page==JsonNull) throw ProtocolFailure("SUBCHAT_NOT_FOUND")
        return ContractV1.historyPage(page)
    }
    override fun catalog()=ContractV1.catalog(rpc("subagents.catalog",JsonObject(emptyMap())))
    override fun featureCall(path:String,input:JsonObject,mutation:Boolean)=rpc(path,input,mutation)
    override fun call(path:String,input:JsonElement,mutation:Boolean)=rpc(path,input,mutation)
    override fun start(envelope:JsonObject)=ContractV1.acknowledgement(rpc("runs.start",envelope,mutation=true))
    override fun run(id:String)=rpc("runs.get",obj("runId" to text(id))).let { if(it==JsonNull) null else ContractV1.run(it) }
    override fun latest(subChatId:String)=rpc("runs.latestForSubChat",obj("subChatId" to text(subChatId))).let { if(it==JsonNull) null else ContractV1.run(it) }
    // One run row this phone cannot read is skipped, never the list (it would hide the other runs and the reattach).
    override fun active(subChatId:String)=rpc("runs.listActive",obj("subChatId" to text(subChatId))).arrayValue().mapNotNull {try {ContractV1.run(it)} catch(_:ProtocolFailure) {null}}
    override fun ownerQueue(subChatId:String):List<OwnerQueued> = try {
        (rpc("runs.ownerQueue",obj("subChatId" to text(subChatId))) as? JsonArray ?: JsonArray(emptyList())).mapNotNull {item->
            val d=item as? JsonObject ?: return@mapNotNull null
            OwnerQueued(d.optionalStringOrNull("id") ?: return@mapNotNull null,d.optionalStringOrNull("preview") ?: "",d.optionalLong("at") ?: 0L)
        }
    } catch(failure:ProtocolFailure) {if(failure.code in legacyServer) emptyList() else throw failure}
    override fun cancel(runId:String)=rpc("runs.cancel",obj("runId" to text(runId)),mutation=true).objectValue().flag("cancelled")
    override fun revokeCurrentDevice()=rpc("runtime.revokeDevice",obj("deviceId" to text(identity.deviceId)),mutation=true)
    /** A-08: revokes this credential's own device without the whoami check (the connect that failed is what we are cleaning up after). */
    internal fun revokeUnverified()=rpc("runtime.revokeDevice",obj("deviceId" to text(identity.deviceId)),mutation=true,allowUnverified=true)

    override fun attach(runId:String,afterSeq:Long,observer:RunObserver):Closeable {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        endpoint.checkOpen()
        val ended=AtomicBoolean(false)
        fun fail(code:String) {
            if(code in identityLost) verified=false
            if(ended.compareAndSet(false,true)) observer.onFailure(code)
        }
        val url=endpoint.base.newBuilder().addPathSegment("trpc-ws").addQueryParameter("connectionParams","1").build()
        val socket=channel.client.newWebSocket(Request.Builder().url(url).header("X-Gora-Protocol-Version","1").build(),object:WebSocketListener(){
            override fun onOpen(webSocket:WebSocket,response:Response) {
                if(ended.get() || channel.closed) { webSocket.cancel();return }
                webSocket.send(ContractV1.connectionParams(credential.token));webSocket.send(ContractV1.attachRequest(1,runId,afterSeq))
            }
            override fun onMessage(webSocket:WebSocket,text:String) {
                if(ended.get()) return
                if(text=="PING") { webSocket.send("PONG");return }
                if(text=="PONG") return
                try {
                    // A frame above the cap is not parsed: its event becomes a placeholder that moves the cursor past it (quiet note on the card).
                    ContractV1.oversizeEvent(text)?.let { wsLog("attach frame too large: seq=${it.seq}");observer.onFrame(it);return }
                    val parsed=ContractV1.parse(text)
                    val frames=if(parsed is JsonArray) parsed.toList() else listOf(parsed)
                    for(item in frames) {
                        if(ended.get()) break
                        when(val frame=ContractV1.wsFrame(item.toString(),1)) {
                            ViewerFrame.Stopped -> if(ended.compareAndSet(false,true)) { observer.onComplete();webSocket.close(1000,"viewer complete") }
                            else -> observer.onFrame(frame)
                        }
                    }
                } catch(failure:ProtocolFailure) { wsLog("attach frame rejected: ${failure.code}");fail(failure.code);webSocket.close(1002,"protocol failure") }
            }
            override fun onClosing(webSocket:WebSocket,code:Int,reason:String) { webSocket.close(code,"peer closed") }
            override fun onClosed(webSocket:WebSocket,code:Int,reason:String) {
                sockets.remove(webSocket);wsLog("attach closed code=$code")
                fail(if(code==4401) "UNAUTHORIZED" else "STREAM_CLOSED")
            }
            override fun onFailure(webSocket:WebSocket,t:Throwable,response:Response?) {
                sockets.remove(webSocket);wsLog("attach failure http=${response?.code} ${t.javaClass.simpleName}");fail(if(response?.code==401) "UNAUTHORIZED" else "NETWORK_UNCERTAIN")
            }
        })
        sockets.add(socket)
        return Closeable { if(ended.compareAndSet(false,true)) { socket.send(ContractV1.stopRequest(1));socket.close(1000,"viewer detached") };sockets.remove(socket) }
    }
    /** Generalised attach: any server subscription (projectOrchestrator.onEvent...). Same connectionParams/subscription/subscription.stop; data is passed through untouched. */
    override fun subscribe(path:String,input:JsonElement,observer:SubscriptionObserver):Closeable {
        if(!verified) throw ProtocolFailure("IDENTITY_UNVERIFIED")
        endpoint.checkOpen()
        val request=ContractV1.subscriptionRequest(1,path,input)
        val ended=AtomicBoolean(false)
        fun fail(code:String) {
            if(code in identityLost) verified=false
            if(ended.compareAndSet(false,true)) observer.onFailure(code)
        }
        val url=endpoint.base.newBuilder().addPathSegment("trpc-ws").addQueryParameter("connectionParams","1").build()
        val socket=channel.client.newWebSocket(Request.Builder().url(url).header("X-Gora-Protocol-Version","1").build(),object:WebSocketListener(){
            override fun onOpen(webSocket:WebSocket,response:Response) {
                if(ended.get() || channel.closed) { webSocket.cancel();return }
                webSocket.send(ContractV1.connectionParams(credential.token));webSocket.send(request)
            }
            override fun onMessage(webSocket:WebSocket,text:String) {
                if(ended.get()) return
                if(text=="PING") { webSocket.send("PONG");return }
                if(text=="PONG") return
                try {
                    val parsed=ContractV1.parse(text)
                    val frames=if(parsed is JsonArray) parsed.toList() else listOf(parsed)
                    for(item in frames) {
                        if(ended.get()) break
                        when(val frame=ContractV1.rawFrame(item.toString(),1)) {
                            RawFrame.Stopped -> if(ended.compareAndSet(false,true)) { observer.onComplete();webSocket.close(1000,"subscription complete") }
                            RawFrame.Reconnect -> fail("RECONNECT_REQUIRED")
                            RawFrame.Started -> Unit
                            is RawFrame.Data -> observer.onData(frame.value)
                        }
                    }
                } catch(failure:ProtocolFailure) { fail(failure.code);webSocket.close(1002,"protocol failure") }
            }
            override fun onClosing(webSocket:WebSocket,code:Int,reason:String) { webSocket.close(code,"peer closed") }
            override fun onClosed(webSocket:WebSocket,code:Int,reason:String) {
                sockets.remove(webSocket)
                fail(if(code==4401) "UNAUTHORIZED" else "STREAM_CLOSED")
            }
            override fun onFailure(webSocket:WebSocket,t:Throwable,response:Response?) {
                sockets.remove(webSocket);fail(if(response?.code==401) "UNAUTHORIZED" else "NETWORK_UNCERTAIN")
            }
        })
        sockets.add(socket)
        return Closeable { if(ended.compareAndSet(false,true)) { socket.send(ContractV1.stopRequest(1));socket.close(1000,"subscription detached") };sockets.remove(socket) }
    }
    override fun close() { verified=false;sockets.forEach { it.cancel() };sockets.clear();channel.close() }
}

/** Owner supplies a one-time code; never reads profile files or silently reissues/guesses it. */
class OwnerEnrollment(private val endpoint:LoopbackEndpoint) {
    fun redeem(serverId:String,profileId:String,code:String,deviceLabel:String):DeviceCredential {
        require(code.isNotBlank() && deviceLabel.isNotBlank() && deviceLabel.length<=120)
        HttpChannel(endpoint).use { channel ->
            ContractV1.verifyServer(ContractV1.health(channel.request("health")),serverId,profileId)
            val body=obj("code" to text(code),"deviceLabel" to text(deviceLabel),"platform" to text("android"),"protocolVersion" to JsonPrimitive(1))
            val result=ContractV1.parse(channel.request("bootstrap",body=body)).objectValue()
            if(result.string("serverId")!=serverId || result.string("profileId")!=profileId || result.number("protocolVersion")!=1L) throw ProtocolFailure("ENROLLMENT_IDENTITY_MISMATCH")
            val credential=DeviceCredential(BoundIdentity(serverId,profileId,result.string("deviceId")),result.string("token"))
            // A-08: the server already holds an owner device for this token; if the first connect fails nobody will ever use it.
            try { OkHttpGoraClient(endpoint,credential).use { it.connect() } } catch(failure:Throwable) { discard(endpoint,credential); throw failure }
            return credential
        }
    }
    companion object {
        /** Best-effort `runtime.revokeDevice` with the credential itself over the still open tunnel; swallows every failure. */
        fun discard(endpoint:LoopbackEndpoint,credential:DeviceCredential) {
            try { OkHttpGoraClient(endpoint,credential).use { it.revokeUnverified() } } catch(_:Throwable) {}
        }
    }
}

/** Logcat GoraOwner: transport codes only (no tokens, no payloads). JVM tests have no android.util.Log. */
internal fun wsLog(message:String) {try {android.util.Log.i("GoraOwner",message)} catch(_:Throwable) {}}

private const val PAGE_SIZE=40
/** Hard deadline of one tRPC query / mutation (whole call), in milliseconds. `runs.start` of a message held behind a busy project chat runs into it by design (see ChatCoordinator). Tests shorten them. */
internal object Budgets {
    @Volatile var requestMs=25_000L
    @Volatile var mutationMs=35_000L
}
/** [ProtocolFailure.detail] of a NETWORK_UNCERTAIN that is a timeout, not a refused or dropped connection. */
internal const val TIMED_OUT="timeout"
/** The codes after which this client is no longer trusted (the server refuses this device or is another server). A 403 FORBIDDEN is a refusal of one call: the client stays verified. */
private val identityLost=setOf("UNAUTHORIZED","PROTOCOL_VERSION","SERVER_PROFILE_MISMATCH","DEVICE_MISMATCH")
/** Contract C1 `maxBytes` of one compact page (the server default). */
private const val COMPACT_BYTES=524288
/** Codes an old server answers for the unknown paging procedure / unknown input key. */
internal val legacyServer=setOf("HTTP_404","HTTP_400","NOT_FOUND","BAD_REQUEST",ContractV1.PROCEDURE_MISSING)
