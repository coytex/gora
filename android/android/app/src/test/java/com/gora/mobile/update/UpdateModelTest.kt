package com.gora.mobile.update

import com.gora.mobile.live.ProtocolFailure
import org.junit.Assert.*
import org.junit.Test

class UpdateModelTest {
    private val sha = "a".repeat(64)
    private fun manifest(build: String = "2000040", extra: String = "", size: String = "123456", product: String = "android-arm64", channel: String = "beta", sha256: String = sha) =
        """{"product":"$product","channel":"$channel","version":"2.0.0-beta.39","build":$build,"sha256":"$sha256","size":$size,"minServerVersion":"0.0.114","publishedAt":"2026-11-11T10:00:00Z","notes":{"ru":["Новое"],"en":"One\nTwo"}$extra}"""
    private fun code(block: () -> Unit): String? = try { block(); null } catch (f: ProtocolFailure) { f.code }

    @Test fun parsesAGoodManifest() {
        val m = UpdateManifestParser.parse(manifest().toByteArray())
        assertEquals("android-arm64", m.product); assertEquals("beta", m.channel); assertEquals(2000040L, m.build)
        assertEquals(sha, m.sha256); assertEquals(123456L, m.size); assertEquals("0.0.114", m.minServerVersion)
        assertEquals(listOf("Новое"), m.notesRu); assertEquals(listOf("One", "Two"), m.notesEn)
    }
    @Test fun buildMayBeAStringOfDigits() { assertEquals(2000040L, UpdateManifestParser.parse(manifest(build = "\"2000040\"").toByteArray()).build) }
    @Test fun uppercaseShaIsNormalised() { assertEquals(sha, UpdateManifestParser.parse(manifest(sha256 = sha.uppercase()).toByteArray()).sha256) }
    @Test fun rejectsBrokenManifests() {
        for (bad in listOf("", "[]", "{", manifest(build = "0"), manifest(build = "-5"), manifest(build = "\"x\""), manifest(size = "0"), manifest(size = "999999999999"),
            manifest(sha256 = "abc"), manifest(product = "Android ARM"), manifest(channel = "../x"), """{"product":"android-arm64"}"""))
            assertEquals("manifest: $bad", "UPDATE_MANIFEST_INVALID", code { UpdateManifestParser.parse(bad.toByteArray()) })
    }
    @Test fun notesAreCapped() {
        val many = (1..40).joinToString(",") { "\"${"x".repeat(500)}\"" }
        val text = """{"product":"android-arm64","channel":"beta","version":"2.0.0-beta.39","build":2000040,"sha256":"$sha","size":10,"notes":{"ru":[$many]}}"""
        val m = UpdateManifestParser.parse(text.toByteArray())
        assertEquals(12, m.notesRu.size); assertEquals(240, m.notesRu[0].length); assertTrue(m.notesEn.isEmpty())
    }

    @Test fun downloadPathMustBeAPlainReleaseRoute() {
        assertEquals("updates/android-arm64/beta/2.0.0-beta.39-2000040/gora.apk", UpdateManifestParser.checkedDownloadPath("/updates/android-arm64/beta/2.0.0-beta.39-2000040/gora.apk"))
        assertEquals("updates/a/b+c/d", UpdateManifestParser.checkedDownloadPath("updates/a/b+c/d"))
        for (bad in listOf("releases/a/b", "", "updates", "updates/../x", "updates/a/../b", "models/x", "trpc/runtime.whoami", "updates//a", "updates/a b", "updates/a?x=1", "http://evil/updates/a", "updates/" + "a".repeat(300)))
            assertEquals("path: $bad", "UPDATE_MANIFEST_INVALID", code { UpdateManifestParser.checkedDownloadPath(bad) })
    }

