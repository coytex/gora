package com.gora.mobile.security

import com.gora.mobile.live.*
import org.junit.Assert.*
import org.junit.Test
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

class EncryptedDraftTest {
    @Test fun encryptedDraftRecreationAndKeyLossHaveNoPlaintextFallback() {
        val disk=mutableMapOf<String,ByteArray>()
        val files=object:RecordFiles {
            override fun hasRecords()=disk.isNotEmpty()
            override fun open(name:String)=disk[name]?.inputStream()
            override fun replace(name:String,bytes:ByteArray){disk[name]=bytes.copyOf()}
            override fun delete(name:String){disk.remove(name)}
            override fun deleteAll(){disk.clear()}
        }
        var key:SecretKey?=KeyGenerator.getInstance("AES").run {init(256);generateKey()}
        val keys=object:RecordKeys {override fun find()=key;override fun create():SecretKey=error("No rekey");override fun delete(){key=null}}
        fun storage():DraftStorage {
            val records=ProtectedRecords(keys,files)
            return object:DraftStorage {
                override fun readDraft(binding:String)=records.read(binding)?.let {bytes->try{bytes.toString(Charsets.UTF_8)}finally{bytes.fill(0)}}
                override fun writeDraft(binding:String,value:String){val bytes=value.toByteArray();try{records.write(binding,bytes)}finally{bytes.fill(0)}}
                override fun eraseDraft(binding:String){records.erase(binding)}
            }
        }
        val target=DraftTarget(BoundIdentity("s","p","d"),"c","sub")
        val book=DraftBook(storage(),target);book.replace(book.load().revision,"PRIVATE DRAFT",null,emptyList())
        assertFalse(disk.values.any{it.toString(Charsets.UTF_8).contains("PRIVATE DRAFT")})
        assertEquals("PRIVATE DRAFT",DraftBook(storage(),target).load().message)
        val ciphertext=disk.values.single().copyOf();key=null
        assertThrows(IllegalStateException::class.java){DraftBook(storage(),target).load()}
        assertArrayEquals(ciphertext,disk.values.single())
    }
}
