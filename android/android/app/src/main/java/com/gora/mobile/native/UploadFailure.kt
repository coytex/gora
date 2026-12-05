package com.gora.mobile.native

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.longOrNull

/**
 * 2.0.0-beta.50 (A19): the failure code of a refused upload. A 413 from the server names its own limit (`max`, bytes); it rides in the
 * code, `HTTP_413:2147483648`, so the composer can say «Слишком большой файл (предел 2 ГиБ)» with the server's number, not a guess.
 */
object UploadFailure {
    fun code(status:Int,body:String):String {
        if(status!=413) return "HTTP_$status"
        val max=try {((Json.parseToJsonElement(body) as? JsonObject)?.get("max") as? JsonPrimitive)?.longOrNull} catch(_:Exception) {null}
        return if(max!=null && max>0) "HTTP_413:$max" else "HTTP_413"
    }
}
