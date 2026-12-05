package com.gora.mobile.native

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.gora.mobile.NativeEvents
import com.gora.mobile.ShareActivity
import com.gora.mobile.live.*
import kotlinx.serialization.json.*
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * A file the owner picked (gallery/camera/SAF/share sheet). Only native code ever sees [uri]; JS holds the [id].
 * 2.0.0-beta.38: [relativeDir] is the file's folder inside a picked phone folder (starting with that folder's name), [tree] the
 * folder's tree URI whose persisted read grant covers it.
 */
class PickedFile(val id:String,val uri:Uri,val name:String,val size:Long?,val mime:String,val cacheFile:File? = null,val shared:Boolean = false,
                 val relativeDir:String? = null,val tree:Uri? = null) {
    @Volatile var queued=false
    @Volatile var persisted=false
    fun json()=obj("id" to text(id),"name" to text(name),"size" to (size?.let(::JsonPrimitive) ?: JsonNull),"mime" to text(mime),"relativeDir" to (relativeDir?.let(::text) ?: JsonNull))
    /** Still readable after the process restarts: a persisted grant, a folder grant, our own cache file or a plain file. */
    val restorable get()=persisted || tree!=null || cacheFile?.exists()==true || uri.scheme=="file"
}

object PickedFiles {
    private val items=ConcurrentHashMap<String,PickedFile>()
    private val pendingShared=CopyOnWriteArrayList<String>()
    fun get(id:String)=items[id]

    /**
     * A-13: what another app may hand to the share sheet: only `content://` from a provider that is not our own. `file://` would let the
     * sender point Gora at a private file that Gora (not the sender) can read, and our own FileProvider holds the server files cache.
     */
    internal fun sharedUriAllowed(scheme:String?,authority:String?,ownPackage:String):Boolean =
        scheme=="content" && authority!=null && !authority.equals("$ownPackage.files",ignoreCase=true) && !authority.startsWith("$ownPackage.",ignoreCase=true)

    fun mimeOf(name:String):String = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.',"").lowercase()) ?: "application/octet-stream"

