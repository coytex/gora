package com.gora.mobile.native

import com.gora.mobile.native.UploadIds.Step
import org.junit.Assert.assertEquals
import org.junit.Test

/** 2.0.0-beta.41: upload jobs are keyed by the id of the pick, so the composer (which only knows pick ids) matches their events. */
class UploadIdsTest {
    @Test fun freshPicksGetAJobEach() {
        assertEquals(listOf("a" to Step.CREATE,"b" to Step.CREATE),UploadIds.plan(listOf("a","b"),emptyMap()))
    }
    @Test fun aPickThatIsStillUploadingIsNotQueuedTwice() {
        assertEquals(listOf("a" to Step.SKIP),UploadIds.plan(listOf("a"),mapOf("a" to true)))
    }
    @Test fun aFinishedOrFailedJobOfTheSamePickIsReplaced() {
        assertEquals(listOf("a" to Step.REPLACE,"b" to Step.CREATE),UploadIds.plan(listOf("a","b"),mapOf("a" to false)))
    }
    @Test fun repeatedIdsCountOnce() {
        assertEquals(listOf("a" to Step.CREATE),UploadIds.plan(listOf("a","a"),emptyMap()))
    }
    @Test fun aMixedBatchPlansEachIdByItsOwnState() {
        assertEquals(
            listOf("done" to Step.REPLACE,"busy" to Step.SKIP,"new" to Step.CREATE,"failed" to Step.REPLACE),
            UploadIds.plan(listOf("done","busy","new","failed","busy"),mapOf("done" to false,"busy" to true,"failed" to false)))
    }
}

/** B-01: a job keeps the identity it was created under; another account never continues it. */
class UploadIdentityTest {
    @Test fun aJobWithoutIdentityBindsToTheCurrentOne() {
        assertEquals("a|b|c",UploadIdentity.bind(null,"a|b|c"))
    }
    @Test fun theSameIdentityPasses() {
        assertEquals("a|b|c",UploadIdentity.bind("a|b|c","a|b|c"))
    }
    @Test fun anotherServerProfileOrDeviceIsRefused() {
        for(other in listOf("x|b|c","a|x|c","a|b|x")) {
            val failure=try {UploadIdentity.bind("a|b|c",other);null} catch(e:com.gora.mobile.live.ProtocolFailure) {e}
            assertEquals(other,UploadIdentity.OTHER_ACCOUNT,failure?.code)
        }
    }
    @Test fun aSavedCursorWithoutIdentityIsDropped() {
        assertEquals(null,UploadIdentity.restoredUploadId(null,"up-1"))
        assertEquals("up-1",UploadIdentity.restoredUploadId("a|b|c","up-1"))
        assertEquals(null,UploadIdentity.restoredUploadId("a|b|c",null))
    }
}

/** A-13: the share sheet takes content:// from other providers only. */
class SharedUriPolicyTest {
    private val own="com.gora.mobile"
    @Test fun contentUrisOfOtherAppsPass() {
        assertEquals(true,PickedFiles.sharedUriAllowed("content","com.android.providers.media.documents",own))
        assertEquals(true,PickedFiles.sharedUriAllowed("content","media",own))
    }
    @Test fun fileUrisAndOurOwnProviderAreRefused() {
        assertEquals(false,PickedFiles.sharedUriAllowed("file",null,own))
        assertEquals(false,PickedFiles.sharedUriAllowed("file","",own))
        assertEquals(false,PickedFiles.sharedUriAllowed("content","com.gora.mobile.files",own))
        assertEquals(false,PickedFiles.sharedUriAllowed("content","COM.GORA.MOBILE.FILES",own))
        assertEquals(false,PickedFiles.sharedUriAllowed("content",null,own))
        assertEquals(false,PickedFiles.sharedUriAllowed("https","example.com",own))
    }
}
