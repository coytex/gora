package com.gora.mobile.native.media

import org.junit.Assert.*
import org.junit.Test
import java.io.File

class PlaybackAccessTest {
    @Test fun onlyTheSamePackageAndUidIsOwn() {
        assertTrue(PlaybackAccess.isOwn("com.gora.mobile", "com.gora.mobile", 10_100, 10_100))
        assertFalse(PlaybackAccess.isOwn("com.evil", "com.gora.mobile", 10_200, 10_100))
        assertFalse("a spoofed package name from another uid", PlaybackAccess.isOwn("com.gora.mobile", "com.gora.mobile", 10_200, 10_100))
    }
    @Test fun foreignControllersAreRefusedSystemOnesAccepted() {
        assertFalse(PlaybackAccess.mayConnect(own = false, trusted = false, notificationController = false))
        assertTrue(PlaybackAccess.mayConnect(own = true, trusted = false, notificationController = false))
        assertTrue(PlaybackAccess.mayConnect(own = false, trusted = true, notificationController = false))
        assertTrue(PlaybackAccess.mayConnect(own = false, trusted = false, notificationController = true))
    }
    @Test fun onlyOwnUiQueuesItems() {
        assertTrue(PlaybackAccess.mayAddItems(true))
        assertFalse(PlaybackAccess.mayAddItems(false))
    }
    @Test fun theManifestDoesNotExportThePlaybackService() {
        val manifest = listOf("src/main/AndroidManifest.xml", "app/src/main/AndroidManifest.xml").map { File(it) }.first { it.exists() }.readText()
        val tag = Regex("<service[^>]*PlaybackService[^>]*>").find(manifest)!!.value
        assertTrue(tag, tag.contains("android:exported=\"false\""))
    }
}