    /** Reads the display name / size / type of a content URI; [persist] tries to keep the read grant after the picker activity is gone. */
    fun add(context:Context,uri:Uri,persist:Boolean,shared:Boolean = false):PickedFile {
        if(uri.scheme!="content" && uri.scheme!="file") throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
        if(shared && !sharedUriAllowed(uri.scheme,uri.authority,context.packageName)) throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
        if(shared) items.values.firstOrNull {it.shared && it.uri==uri && !it.queued}?.let {if(!pendingShared.contains(it.id)) pendingShared.add(it.id);return it}
        var name:String?=null;var size:Long?=null
        try {
            context.contentResolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE),null,null,null)?.use {cursor->
                if(cursor.moveToFirst()) {
                    val n=cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);if(n>=0) name=cursor.getString(n)
                    val s=cursor.getColumnIndex(OpenableColumns.SIZE);if(s>=0 && !cursor.isNull(s)) size=cursor.getLong(s)
                }
            }
        } catch(e:Exception) {android.util.Log.w("GoraFiles","name query failed for ${uri.authority}: ${e.javaClass.simpleName}")}
        if(name==null) android.util.Log.i("GoraFiles","no display name for ${uri.authority}")
        var clean=(name ?: uri.lastPathSegment ?: "").substringAfterLast('/').substringAfterLast('\\').filter {it>=' ' && it!='\u007f'}.trim().take(255).ifEmpty {"Файл"}
        // The system photo picker hides the original name behind its media id ("1000000019.jpg"): name it like a camera shot.
        if(uri.authority?.contains("media")==true && Regex("\\d+(\\.[A-Za-z0-9]+)?").matches(clean))
            clean="IMG_"+java.text.SimpleDateFormat("yyyyMMdd_HHmmss",java.util.Locale.US).format(java.util.Date())+"_"+clean.substringBefore('.').takeLast(4)+(clean.substringAfter('.',"").let {if(it.isEmpty()) ".jpg" else ".$it"})
        val type=context.contentResolver.getType(uri)?.takeIf {it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+"))}?.takeIf {it!="application/octet-stream"} ?: mimeOf(clean)
        val file=PickedFile(UUID.randomUUID().toString(),uri,clean,size?.takeIf {it>=0},type,shared=shared)
        if(persist && uri.scheme=="content") try {
            context.contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION);file.persisted=true
        } catch(_:Exception) {}
        items[file.id]=file
        if(shared) pendingShared.add(file.id)
        return file
    }
    fun addCamera(file:File,name:String,uri:Uri):PickedFile {
        val picked=PickedFile(UUID.randomUUID().toString(),uri,name,file.length(),"image/jpeg",cacheFile=file)
        items[picked.id]=picked;return picked
    }
    /** Camera output of any media type (assistant `camera.capture`: photo or video). */
    fun addCameraMedia(file:File,name:String,uri:Uri,mime:String):PickedFile {
        val picked=PickedFile(UUID.randomUUID().toString(),uri,name,file.length(),mime,cacheFile=file)
        items[picked.id]=picked;return picked
    }
    /** Items handed over by the share sheet; each is returned once. */
    fun takeShared():List<PickedFile> {
        val ids=pendingShared.toList();pendingShared.removeAll(ids.toSet())
        return ids.mapNotNull {items[it]}
    }
    /** The owner closed the share sheet without uploading: forget what was never queued. */
    fun dropUnqueuedShared(context:Context) {
        pendingShared.clear()
        items.values.filter {it.shared && !it.queued}.forEach {release(context,it)}
    }
    fun release(context:Context,file:PickedFile) {
        items.remove(file.id);pendingShared.remove(file.id)
        file.cacheFile?.delete()
        if(file.persisted) try {context.contentResolver.releasePersistableUriPermission(file.uri,Intent.FLAG_GRANT_READ_URI_PERMISSION)} catch(_:Exception) {}
        // A folder's grant goes when nothing picked from it is left (uploaded, cancelled or forgotten).
        file.tree?.let {tree->if(items.values.none {it.tree==tree}) try {context.contentResolver.releasePersistableUriPermission(tree,Intent.FLAG_GRANT_READ_URI_PERMISSION)} catch(_:Exception) {}}
    }
    /** A job restored from disk (FileUploads' saved queue) gets its pick back under the same id. */
    fun restore(file:PickedFile) {items[file.id]=file}

    private class Child(val id:String,val name:String,val mime:String,val size:Long?)
    private fun children(context:Context,tree:Uri,docId:String):List<Child> {
        val out=ArrayList<Child>()
        val uri=DocumentsContract.buildChildDocumentsUriUsingTree(tree,docId)
        context.contentResolver.query(uri,arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID,DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,DocumentsContract.Document.COLUMN_SIZE),null,null,null)?.use {c->
            while(c.moveToNext()) {
                val id=c.getString(0) ?: continue
                out.add(Child(id,c.getString(1) ?: "Файл",c.getString(2) ?: "application/octet-stream",if(c.isNull(3)) null else c.getLong(3)))
            }
        } ?: throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
        return out.sortedBy {it.name.lowercase()}
    }
    /** Android's own leftovers in a picked folder. */
    private fun junk(name:String)=name==".nomedia" || name==".thumbnails" || name.startsWith(".trashed-") || name.startsWith(".pending-")
    private fun segment(name:String)=name.filter {it>=' ' && it!='\u007f' && it!='/' && it!='\\'}.trim().trim('.').take(255).ifEmpty {"Папка"}
    private val reservedWord=Regex("^(?:vault(?:-staging)?|backups?|secrets?|profile|data|runtime|\\.ssh|\\.gnupg|\\.gora|\\.env(?:\\..*)?|\\.gora-write-.*)$",RegexOption.IGNORE_CASE)
    private val reservedExt=Regex("\\.(?:db(?:-(?:wal|shm|journal))?|sqlite(?:3)?(?:-(?:wal|shm|journal))?|sock|key|pem|p12|pfx)$",RegexOption.IGNORE_CASE)
    /** Names the server refuses («Это имя зарезервировано»: server finder/shared-files.ts isOrdinarySharedPath + `.gora-`). */
    internal fun reservedName(name:String)=name.startsWith(".gora-") || reservedWord.matches(name) || reservedExt.containsMatchIn(name)
    /** Picks from a folder that never reached the queue (the flow stopped): drop them, and the folder grant with the last one. */
    fun releaseUnqueued(context:Context,ids:List<String>) {ids.mapNotNull {items[it]}.filter {!it.queued}.forEach {release(context,it)}}

    /**
     * 2.0.0-beta.38 folder upload: walks an OPEN_DOCUMENT_TREE grant (DocumentsContract, no extra library) into picks with
     * `relativeDir` = «<folder>/<sub>…». At most [limit] files and 32 levels; returns {name, items, emptyDirs, truncated,
     * truncatedBy ("limit" | "depth" | null), skipped}. Names the server refuses are left out up front (`skipped`, their relative
     * paths, at most 20 listed, `skippedCount` all) instead of failing on mkdirp or after the upload; a reserved top folder name
     * gets « с телефона».
     */
    fun addTree(context:Context,tree:Uri,limit:Int=5000):JsonObject {
        val rootId=DocumentsContract.getTreeDocumentId(tree)
        var top="Папка"
        try {
            context.contentResolver.query(DocumentsContract.buildDocumentUriUsingTree(tree,rootId),arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),null,null,null)?.use {
                if(it.moveToFirst()) it.getString(0)?.let {name->top=segment(name)}
            }
        } catch(_:Exception) {}
        if(reservedName(top)) top="$top с телефона"
        val picked=ArrayList<PickedFile>();val empty=ArrayList<String>();val skipped=ArrayList<String>();var byLimit=false;var byDepth=false
        fun walk(docId:String,rel:String,depth:Int):Boolean {
            if(depth>32) {byDepth=true;return true}
            var any=false
            for(child in children(context,tree,docId)) {
                if(junk(child.name)) continue
                if(child.mime==DocumentsContract.Document.MIME_TYPE_DIR) {
                    val seg=segment(child.name)
                    if(reservedName(seg)) {skipped.add("$rel/$seg");continue}
                    val sub="$rel/$seg"
                    if(walk(child.id,sub,depth+1)) any=true else empty.add(sub)
                    continue
                }
                if(picked.size>=limit) {byLimit=true;continue}
                val name=FileUploads.displayName(child.name)
                if(reservedName(name)) {skipped.add("$rel/$name");continue}
                val type=child.mime.takeIf {it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) && it!="application/octet-stream"} ?: mimeOf(name)
                picked.add(PickedFile(UUID.randomUUID().toString(),DocumentsContract.buildDocumentUriUsingTree(tree,child.id),name,child.size?.takeIf {it>=0},type,relativeDir=rel,tree=tree))
                any=true
            }
            return any
        }
        if(!walk(rootId,top,0)) empty.add(top)
        picked.forEach {items[it.id]=it}
        val leaves=empty.filter {dir->empty.none {it!=dir && it.startsWith("$dir/")}}
        return obj("name" to text(top),"items" to JsonArray(picked.map {it.json()}),"emptyDirs" to JsonArray(leaves.map(::text)),"truncated" to JsonPrimitive(byLimit || byDepth),
            "truncatedBy" to (if(byLimit) text("limit") else if(byDepth) text("depth") else JsonNull),"skipped" to JsonArray(skipped.take(20).map(::text)),"skippedCount" to JsonPrimitive(skipped.size))
    }
}