    @Test fun onlyArm64PhonesHaveAProduct() {
        assertEquals("android-arm64", UpdateRules.productFor(listOf("arm64-v8a", "armeabi-v7a")))
        assertNull(UpdateRules.productFor(listOf("x86_64"))); assertNull(UpdateRules.productFor(listOf("armeabi-v7a"))); assertNull(UpdateRules.productFor(emptyList()))
    }
    @Test fun channelDefaultsFollowTheVersionName() {
        assertEquals("beta", UpdateRules.defaultChannel("2.0.0-beta.38")); assertEquals("stable", UpdateRules.defaultChannel("2.0.0"))
        assertEquals("beta", UpdateRules.validChannel("beta")); assertNull(UpdateRules.validChannel("nightly")); assertNull(UpdateRules.validChannel(null))
    }
    @Test fun neverDowngradesAndNeverOffersTheInstalledBuild() {
        val m = UpdateManifestParser.parse(manifest().toByteArray())
        assertEquals(UpdateRules.Verdict.AVAILABLE, UpdateRules.judge(m, "2.0.0-beta.38", 2000039, "android-arm64", "beta"))
        assertEquals(UpdateRules.Verdict.UP_TO_DATE, UpdateRules.judge(m, "2.0.0-beta.39", 2000040, "android-arm64", "beta"))
        assertEquals(UpdateRules.Verdict.UP_TO_DATE, UpdateRules.judge(m, "2.0.0-beta.39", 2000100, "android-arm64", "beta"))
    }
    @Test fun releasesAreOrderedByVersionThenBuildAndTheReleaseDirectoryIsVersionDashBuild() {
        val m = UpdateManifestParser.parse(manifest().toByteArray())
        // a lower version never wins by a higher versionCode; the same version with a higher build does
        assertEquals(UpdateRules.Verdict.UP_TO_DATE, UpdateRules.judge(m, "2.0.0-beta.40", 2000010, "android-arm64", "beta"))
        assertEquals(UpdateRules.Verdict.AVAILABLE, UpdateRules.judge(m, "2.0.0-beta.39", 2000039, "android-arm64", "beta"))
        assertTrue(UpdateManifestParser.pathMatchesManifest("updates/android-arm64/beta/2.0.0-beta.39-2000040/gora.apk", m))
        assertFalse(UpdateManifestParser.pathMatchesManifest("updates/android-arm64/beta/2.0.0-beta.39/gora.apk", m))
        assertFalse(UpdateManifestParser.pathMatchesManifest("updates/android-arm64/beta/2.0.0-beta.39-2000041/gora.apk", m))
    }
    @Test fun aManifestForAnotherProductOrChannelIsRefused() {
        val m = UpdateManifestParser.parse(manifest().toByteArray())
        assertEquals("UPDATE_MANIFEST_INVALID", code { UpdateRules.judge(m, "2.0.0-beta.38", 1, "android-arm64", "stable") })
        assertEquals("UPDATE_MANIFEST_INVALID", code { UpdateRules.judge(m, "2.0.0-beta.38", 1, "desktop-mac-arm64", "beta") })
    }
    @Test fun skippedVersionIsAnnouncedOnlyOnManualChecks() {
        assertFalse(UpdateRules.announce(5, 5, false)); assertTrue(UpdateRules.announce(5, 5, true)); assertTrue(UpdateRules.announce(6, 5, false)); assertTrue(UpdateRules.announce(5, 0, false))
    }
    @Test fun autoDownloadHonoursWifiOnly() {
        assertTrue(UpdateRules.autoDownload(true, true, false)); assertFalse(UpdateRules.autoDownload(true, true, true)); assertTrue(UpdateRules.autoDownload(true, false, true)); assertFalse(UpdateRules.autoDownload(false, false, false))
    }
    @Test fun checksAreThrottledPerTrigger() {
        val t = 100_000_000L
        assertTrue(UpdateRules.due("connect", 0, t)); assertFalse(UpdateRules.due("connect", t - 60_000, t)); assertTrue(UpdateRules.due("connect", t - 31 * 60_000, t))
        assertFalse(UpdateRules.due("resume", t - 30 * 60_000, t)); assertTrue(UpdateRules.due("resume", t - 61 * 60_000, t))
        assertTrue(UpdateRules.due("manual", t - 1, t)); assertTrue(UpdateRules.due("timer", t + 5, t)) // clock went back: check
        assertFalse(UpdateRules.due("timer", t - 3 * 3_600_000L, t)); assertTrue(UpdateRules.due("timer", t - 6 * 3_600_000L, t))
    }
    @Test fun installerStatusesMapToCodes() {
        assertNull(UpdateRules.installError(0)); assertNull(UpdateRules.installError(-1)); assertNull(UpdateRules.installError(3))
        assertEquals("UPDATE_INSTALL_BLOCKED", UpdateRules.installError(2)); assertEquals("UPDATE_NO_SPACE", UpdateRules.installError(6))
        assertEquals("UPDATE_DOWNGRADE", UpdateRules.installError(7)); assertEquals("UPDATE_INSTALL_FAILED", UpdateRules.installError(4))
    }
}
