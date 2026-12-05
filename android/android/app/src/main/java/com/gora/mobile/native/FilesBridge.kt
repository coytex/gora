package com.gora.mobile.native

import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.os.ext.SdkExtensions
import android.provider.MediaStore
import androidx.core.content.FileProvider
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UiThreadUtil
import com.gora.mobile.ShareActivity
import com.gora.mobile.NativeEvents
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.live.arrayValue
import com.gora.mobile.live.obj
import com.gora.mobile.live.text
import kotlinx.serialization.json.*
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Base64
import java.util.Date
import java.util.Locale
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** JPEG re-encoding for previews and note photos: EXIF orientation applied, alpha flattened onto white. */
internal object ImageCodec {
    class Encoded(val jpeg:ByteArray,val width:Int,val height:Int)
    fun downscale(bytes:ByteArray,maxSide:Int,quality:Int=85):Encoded {
        val probe=BitmapFactory.Options().apply {inJustDecodeBounds=true}
        BitmapFactory.decodeByteArray(bytes,0,bytes.size,probe)
        if(probe.outWidth<=0 || probe.outHeight<=0) throw ProtocolFailure("PREVIEW_FORMAT_UNSUPPORTED")
        var sample=1;while(maxOf(probe.outWidth,probe.outHeight)/(sample*2)>=maxSide) sample*=2
        val decoded=BitmapFactory.decodeByteArray(bytes,0,bytes.size,BitmapFactory.Options().apply {inSampleSize=sample}) ?: throw ProtocolFailure("PREVIEW_FORMAT_UNSUPPORTED")
        val orientation=try {ExifInterface(ByteArrayInputStream(bytes)).getAttributeInt(ExifInterface.TAG_ORIENTATION,ExifInterface.ORIENTATION_NORMAL)} catch(_:Exception) {ExifInterface.ORIENTATION_NORMAL}
        val matrix=Matrix()
        when(orientation) {
            ExifInterface.ORIENTATION_ROTATE_90->matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180->matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270->matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL->matrix.postScale(-1f,1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL->matrix.postScale(1f,-1f)
            ExifInterface.ORIENTATION_TRANSPOSE->{matrix.postRotate(90f);matrix.postScale(-1f,1f)}
            ExifInterface.ORIENTATION_TRANSVERSE->{matrix.postRotate(-90f);matrix.postScale(-1f,1f)}
        }
        val scale=minOf(1f,maxSide.toFloat()/maxOf(decoded.width,decoded.height))
        if(scale<1f) matrix.postScale(scale,scale)
        var current=decoded
        try {
            if(!matrix.isIdentity) current=Bitmap.createBitmap(decoded,0,0,decoded.width,decoded.height,matrix,true)
            if(current.hasAlpha()) {
                val flat=Bitmap.createBitmap(current.width,current.height,Bitmap.Config.ARGB_8888)
                Canvas(flat).apply {drawColor(Color.WHITE);drawBitmap(current,0f,0f,null)}
                if(current!==decoded) current.recycle()
                current=flat
            }
            val out=java.io.ByteArrayOutputStream()
            current.compress(Bitmap.CompressFormat.JPEG,quality,out)
            return Encoded(out.toByteArray(),current.width,current.height)
        } finally {
            if(current!==decoded) current.recycle()
            decoded.recycle()
        }
    }
    fun dataUri(jpeg:ByteArray)="data:image/jpeg;base64,"+Base64.getEncoder().encodeToString(jpeg)
}

/**
 * «Файлы» native side (src/gora/files.ts): thumbnails / previews / downloads from the server drive, system pickers, share-out, save to
 * Downloads, uploads (FileUploads) and the note photo. Device token and content URIs never reach JS; rejections carry stable codes only.
 */
class FilesBridge(private val context:ReactApplicationContext,private val session:SessionOwner,private val router:ActivityResultRouter) {
    private val app=context.applicationContext as Application
    private val uploads=FileUploads.get(app)
    private val io=Executors.newCachedThreadPool {r->Thread(r,"gora-files-io").apply {isDaemon=true}}
    private val cacheRoot get()=File(app.cacheDir,"files-cache")
    private val authority get()="${app.packageName}.files"