/** B-01: an upload job belongs to the server identity it was created under (pure, JVM-tested). */
internal object UploadIdentity {
    const val OTHER_ACCOUNT="UPLOAD_OTHER_ACCOUNT"
    /** The identity to keep on the job: [jobIdentity] when it equals [current], [current] when the job had none yet; anything else is refused. */
    fun bind(jobIdentity:String?,current:String):String {
        if(jobIdentity==null) return current
        if(jobIdentity!=current) throw ProtocolFailure(OTHER_ACCOUNT)
        return jobIdentity
    }
    /** A restored upload id is trusted only together with a known identity (jobs saved before the binding existed lose it). */
    fun restoredUploadId(identity:String?,uploadId:String?):String? = if(identity==null) null else uploadId
}

/** Which jobs `enqueue` makes for picked ids: a job is keyed by its pick id, so a pick already uploading is not queued twice and a finished or failed one is replaced. */
internal object UploadIds {
    enum class Step {CREATE,REPLACE,SKIP}
    /** [existing]: job id -> still active. Repeated ids in [ids] count once. */
    fun plan(ids:List<String>,existing:Map<String,Boolean>):List<Pair<String,Step>> =
        ids.distinct().map {id->id to (when(existing[id]) {null->Step.CREATE;true->Step.SKIP;else->Step.REPLACE})}
}

