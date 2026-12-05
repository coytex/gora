package com.gora.mobile.live

import kotlinx.serialization.json.*

operator fun JsonObject.plus(other:JsonObject)=JsonObject(toMutableMap().apply {putAll(other)})

/** Only authenticated RPC from the already pinned/enrolled client. No credential-management APIs. */
interface FeatureRpc {
    fun featureCall(path:String,input:JsonObject=JsonObject(emptyMap()),mutation:Boolean=false):JsonElement
}
data class DocumentPage(val id:String,val spaceId:String,val title:String,val markdown:String,val revision:Long,val folderId:String?=null,val parentId:String?=null) {
    fun contextSnapshot(requestId:String)=obj("requestId" to text(requestId),"spaceId" to text(spaceId),"entryId" to text(id),
        "title" to text(title),"path" to text(""),"revision" to JsonPrimitive(revision),"markdown" to text(markdown),"selection" to JsonNull)
}
/** The Hub (main chat): its id, and the sub-chat a server names as the one to open (null on a server that does not say). */
data class HubRef(val id:String,val canonicalSubChatId:String?)
internal fun hubRefOf(d:JsonObject)=HubRef(d.string("id"),d.optionalStringOrNull("canonicalSubChatId")?.takeIf {it.isNotBlank()})
/**
 * The Hub's id, read once per account (server + profile + device) and kept in memory: the id never changes. The light route `chats.hubId` is used;
 * a server without it (older than the 2026-12-02 server fix) is asked `chats.ensureMain {includeMessages:false}` (plain `ensureMain` when it rejects the field), and when that no longer fits a frame
 * (the hub's transcript passed 4 MiB) the id is read from `chats.list` instead. Once the light route worked the heavy one is never asked again.
 */
internal object HubIds {
    private val known=java.util.concurrent.ConcurrentHashMap<BoundIdentity,HubRef>()
    private val withoutLightRoute=java.util.concurrent.ConcurrentHashMap.newKeySet<BoundIdentity>()
    fun clear() {known.clear();withoutLightRoute.clear()}
    fun of(client:OwnerClient):HubRef {
        val identity=client.identity
        known[identity]?.let {return it}
        val api=MobileApi(client)
        val ref=if(identity !in withoutLightRoute) try {api.hubLight()} catch(failure:ProtocolFailure) {
            if(failure.code !in legacyServer) throw failure
            withoutLightRoute.add(identity);heavy(api)
        } else heavy(api)
        known[identity]=ref
        return ref
    }
    /** Without `chats.hubId`: `ensureMain {includeMessages:false}`, a server that rejects the field gets plain `ensureMain`, a hub too big for a frame is looked up in the chat list. */
    private fun heavy(api:MobileApi):HubRef=try {
        hubRefOf(try {api.hubLean()} catch(failure:ProtocolFailure) {if(failure.code !in legacyServer) throw failure;api.hub()})
    } catch(failure:ProtocolFailure) {
        if(failure.code!="FRAME_TOO_LARGE") throw failure
        try {api.hubFromList()} catch(_:ProtocolFailure) {null} ?: throw failure
    }
}
data class PortableAsset(val id:String,val name:String,val mime:String,val size:Long,val sha256:String?,val external:Boolean)