    private fun clean(path:String):String {
        require(path.isNotEmpty() && path.length<=2048 && !path.contains('\u0000'))
        return path
    }
    private fun sha1(value:String)=MessageDigest.getInstance("SHA-1").digest(value.toByteArray()).joinToString("") {"%02x".format(it.toInt() and 255)}
    /** A file name safe for the cache and MediaStore: no separators/controls, at most 200 UTF-8 bytes, extension kept. */
    private fun safeName(raw:String):String {
        val name=raw.map {if(it<' ' || it in "/\\:*?\"<>|") '_' else it}.joinToString("").trim().trim('.').ifEmpty {"file"}
        if(name.toByteArray().size<=200) return name
        val dot=name.lastIndexOf('.');val ext=if(dot>0 && name.length-dot<=12) name.substring(dot) else ""
        var base=if(ext.isEmpty()) name else name.substring(0,dot)
        while(base.isNotEmpty() && (base+ext).toByteArray().size>200) base=base.dropLast(1)
        return base.ifEmpty {"file"}+ext
    }
    private fun nameOf(path:String)=safeName(path.substringAfterLast('/'))

    // ---- bytes from the server drive ----------------------------------------------------------------------------------------
    fun thumb(path:String,size:Int):String {
        val bytes=session.live().fileBytes("thumb",clean(path),size.coerceIn(64,1024),2*1024*1024)
        return obj("dataUri" to text(ImageCodec.dataUri(bytes))).toString()
    }
    fun image(path:String,maxSide:Int):String {
        val bytes=session.live().fileBytes("raw",clean(path),null,40*1024*1024)
        val encoded=ImageCodec.downscale(bytes,maxSide.coerceIn(256,4096))
        return obj("dataUri" to text(ImageCodec.dataUri(encoded.jpeg)),"width" to JsonPrimitive(encoded.width),"height" to JsonPrimitive(encoded.height)).toString()
    }
    private fun progressEmitter(path:String):(Long,Long)->Unit {
        var last=0L
        return {done,total->
            val now=System.currentTimeMillis()
            if(now-last>=250 || (total in 1..done)) {last=now;NativeEvents.emit("filesTransfer",obj("path" to text(path),"done" to JsonPrimitive(done),"total" to JsonPrimitive(maxOf(total,0L))).toString())}
        }
    }
    private fun trimCache() {
        val limit=System.currentTimeMillis()-24*3600_000L
        cacheRoot.listFiles()?.forEach {if(it.lastModified()<limit) it.deleteRecursively()}
    }
    /**
     * 2.0.0-beta.40 (C2): `asset:<id>` stands for a chat file from the asset store (`GET /assets/<id>`) wherever a drive path goes —
     * open, share, save, in-app PDF — so a card in the chat and the «Файлы» viewers share one cache and one set of intents.
     */
    private fun assetId(path:String)=path.takeIf {it.startsWith(ASSET_PREFIX)}?.removePrefix(ASSET_PREFIX)
    private fun fetchAsset(id:String,path:String):File {
        trimCache()
        val info=session.api().assetInfo(id)
        if(info.size>MAX_ASSET_BYTES) throw ProtocolFailure("FILE_TOO_LARGE")
        val dir=File(cacheRoot,sha1(path)).apply {mkdirs()}
        val name=safeName(info.name);val target=File(dir,name);val part=File(dir,"$name.part")
        if(target.exists() && target.length()==info.size) {target.setLastModified(System.currentTimeMillis());return target}
        try {
            FileOutputStream(part).use {out->session.live().assetStream(id,out,progress=progressEmitter(path))}
            target.delete()
            if(!part.renameTo(target)) throw ProtocolFailure("CACHE_WRITE_FAILED")
        } catch(failure:Throwable) {part.delete();throw failure}
        return target
    }
    private fun fetch(path:String):File {
        clean(path)
        assetId(path)?.let {return fetchAsset(it,path)}
        trimCache()
        val dir=File(cacheRoot,sha1(path)).apply {mkdirs()}
        val name=nameOf(path);val target=File(dir,name);val part=File(dir,"$name.part")
        try {
            FileOutputStream(part).use {out->session.live().fileStream(path,out,progress=progressEmitter(path))}
            target.delete()
            if(!part.renameTo(target)) throw ProtocolFailure("CACHE_WRITE_FAILED")
        } catch(failure:Throwable) {part.delete();throw failure}
        return target
    }
    fun download(path:String):String {
        val file=fetch(path)
        return obj("uri" to text(Uri.fromFile(file).toString()),"name" to text(file.name),"mime" to text(PickedFiles.mimeOf(file.name)),"size" to JsonPrimitive(file.length())).toString()
    }