/**
 * Resumable uploads to the server drive (mobile-contract.md "Upload"): at most [parallel] at a time, streaming from the content URI (nothing
 * is held whole in memory), 4 MiB PUT chunks, resume after a transport failure. Runs under [UploadService] so the process stays alive.
 */
class FileUploads private constructor(private val app:Application) {
    /** [identity]: the server identity (serverId+profileId+deviceId, see [storageKey]) the job was created under; null only when the phone was not connected yet (bound at the first network step). B-01. */
    class Job(val id:String,val file:PickedFile,val dir:String,@Volatile var identity:String?=null) {
        @Volatile var size:Long=file.size ?: 0
        @Volatile var sent=0L
        @Volatile var state="queued"
        @Volatile var error:String?=null
        @Volatile var entry:JsonElement?=null
        @Volatile var cancelled=false
        @Volatile var uploadId:String?=null
        @Volatile var lastEmit=0L
        val active get()=state=="queued" || state=="hashing" || state=="uploading" || state=="publishing"
        fun json()=obj("id" to text(id),"name" to text(file.name),"dir" to text(dir),"size" to JsonPrimitive(size),"sent" to JsonPrimitive(sent),"state" to text(state),
            "error" to (error?.let(::text) ?: JsonNull),"entry" to (entry ?: JsonNull),"relativeDir" to (file.relativeDir?.let(::text) ?: JsonNull))
        /** What survives a restart (filesDir, never sent anywhere): enough to offer «Повторить» for the same file. */
        fun saved()=obj("id" to text(id),"dir" to text(dir),"identity" to (identity?.let(::text) ?: JsonNull),"state" to text(state),"error" to (error?.let(::text) ?: JsonNull),"size" to JsonPrimitive(size),
            "uploadId" to (uploadId?.let(::text) ?: JsonNull),"file" to obj("id" to text(file.id),"uri" to text(file.uri.toString()),"name" to text(file.name),
                "size" to (file.size?.let(::JsonPrimitive) ?: JsonNull),"mime" to text(file.mime),"cache" to (file.cacheFile?.absolutePath?.let(::text) ?: JsonNull),
                "persisted" to JsonPrimitive(file.persisted),"relativeDir" to (file.relativeDir?.let(::text) ?: JsonNull),"tree" to (file.tree?.toString()?.let(::text) ?: JsonNull)))
    }
    class Summary(val active:Int,val finished:Int,val failed:Int,val percent:Int)

    private val session get()=OwnerRuntime.get(app).session
    private val jobs=CopyOnWriteArrayList<Job>()
    private val batch=CopyOnWriteArrayList<Job>()
    private val listeners=CopyOnWriteArrayList<()->Unit>()
    private val pool=Executors.newFixedThreadPool(parallel) {r->Thread(r,"gora-upload").apply {isDaemon=true}}
    private val store=File(app.filesDir,"uploads/queue.json")
    private val storeLock=Any()
    private val saver=Executors.newSingleThreadScheduledExecutor {r->Thread(r,"gora-upload-queue").apply {isDaemon=true}}
    private val saveQueued=java.util.concurrent.atomic.AtomicBoolean(false)
    /** State changes come in bursts (a 500-file folder): the queue file is written at most every 400 ms. */
    private fun persistSoon() {if(saveQueued.compareAndSet(false,true)) saver.schedule(Runnable {saveQueued.set(false);persist()},400,java.util.concurrent.TimeUnit.MILLISECONDS)}
    init {restore()}

