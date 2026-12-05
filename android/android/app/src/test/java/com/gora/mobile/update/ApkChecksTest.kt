package com.gora.mobile.update

import com.gora.mobile.live.ProtocolFailure
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class FakeInspector(var apk: ApkFacts?, var own: ApkFacts) : ApkInspector {
    override val ownPackage = "com.gora.mobile"
    override fun inspect(file: File) = apk
    override fun installed() = own
}

class ApkChecksTest {
    @get:Rule val tmp = TemporaryFolder()
    private val cert = "5757ec89" + "0".repeat(48) + "4a5e"
    private val own = ApkFacts("com.gora.mobile", 2000039, listOf(cert), false)
    private fun newer(build: Long = 2000040, pkg: String = "com.gora.mobile", signers: List<String> = listOf(cert), multiple: Boolean = false) = ApkFacts(pkg, build, signers, multiple)
    private fun file(content: String = "apk-bytes") = tmp.newFile().also { it.writeText(content) }
    private fun manifestFor(f: File, build: Long = 2000040, size: Long = f.length(), sha: String = ApkChecks.sha256(f)) =
        UpdateManifest("android-arm64", "beta", "2.0.0-beta.39", build, sha, size, null, null, null, emptyList(), emptyList())
    private fun code(f: File, m: UpdateManifest, i: ApkInspector): String? = try { ApkChecks.verify(f, m, i); null } catch (e: ProtocolFailure) { e.code }

    @Test fun acceptsAnApkWithTheInstalledAppsSigner() { val f = file(); assertNull(code(f, manifestFor(f), FakeInspector(newer(), own))) }
    @Test fun refusesAWrongSizeOrHash() {
        val f = file()
        assertEquals("UPDATE_CORRUPT", code(f, manifestFor(f, size = f.length() + 1), FakeInspector(newer(), own)))
        assertEquals("UPDATE_CORRUPT", code(f, manifestFor(f, sha = "0".repeat(64)), FakeInspector(newer(), own)))
        assertEquals("UPDATE_CORRUPT", code(File(tmp.root, "missing"), manifestFor(f), FakeInspector(newer(), own)))
    }
    @Test fun refusesAnUnparseableApk() { val f = file(); assertEquals("UPDATE_CORRUPT", code(f, manifestFor(f), FakeInspector(null, own))) }
    @Test fun refusesAnotherSignerOtherPackageOrMultipleSigners() {
        val f = file()
        assertEquals("UPDATE_CERT_MISMATCH", code(f, manifestFor(f), FakeInspector(newer(signers = listOf("ab".repeat(32))), own)))
        assertEquals("UPDATE_CERT_MISMATCH", code(f, manifestFor(f), FakeInspector(newer(signers = listOf(cert, "ab".repeat(32))), own)))
        assertEquals("UPDATE_CERT_MISMATCH", code(f, manifestFor(f), FakeInspector(newer(signers = emptyList()), own)))
        assertEquals("UPDATE_CERT_MISMATCH", code(f, manifestFor(f), FakeInspector(newer(pkg = "evil.app"), own)))
        assertEquals("UPDATE_CERT_MISMATCH", code(f, manifestFor(f), FakeInspector(newer(multiple = true), own)))
    }
    @Test fun refusesDowngradesAndABuildTheManifestDidNotPromise() {
        val f = file()
        assertEquals("UPDATE_DOWNGRADE", code(f, manifestFor(f, build = 2000039), FakeInspector(newer(build = 2000039), own)))
        assertEquals("UPDATE_DOWNGRADE", code(f, manifestFor(f, build = 2000010), FakeInspector(newer(build = 2000010), own)))
        assertEquals("UPDATE_CORRUPT", code(f, manifestFor(f, build = 2000040), FakeInspector(newer(build = 2000041), own)))
    }
}
