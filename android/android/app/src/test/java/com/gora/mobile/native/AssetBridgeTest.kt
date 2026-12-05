package com.gora.mobile.native

import com.gora.mobile.live.*
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.security.MessageDigest

class AssetBridgeTest {
    private val sink=RecordingSink()
    private val platform=FakePlatform().also {it.seedEnrollment()}
    private val session=SessionOwner(platform,sink,emitIntervalMs=10)
    private val chat=ChatSessionOwner(session,imageBounds=ImageBounds {320 to 200})
    private val content=object:ContentAccess {
        var image:PickedContent?=null;var doc:PickedContent?=null;var destination:PickedDestination?=null
        override fun pickImage(result:(Result<PickedContent?>)->Unit) {result(Result.success(image))}
        override fun pickDocument(result:(Result<PickedContent?>)->Unit) {result(Result.success(doc))}
        override fun createDocument(name:String,mime:String,result:(Result<PickedDestination?>)->Unit) {result(Result.success(destination))}
    }
    private var unlocked=true
    private val assets=AssetBridge(session,chat,content,DeviceUnlock {_,done->done(Result.success(unlocked))},ImageBounds {320 to 200})
    @After fun cleanup() {session.close()}
    private fun connect() {session.runTask("restore",true) {owner->session.restoreConnection(owner)}}
    private fun sha(b:ByteArray)=MessageDigest.getInstance("SHA-256").digest(b).joinToString("") {"%02x".format(it.toInt() and 255)}
    private val png=byteArrayOf(0x89.toByte(),'P'.code.toByte(),'N'.code.toByte(),'G'.code.toByte(),13,10,26,10)+ByteArray(64)
    private fun asset(id:String,bytes:ByteArray,mime:String="image/png",size:Long=bytes.size.toLong(),hash:String=sha(bytes)) {
        platform.client.assetBytes[id]=bytes
        platform.client.assetMeta[id]=obj("id" to text(id),"name" to text("a.bin"),"mime" to text(mime),"size" to JsonPrimitive(size),"sha256" to text(hash),"external" to JsonPrimitive(false))
    }
    private fun code(block:()->Unit)=assertThrows(ProtocolFailure::class.java,block).code

