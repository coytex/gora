package com.gora.mobile.native

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GalleryNameTest {
    @Test fun theBytesDecideTheTypeBeforeTheName() {assertEquals("image/png",GalleryName.mime("image/png","image/jpeg"))}
    @Test fun aNameWithAPictureTypeIsEnoughWhenTheBytesSayNothing() {assertEquals("image/webp",GalleryName.mime(null,"image/webp"))}
    @Test fun somethingThatIsNotAPictureIsRefused() {assertNull(GalleryName.mime("text/plain","application/pdf"))}
    @Test fun aNameWithoutAnExtensionGetsTheOneOfItsType() {assertEquals("Снимок.png",GalleryName.fileName("Снимок","image/png"))}
    @Test fun aWrongExtensionIsReplaced() {assertEquals("shot.jpg",GalleryName.fileName("shot.png","image/jpeg"))}
    @Test fun jpegAndJpgAreTheSame() {assertEquals("photo.jpeg",GalleryName.fileName("photo.jpeg","image/jpeg"))}
    @Test fun aDotFileKeepsItsName() {assertEquals(".hidden.png",GalleryName.fileName(".hidden","image/png"))}
}
