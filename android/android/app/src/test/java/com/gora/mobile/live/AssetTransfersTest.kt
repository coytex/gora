package com.gora.mobile.live

import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress
import java.security.MessageDigest

class AssetTransfersTest {
    private fun digest(bytes:ByteArray)=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it.toInt() and 255)}
    @Test fun uploadUsesBoundOwnerChunksAndVerifiesCommitHash() {
        val data="test attachment".toByteArray();val requests=mutableListOf<Triple<String,String,Map<String,String>>>()
        val http=object:AssetHttp {
            override fun assetRequest(path:String,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int):BinaryReply {
                requests.add(Triple(path,method,headers))
                val response=when {
                    path=="uploads"->"""{"uploadId":"asset1234","received":0,"size":${data.size},"committedAssetId":null}"""
                    method=="PUT"->"""{"uploadId":"asset1234","received":${data.size},"size":${data.size},"committedAssetId":null}"""
                    else->"""{"asset":{"id":"asset1234","kind":"diary-attachment","ownerType":"diary-entry","ownerId":"page","name":"a.txt","mime":"text/plain","size":${data.size},"sha256":"${digest(data)}","external":false}}"""
                }
                if(path=="uploads") {
                    val value=ContractV1.parse(body!!.toString(Charsets.UTF_8)).objectValue();assertEquals("page",value.string("ownerId"));assertFalse(value.containsKey("sourcePath"))
                }
                return BinaryReply(200,response.toByteArray())
            }
        }
        val result=AssetTransfers(http).upload(UploadTarget("space","page"),"a.txt","text/plain",data)
        assertEquals("asset1234",result.id);assertEquals("bytes 0-${data.size-1}/${data.size}",requests[1].third["Content-Range"])
    }
    @Test fun hashMismatchExternalAssetAndTraversalNeverBecomeSuccessfulDownload() {
        var calls=0
        val http=object:AssetHttp {override fun assetRequest(path:String,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int):BinaryReply {calls++;return BinaryReply(200,"wrong".toByteArray())}}
        val api=AssetTransfers(http);val asset=PortableAsset("asset1234","a","text/plain",5,"0".repeat(64),false)
        assertThrows(ProtocolFailure::class.java){api.download(asset)}
        assertThrows(ProtocolFailure::class.java){api.download(asset.copy(external=true))}
        assertEquals(1,calls)
        assertThrows(ProtocolFailure::class.java){api.download(asset.copy(id="../private"))}
    }
    @Test fun actualHttpAssetRedirectCannotSendBearerToAnotherHost() {
        MockWebServer().use { peer ->
            peer.start(InetAddress.getByName("127.0.0.1"),0)
            peer.enqueue(MockResponse().setBody("""{"serverId":"s","profileId":"p","protocolVersion":1,"leaseEpoch":1}"""))
            peer.enqueue(MockResponse().setBody("""[{"result":{"data":{"json":{"identity":{"kind":"device","deviceId":"d"},"serverId":"s","profileId":"p","protocolVersion":1,"leaseEpoch":1}}}}]"""))
            peer.enqueue(MockResponse().setResponseCode(302).setHeader("Location","http://127.0.0.1:1/private"))
            OkHttpGoraClient(LoopbackEndpoint(peer.port){true},DeviceCredential(BoundIdentity("s","p","d"),"test-token")).use { client ->
                client.connect();assertThrows(ProtocolFailure::class.java){AssetTransfers(client).download(PortableAsset("asset1234","a","text/plain",1,"0".repeat(64),false))}
                assertEquals(3,peer.requestCount)
            }
        }
    }
    @Test fun cancellationAfterLastChunkDeletesPendingUploadBeforeCommit() {
        val paths=mutableListOf<String>();var stop=false
        val http=object:AssetHttp {override fun assetRequest(path:String,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int):BinaryReply {
            paths.add("$method $path")
            if(method=="PUT") stop=true
            return BinaryReply(200,("""{"uploadId":"asset1234","received":${if(method=="PUT") 1 else 0},"size":1,"committedAssetId":null}""").toByteArray())
        }}
        assertThrows(ProtocolFailure::class.java){AssetTransfers(http).upload(UploadTarget("space"),"a","text/plain",byteArrayOf(1),cancelled={stop})}
        assertTrue(paths.contains("DELETE uploads/asset1234"));assertFalse(paths.any {it.endsWith("/commit")})
    }
    @Test fun legacyAssetHashIsObtainedFromTrustedHeadThenVerified() {
        val bytes="safe".toByteArray()
        val http=object:AssetHttp {override fun assetRequest(path:String,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int)=
            if(method=="HEAD") BinaryReply(200,ByteArray(0),mapOf("ETag" to "\"${digest(bytes)}\"")) else BinaryReply(200,bytes)}
        assertArrayEquals(bytes,AssetTransfers(http).download(PortableAsset("asset1234","legacy","text/plain",4,null,false)))
    }

    @Test fun existingCommittedAssetWithoutManifestUsesMetadataAndNeverRecommits() {
        val data="existing".toByteArray();var metadataCalls=0
        val existing=ContractV1.parse("""{"id":"asset1234","kind":"diary-attachment","ownerType":"diary-entry","ownerId":"page","name":"existing.txt","mime":"text/plain","size":${data.size},"sha256":"${digest(data)}","external":false}""")
        val peer=object:AssetHttp,FeatureRpc {
            override fun assetRequest(path:String,method:String,body:ByteArray?,headers:Map<String,String>,limit:Int):BinaryReply {
                assertEquals("uploads",path);assertEquals("POST",method)
                return BinaryReply(200,("""{"uploadId":"asset1234","received":${data.size},"size":${data.size},"committedAssetId":"asset1234"}""").toByteArray())
            }
            override fun featureCall(path:String,input:kotlinx.serialization.json.JsonObject,mutation:Boolean):kotlinx.serialization.json.JsonElement {
                assertEquals("assets.get",path);assertFalse(mutation);metadataCalls++;return existing
            }
        }
        val result=AssetTransfers(peer).upload(UploadTarget("space","page"),"existing.txt","text/plain",data)
        assertEquals("asset1234",result.id);assertEquals(1,metadataCalls)
    }

}