    private fun onUi(block:()->Boolean):Boolean {
        val future=CompletableFuture<Boolean>()
        UiThreadUtil.runOnUiThread {try {future.complete(block())} catch(failure:Throwable) {future.completeExceptionally(failure)}}
        return try {future.get(15,TimeUnit.SECONDS)} catch(failure:ExecutionException) {throw failure.cause ?: failure}
    }
    private fun start(intent:Intent):Boolean = onUi {
        try {
            val activity=context.currentActivity
            if(activity!=null) activity.startActivity(intent) else app.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch(_:ActivityNotFoundException) {false}
    }
    fun open(path:String):Boolean {
        val file=fetch(path)
        val uri=FileProvider.getUriForFile(app,authority,file)
        val intent=Intent(Intent.ACTION_VIEW).setDataAndType(uri,PickedFiles.mimeOf(file.name)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData=ClipData.newRawUri("",uri)
        return start(intent)
    }
    fun share(pathsJson:String):Boolean {
        val paths=Json.parseToJsonElement(pathsJson).arrayValue().map {(it as JsonPrimitive).content}
        require(paths.isNotEmpty() && paths.size<=50)
        val files=paths.map(::fetch)
        val uris=files.map {FileProvider.getUriForFile(app,authority,it)}
        val types=files.map {PickedFiles.mimeOf(it.name)}.distinct()
        val intent=if(uris.size==1) Intent(Intent.ACTION_SEND).setType(types[0]).putExtra(Intent.EXTRA_STREAM,uris[0])
        else Intent(Intent.ACTION_SEND_MULTIPLE).setType(if(types.size==1) types[0] else "*/*").putParcelableArrayListExtra(Intent.EXTRA_STREAM,ArrayList(uris))
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData=ClipData.newRawUri("",uris[0]).also {clip->uris.drop(1).forEach {clip.addItem(ClipData.Item(it))}}
        return start(Intent.createChooser(intent,null))
    }
    fun saveToDevice(path:String):String {
        clean(path)
        val asset=assetId(path)?.let {fetchAsset(it,path)}
        val name=asset?.name ?: nameOf(path)
        val resolver=app.contentResolver
        val values=ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME,name);put(MediaStore.Downloads.MIME_TYPE,PickedFiles.mimeOf(name))
            put(MediaStore.Downloads.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS);put(MediaStore.Downloads.IS_PENDING,1)
        }
        val uri=resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values) ?: throw ProtocolFailure("SAVE_FAILED")
        try {
            (resolver.openOutputStream(uri) ?: throw ProtocolFailure("SAVE_FAILED")).use {out->
                if(asset!=null) asset.inputStream().use {it.copyTo(out)} else session.live().fileStream(path,out,progress=progressEmitter(path))
            }
            resolver.update(uri,ContentValues().apply {put(MediaStore.Downloads.IS_PENDING,0)},null,null)
        } catch(failure:Throwable) {try {resolver.delete(uri,null,null)} catch(_:Exception) {};throw failure}
        var saved=name
        try {resolver.query(uri,arrayOf(MediaStore.Downloads.DISPLAY_NAME),null,null,null)?.use {if(it.moveToFirst()) it.getString(0)?.let {n->saved=n}}} catch(_:Exception) {}
        return saved
    }

