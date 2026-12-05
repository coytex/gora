package com.gora.mobile.live

import kotlinx.serialization.json.*
import java.security.MessageDigest
import java.util.Base64

/** Immutable exact inline bytes. No asset upload/path is part of the verified turn schema. */
class InlineImage private constructor(val name:String,val mime:String,val size:Int,val sha256:String,internal val base64:String) {
    fun bytes():ByteArray=Base64.getDecoder().decode(base64)
    override fun toString()="InlineImage(<redacted>)"
    companion object {
        fun create(name:String,mime:String,bytes:ByteArray):InlineImage {
            if(bytes.isEmpty() || bytes.size>InlineImages.maxBytes) throw ProtocolFailure("ATTACHMENT_LIMIT")
            val png=bytes.size>=8 && bytes.take(8)==listOf(137,80,78,71,13,10,26,10).map {it.toByte()}
            val jpeg=bytes.size>=4 && bytes[0]==255.toByte() && bytes[1]==216.toByte() && bytes[2]==255.toByte()
            if(!((mime=="image/png" && png) || (mime=="image/jpeg" && jpeg))) throw ProtocolFailure("ATTACHMENT_TYPE_UNSUPPORTED")
            val clean=name.substringAfterLast('/').substringAfterLast('\\').filter {it>=' '}.take(120).ifBlank {"Изображение"}
            return InlineImage(clean,mime,bytes.size,MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it.toInt() and 255)},Base64.getEncoder().encodeToString(bytes))
        }
    }
}
object InlineImages {
    const val maxBytes=256*1024
    const val maxCount=3
    fun capability(provider:String)=if(VerifiedProviderTurnAdapter.supports(provider)) "PNG/JPEG: до 3 изображений, суммарно 256 КиБ. Модель может отклонить изображения. Другие файлы turn API не принимает; используйте документы." else "Вложения этого провайдера сейчас недоступны."
    fun validate(images:List<InlineImage>) {
        if(images.size>maxCount || images.sumOf {it.size.toLong()}>maxBytes) throw ProtocolFailure("ATTACHMENT_LIMIT")
    }
    fun attach(provider:String,input:JsonObject,images:List<InlineImage>):JsonObject {
        if(images.isEmpty()) return input
        if(!VerifiedProviderTurnAdapter.supports(provider)) throw ProtocolFailure("ATTACHMENT_PROVIDER_UNAVAILABLE")
        validate(images)
        return JsonObject(input+("images" to JsonArray(images.map {obj("base64Data" to text(it.base64),"mediaType" to text(it.mime),"filename" to text(it.name))})))
    }
    fun encode(images:List<InlineImage>):JsonArray {validate(images);return JsonArray(images.map {obj("name" to text(it.name),"mime" to text(it.mime),"size" to JsonPrimitive(it.size),"sha256" to text(it.sha256),"base64" to text(it.base64))})}
    fun decode(value:JsonElement):List<InlineImage> {
        val images=value.arrayValue().map {item->
            val d=item.objectValue();val encoded=d.string("base64")
            if(encoded.length>maxBytes*4/3+8) throw ProtocolFailure("ATTACHMENT_LIMIT")
            val bytes=try{Base64.getDecoder().decode(encoded)}catch(_:IllegalArgumentException){throw ProtocolFailure("ATTACHMENT_INTEGRITY")}
            try {InlineImage.create(d.string("name"),d.string("mime"),bytes).also {if(it.size.toLong()!=d.number("size") || it.sha256!=d.string("sha256")) throw ProtocolFailure("ATTACHMENT_INTEGRITY")}} finally {bytes.fill(0)}
        };validate(images);return images
    }
}
