package com.gora.mobile.live

import org.junit.Assert.*
import org.junit.Test

class ComposerDraftTest {
    private class Store:DraftStorage {
        val data=mutableMapOf<String,String>();var fail=false
        override fun readDraft(binding:String)=data[binding]
        override fun writeDraft(binding:String,value:String){if(fail) error("locked");data[binding]=value}
        override fun eraseDraft(binding:String){if(fail) error("locked");data.remove(binding)}
    }
    private val target=DraftTarget(BoundIdentity("server","profile","device"),"chat","sub")
    @Test fun recreationRestoresExactTextContextAndImageSha() {
        val store=Store();val book=DraftBook(store,target);val empty=book.load()
        val image=InlineImage.create("own.png","image/png",png())
        val saved=book.replace(empty.revision,"private draft",DocumentPage("p","space","Title","chosen",4),listOf(image))
        val restored=DraftBook(store,target).load()
        assertEquals(saved.revision,restored.revision);assertEquals("private draft",restored.message)
        assertEquals(4,restored.context!!.revision);assertEquals(image.sha256,restored.images.single().sha256)
        assertArrayEquals(png(),restored.images.single().bytes())
    }
    @Test fun bindingDoesNotRestoreAnotherProfileOrChat() {
        val store=Store();val a=DraftBook(store,target);a.replace(a.load().revision,"secret",null,emptyList())
        val other=target.copy(identity=target.identity.copy(profileId="other"))
        assertEquals("",DraftBook(store,other).load().message)
        assertEquals("",DraftBook(store,target.copy(subChatId="other")).load().message)
        val encoded=store.data[DraftCodec.binding(target)]!!
        try{DraftCodec.decode(other,encoded);fail()}catch(e:ProtocolFailure){assertEquals("DRAFT_TARGET_MISMATCH",e.code)}
    }
    @Test fun acceptedSnapshotDoesNotClearParallelEditAndLateMutationRejected() {
        val store=Store();val book=DraftBook(store,target)
        val sent=book.replace(book.load().revision,"send",null,emptyList())
        val later=book.replace(sent.revision,"next",null,emptyList())
        assertEquals(later.revision,book.consume(sent.revision).revision)
        assertEquals("next",book.load().message)
        try{book.replace(sent.revision,"stale",null,emptyList());fail()}catch(e:ProtocolFailure){assertEquals("DRAFT_CHANGED",e.code)}
        assertEquals("",book.consume(later.revision).message)
    }
    @Test fun storageFailureAndOversizeNeverPublishOrTruncate() {
        val store=Store();val book=DraftBook(store,target);val before=book.load()
        store.fail=true
        try{book.replace(before.revision,"new",null,emptyList());fail()}catch(_:IllegalStateException){}
        store.fail=false;assertEquals(before.revision,book.load().revision)
        try{book.replace(before.revision,"Ж".repeat(65537),null,emptyList());fail()}catch(e:ProtocolFailure){assertEquals("DRAFT_LIMIT",e.code)}
        assertEquals("",book.load().message)
    }
    @Test fun consumingSentTextRetainsExplicitDocumentContextForNextTurn() {
        val book=DraftBook(Store(),target);val page=DocumentPage("p","space","Chosen","snapshot",7)
        val sent=book.replace(book.load().revision,"question",page,emptyList())
        val next=book.consume(sent.revision)
        assertEquals("",next.message);assertEquals(page,next.context);assertTrue(next.images.isEmpty())
    }
    @Test fun pendingDraftRevisionReconcilesAfterLockAndRecreationWithoutClearingLaterEdit() {
        val store=Store();val book=DraftBook(store,target);val sent=book.replace(book.load().revision,"sent",null,emptyList())
        val selection=ChatSelection(target.identity,target.chatId,target.subChatId,"codex","model")
        val pending=PendingTurn.freeze(selection,obj("prompt" to text(sent.message)),draftRevision=sent.revision)
        val restored=JournalCodec.decode(selection,JournalCodec.encode(selection,SavedConversation(pending))).pending!!
        assertEquals("",DraftBook(store,target).restore(pending=restored).message)
        val later=book.replace(book.load().revision,"parallel",null,emptyList())
        assertEquals(later.revision,DraftBook(store,target).restore(pending=restored).revision)
    }
    @Test fun branchRestoreDoesNotInheritPreviousBranchContextOrChangePickerRevision() {
        val store=Store();val a=DraftBook(store,target);val b=DraftBook(store,target.copy(subChatId="B"))
        val page=DocumentPage("p","space","A page","A",1)
        a.restore(explicitContext=page);val noContext=b.load()
        a.restore();val restoredB=b.restore()
        assertEquals(noContext.revision,restoredB.revision);assertNull(restoredB.context)
        assertEquals(page,a.restore().context)
    }
    @Test fun lockEpochRejectsLateDraftRestore() {
        val gate=ForegroundGate<ComposerDraft?>(null);val token=gate.token
        val store=Store();val book=DraftBook(store,target);val draft=book.replace(book.load().revision,"private",null,emptyList())
        gate.lock(null);gate.resume()
        assertFalse(gate.publish(token,draft));assertNull(gate.value)
        assertEquals("private",DraftBook(store,target).load().message)
    }
    companion object {fun png()=java.util.Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=")}
}
