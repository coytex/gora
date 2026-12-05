package com.gora.mobile.update

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64

/**
 * The server's REAL answers (resources/updates-latest-server.json, made by scripts/fixtures/gen-updates-fixture.ts from the update-server branch:
 * a release published with the real gora-release CLI, then findLatest) go through the phone's whole read path: parseOffer, the Ed25519 check
 * with the key of that store, the manifest parser, the path-vs-manifest check, the server range and the build judgement.
 */
class UpdateServerContractTest {
    private val fixture = Json.parseToJsonElement(javaClass.getResourceAsStream("/updates-latest-server.json")!!.reader().readText()).jsonObject
    private val verifier = ManifestVerifier(Base64.getDecoder().decode(fixture["pubkey"]!!.jsonPrimitive.content))
    private fun answer(name: String) = fixture[name]!!

    @Test fun availableIsAnOfferThatVerifiesEndToEnd() {
        val offer = ClientUpdateSource.parseOffer(answer("available"))!!
        verifier.verify(offer.manifestBytes, offer.signature)
        val m = UpdateManifestParser.parse(offer.manifestBytes)
        assertEquals("android-arm64", m.product); assertEquals("beta", m.channel); assertEquals(2000041L, m.build); assertEquals("gora-mobile-2.0.0-beta.39.apk", m.artifact)
        assertEquals(listOf("Автообновление"), m.notesRu); assertEquals(listOf("Auto-update"), m.notesEn)
        assertTrue(UpdateManifestParser.pathMatchesManifest(offer.downloadPath, m))
        assertEquals("0.0.114", offer.serverVersion); assertTrue(UpdateRules.serverCompatible(m, offer.serverVersion))
        assertEquals("updates/android-arm64/beta/2.0.0-beta.39-2000041/gora-mobile-2.0.0-beta.39.apk", offer.downloadPath)
        assertEquals(UpdateRules.Verdict.AVAILABLE, UpdateRules.judge(m, "2.0.0-beta.38", 2000039, "android-arm64", "beta"))
    }
    @Test fun aNewerBuildOfTheInstalledVersionIsOfferedAndTheNewestBuildIsUpToDate() {
        val newer = ClientUpdateSource.parseOffer(answer("newerBuildOfTheInstalledVersion"))!!
        val m = UpdateManifestParser.parse(newer.manifestBytes)
        assertEquals("2.0.0-beta.39", m.version); assertEquals(2000041L, m.build)
        assertEquals(UpdateRules.Verdict.AVAILABLE, UpdateRules.judge(m, "2.0.0-beta.39", 2000040, "android-arm64", "beta"))
        assertEquals(UpdateRules.Verdict.UP_TO_DATE, UpdateRules.judge(m, "2.0.0-beta.39", 2000041, "android-arm64", "beta"))
        assertNull(ClientUpdateSource.parseOffer(answer("upToDate")))
    }
    @Test fun aTamperedManifestFailsTheServersRealSignature() {
        val offer = ClientUpdateSource.parseOffer(answer("available"))!!
        val tampered = String(offer.manifestBytes, Charsets.UTF_8).replace("\"size\": 4096", "\"size\": 4097").toByteArray()
        try { verifier.verify(tampered, offer.signature); fail("accepted a tampered manifest") } catch (f: com.gora.mobile.live.ProtocolFailure) { assertEquals("UPDATE_SIGNATURE_BAD", f.code) }
    }
    @Test fun noReleaseUpToDateBlockedAndUnavailableAreAllNothingNewerNotErrors() {
        for (name in listOf("noRelease", "upToDate", "blocked", "unavailable")) assertNull(name, ClientUpdateSource.parseOffer(answer(name)))
    }
    @Test fun theBlockedAnswersRangeExcludesThatServer() {
        val blocked = answer("blocked").jsonObject
        assertEquals("1.0.0", blocked["serverVersion"]!!.jsonPrimitive.content)
        val m = UpdateManifestParser.parse(blocked["release"]!!.jsonObject["manifestText"]!!.jsonPrimitive.content.toByteArray())
        assertFalse(UpdateRules.serverCompatible(m, "1.0.0"))
    }
    @Test fun semverOrder() {
        assertEquals(-1, UpdateRules.compareVersions("2.0.0-beta.9", "2.0.0-beta.10")); assertEquals(-1, UpdateRules.compareVersions("2.0.0-beta.10", "2.0.0"))
        assertEquals(0, UpdateRules.compareVersions("0.0.114", "0.0.114")); assertEquals(1, UpdateRules.compareVersions("0.1.0", "0.0.999")); assertNull(UpdateRules.compareVersions("x", "1.0.0"))
    }
}