    /**
     * 2.0.0-beta.38 persistent queue: unfinished jobs are saved on every state change and come back after the process died as
     * failed («Прервано — Повторить»); «Повторить» resumes from the server's upload cursor. Only picks that stay readable come back.
     */
    private fun persist() {
        val keep=jobs.filter {it.state!="done" && it.state!="cancelled" && it.file.restorable}.map {it.saved()}
        synchronized(storeLock) {
            try {
                if(keep.isEmpty()) {store.delete();return}
                store.parentFile?.mkdirs()
                val tmp=File(store.parentFile,"queue.json.tmp")
                tmp.writeText(JsonArray(keep).toString());if(!tmp.renameTo(store)) {store.delete();tmp.renameTo(store)}
            } catch(e:Exception) {android.util.Log.w("GoraFiles","upload queue not saved: ${e.javaClass.simpleName}")}
        }
    }
    private fun restore() {
        val saved=try {synchronized(storeLock) {if(store.exists()) Json.parseToJsonElement(store.readText()).arrayValue() else return}} catch(_:Exception) {store.delete();return}
        for(item in saved) try {
            val o=item.objectValue();val f=o.getValue("file").objectValue()
            val cache=f.optionalString("cache")?.let(::File)
            val file=PickedFile(f.string("id"),Uri.parse(f.string("uri")),f.string("name"),(f["size"] as? JsonPrimitive)?.longOrNull,f.string("mime"),
                cacheFile=cache,relativeDir=f.optionalString("relativeDir"),tree=f.optionalString("tree")?.let(Uri::parse))
            file.persisted=(f["persisted"] as? JsonPrimitive)?.booleanOrNull ?: false
            if(!file.restorable) continue
            file.queued=true;PickedFiles.restore(file)
            val job=Job(o.string("id"),file,o.string("dir"),o.optionalString("identity"))
            val was=o.string("state")
            job.state="failed";job.error=if(was=="failed") o.optionalString("error") ?: "UPLOAD_FAILED" else "UPLOAD_INTERRUPTED"
            job.size=(o["size"] as? JsonPrimitive)?.longOrNull ?: 0
            // A saved upload cursor is only valid on the server that issued it: without a known identity it is dropped (a retry starts a new upload).
            job.uploadId=UploadIdentity.restoredUploadId(job.identity,o.optionalString("uploadId"))
            jobs.add(job)
        } catch(_:Exception) {}
    }
    /** «Скрыть» on finished/failed rows: they are not offered again after a restart. */
    fun forget(ids:List<String>) {
        val gone=jobs.filter {it.id in ids && !it.active}
        gone.forEach {jobs.remove(it);batch.remove(it);PickedFiles.release(app,it.file)}
        if(gone.isNotEmpty()) persistSoon()
    }

    /** The connection was forgotten/revoked: nothing queued for it may go anywhere. Running jobs stop, the saved queue and the picks are released. */
    fun dropAll() {
        val all=jobs.toList()
        all.forEach {it.cancelled=true;jobs.remove(it);batch.remove(it);PickedFiles.release(app,it.file)}
        synchronized(storeLock) {try {store.delete()} catch(_:Exception) {}}
        if(all.isNotEmpty()) {listeners.forEach {try {it()} catch(_:Exception) {}};ShareActivity.uploadsChanged()}
    }
    fun addListener(listener:()->Unit) {listeners.add(listener)}
    fun removeListener(listener:()->Unit) {listeners.remove(listener)}
    fun hasActive()=jobs.any {it.active}
    fun sharedActive()=jobs.any {it.active && it.file.shared}
    fun list()=jobs.map {it.json()}
    fun summary():Summary {
        val total=batch.sumOf {it.size};val sent=batch.sumOf {if(it.state=="done") it.size else it.sent}
        return Summary(batch.count {it.active},batch.count {it.state=="done"},batch.count {it.state=="failed"},if(total>0) (sent*100/total).toInt().coerceIn(0,100) else 0)
    }

