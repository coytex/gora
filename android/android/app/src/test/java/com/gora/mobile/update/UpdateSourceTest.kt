package com.gora.mobile.update

import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64

/** parseOffer against the shared server contract (status / release.manifestText / release.artifactPath / serverVersion). */
class UpdateSourceTest {
    private fun parse(text: String) = ClientUpdateSource.parseOffer(Json.parseToJsonElement(text))
    private fun code(text: String): String? = try { parse(text); null } catch (f: ProtocolFailure) { f.code }
    private val sig = Base64.getEncoder().encodeToString(ByteArray(64) { it.toByte() })
    private val manifestText = """{"product":"android-arm64","build":1}"""
    private fun release(extra: String = "") = """{"manifest":{"product":"android-arm64"},"manifestText":${JsonPrimitive(manifestText)},"signature":"$sig","artifactPath":"/updates/android-arm64/beta/2.0.0-beta.39-2000040/gora.apk"$extra}"""
    private fun answer(status: String, release: String? = release()) = """{"status":"$status","channel":"beta","serverVersion":"0.0.114"${if (release != null) ""","release":$release""" else ""}}"""

    @Test fun everyStatusButAvailableMeansNothingNewer() {
        for (status in listOf("up-to-date", "none", "blocked", "unavailable")) { assertNull(status, parse(answer(status))); assertNull(status, parse(answer(status, null))) }
        assertNull(parse(answer("available", null)))
    }
    @Test fun readsTheSignedTextTheArtifactPathAndTheServerVersion() {
        val o = parse(answer("available"))!!
        assertEquals(manifestText, String(o.manifestBytes, Charsets.UTF_8)); assertEquals(64, o.signature.size)
        assertEquals("updates/android-arm64/beta/2.0.0-beta.39-2000040/gora.apk", o.downloadPath); assertEquals("0.0.114", o.serverVersion)
    }
    @Test fun onlyManifestTextIsTheSignedText() {
        assertEquals("UPDATE_MANIFEST_INVALID", code(answer("available", """{"manifestJson":${JsonPrimitive(manifestText)},"signature":"$sig","artifactPath":"updates/a/b/c/d"}""")))
    }
    @Test fun theParsedObjectIsNeverTrustedInPlaceOfTheSignedText() {
        assertEquals("UPDATE_MANIFEST_INVALID", code(answer("available", """{"manifest":{"product":"x"},"signature":"$sig","artifactPath":"updates/a/b/c/d"}""")))
    }
    @Test fun refusesMalformedAnswers() {
        assertEquals("UPDATE_MANIFEST_INVALID", code("[]")); assertEquals("UPDATE_MANIFEST_INVALID", code("null")); assertEquals("UPDATE_MANIFEST_INVALID", code("{}"))
        assertEquals("UPDATE_MANIFEST_INVALID", code("""{"available":false}"""))      // the old shape: no status
        assertEquals("UPDATE_SIGNATURE_BAD", code(answer("available", """{"manifestText":"{}","artifactPath":"updates/a/b/c/d"}""")))
        assertEquals("UPDATE_MANIFEST_INVALID", code(answer("available", """{"manifestText":"{}","signature":"$sig"}""")))
        assertEquals("UPDATE_MANIFEST_INVALID", code(answer("available", """{"manifestText":"{}","signature":"$sig","artifactPath":"models/x/y"}""")))
        assertEquals("UPDATE_MANIFEST_INVALID", code(answer("available", """{"manifestText":"{}","signature":"$sig","artifactPath":"releases/a/b/c/d"}""")))
        assertEquals("UPDATE_MANIFEST_INVALID", code(answer("available", """{"manifestText":"{}","signature":"$sig","artifactPath":"updates/../a/b/c"}""")))
    }
}