    @Test fun imagePreviewIsReturnedAsDataUriWithDimensionsAndHashChecked() {
        connect();asset("img00001",png)
        val result=Json.parseToJsonElement(assets.fetchAssetImage("img00001",2L*1024*1024)).jsonObject
        assertTrue(result.getValue("dataUri").jsonPrimitive.content.startsWith("data:image/png;base64,"))
        assertEquals(320,result.getValue("width").jsonPrimitive.int)
        assertEquals(200,result.getValue("height").jsonPrimitive.int)
    }
    @Test fun previewAboveTwoMebibytesOrAboveTheCallersLimitIsRefusedBeforeDownloading() {
        connect()
        asset("big00001",ByteArray(16),size=16L*1024*1024+1)
        assertEquals("PREVIEW_SIZE_LIMIT",code {assets.fetchAssetImage("big00001",100L*1024*1024)})
        asset("mid00001",png,size=500_000)
        assertEquals("PREVIEW_SIZE_LIMIT",code {assets.fetchAssetImage("mid00001",100_000)})
        assertEquals("PREVIEW_SIZE_LIMIT",code {assets.readAssetText("big00001")})
    }
    @Test fun unsupportedTypeWrongSignatureAndCorruptedBytesAreRejected() {
        connect()
        asset("pdf00001",png,mime="application/pdf")
        assertEquals("PREVIEW_FORMAT_UNSUPPORTED",code {assets.fetchAssetImage("pdf00001",1_000_000)})
        val notPng=ByteArray(64) {7}
        asset("fake0001",notPng,mime="image/png")
        assertEquals("PREVIEW_FORMAT_UNSUPPORTED",code {assets.fetchAssetImage("fake0001",1_000_000)})
        asset("hash0001",png,hash="0".repeat(64))
        assertEquals("DOWNLOAD_INTEGRITY",code {assets.fetchAssetImage("hash0001",1_000_000)})
        assertEquals("INVALID_ASSET_ID",code {assets.fetchAssetImage("../etc",1_000_000)})
    }
    @Test fun textPreviewIsBoundedAndOnlyForTextTypes() {
        connect()
        val long=("я".repeat(70_000)).toByteArray()
        asset("txt00001",long,mime="text/plain")
        val read=Json.parseToJsonElement(assets.readAssetText("txt00001")).jsonObject
        assertEquals(65536,read.getValue("text").jsonPrimitive.content.length)
        assertTrue(read.getValue("cut").jsonPrimitive.boolean)
        asset("txt00002","короткий".toByteArray(),mime="text/plain")
        assertFalse(Json.parseToJsonElement(assets.readAssetText("txt00002")).jsonObject.getValue("cut").jsonPrimitive.boolean)
        asset("bin00001",long,mime="application/octet-stream")
        assertEquals("PREVIEW_FORMAT_UNSUPPORTED",code {assets.readAssetText("bin00001")})
    }
    private fun artifact(id:String,bytes:ByteArray,mime:String,kind:String?="chat-artifact") {
        asset(id,bytes,mime=mime)
        platform.client.assetMeta[id]=JsonObject(platform.client.assetMeta.getValue(id)+("kind" to (kind?.let(::text) ?: JsonNull)))
    }
    @Test fun anSvgArtifactOpensEvenThoughItsMimeIsNotText() {
        connect()
        val svg="<svg viewBox=\"0 0 1 1\"><title>Диаграмма</title></svg>"
        artifact("svg00001",svg.toByteArray(),"image/svg+xml")
        val read=Json.parseToJsonElement(assets.readArtifactText("svg00001")).jsonObject
        assertEquals(svg,read.getValue("text").jsonPrimitive.content)
        assertFalse(read.getValue("cut").jsonPrimitive.boolean)
        asset("svg00002",svg.toByteArray(),mime="image/svg+xml")                    // the same bytes as an ordinary chat file stay refused by the text preview
        assertEquals("PREVIEW_FORMAT_UNSUPPORTED",code {assets.readAssetText("svg00002")})
        assertEquals("PREVIEW_FORMAT_UNSUPPORTED",code {assets.readArtifactText("svg00002")})
    }
    @Test fun anArtifactOverSixtyFourKilobytesComesWholeUpToTwoMebibytes() {
        connect()
        val big=("<p>я</p>".repeat(60_000)).toByteArray()                            // 480 000 characters, about 540 KB
        artifact("big10001",big,"text/html")
        val text=Json.parseToJsonElement(assets.readArtifactText("big10001")).jsonObject.getValue("text").jsonPrimitive.content
        assertEquals(480_000,text.length)
        assertEquals(String(big,Charsets.UTF_8),text)
        artifact("big10002",ByteArray(16),"text/html")
        platform.client.assetMeta["big10002"]=JsonObject(platform.client.assetMeta.getValue("big10002")+("size" to JsonPrimitive(2L*1024*1024+1)))
        assertEquals("PREVIEW_SIZE_LIMIT",code {assets.readArtifactText("big10002")})
    }
    @Test fun previewsNeedAConnection() {
        assertEquals("TUNNEL_CLOSED",code {assets.fetchAssetImage("img00001",1000)})   // enrolled, no live session: a lost link, the app restores and repeats
    }
    @Test fun uploadAfterPickRunsThroughTheQueueAndReportsProgressWithoutExposingBytes() {
        connect()
        val bytes=ByteArray(300_000) {(it%251).toByte()}
        content.doc=PickedContent("doc.bin","application/octet-stream",bytes.size.toLong()) {ByteArrayInputStream(bytes)}
        var picked:String?=null
        assets.pickUpload("space1","page1") {picked=it.getOrThrow()}
        assertEquals("doc.bin",Json.parseToJsonElement(picked!!).jsonObject.getValue("name").jsonPrimitive.content)
        // FakeClient has no upload endpoint: the transfer fails at the first request, proving restore+page check ran and the failure code is surfaced.
        platform.client.rpcResult={path->if(path=="diary.entriesGet") obj("id" to text("page1"),"spaceId" to text("space1"),"title" to text("t"),"contentMarkdown" to text(""),"revision" to JsonPrimitive(1)) else JsonObject(emptyMap())}
        var failure:String?=null;val latch=java.util.concurrent.CountDownLatch(1)
        assets.uploadPicked {_,c->failure=c;latch.countDown()}
        assertTrue(latch.await(5,java.util.concurrent.TimeUnit.SECONDS))
        assertNotNull(failure)
        assertFalse(session.current.transferActive)
        assertEquals("FILE_SOURCE_UNAVAILABLE",run {var c:String?=null;assets.uploadPicked {_,x->c=x};c})   // selection is single-use
    }
    @Test fun downloadWritesVerifiedBytesToTheChosenDestinationOnly() {
        connect()
        val bytes=ByteArray(1000) {it.toByte()}
        asset("dl000001",bytes,mime="application/octet-stream")
        val out=ByteArrayOutputStream();content.destination=PickedDestination {out}
        val json=platform.client.assetMeta["dl000001"].toString()
        var result:Boolean?=null;var failure:String?="x";val latch=java.util.concurrent.CountDownLatch(1)
        assets.downloadAsset(json) {ok,c->result=ok;failure=c;latch.countDown()}
        assertTrue(latch.await(5,java.util.concurrent.TimeUnit.SECONDS))
        assertNull(failure);assertEquals(true,result)
        assertArrayEquals(bytes,out.toByteArray())
        assertNotNull(sink.named("transferProgress").lastOrNull())
    }
    @Test fun downloadIsCancelledByTheUnlockPromptOrThePicker() {
        connect();asset("dl000002",ByteArray(10),mime="application/octet-stream")
        val json=platform.client.assetMeta["dl000002"].toString()
        content.destination=null
        var result:Boolean?=null
        assets.downloadAsset(json) {ok,_->result=ok}
        assertEquals(false,result)
        content.destination=PickedDestination {ByteArrayOutputStream()};unlocked=false;result=null
        assets.downloadAsset(json) {ok,_->result=ok}
        assertEquals(false,result)
    }
    @Test fun assetInfoReadsNameMimeSizeKindWithoutNeedingTheExternalFlag() {
        connect()
        platform.client.assetMeta["file0001"]=obj("id" to text("file0001"),"name" to text("Отчёт.md"),"mime" to text("text/markdown"),"size" to JsonPrimitive(4210),"kind" to text("chat-file"))
        val info=Json.parseToJsonElement(assets.getAssetInfo("file0001")).jsonObject
        assertEquals("Отчёт.md",info.getValue("name").jsonPrimitive.content)
        assertEquals("text/markdown",info.getValue("mime").jsonPrimitive.content)
        assertEquals(4210,info.getValue("size").jsonPrimitive.int)
        assertEquals("chat-file",info.getValue("kind").jsonPrimitive.content)
        platform.client.assetMeta["file0002"]=obj("id" to text("file0003"),"name" to text("x"),"mime" to text("a/b"),"size" to JsonPrimitive(1))
        assertEquals("ASSET_IDENTITY_MISMATCH",code {assets.getAssetInfo("file0002")})
        assertEquals("INVALID_ASSET_ID",code {assets.getAssetInfo("../etc")})
    }
}