    fun enqueue(dir:String,ids:List<String>) {
        val picked=ids.map {PickedFiles.get(it) ?: throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")}
        if(picked.isEmpty()) return
        if(!hasActive()) batch.clear()
        // 2.0.0-beta.41: a job carries the id of its pick, so the phone side (composer chips, retry, cancel, forget) that only knows the
        // pick id sees the job's `filesUpload` events and addresses the right job. A finished/failed job of the same pick is replaced.
        val created=UploadIds.plan(picked.map {it.id},jobs.associate {it.id to it.active}).mapNotNull {(id,step)->
            val file=PickedFiles.get(id) ?: return@mapNotNull null
            when(step) {
                UploadIds.Step.SKIP->return@mapNotNull null
                UploadIds.Step.REPLACE->jobs.firstOrNull {it.id==id}?.let {jobs.remove(it);batch.remove(it)}
                UploadIds.Step.CREATE->{}
            }
            file.queued=true
            Job(id,file,dir,session.client?.identity?.storageKey()).also {jobs.add(it);batch.add(it)}
        }
        while(jobs.size>200) jobs.firstOrNull {!it.active}?.let {jobs.remove(it)} ?: break
        UploadService.start(app)
        created.forEach {changed(it,true);submit(it)}
    }
    fun retry(id:String) {
        val job=jobs.firstOrNull {it.id==id} ?: return
        if(job.state!="failed" && job.state!="cancelled") return
        if(PickedFiles.get(job.file.id)==null) throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
        session.client?.identity?.storageKey()?.let {UploadIdentity.bind(job.identity,it)}
        if(!hasActive()) batch.clear()
        job.cancelled=false;job.error=null;job.sent=0;job.state="queued";job.entry=null
        if(!batch.contains(job)) batch.add(job)
        UploadService.start(app)
        changed(job,true);submit(job)
    }
    fun cancel(id:String) {
        val job=jobs.firstOrNull {it.id==id} ?: return
        if(!job.active) return
        job.cancelled=true
        if(job.state=="queued") {job.state="cancelled";PickedFiles.release(app,job.file);changed(job,true)}
    }

    private fun submit(job:Job) {pool.execute {execute(job)}}
    private fun changed(job:Job,force:Boolean) {
        val now=System.currentTimeMillis()
        if(force || now-job.lastEmit>=250) {
            job.lastEmit=now
            NativeEvents.emit("filesUpload",job.json().toString())
        }
        if(force) {persistSoon();listeners.forEach {try {it()} catch(_:Exception) {}};ShareActivity.uploadsChanged()}
        else listeners.forEach {try {it()} catch(_:Exception) {}}
    }
    private fun set(job:Job,state:String) {job.state=state;changed(job,true)}

    private fun check(job:Job) {if(job.cancelled || Thread.currentThread().isInterrupted) throw ProtocolFailure("UPLOAD_CANCELLED")}
    private fun retryable(code:String)=code in transientCodes || (code.startsWith("HTTP_5") && code.length==8)

    private fun execute(job:Job) {
        if(job.state!="queued") return
        try {
            process(job)
            job.state="done";job.sent=job.size
        } catch(failure:Throwable) {
            val code=if(failure is ProtocolFailure) failure.code else if(failure is IllegalArgumentException) "INVALID_INPUT" else "UPLOAD_FAILED"
            if(code=="UPLOAD_CANCELLED") {
                job.state="cancelled"
                job.uploadId?.let {id->try {request(job,"DELETE","uploads/$id")} catch(_:Exception) {}}
            } else {job.state="failed";job.error=code}
        } finally {
            if(job.state=="done" || job.state=="cancelled") PickedFiles.release(app,job.file)
            changed(job,true)
        }
    }

    /** The client of the CURRENT session, only if it is the account the job was created under (B-01): another account never receives a continued or retried upload. */
    private fun live(job:Job):OwnerClient {
        val client=session.live()
        job.identity=UploadIdentity.bind(job.identity,client.identity.storageKey())
        return client
    }
    private fun request(job:Job,method:String,path:String,body:ByteArray? = null,headers:Map<String,String> = emptyMap()):BinaryReply = live(job).assetRequest(path,method,body,headers,65536)
    private fun json(reply:BinaryReply):JsonObject {
        if(reply.status !in 200..299) throw ProtocolFailure(UploadFailure.code(reply.status,reply.bytes.toString(Charsets.UTF_8)))
        return ContractV1.parse(reply.bytes.toString(Charsets.UTF_8)).objectValue()
    }
    private fun received(status:JsonObject,size:Long):Long {
        val value=(status["received"] as? JsonPrimitive)?.longOrNull ?: 0L
        if(value<0 || value>size) throw ProtocolFailure("UPLOAD_CURSOR_INVALID")
        return value
    }
    private fun open(file:PickedFile):InputStream = try {
        app.contentResolver.openInputStream(file.uri) ?: throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")
    } catch(_:FileNotFoundException) {throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")} catch(_:SecurityException) {throw ProtocolFailure("FILE_SOURCE_UNAVAILABLE")}

    private fun pause(job:Job,attempt:Int,code:String) {
        if(attempt>maxRetries) throw ProtocolFailure(code)
        var left=minOf(30_000L,1000L shl minOf(attempt,5))
        while(left>0) {check(job);val step=minOf(left,500L);try {Thread.sleep(step)} catch(_:InterruptedException) {throw ProtocolFailure("UPLOAD_CANCELLED")};left-=step}
    }

    private fun process(job:Job) {
        val file=job.file
        set(job,"hashing")
        val digest=MessageDigest.getInstance("SHA-256");var length=0L
        open(file).use {input->
            val buffer=ByteArray(256*1024)
            while(true) {check(job);val n=input.read(buffer);if(n<0) break;digest.update(buffer,0,n);length+=n}
        }
        if(length<=0) {
            // 2.0.0-beta.38: an empty file (common inside folders) cannot go through /uploads: create it in place instead.
            check(job);job.size=0;set(job,"publishing")
            val dir=file.relativeDir?.let {rel->(live(job).call("fileManager.mkdirp",obj("parent" to text(job.dir),"path" to text(rel)),true) as? JsonObject)?.optionalString("path")} ?: job.dir
            job.entry=live(job).call("fileManager.createFile",obj("dir" to text(dir),"name" to text(displayName(file.name)),"text" to text("")),true)
            return
        }
        val sha=digest.digest().joinToString("") {"%02x".format(it.toInt() and 255)}
        job.size=length
        check(job)
        set(job,"uploading")

        var attempts=0
        val begin=obj("kind" to text("file-upload"),"ownerType" to text("file-manager"),"ownerId" to text("drive"),"name" to text(asciiName(file.name)),
            "size" to JsonPrimitive(length),"sha256" to text(sha),"mime" to text(file.mime.take(150))).toString().toByteArray()
        val initial=run {
            var result:JsonObject?=null
            while(result==null) {
                check(job)
                try {result=json(request(job,"POST","uploads",begin,mapOf("Content-Type" to "application/json")))}
                catch(failure:ProtocolFailure) {if(!retryable(failure.code)) throw failure;pause(job,++attempts,failure.code)}
            }
            result
        }
        val id=MobileContract.assetId(initial.string("uploadId"))
        job.uploadId=id
        var committed=initial.optionalString("committedAssetId")!=null
        var offset=received(initial,length)
        job.sent=offset;changed(job,false)

        var stream:InputStream?=null;var position=-1L
        val chunk=ByteArray(chunkBytes)
        try {
            while(!committed && offset<length) {
                check(job)
                try {
                    if(stream==null || position!=offset) {
                        stream?.close();stream=null
                        val input=open(file);var skip=offset
                        while(skip>0) {val n=input.skip(skip);if(n<=0) {if(input.read()<0) throw ProtocolFailure("FILE_CHANGED");skip-=1} else skip-=n}
                        stream=input;position=offset
                    }
                    val source=stream!!
                    val want=minOf(chunkBytes.toLong(),length-offset).toInt()
                    var filled=0
                    while(filled<want) {val n=source.read(chunk,filled,want-filled);if(n<0) throw ProtocolFailure("FILE_CHANGED");filled+=n}
                    position+=want
                    val body=if(want==chunk.size) chunk else chunk.copyOf(want)
                    val reply=request(job,"PUT","uploads/$id",body,mapOf("Content-Range" to "bytes $offset-${offset+want-1}/$length"))
                    val next=received(if(reply.status==409) json(request(job,"GET","uploads/$id")) else json(reply),length)
                    if(reply.status!=409 && next!=offset+want) throw ProtocolFailure("UPLOAD_CURSOR_INVALID")
                    if(next<=offset && reply.status==409) throw ProtocolFailure("UPLOAD_CURSOR_INVALID")
                    offset=next;job.sent=offset;attempts=0;changed(job,false)
                } catch(failure:ProtocolFailure) {
                    if(!retryable(failure.code)) throw failure
                    pause(job,++attempts,failure.code)
                    try {offset=received(json(request(job,"GET","uploads/$id")),length);job.sent=offset} catch(again:ProtocolFailure) {if(!retryable(again.code)) throw again}
                }
            }
        } finally {try {stream?.close()} catch(_:Exception) {}}

        if(!committed) {
            var asset:JsonObject?=null
            while(!committed) {
                check(job)
                try {
                    asset=json(request(job,"POST","uploads/$id/commit",ByteArray(0))).getValue("asset").objectValue();committed=true
                } catch(failure:ProtocolFailure) {
                    if(!retryable(failure.code)) throw failure
                    pause(job,++attempts,failure.code)
                    try {if(json(request(job,"GET","uploads/$id")).optionalString("committedAssetId")!=null) committed=true} catch(again:ProtocolFailure) {if(!retryable(again.code)) throw again}
                }
            }
            asset?.let {if((it.optionalString("sha256")?.let {h->h!=sha} ?: false) || (it["size"] as? JsonPrimitive)?.longOrNull?.let {s->s!=length} == true) throw ProtocolFailure("UPLOAD_COMMIT_INTEGRITY")}
        }
        job.sent=length
        check(job)
        set(job,"publishing")
        // A mutation is never retried: its outcome would be unknown. «Повторить» resumes from the committed upload.
        val publish=buildMap<String,JsonElement> {
            put("uploadId",text(id));put("dir",text(job.dir));put("name",text(displayName(file.name)))
            file.relativeDir?.let {put("relativeDir",text(it))}
        }
        job.entry=live(job).call("fileManager.importUpload",JsonObject(publish),true)
    }

    companion object {
        const val parallel=2
        const val chunkBytes=4*1024*1024
        const val maxRetries=10
        private val transientCodes=setOf("NETWORK_UNCERTAIN","TUNNEL_CLOSED","CLIENT_CLOSED","IDENTITY_UNVERIFIED","RATE_LIMITED")
        @Volatile private var instance:FileUploads?=null
        fun get(context:Context):FileUploads=instance ?: synchronized(this) {instance ?: FileUploads(context.applicationContext as Application).also {instance=it}}
        /** Read by OwnerRuntime: the session must not auto-lock while a transfer needs it. */
        fun busy()=instance?.hasActive() ?: false
        fun peek():FileUploads?=instance
        fun sharedBusy()=instance?.sharedActive() ?: false

        /** Server-side upload name: printable ASCII only (the real Unicode name travels in importUpload). */
        fun asciiName(name:String):String {
            val dot=name.lastIndexOf('.')
            val ext=if(dot>0) name.substring(dot+1).filter {it.code<128 && it.isLetterOrDigit()}.take(10) else ""
            val base=if(dot>0) name.substring(0,dot) else name
            val clean=base.map {if(it.code in 33..126 && it !in "\\/:*?\"<>|") it else '_'}.joinToString("").replace(Regex("_+"),"_").trim('_','.').take(100).ifEmpty {"file"}
            return if(ext.isEmpty()) clean else "$clean.$ext"
        }
        fun displayName(name:String)=name.substringAfterLast('/').substringAfterLast('\\').filter {it>=' ' && it!='\u007f'}.trim().take(255).ifEmpty {"Файл"}
    }
}
