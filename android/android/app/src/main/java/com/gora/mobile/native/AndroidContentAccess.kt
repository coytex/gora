package com.gora.mobile.native

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import com.facebook.react.bridge.UiThreadUtil
import com.gora.mobile.live.ProtocolFailure

/** SAF pickers; the app gets a grant only for the chosen document and no URI ever leaves native code. */
class AndroidContentAccess(private val context:Context,private val router:ActivityResultRouter):ContentAccess {
    private fun failure(code:String)=Result.failure<Nothing>(ProtocolFailure(code))
    private fun describe(uri:Uri):PickedContent {
        var name="Файл";var size:Long?=null
        context.contentResolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE),null,null,null)?.use {cursor->
            if(cursor.moveToFirst()) {
                val n=cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);if(n>=0) cursor.getString(n)?.let {name=it}
                val s=cursor.getColumnIndex(OpenableColumns.SIZE);if(s>=0 && !cursor.isNull(s)) size=cursor.getLong(s)
            }
        }
        val mime=context.contentResolver.getType(uri)?.takeIf {it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+"))} ?: "application/octet-stream"
        return PickedContent(name,mime,size) {context.contentResolver.openInputStream(uri) ?: throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")}
    }
    private fun open(types:Array<String>,request:Int,result:(Result<PickedContent?>)->Unit) {
        UiThreadUtil.runOnUiThread {
            val intent=Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(if(types.size==1) types[0] else "*/*")
                .putExtra(Intent.EXTRA_MIME_TYPES,types).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            try {
                router.launch(intent,request) {code,data->
                    val uri=data?.data
                    result(when {
                        code==Activity.RESULT_CANCELED->Result.success(null)
                        code!=Activity.RESULT_OK || uri==null || uri.scheme!="content"->failure("FILE_SOURCE_UNAVAILABLE")
                        else->try {Result.success(describe(uri))} catch(_:Exception) {failure("FILE_SOURCE_UNAVAILABLE")}
                    })
                }
            } catch(_:ActivityNotFoundException) {result(failure("PICKER_UNAVAILABLE"))}
            catch(_:IllegalStateException) {result(failure("PICKER_UNAVAILABLE"))}
        }
    }
    override fun pickImage(result:(Result<PickedContent?>)->Unit) {open(arrayOf("image/*"),REQUEST_IMAGE,result)}
    override fun pickDocument(result:(Result<PickedContent?>)->Unit) {open(arrayOf("*/*"),REQUEST_DOCUMENT,result)}
    override fun createDocument(name:String,mime:String,result:(Result<PickedDestination?>)->Unit) {
        UiThreadUtil.runOnUiThread {
            val intent=Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime).putExtra(Intent.EXTRA_TITLE,name.take(255))
            try {
                router.launch(intent,REQUEST_CREATE) {code,data->
                    val uri=data?.data
                    result(when {
                        code==Activity.RESULT_CANCELED->Result.success(null)
                        code!=Activity.RESULT_OK || uri==null || uri.scheme!="content"->failure("FILE_DESTINATION_UNAVAILABLE")
                        else->Result.success(PickedDestination {context.contentResolver.openOutputStream(uri,"wt") ?: throw ProtocolFailure("FILE_DESTINATION_UNAVAILABLE")})
                    })
                }
            } catch(_:ActivityNotFoundException) {result(failure("PICKER_UNAVAILABLE"))}
            catch(_:IllegalStateException) {result(failure("PICKER_UNAVAILABLE"))}
        }
    }
    companion object {const val REQUEST_IMAGE=7411;const val REQUEST_DOCUMENT=7412;const val REQUEST_CREATE=7413}
}