/** Domain decoders live in TypeScript (src/api); only what the native transport itself needs stays here. */
object MobileContract {
    fun assetId(id:String):String=id.takeIf { it.matches(Regex("[a-z0-9]{8,64}")) } ?: throw ProtocolFailure("INVALID_ASSET_ID")
    /** One saved provider that cannot be read (another id shape, a model that is not text) is skipped, never the list: the others stay usable. */
    fun compatibleProviders(value:JsonElement):List<DynamicProvider> = value.arrayValue().mapNotNull { entry ->
        val d=entry as? JsonObject ?: return@mapNotNull null
        val id=d.optionalStringOrNull("id")?.takeIf {it.matches(Regex("openai:[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}"))} ?: return@mapNotNull null
        val models=(d["models"] as? JsonArray)?.mapNotNull { m -> (m as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }?.let {model->DynamicModel(model,model)} } ?: emptyList()
        val advertised=d.optionalStringOrNull("defaultModel")?.takeIf {it.isNotBlank()}
        val enabled=(d["enabled"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: true
        DynamicProvider(id,d.optionalStringOrNull("name")?.takeIf {it.isNotBlank()} ?: id,enabled,false,"saved",(models+listOfNotNull(advertised?.let {DynamicModel(it,it)})).distinctBy {it.id},false,durable=true,defaultModelId=advertised)
    }
    fun page(value:JsonElement):DocumentPage {
        if(value==JsonNull) throw ProtocolFailure("DOCUMENT_NOT_FOUND")
        val d=value.objectValue()
        return DocumentPage(d.string("id"),d.string("spaceId"),d.string("title"),d.optionalString("contentMarkdown") ?: "",d.number("revision"),d.optionalString("folderId"),d.optionalString("parentEntryId"))
    }
    fun asset(value:JsonElement):PortableAsset {
        val d=value.objectValue();val digest=d.optionalString("sha256")
        if(digest!=null && !digest.matches(Regex("[a-fA-F0-9]{64}"))) throw ProtocolFailure("ASSET_HASH_INVALID")
        return PortableAsset(assetId(d.string("id")),d.string("name"),d.string("mime"),d.number("size"),digest?.lowercase(),d.flag("external"))
    }
}
/** 2.0.0-beta.40 (contract C2): what `assets.get` says about a chat file ({id,name,mime,size,kind}); `external` is not required here. */
data class AssetInfo(val id:String,val name:String,val mime:String,val size:Long,val kind:String?)
/** Transport-level slice of the former MobileApi: hub, conversation creation receipts, provider catalog, asset metadata. */
/** How long a provider's live model list is waited for (the server asks the provider's own endpoint). */
internal const val DISCOVER_BUDGET_MS=15_000L
class MobileApi(private val rpc:FeatureRpc) {
    private fun call(path:String,input:JsonObject=JsonObject(emptyMap()),mutation:Boolean=false)=rpc.featureCall(path,input,mutation)
    /** The WHOLE hub (`chats.ensureMain`: every sub-chat with its transcript, 4 MB and growing; at 4 MiB it fails FRAME_TOO_LARGE). Only [HubIds]'s fallback uses it. */
    fun hub():JsonObject=call("chats.ensureMain",mutation=true).objectValue()
    /** `chats.ensureMain {includeMessages:false}`: the light bundle (sub-chats without transcripts) from a server that has the field; one that does not know it answers the whole hub. */
    fun hubLean():JsonObject=call("chats.ensureMain",obj("includeMessages" to JsonPrimitive(false)),true).objectValue()
    /** The light Hub row (`chats.hubId`, about 0.5 KB whatever the Hub's length): `{id, canonicalSubChatId, subChats[] without transcripts}`. A query, so it can be retried. */
    fun hubLight():HubRef=hubRefOf(call("chats.hubId").objectValue())
    /** The hub's id read from `chats.list` rows of kind "hub" (some servers list it): the way past a hub that no longer fits one frame. */
    fun hubFromList():HubRef? {
        val rows=(call("chats.list") as? JsonArray) ?: return null
        val hub=rows.firstNotNullOfOrNull {row->(row as? JsonObject)?.takeIf {it.optionalStringOrNull("kind")=="hub"}} ?: return null
        return HubRef(hub.string("id"),null)
    }
    fun createSubChat(chatId:String,name:String)=ContractV1.subChat(call("chats.createSubChat",obj("chatId" to text(chatId),"name" to text(name),"mode" to text("agent")),true))
    fun createDocumentConversation(spaceId:String)=call("documentChat.create",obj("spaceId" to text(spaceId)),true).objectValue().string("chatId")
    /**
     * The saved OpenAI-compatible providers. [discover] asks each enabled one for its live model list (`openaiCompatible.models` reaches out to the
     * provider's own endpoint: slow or dead hosts took half a minute each, one after another, in front of every first open). The default is the saved
     * list only; with [discover] the lists are read side by side, each within [DISCOVER_BUDGET_MS], and a provider that does not answer is marked stale.
     */
    fun compatible(discover:Boolean=false):List<DynamicProvider> {
        val saved=MobileContract.compatibleProviders(call("openaiCompatible.list"))
        if(!discover) return saved
        val pending=saved.map {provider-> provider to (if(!provider.available) null else Parallel.async {
            val d=call("openaiCompatible.models",obj("id" to text(provider.id))).objectValue()
            val models=d.getValue("models").arrayValue().mapNotNull { (it as? JsonObject)?.let {m->m.optionalStringOrNull("id")?.takeIf {id->id.isNotBlank()}?.let {id->DynamicModel(id,m.optionalStringOrNull("name") ?: id)}} }
            provider.copy(models=(models+listOfNotNull(provider.defaultModelId?.let {DynamicModel(it,it)})).distinctBy {it.id},modelSource=d.optionalStringOrNull("source") ?: "live",stale=d.optionalStringOrNull("warning")!=null)
        })}
        return pending.map {(provider,job)->
            if(job==null) provider else try {Parallel.await(job,DISCOVER_BUDGET_MS)} catch(failure:Exception) {
                if(failure is ProtocolFailure && failure.code in setOf("UNAUTHORIZED","IDENTITY_UNVERIFIED")) throw failure
                provider.copy(stale=true)
            }
        }
    }
    fun assetInfo(id:String):AssetInfo {
        val d=call("assets.get",obj("id" to text(MobileContract.assetId(id)))).let { if(it==JsonNull) throw ProtocolFailure("ASSET_NOT_FOUND") else it.objectValue() }
        if(d.string("id")!=id) throw ProtocolFailure("ASSET_IDENTITY_MISMATCH")
        return AssetInfo(id,d.optionalStringOrNull("name")?.takeIf { it.isNotBlank() } ?: "Файл",d.optionalStringOrNull("mime")?.takeIf { it.isNotBlank() } ?: "application/octet-stream",
            d.number("size"),d.optionalStringOrNull("kind"))
    }
    fun asset(id:String):PortableAsset=MobileContract.asset(call("assets.get",obj("id" to text(MobileContract.assetId(id))))).also {if(it.id!=id) throw ProtocolFailure("ASSET_IDENTITY_MISMATCH")}
}