    /**
     * 2.0.0-beta.50 (Н-A4): an image into the gallery, album «Gora» (MediaStore.Images; from API 29 an app needs no permission for its own
     * pictures). [path] is a drive path or `asset:<id>`; the type is read from the bytes when the name says nothing. Returns the saved name.
     */
    fun saveToGallery(path:String):String {
        clean(path)
        val file=assetId(path)?.let {fetchAsset(it,path)} ?: fetch(path)
        val sniffed=BitmapFactory.Options().apply {inJustDecodeBounds=true}.also {BitmapFactory.decodeFile(file.path,it)}.outMimeType
        val named=PickedFiles.mimeOf(file.name).takeIf {it.startsWith("image/")}
        val mime=GalleryName.mime(sniffed,named) ?: throw ProtocolFailure("NOT_AN_IMAGE")
        val name=GalleryName.fileName(file.name,mime)
        val resolver=app.contentResolver
        val values=ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME,name);put(MediaStore.Images.Media.MIME_TYPE,mime)
            put(MediaStore.Images.Media.RELATIVE_PATH,Environment.DIRECTORY_PICTURES+"/"+GalleryName.ALBUM);put(MediaStore.Images.Media.IS_PENDING,1)
        }
        val uri=try {resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,values)} catch(_:SecurityException) {throw ProtocolFailure("GALLERY_DENIED")} ?: throw ProtocolFailure("SAVE_FAILED")
        try {
            (resolver.openOutputStream(uri) ?: throw ProtocolFailure("SAVE_FAILED")).use {out->file.inputStream().use {it.copyTo(out)}}
            resolver.update(uri,ContentValues().apply {put(MediaStore.Images.Media.IS_PENDING,0)},null,null)
        } catch(failure:Throwable) {try {resolver.delete(uri,null,null)} catch(_:Exception) {};throw failure}
        var saved=name
        try {resolver.query(uri,arrayOf(MediaStore.Images.Media.DISPLAY_NAME),null,null,null)?.use {if(it.moveToFirst()) it.getString(0)?.let {n->saved=n}}} catch(_:Exception) {}
        return saved
    }

    private fun pathsOf(pathsJson:String,max:Int):List<String> {
        val paths=Json.parseToJsonElement(pathsJson).arrayValue().map {clean((it as JsonPrimitive).content)}
        require(paths.isNotEmpty() && paths.size<=max)
        return paths
    }
    private fun zipFileName(name:String)=safeName(name.ifBlank {"Архив.zip"}).let {if(it.endsWith(".zip",ignoreCase=true)) it else "$it.zip"}
    /**
     * 2.0.0-beta.38: folders and selections as one zip (`POST /files/zip`, streamed). [action] "save" → MediaStore «Загрузки» (returns
     * the saved name), "share" → a cached copy handed to the share sheet (returns the name). Progress: `filesTransfer` with total 0.
     */
    fun zip(pathsJson:String,name:String,action:String):String {
        val paths=pathsOf(pathsJson,1000);val file=zipFileName(name);val key="zip:"+sha1(paths.joinToString("\n"))
        if(action=="save") {
            val resolver=app.contentResolver
            val values=ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME,file);put(MediaStore.Downloads.MIME_TYPE,"application/zip")
                put(MediaStore.Downloads.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS);put(MediaStore.Downloads.IS_PENDING,1)
            }
            val uri=resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values) ?: throw ProtocolFailure("SAVE_FAILED")
            try {
                (resolver.openOutputStream(uri) ?: throw ProtocolFailure("SAVE_FAILED")).use {out->session.live().zipStream(paths,file,out,progress=progressEmitter(key))}
                resolver.update(uri,ContentValues().apply {put(MediaStore.Downloads.IS_PENDING,0)},null,null)
            } catch(failure:Throwable) {try {resolver.delete(uri,null,null)} catch(_:Exception) {};throw failure}
            var saved=file
            try {resolver.query(uri,arrayOf(MediaStore.Downloads.DISPLAY_NAME),null,null,null)?.use {if(it.moveToFirst()) it.getString(0)?.let {n->saved=n}}} catch(_:Exception) {}
            return saved
        }
        require(action=="share")
        trimCache()
        val dir=File(cacheRoot,key.substringAfter(':')).apply {mkdirs()}
        val target=File(dir,file);val part=File(dir,"$file.part")
        try {
            FileOutputStream(part).use {out->session.live().zipStream(paths,file,out,progress=progressEmitter(key))}
            target.delete();if(!part.renameTo(target)) throw ProtocolFailure("CACHE_WRITE_FAILED")
        } catch(failure:Throwable) {part.delete();throw failure}
        val uri=FileProvider.getUriForFile(app,authority,target)
        val intent=Intent(Intent.ACTION_SEND).setType("application/zip").putExtra(Intent.EXTRA_STREAM,uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData=ClipData.newRawUri("",uri)
        start(Intent.createChooser(intent,null))
        return file
    }

    // ---- in-app PDF (mobile-contract.md «Preview»: PdfRenderer over a cached download) -----------------------------------------
    private val pdfs=ConcurrentHashMap<String,File>()
    private val pdfLock=Any()
    private fun <T> renderer(file:File,use:(PdfRenderer)->T):T = synchronized(pdfLock) {
        try {ParcelFileDescriptor.open(file,ParcelFileDescriptor.MODE_READ_ONLY).use {fd->PdfRenderer(fd).use(use)}}
        catch(_:SecurityException) {throw ProtocolFailure("PDF_PROTECTED")}
        catch(_:java.io.IOException) {throw ProtocolFailure("PDF_UNREADABLE")}
    }
    /** Downloads the PDF to the cache (progress as `filesTransfer`) → {pages}. */
    fun pdfOpen(path:String):String {
        val file=fetch(path);pdfs[path]=file
        val count=renderer(file) {it.pageCount}
        return obj("pages" to JsonPrimitive(count)).toString()
    }
    /** One page, [width] px wide (≤ 2048, height ≤ 4096), white background, as a JPEG data URI. */
    fun pdfPage(path:String,index:Int,width:Int):String {
        val file=pdfs[path]?.takeIf {it.exists()} ?: fetch(path).also {pdfs[path]=it}
        return renderer(file) {pdf->
            if(index !in 0 until pdf.pageCount) throw ProtocolFailure("PDF_PAGE")
            pdf.openPage(index).use {page->
                var w=width.coerceIn(200,2048);var h=(page.height.toLong()*w/maxOf(1,page.width)).toInt()
                if(h>4096) {w=(w.toLong()*4096/h).toInt();h=4096}
                val bitmap=Bitmap.createBitmap(maxOf(1,w),maxOf(1,h),Bitmap.Config.ARGB_8888)
                try {
                    bitmap.eraseColor(Color.WHITE)
                    page.render(bitmap,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    val out=java.io.ByteArrayOutputStream();bitmap.compress(Bitmap.CompressFormat.JPEG,88,out)
                    obj("dataUri" to text(ImageCodec.dataUri(out.toByteArray())),"width" to JsonPrimitive(bitmap.width),"height" to JsonPrimitive(bitmap.height)).toString()
                } finally {bitmap.recycle()}
            }
        }
    }
    fun pdfClose(path:String) {pdfs.remove(path)}

    // ---- pickers --------------------------------------------------------------------------------------------------------------
    private fun launch(intent:Intent,request:Int,done:(Result<Pair<Int,Intent?>>)->Unit) {
        UiThreadUtil.runOnUiThread {
            try {router.launch(intent,request) {code,data->done(Result.success(code to data))}}
            catch(_:ActivityNotFoundException) {done(Result.failure(ProtocolFailure("PICKER_UNAVAILABLE")))}
            catch(_:IllegalStateException) {done(Result.failure(ProtocolFailure("PICKER_UNAVAILABLE")))}
            catch(failure:SecurityException) {done(Result.failure(ProtocolFailure("PICKER_UNAVAILABLE")))}
        }
    }
    private fun urisOf(data:Intent?):List<Uri> {
        if(data==null) return emptyList()
        val clip=data.clipData
        if(clip!=null && clip.itemCount>0) return (0 until clip.itemCount).mapNotNull {clip.getItemAt(it).uri}
        return listOfNotNull(data.data)
    }
    private fun photoPickerAvailable()=Build.VERSION.SDK_INT>=33 || (Build.VERSION.SDK_INT>=30 && SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R)>=2)
    private fun galleryIntent(multiple:Boolean,images:Boolean):Intent {
        if(photoPickerAvailable()) return Intent(MediaStore.ACTION_PICK_IMAGES).apply {
            if(images) type="image/*"
            if(multiple) putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX,if(Build.VERSION.SDK_INT>=33) MediaStore.getPickImagesMaxLimit() else 100)
        }
        return documentIntent(multiple,if(images) arrayOf("image/*") else arrayOf("image/*","video/*"))
    }
    private fun documentIntent(multiple:Boolean,types:Array<String>) =
        Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES,types)
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,multiple).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    /** B08 «Снимок»: a picture of the preview window becomes a pick like a camera shot (the same upload path puts it into the chat); the PNG lives in the camera cache. */
    fun pickSnapshot(bitmap:Bitmap):String {
        val dir=File(app.cacheDir,"camera").apply {mkdirs()}
        val name="Preview_"+SimpleDateFormat("yyyyMMdd_HHmmss",Locale.US).format(Date())+".png"
        val file=File(dir,name)
        FileOutputStream(file).use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)}
        bitmap.recycle()
        return PickedFiles.addCameraMedia(file,name,FileProvider.getUriForFile(app,authority,file),"image/png").json().toString()
    }
    private fun cameraTarget():Triple<File,String,Uri> {
        val dir=File(app.cacheDir,"camera").apply {mkdirs()}
        val limit=System.currentTimeMillis()-24*3600_000L
        dir.listFiles()?.forEach {if(it.lastModified()<limit) it.delete()}
        val name="IMG_"+SimpleDateFormat("yyyyMMdd_HHmmss",Locale.US).format(Date())+".jpg"
        val file=File(dir,name)
        return Triple(file,name,FileProvider.getUriForFile(app,authority,file))
    }
    private fun cameraIntent(uri:Uri,video:Boolean=false):Intent = Intent(if(video) MediaStore.ACTION_VIDEO_CAPTURE else MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT,uri)
        .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION).also {it.clipData=ClipData.newRawUri("",uri)}
    private fun videoTarget():Triple<File,String,Uri> {
        val (photo,_,_)=cameraTarget();photo.delete()
        val name="VID_"+SimpleDateFormat("yyyyMMdd_HHmmss",Locale.US).format(Date())+".mp4"
        val file=File(photo.parentFile,name)
        return Triple(file,name,FileProvider.getUriForFile(app,authority,file))
    }

    /** Launches the gallery picker; falls back to the document picker when the photo picker is not there. */
    private fun launchGallery(multiple:Boolean,images:Boolean,request:Int,done:(Result<Pair<Int,Intent?>>)->Unit) {
        launch(galleryIntent(multiple,images),request) {result->
            if(result.exceptionOrNull() is ProtocolFailure && photoPickerAvailable()) launch(documentIntent(multiple,if(images) arrayOf("image/*") else arrayOf("image/*","video/*")),request,done) else done(result)
        }
    }
    /** source: gallery | files | camera → JSON array of Picked ([] when cancelled). */
    fun pick(source:String,done:(Result<String>)->Unit) {
        fun finish(codeAndData:Result<Pair<Int,Intent?>>,persist:Boolean) {
            io.execute {
                done(runCatching {
                    val (code,data)=codeAndData.getOrThrow()
                    if(code==Activity.RESULT_CANCELED) return@runCatching "[]"
                    if(code!=Activity.RESULT_OK) throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
                    JsonArray(urisOf(data).take(200).map {PickedFiles.add(app,it,persist).json()}).toString()
                })
            }
        }
        when(source) {
            "gallery"->launchGallery(true,false,REQUEST_GALLERY) {finish(it,true)}
            "files"->launch(documentIntent(true,arrayOf("*/*")),REQUEST_FILES) {finish(it,true)}
            "camera"->{
                val (file,name,uri)=try {cameraTarget()} catch(failure:Exception) {return done(Result.failure(failure))}
                launch(cameraIntent(uri),REQUEST_CAMERA) {result->
                    io.execute {
                        done(runCatching {
                            val (code,_)=result.getOrElse {file.delete();throw it}
                            if(code!=Activity.RESULT_OK || file.length()<=0) {file.delete();return@runCatching "[]"}
                            JsonArray(listOf(PickedFiles.addCamera(file,name,uri).json())).toString()
                        })
                    }
                }
            }
            // 2.0.0-beta.38: «Снять видео» (the camera app records into our cache, then it uploads like a photo).
            "video"->{
                val (file,name,uri)=try {videoTarget()} catch(failure:Exception) {return done(Result.failure(failure))}
                launch(cameraIntent(uri,video=true),REQUEST_VIDEO) {result->
                    io.execute {
                        done(runCatching {
                            val (code,_)=result.getOrElse {file.delete();throw it}
                            if(code!=Activity.RESULT_OK || file.length()<=0) {file.delete();return@runCatching "[]"}
                            JsonArray(listOf(PickedFiles.addCameraMedia(file,name,uri,"video/mp4").json())).toString()
                        })
                    }
                }
            }
            else->done(Result.failure(IllegalArgumentException("source")))
        }
    }
    /** 2.0.0-beta.38 «Загрузить папку»: the system folder picker (OPEN_DOCUMENT_TREE) walked into picks → {name,items,emptyDirs,truncated}, null when cancelled. */
    fun pickFolder(done:(Result<String?>)->Unit) {
        val intent=Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        launch(intent,REQUEST_FOLDER) {result->
            io.execute {
                done(runCatching {
                    val (code,data)=result.getOrThrow()
                    if(code!=Activity.RESULT_OK) return@runCatching null
                    val tree=data?.data ?: return@runCatching null
                    try {app.contentResolver.takePersistableUriPermission(tree,Intent.FLAG_GRANT_READ_URI_PERMISSION)} catch(_:Exception) {}
                    PickedFiles.addTree(app,tree).toString()
                })
            }
        }
    }
    /** 2.0.0-beta.27 «Свой голос»: one audio file copied to the cache → its path (null when cancelled). */
    fun pickAudio(done:(Result<String?>)->Unit) {
        launch(documentIntent(false,arrayOf("audio/*")),REQUEST_AUDIO) {result->
            io.execute {
                done(runCatching {
                    val (code,data)=result.getOrThrow()
                    if(code!=Activity.RESULT_OK) return@runCatching null
                    val uri=urisOf(data).firstOrNull() ?: return@runCatching null
                    val dir=java.io.File(app.cacheDir,"clone").apply {mkdirs()}
                    val target=java.io.File(dir,"picked.audio")
                    var size=0L
                    app.contentResolver.openInputStream(uri)?.use {input->target.outputStream().use {out->
                        val buffer=ByteArray(64*1024)
                        while(true) {val n=input.read(buffer);if(n<0) break;size+=n;if(size>20L*1024*1024) throw ProtocolFailure("TOO_LARGE");out.write(buffer,0,n)}
                    }} ?: throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
                    target.absolutePath
                })
            }
        }
    }
    /** A photo for a note: ≤ 2560 px JPEG as {name,base64,width,height}, or null when cancelled. */
    fun noteImage(source:String,done:(Result<String?>)->Unit) = pickedImage(source,2560,85,done)
    /** A person's photo for the dossier: ≤ 1024 px JPEG (q 88), same shape as [noteImage]. */
    fun personPhoto(source:String,done:(Result<String?>)->Unit) = pickedImage(source,1024,88,done)
    private fun pickedImage(source:String,maxSide:Int,quality:Int,done:(Result<String?>)->Unit) {
        fun encode(read:()->ByteArray):String {
            val bytes=read()
            val encoded=ImageCodec.downscale(bytes,maxSide,quality)
            val name="IMG_"+SimpleDateFormat("yyyyMMdd_HHmmss",Locale.US).format(Date())+".jpg"
            return obj("name" to text(name),"base64" to text(Base64.getEncoder().encodeToString(encoded.jpeg)),"width" to JsonPrimitive(encoded.width),"height" to JsonPrimitive(encoded.height)).toString()
        }
        when(source) {
            "gallery"->launchGallery(false,true,REQUEST_NOTE_GALLERY) {result->
                io.execute {
                    done(runCatching {
                        val (code,data)=result.getOrThrow()
                        if(code==Activity.RESULT_CANCELED) return@runCatching null
                        if(code!=Activity.RESULT_OK) throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
                        val uri=urisOf(data).firstOrNull() ?: return@runCatching null
                        encode {
                            val bytes=(app.contentResolver.openInputStream(uri) ?: throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")).use {AssetBridge.readLimited(it,NOTE_SOURCE_LIMIT)}
                            if(bytes.size>NOTE_SOURCE_LIMIT) throw ProtocolFailure("FILE_TOO_LARGE")
                            bytes
                        }
                    })
                }
            }
            "camera"->{
                val (file,_,uri)=try {cameraTarget()} catch(failure:Exception) {return done(Result.failure(failure))}
                launch(cameraIntent(uri),REQUEST_NOTE_CAMERA) {result->
                    io.execute {
                        done(runCatching {
                            try {
                                val (code,_)=result.getOrThrow()
                                if(code!=Activity.RESULT_OK || file.length()<=0) return@runCatching null
                                if(file.length()>NOTE_SOURCE_LIMIT) throw ProtocolFailure("FILE_TOO_LARGE")
                                encode {file.readBytes()}
                            } finally {file.delete()}
                        })
                    }
                }
            }
            else->done(Result.failure(IllegalArgumentException("source")))
        }
    }

    // ---- uploads and the share target ---------------------------------------------------------------------------------------
    fun upload(dir:String,idsJson:String) {
        require(dir.isNotEmpty() && dir.length<=2048)
        val ids=Json.parseToJsonElement(idsJson).arrayValue().map {(it as JsonPrimitive).content}
        require(ids.size<=500)
        uploads.enqueue(dir,ids)
    }
    fun uploadsJson():String = JsonArray(uploads.list()).toString()
    fun retry(id:String) {uploads.retry(id)}
    fun cancel(id:String) {uploads.cancel(id)}
    fun forget(idsJson:String) {uploads.forget(Json.parseToJsonElement(idsJson).arrayValue().map {(it as JsonPrimitive).content}.take(500))}
    /** 2.0.0-beta.38: a folder upload that stopped before queueing drops its picks (and the folder grant). */
    fun releasePicks(idsJson:String) {PickedFiles.releaseUnqueued(app,Json.parseToJsonElement(idsJson).arrayValue().map {(it as JsonPrimitive).content}.take(5000))}
    fun sharedIn():String = JsonArray(PickedFiles.takeShared().map {it.json()}).toString()
    fun closeShare() {
        UiThreadUtil.runOnUiThread {ShareActivity.close()}
        PickedFiles.dropUnqueuedShared(app)
        ShareActivity.sharedText=null
    }
    /** D46: the sheet leaves for another screen (the files were already queued for upload there): nothing queued is dropped. */
    fun closeShareKeep() {
        UiThreadUtil.runOnUiThread {ShareActivity.close()}
        ShareActivity.sharedText=null
    }
    fun sharedText():String? = ShareActivity.sharedText

    companion object {
        const val ASSET_PREFIX="asset:"
        private const val MAX_ASSET_BYTES=256L*1024*1024
        private const val REQUEST_GALLERY=7421
        private const val REQUEST_FILES=7422
        private const val REQUEST_CAMERA=7423
        private const val REQUEST_AUDIO=7424
        private const val REQUEST_NOTE_GALLERY=7424
        private const val REQUEST_NOTE_CAMERA=7425
        private const val REQUEST_VIDEO=7426
        private const val REQUEST_FOLDER=7427
        private const val NOTE_SOURCE_LIMIT=40*1024*1024
    }
}
