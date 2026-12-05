package com.gora.mobile.native

/** 2.0.0-beta.50 (Н-A4): how a picture is named and typed when it goes into the gallery. */
object GalleryName {
    const val ALBUM="Gora"
    private val extensions=mapOf("image/jpeg" to "jpg","image/png" to "png","image/webp" to "webp","image/gif" to "gif","image/heic" to "heic","image/heif" to "heif","image/bmp" to "bmp")
    /** The type from the bytes when they say it, else from the name; null when neither is a picture. */
    fun mime(sniffed:String?,named:String?):String? = listOf(sniffed,named).firstOrNull {it!=null && it.startsWith("image/")}
    /** The file name with an extension that fits [mime] (a name without one, or with another one, gets it). */
    fun fileName(name:String,mime:String):String {
        val extension=extensions[mime] ?: mime.substringAfter('/').takeIf {it.isNotBlank()} ?: "img"
        val dot=name.lastIndexOf('.')
        val stem=if(dot>0) name.substring(0,dot) else name
        val have=if(dot>0) name.substring(dot+1).lowercase() else ""
        val same=have==extension || (have=="jpeg" && extension=="jpg")
        return if(same) name else "${stem.ifBlank {"Gora"}}.$extension"
    }
}
