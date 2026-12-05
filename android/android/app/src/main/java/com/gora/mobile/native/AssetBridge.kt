package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*
import java.io.InputStream
import java.io.OutputStream
import java.util.Base64

class PickedContent(val name:String,val mime:String,val size:Long?,val open:()->InputStream)
class PickedDestination(val open:()->OutputStream)

/** System pickers (SAF). Android implementation lives in AndroidContentAccess; tests inject fakes. Results arrive once on an arbitrary thread. */
interface ContentAccess {
    fun pickImage(result:(Result<PickedContent?>)->Unit)
    fun pickDocument(result:(Result<PickedContent?>)->Unit)
    fun createDocument(name:String,mime:String,result:(Result<PickedDestination?>)->Unit)
}
/** Re-authentication with the device credential; Result(false) = cancelled. */
fun interface DeviceUnlock { fun request(reason:String,result:(Result<Boolean>)->Unit) }

/**
 * File transfers and previews (port of MainActivity pickers + LiveClientOwner.upload/download/attach/preview).
 * Bytes never reach JS except the bounded data URI / text of a preview the owner asked for. Selection bindings are captured at pick time,
 * because the Activity stops (and the owner locks) while a system picker is on screen.
 */
class AssetBridge(private val session:SessionOwner,private val chat:ChatSessionOwner,private val content:ContentAccess,private val unlock:DeviceUnlock,
                  private val imageBounds:ImageBounds=ImageBounds {null},private val imageShrinker:ImageShrinker=ImageShrinker {_,_->null}) {
    private class ImageSelection(val binding:ChatImageBinding,val content:PickedContent)
    private class UploadSelection(val binding:UploadBinding,val content:PickedContent)
    data class UploadBinding(val identity:BoundIdentity,val target:UploadTarget)
    @Volatile private var imageSelection:ImageSelection?=null
    @Volatile private var uploadSelection:UploadSelection?=null

    private fun picked(file:PickedContent?)=file?.let {obj("name" to text(it.name),"mime" to text(it.mime),"size" to (it.size?.let(::JsonPrimitive) ?: JsonNull)).toString()}

    // ---- chat image ---------------------------------------------------------------------------------------------------------
    fun pickChatImage(done:(Result<String?>)->Unit) {
        val binding=chat.imageBinding(session.isBusy) ?: return done(Result.failure(ProtocolFailure("CHAT_NOT_READY")))
        imageSelection=null
        content.pickImage {result->
            done(result.map {file->
                imageSelection=file?.let {ImageSelection(binding,it)}
                picked(file)
            })
        }
    }
    fun attachPickedImage(done:(String?)->Unit) {
        val selection=imageSelection ?: return done("FILE_SOURCE_UNAVAILABLE")
        imageSelection=null
        session.task("attachImage",true,done) {owner->
            chat.attachImage(owner,selection.binding,selection.content.name,selection.content.mime) {selection.content.open()}
        }
    }

    // ---- upload -------------------------------------------------------------------------------------------------------------
    fun pickUpload(spaceId:String,entryId:String?,done:(Result<String?>)->Unit) {
        val identity=session.current.identity?.takeIf {session.current.connected} ?: return done(Result.failure(ProtocolFailure("LOCKED")))
        val binding=try {UploadBinding(identity,UploadTarget(spaceId,entryId))} catch(_:IllegalArgumentException) {return done(Result.failure(ProtocolFailure("SPACE_DESTINATION_REQUIRED")))}
        uploadSelection=null
        content.pickDocument {result->
            done(result.map {file->
                uploadSelection=file?.let {UploadSelection(binding,it)}
                picked(file)
            })
        }
    }
    /** Resolves with the committed asset id; linking it to a page/space is a domain RPC done by JS. */
    fun uploadPicked(done:(String?,String?)->Unit) {
        val selection=uploadSelection ?: return done(null,"FILE_SOURCE_UNAVAILABLE")
        uploadSelection=null
        var assetId:String?=null
        session.task("upload",true,{code->done(if(code==null) assetId else null,code)}) {owner->
            session.restoreConnection(owner,selection.binding.identity);if(!session.valid(owner)) return@task
            session.beginTransfer(owner)
            val target=selection.binding.target
            if(target.entryId!=null) session.live().featureCall("diary.entriesGet",obj("id" to text(target.entryId))).let {MobileContract.page(it).also {p->if(p.id!=target.entryId || p.spaceId!=target.spaceId) throw ProtocolFailure("DOCUMENT_SCOPE_MISMATCH")}}
            val bytes=selection.content.open().use {input->readLimited(input,AssetTransfers.maxBytes)}
            try {
                val asset=AssetTransfers(session.live()).upload(target,selection.content.name,selection.content.mime,bytes,
                    cancelled={!session.valid(owner) || session.transferWasCancelled},progress={done,total->session.progress("upload",done,total)})
                if(!session.valid(owner)) return@task
                if(session.transferWasCancelled) throw ProtocolFailure("UPLOAD_COMMITTED_LINK_PENDING")
                assetId=asset.id
            } finally {bytes.fill(0)}
        }
    }
    fun cancelTransfer() {session.cancelTransfer()}

    // ---- download -----------------------------------------------------------------------------------------------------------
    fun downloadAsset(assetJson:String,done:(Boolean?,String?)->Unit) {
        val asset=try {MobileContract.asset(ContractV1.parse(assetJson))} catch(f:ProtocolFailure) {return done(null,f.code)}
        val identity=session.current.identity?.takeIf {session.current.connected} ?: return done(null,"LOCKED")
        if(asset.external) return done(null,"ASSET_EXTERNAL")
        if(asset.size !in 1..AssetTransfers.maxBytes.toLong()) return done(null,"MOBILE_FILE_SIZE_LIMIT")
        content.createDocument(asset.name,asset.mime.ifBlank {"application/octet-stream"}) {picked->
            val destination=picked.getOrElse {return@createDocument done(null,codeOf(it))} ?: return@createDocument done(false,null)
            unlock.request("download") {unlocked->
                if(!unlocked.getOrElse {return@request done(null,codeOf(it))}) return@request done(false,null)
                session.task("download",true,{code->done(if(code==null) true else null,code)}) {owner->
                    session.restoreConnection(owner,identity);if(!session.valid(owner)) return@task
                    session.beginTransfer(owner)
                    val fresh=session.api().asset(asset.id)
                    if(fresh.size!=asset.size || (asset.sha256!=null && fresh.sha256!=asset.sha256)) throw ProtocolFailure("ASSET_IDENTITY_MISMATCH")
                    val bytes=AssetTransfers(session.live()).download(fresh)
                    try {
                        if(!session.valid(owner)) return@task
                        if(session.transferWasCancelled) throw ProtocolFailure("DOWNLOAD_CANCELLED")
                        destination.open().use {it.write(bytes)}
                        session.progress("download",bytes.size.toLong(),bytes.size.toLong())
                    } finally {bytes.fill(0)}
                }
            }
        }
    }

    // ---- previews (concurrent with the queue; require a verified connection) -------------------------------------------------
    /** PNG/JPEG/WebP up to min(maxBytes, 16 MiB); hash verified by AssetTransfers; images over 1 MiB come back as a downscaled JPEG. Returns JSON {dataUri,width?,height?}. */
    fun fetchAssetImage(id:String,maxBytes:Long):String {
        val limit=minOf(maxBytes,imageLimit)
        val asset=session.api().asset(id)
        if(asset.size>limit || asset.size<=0) throw ProtocolFailure("PREVIEW_SIZE_LIMIT")
        if(asset.mime !in imageMimes) throw ProtocolFailure("PREVIEW_FORMAT_UNSUPPORTED")
        val bytes=AssetTransfers(session.live()).download(asset)
        try {
            if(!matchesSignature(asset.mime,bytes)) throw ProtocolFailure("PREVIEW_FORMAT_UNSUPPORTED")
            val small=if(bytes.size>1024*1024) imageShrinker.shrink(bytes,900*1024) else null
            val shown=small ?: bytes;val mime=if(small!=null) "image/jpeg" else asset.mime
            try {
                val bounds=imageBounds.of(shown)
                return obj("dataUri" to text("data:$mime;base64,"+Base64.getEncoder().encodeToString(shown)),
                    "width" to (bounds?.let {JsonPrimitive(it.first)} ?: JsonNull),"height" to (bounds?.let {JsonPrimitive(it.second)} ?: JsonNull)).toString()
            } finally {small?.fill(0)}
        } finally {bytes.fill(0)}
    }
    /** 2.0.0-beta.40 (C2): name, mime, size and kind of a chat file, for its card in the transcript. JSON {id,name,mime,size,kind?}. */
    fun getAssetInfo(id:String):String {
        val info=session.api().assetInfo(id)
        return obj("id" to text(info.id),"name" to text(info.name),"mime" to text(info.mime),"size" to JsonPrimitive(info.size),"kind" to (info.kind?.let(::text) ?: JsonNull)).toString()
    }
    fun readAssetText(id:String):String {
        val asset=session.api().asset(id)
        if(asset.size>previewLimit) throw ProtocolFailure("PREVIEW_SIZE_LIMIT")
        if(!(asset.mime.startsWith("text/") || asset.mime=="application/json")) throw ProtocolFailure("PREVIEW_FORMAT_UNSUPPORTED")
        val bytes=AssetTransfers(session.live()).download(asset)
        try {
            val whole=bytes.toString(Charsets.UTF_8)
            return obj("text" to text(whole.take(textPreviewChars)),"cut" to JsonPrimitive(whole.length>textPreviewChars)).toString()
        } finally {bytes.fill(0)}
    }
    /**
     * The whole text of a published artifact (kind chat-artifact: html, svg, markdown or mermaid, whatever its mime), up to previewLimit (2 MB, the
     * store's own cap). A page run on the phone must not be cut, so the 64 KB text-preview cut does not apply; `cut` says it for real (always false here:
     * a bigger asset is refused with PREVIEW_SIZE_LIMIT instead of being handed over broken).
     */
    fun readArtifactText(id:String):String {
        if(session.api().assetInfo(id).kind!=artifactKind) throw ProtocolFailure("PREVIEW_FORMAT_UNSUPPORTED")
        val asset=session.api().asset(id)
        if(asset.size>previewLimit) throw ProtocolFailure("PREVIEW_SIZE_LIMIT")
        val bytes=AssetTransfers(session.live()).download(asset)
        try {return obj("text" to text(bytes.toString(Charsets.UTF_8)),"cut" to JsonPrimitive(false)).toString()} finally {bytes.fill(0)}
    }

    private fun codeOf(failure:Throwable)=if(failure is ProtocolFailure) failure.code else "PICKER_UNAVAILABLE"
    companion object {
        const val previewLimit=2L*1024*1024
        const val textPreviewChars=65536
        const val artifactKind="chat-artifact"
        const val imageLimit=16L*1024*1024
        private val imageMimes=setOf("image/png","image/jpeg","image/webp")
        fun readLimited(input:InputStream,max:Int):ByteArray {
            val output=java.io.ByteArrayOutputStream();val buffer=ByteArray(8192)
            try {while(output.size()<=max) {val n=input.read(buffer,0,minOf(buffer.size,max+1-output.size()));if(n<0) break;output.write(buffer,0,n)}} finally {buffer.fill(0)}
            return output.toByteArray()
        }
        fun matchesSignature(mime:String,b:ByteArray)=when(mime) {
            "image/png"->b.size>=8 && b[0]==0x89.toByte() && b[1]=='P'.code.toByte() && b[2]=='N'.code.toByte() && b[3]=='G'.code.toByte()
            "image/jpeg"->b.size>=3 && b[0]==0xFF.toByte() && b[1]==0xD8.toByte() && b[2]==0xFF.toByte()
            "image/webp"->b.size>=12 && String(b,0,4,Charsets.ISO_8859_1)=="RIFF" && String(b,8,4,Charsets.ISO_8859_1)=="WEBP"
            else->false
        }
    }
}
