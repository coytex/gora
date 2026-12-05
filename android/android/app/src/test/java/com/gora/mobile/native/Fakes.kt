package com.gora.mobile.native

import com.gora.mobile.live.*
import com.gora.mobile.platform.Vault
import com.gora.mobile.transport.ExternalRsaSigner
import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import java.io.Closeable
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

const val TOKEN="tok-secret-123"
val CONFIG=OwnerServerConfig("host.invalid",22,"gora","SHA256:"+"A".repeat(43),"server-a","profile-a")
val IDENTITY=BoundIdentity("server-a","profile-a","device-a")

class RecordingSink:EventSink {
    val events=CopyOnWriteArrayList<Pair<String,String>>()
    override fun emit(name:String,json:String) {events.add(name to json)}
    fun named(name:String)=events.filter {it.first==name}.map {Json.parseToJsonElement(it.second).jsonObject}
    fun waitFor(name:String,timeoutMs:Long=3000,predicate:(JsonObject)->Boolean):JsonObject? {
        val deadline=System.currentTimeMillis()+timeoutMs
        while(System.currentTimeMillis()<deadline) {named(name).lastOrNull(predicate)?.let {return it};Thread.sleep(5)}
        return null
    }
}
class FakeSigner:ExternalRsaSigner {
    private val pair=KeyPairGenerator.getInstance("RSA").apply {initialize(2048)}.generateKeyPair()
    override val publicKey get()=pair.public as RSAPublicKey
    override fun sign(algorithm:String,data:ByteArray)=Signature.getInstance(algorithm).run {initSign(pair.private);update(data);sign()}
}
/** In-memory vault with the real EnrollmentBook, journal and draft semantics. */
class FakeVault:Vault {
    val records=HashMap<String,String>()
    private val storage=object:DraftStorage {
        override fun readDraft(binding:String)=synchronized(records) {records[binding]}
        override fun writeDraft(binding:String,value:String) {synchronized(records) {records[binding]=value}}
        override fun eraseDraft(binding:String) {synchronized(records) {records.remove(binding)}}
    }
    private val book=EnrollmentBook(storage)
    override fun readDraft(binding:String)=storage.readDraft(binding)
    override fun writeDraft(binding:String,value:String)=storage.writeDraft(binding,value)
    override fun eraseDraft(binding:String)=storage.eraseDraft(binding)
    override fun resumeSelection(selection:ChatSelection)=readDraft(JournalCodec.binding(selection))?.let {JournalCodec.resumeSelection(selection,it)} ?: selection
    override fun load(selection:ChatSelection)=readDraft(JournalCodec.binding(selection))?.let {JournalCodec.decode(selection,it)}
    override fun save(selection:ChatSelection,state:SavedConversation) {writeDraft(JournalCodec.binding(selection),JournalCodec.encode(selection,state))}
    var saveFailure:String?=null
    override fun saveEnrollment(config:OwnerServerConfig,credential:DeviceCredential,alias:String) {saveFailure?.let {throw ProtocolFailure(it)};book.add(SavedEnrollment(config,credential,alias))}
    override fun activeEnrollment()=book.active()
    override fun enrollmentInfos()=book.list()
    override fun selectEnrollment(id:String) {book.select(id)}
    override fun removeEnrollment(id:String)=book.remove(id).sshAlias
    override fun replaceSshAlias(id:String,alias:String)=book.replaceAlias(id,alias)
    override fun eraseEnrollmentLocally():String=removeEnrollment(activeEnrollment()!!.id.also {})
    override fun close() {}
}
class FakeClient(override val identity:BoundIdentity=IDENTITY):OwnerClient {
    var connectFailure:String?=null
    var providers=listOf(DynamicProvider("codex","Codex",true,false,"live",listOf(DynamicModel("m1","M1")),false))
    val chats=HashMap<String,JsonObject>()
    val subChats=HashMap<String,JsonObject>()
    val calls=CopyOnWriteArrayList<Triple<String,JsonElement,Boolean>>()
    var rpcResult:(String)->JsonElement={JsonObject(emptyMap())}
    val assetBytes=HashMap<String,ByteArray>()
    val assetMeta=HashMap<String,JsonObject>()
    var observer:SubscriptionObserver?=null
    var subscriptionClosed=false
    var closed=false
    override fun connect() {connectFailure?.let {throw ProtocolFailure(it)}}
    override fun projects()=emptyList<ServerProject>()
    override fun chats(projectId:String?)=emptyList<ServerChat>()
    /** Test hooks of opening: every `chats.get`, a gate that holds `chats.get` of one chat, and the hub-id routes. */
    val chatReads=CopyOnWriteArrayList<String>()
    val pageReads=CopyOnWriteArrayList<String>()
    val headReads=CopyOnWriteArrayList<String>()
    @Volatile var chatGates:Map<String,CountDownLatch> = emptyMap()
    @Volatile var chatFailure:String?=null
    override fun chat(id:String):JsonObject? {chatReads.add(id);chatGates[id]?.await(10,TimeUnit.SECONDS);chatFailure?.let {throw ProtocolFailure(it)};return chats[id]}
    @Volatile var hubIdFailure:String?=null
    @Volatile var hubIdCanonical:String?=null
    @Volatile var ensureMainFailure:String?=null
    @Volatile var ensureMainRejectsLean:Boolean=false
    @Volatile var hubListed:JsonElement?=null
    override fun subChat(id:String)=ContractV1.subChat(subChats[id] ?: throw ProtocolFailure("SUBCHAT_NOT_FOUND"))
    /** Test hooks of the open sequence: a catalog that fails or waits, a compatible-provider list that fails, a head or a page that cannot be read. */
    @Volatile var catalogFailure:String?=null
    @Volatile var catalogGate:CountDownLatch?=null
    @Volatile var compatibleFailure:String?=null
    @Volatile var headFailure:String?=null
    @Volatile var pageFailure:String?=null
    val catalogReads=java.util.concurrent.atomic.AtomicInteger()
    override fun catalog():List<DynamicProvider> {
        catalogReads.incrementAndGet()
        catalogGate?.await(10,TimeUnit.SECONDS)
        catalogFailure?.let {throw ProtocolFailure(it)}
        return providers
    }
    override fun subChatHead(id:String):ServerSubChat {headReads.add(id);headFailure?.let {throw ProtocolFailure(it)};return subChat(id)}
    override fun newestMessages(id:String):OlderMessages {pageReads.add(id);pageFailure?.let {throw ProtocolFailure(it)};return subChat(id).let {OlderMessages(it.messages,it.page)}}
    var lastStart:JsonObject?=null
    override fun start(envelope:JsonObject):StartAcknowledgement {lastStart=envelope;throw ProtocolFailure("NETWORK_UNCERTAIN")}
    override fun run(id:String):WireRun?=null
    override fun latest(subChatId:String):WireRun?=null
    override fun active(subChatId:String)=emptyList<WireRun>()
    override fun cancel(runId:String)=false
    override fun attach(runId:String,afterSeq:Long,observer:RunObserver):Closeable=Closeable {}
    override fun featureCall(path:String,input:JsonObject,mutation:Boolean):JsonElement=call(path,input,mutation)
    override fun call(path:String,input:JsonElement,mutation:Boolean):JsonElement {
        calls.add(Triple(path,input,mutation))
        return when(path) {
            "chats.ensureMain"->{ensureMainFailure?.let {throw ProtocolFailure(it)};if(ensureMainRejectsLean && (input as? JsonObject)?.containsKey("includeMessages")==true) throw ProtocolFailure("HTTP_400");obj("id" to text("hub"))}
            "chats.hubId"->{hubIdFailure?.let {throw ProtocolFailure(it)};hubIdCanonical?.let {obj("id" to text("hub"),"canonicalSubChatId" to text(it))} ?: obj("id" to text("hub"))}
            "chats.list"->hubListed ?: rpcResult(path)
            "openaiCompatible.list"->{compatibleFailure?.let {throw ProtocolFailure(it)};JsonArray(emptyList())}
            "assets.get"->assetMeta[(input as JsonObject).string("id")] ?: throw ProtocolFailure("ITEM_NOT_FOUND")
            else->rpcResult(path)
        }
    }
    override fun assetRequest(path:String,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int):BinaryReply {
        val id=path.substringAfter("assets/")
        val bytes=assetBytes[id] ?: return BinaryReply(404,ByteArray(0))
        return BinaryReply(200,bytes.copyOf())
    }
    override fun revokeCurrentDevice():JsonElement=JsonObject(emptyMap())
    override fun subscribe(path:String,input:JsonElement,observer:SubscriptionObserver):Closeable {
        this.observer=observer
        return Closeable {subscriptionClosed=true}
    }
    override fun close() {closed=true}
    fun chatDetail(id:String,sub:String,kind:String="workspace") {
        chats[id]=obj("id" to text(id),"name" to text("Chat $id"),"kind" to text(kind),"projectId" to JsonNull,"subChats" to JsonArray(listOf(subChats.getOrPut(sub) {subChatJson(id,sub)})))
    }
    fun subChatJson(chat:String,sub:String,messages:List<Pair<String,String>> = emptyList())=obj("id" to text(sub),"chatId" to text(chat),"name" to text("Main"),"mode" to text("agent"),
        "chat" to obj("id" to text(chat),"worktreePath" to text("/srv/w"),"kind" to text("workspace")),
        "messages" to JsonArray(messages.map {(role,body)->obj("id" to text("m-$role-${body.hashCode()}"),"role" to text(role),"parts" to JsonArray(listOf(obj("type" to text("text"),"text" to text(body)))))}))
}
/** A tunnel that can be taken down (network change, server restart) like the SSH session of a real one. */
class FakeTunnel:TunnelHandle {
    @Volatile var up=true
    override val endpoint=LoopbackEndpoint(4820) {up}
    override val alive get()=up
    override fun close() {}
}
class FakePlatform(var secure:Boolean=true,hint:SessionHint=SessionHint()):SessionPlatform {
    val vault=FakeVault()
    val client=FakeClient()
    var hint=hint
    var tunnelFailure:String?=null
    /** A plain (non-ProtocolFailure) exception from the SSH layer, as the real tunnel throws it. */
    @Volatile var tunnelThrowable:Throwable?=null
    val tunnels=CopyOnWriteArrayList<TunnelHandle>()
    val signers=HashMap<String,FakeSigner>()
    val erased=CopyOnWriteArrayList<String>()
    override val deviceSecure get()=secure
    override fun deviceLabel()="Test phone"
    @Volatile var vaultOpens=0
    override fun openVault():Vault {vaultOpens++;return vault}
    override fun createKey(alias:String):ExternalRsaSigner {
        if(!secure) throw ProtocolFailure("SECURITY_SETUP_REQUIRED")
        return signers.getOrPut(alias) {FakeSigner()}
    }
    override fun existingKey(alias:String):ExternalRsaSigner=signers[alias] ?: throw IllegalStateException("no key")
    override fun eraseKey(alias:String) {erased.add(alias);signers.remove(alias)}
    val tunnelConfigs=CopyOnWriteArrayList<OwnerServerConfig>()
    override fun connectTunnel(config:OwnerServerConfig,signer:ExternalRsaSigner):TunnelHandle {
        tunnelConfigs.add(config)
        tunnelThrowable?.let {throw it}
        tunnelFailure?.let {throw ProtocolFailure(it)}
        return FakeTunnel().also {tunnels.add(it)}
    }
    override fun newClient(endpoint:LoopbackEndpoint,credential:DeviceCredential):OwnerClient=client
    val redeemed=CopyOnWriteArrayList<String>()
    val discarded=CopyOnWriteArrayList<String>()
    override fun discardCredential(endpoint:LoopbackEndpoint,credential:DeviceCredential) {discarded.add(credential.identity.deviceId)}
    val authorized=CopyOnWriteArrayList<String>()
    var authorizeFailure:String?=null
    override fun redeem(endpoint:LoopbackEndpoint,serverId:String,profileId:String,code:String,label:String):DeviceCredential {redeemed.add(code);return DeviceCredential(IDENTITY,TOKEN)}
    override fun authorizePhoneKey(pairing:com.gora.mobile.transport.PhonePairing,phonePublicKey:String,label:String):String {
        authorizeFailure?.let {throw ProtocolFailure(it)}
        authorized.add(phonePublicKey);return "0123456789abcdef0123456789abcdef"
    }
    override fun loadHint()=hint
    override fun saveHint(hint:SessionHint) {this.hint=hint}
    /** [legacy]: an auth-bound pre-beta.60 key (the session upgrades it once connected); default: a v2 key that never prompts. */
    fun seedEnrollment(legacy:Boolean=false):String {
        val alias=if(legacy) "gora.phone.ssh.v1.00000000-0000-4000-8000-000000000001" else "gora.phone.ssh.v2.00000000-0000-4000-8000-000000000001"
        signers[alias]=FakeSigner()
        vault.saveEnrollment(CONFIG,DeviceCredential(IDENTITY,TOKEN),alias)
        hint=SessionHint(1,"server-a / profile-a",vault.enrollmentInfos().first().id)
        return alias
    }
}
fun SessionOwner.runTask(name:String="t",connecting:Boolean=false,action:(Long)->Unit):String? {
    val latch=CountDownLatch(1);var code:String?=null
    task(name,connecting,{code=it;latch.countDown()},action)
    check(latch.await(5,TimeUnit.SECONDS)) {"task timed out"}
    return code
}
fun phaseOf(sink:RecordingSink)=sink.named("sessionChanged").lastOrNull()?.get("phase")?.jsonPrimitive?.content
