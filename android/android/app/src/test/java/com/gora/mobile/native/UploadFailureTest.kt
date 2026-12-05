package com.gora.mobile.native

import org.junit.Assert.assertEquals
import org.junit.Test

class UploadFailureTest {
    @Test fun aRefusedSizeCarriesTheServersLimit() {assertEquals("HTTP_413:2147483648",UploadFailure.code(413,"""{"error":"too_large","message":"x","max":2147483648}"""))}
    @Test fun aRefusalWithoutANumberIsPlain() {assertEquals("HTTP_413",UploadFailure.code(413,"""{"error":"too_large"}"""))}
    @Test fun aBodyThatIsNotJsonIsPlain() {assertEquals("HTTP_413",UploadFailure.code(413,"<html>"))}
    @Test fun otherStatusesKeepTheirCode() {assertEquals("HTTP_500",UploadFailure.code(500,"""{"max":5}"""))}
}
