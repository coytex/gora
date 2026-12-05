package com.gora.mobile.live

import kotlinx.serialization.json.*
import java.security.MessageDigest

class BinaryReply(val status:Int,val bytes:ByteArray,val headers:Map<String,String> = emptyMap())
interface AssetHttp {
    fun assetRequest(path:String,method:String,body:ByteArray?=null,headers:Map<String,String> = emptyMap(),limit:Int=65536):BinaryReply
}
data class UploadTarget(val spaceId:String,val entryId:String?=null) {
    init {require(spaceId.isNotBlank());require(entryId==null || entryId.isNotBlank())}
    val kind get()=if(entryId==null) "space-source" else "diary-attachment"
    val ownerType get()=if(entryId==null) "space" else "diary-entry"
    val ownerId get()=entryId ?: spaceId
}
/** No file paths, plaintext staging, direct URLs or automatic whole-upload retries. */
class AssetTransfers(private val http:AssetHttp,private val metadata:FeatureRpc?=http as? FeatureRpc) {
    private fun hash(data:ByteArray)=MessageDigest.getInstance("SHA-256").digest(data).joinToString(""){"%02x".format(it.toInt() and 255)}
    private fun json(response:BinaryReply):JsonObject {
        if(response.status !in 200..299) throw ProtocolFailure("HTTP_${response.status}")
        return ContractV1.parse(response.bytes.toString(Charsets.UTF_8)).objectValue()
    }
    fun upload(target:UploadTarget,name:String,mime:String,data:ByteArray,cancelled:()->Boolean={false},progress:(Long,Long)->Unit={_,_->}):PortableAsset {
        if(data.isEmpty() || data.size>maxBytes) throw ProtocolFailure("MOBILE_FILE_SIZE_LIMIT")
        val filename=name.substringAfterLast('/').substringAfterLast('\\').filter {it>=' ' && it!='\u007f'}.trim().take(255).ifEmpty {"Файл"}
        val digest=hash(data)
        val begin=obj("kind" to text(target.kind),"ownerType" to text(target.ownerType),"ownerId" to text(target.ownerId),
            "name" to text(filename),"mime" to text(mime.take(150)),"size" to JsonPrimitive(data.size),"sha256" to text(digest))
        val initial=json(http.assetRequest("uploads","POST",begin.toString().toByteArray(),mapOf("Content-Type" to "application/json")))
        val id=MobileContract.assetId(initial.string("uploadId"))
        fun position(status:JsonObject):Int {
            if(status.string("uploadId")!=id || status.number("size")!=data.size.toLong()) throw ProtocolFailure("UPLOAD_IDENTITY_MISMATCH")
            return status.number("received").takeIf {it<=data.size}?.toInt() ?: throw ProtocolFailure("UPLOAD_CURSOR_INVALID")
        }
        fun verify(result:JsonObject):PortableAsset {
            if(result.optionalString("ownerId")!=target.ownerId || result.optionalString("ownerType")!=target.ownerType || result.string("kind")!=target.kind) throw ProtocolFailure("UPLOAD_OWNER_MISMATCH")
            return MobileContract.asset(result).also {
                if(it.id!=id || it.size!=data.size.toLong() || it.sha256!=digest || it.external) throw ProtocolFailure("UPLOAD_COMMIT_INTEGRITY")
            }
        }
        initial.optionalString("committedAssetId")?.let {existing->
            if(existing!=id || position(initial)!=data.size) throw ProtocolFailure("UPLOAD_IDENTITY_MISMATCH")
            if(cancelled()) throw ProtocolFailure("UPLOAD_CANCELLED")
            val rpc=metadata ?: throw ProtocolFailure("ASSET_METADATA_REQUIRED")
            return verify(rpc.featureCall("assets.get",obj("id" to text(MobileContract.assetId(existing))),false).objectValue())
        }
        var offset=position(initial)
        while(offset<data.size) {
            if(cancelled()) {http.assetRequest("uploads/$id","DELETE");throw ProtocolFailure("UPLOAD_CANCELLED")}
            val end=minOf(offset+chunkBytes,data.size)
            val reply=http.assetRequest("uploads/$id","PUT",data.copyOfRange(offset,end),mapOf("Content-Range" to "bytes $offset-${end-1}/${data.size}"))
            val status=if(reply.status==409) json(http.assetRequest("uploads/$id","GET")) else json(reply)
            val next=position(status)
            if(next<=offset || (reply.status!=409 && next!=end)) throw ProtocolFailure("UPLOAD_CURSOR_INVALID")
            offset=next;progress(offset.toLong(),data.size.toLong())
        }
        if(cancelled()) {http.assetRequest("uploads/$id","DELETE");throw ProtocolFailure("UPLOAD_CANCELLED")}
        val result=json(http.assetRequest("uploads/$id/commit","POST",ByteArray(0))).getValue("asset").objectValue()
        return verify(result)
    }

    fun download(asset:PortableAsset):ByteArray {
        val id=MobileContract.assetId(asset.id)
        if(asset.external) throw ProtocolFailure("ASSET_EXTERNAL")
        if(asset.size !in 1..maxBytes.toLong()) throw ProtocolFailure("ASSET_SIZE_OR_HASH_REQUIRED")
        val expectedHash=asset.sha256 ?: run {
            val head=http.assetRequest("assets/$id","HEAD")
            if(head.status!=200) throw ProtocolFailure("HTTP_${head.status}")
            head.headers["ETag"]?.removeSurrounding("\"")?.lowercase()?.takeIf {it.matches(Regex("[a-f0-9]{64}"))} ?: throw ProtocolFailure("ASSET_SIZE_OR_HASH_REQUIRED")
        }
        val reply=http.assetRequest("assets/$id","GET",limit=maxBytes)
        if(reply.status!=200) throw ProtocolFailure("HTTP_${reply.status}")
        if(reply.bytes.size.toLong()!=asset.size || hash(reply.bytes)!=expectedHash) throw ProtocolFailure("DOWNLOAD_INTEGRITY")
        return reply.bytes
    }
    companion object { const val maxBytes=8*1024*1024;const val chunkBytes=256*1024 }
}
