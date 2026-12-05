package com.gora.mobile.update

import android.content.Context
import android.content.pm.PackageManager
import com.gora.mobile.live.ProtocolFailure
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.io.File
import java.security.MessageDigest
import java.util.Base64

/**
 * Detached Ed25519 check of the exact manifest bytes against the release public key pinned in the app (BuildConfig.GORA_UPDATE_PUBKEY).
 * BouncyCastle's lightweight API, like the SSH identity: JCA Ed25519 exists only from API 33 and minSdk is 29.
 */
class ManifestVerifier(publicKey: ByteArray?) {
    private val key: Ed25519PublicKeyParameters? = publicKey?.takeIf { it.size == 32 }?.let { Ed25519PublicKeyParameters(it, 0) }
    val configured get() = key != null

    fun verify(manifest: ByteArray, signature: ByteArray) {
        val pub = key ?: throw ProtocolFailure("UPDATE_KEY_MISSING")
        val ok = signature.size == 64 && try {
            Ed25519Signer().run { init(false, pub); update(manifest, 0, manifest.size); verifySignature(signature) }
        } catch (_: Exception) { false }
        if (!ok) throw ProtocolFailure("UPDATE_SIGNATURE_BAD")
    }

    companion object {
        /** The key as baked in the build: base64 of the raw 32 bytes (the build script accepts PEM/SPKI/base64 files and normalises). */
        fun fromBuildConfig(encoded: String): ManifestVerifier = ManifestVerifier(decodeKey(encoded))
        fun decodeKey(encoded: String): ByteArray? = try { Base64.getDecoder().decode(encoded.trim()).takeIf { it.size == 32 } } catch (_: Exception) { null }
        /** Signature text from the server: base64 (standard or URL-safe) or 128 hex characters. */
        fun decodeSignature(text: String): ByteArray {
            val t = text.trim()
            return try {
                if (t.matches(Regex("[0-9a-fA-F]{128}"))) t.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
                else if (t.contains('-') || t.contains('_')) Base64.getUrlDecoder().decode(t) else Base64.getDecoder().decode(t)
            } catch (_: Exception) { throw ProtocolFailure("UPDATE_SIGNATURE_BAD") }
        }
    }
}

/** What the package manager says about an APK file (or the installed app): name, versionCode and the SHA-256 of every signing certificate. */
data class ApkFacts(val packageName: String, val versionCode: Long, val signers: List<String>, val multipleSigners: Boolean)

interface ApkInspector {
    val ownPackage: String
    /** Null when the file is not a parseable APK. */
    fun inspect(file: File): ApkFacts?
    fun installed(): ApkFacts
}

object ApkChecks {
    fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256"); val buffer = ByteArray(64 * 1024)
        file.inputStream().use { input -> while (true) { val n = input.read(buffer); if (n < 0) break; digest.update(buffer, 0, n) } }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /**
     * Everything that must hold before an APK is handed to the installer, in the cheap-to-expensive order. Failures:
     * UPDATE_CORRUPT (size/hash/unparseable, the file is useless), UPDATE_CERT_MISMATCH (other package or signer: refused),
     * UPDATE_DOWNGRADE (not newer than the installed app). Android's installer enforces the same signer rule as a last backstop.
     */
    fun verify(file: File, manifest: UpdateManifest, inspector: ApkInspector, hash: (File) -> String = ::sha256) {
        if (!file.isFile || file.length() != manifest.size) throw ProtocolFailure("UPDATE_CORRUPT")
        if (hash(file) != manifest.sha256) throw ProtocolFailure("UPDATE_CORRUPT")
        val apk = inspector.inspect(file) ?: throw ProtocolFailure("UPDATE_CORRUPT")
        val own = inspector.installed()
        if (apk.packageName != inspector.ownPackage || apk.packageName != own.packageName) throw ProtocolFailure("UPDATE_CERT_MISMATCH")
        if (apk.versionCode != manifest.build) throw ProtocolFailure("UPDATE_CORRUPT")
        if (apk.versionCode <= own.versionCode) throw ProtocolFailure("UPDATE_DOWNGRADE")
        if (apk.multipleSigners || own.multipleSigners || apk.signers.isEmpty() || apk.signers.toSet() != own.signers.toSet()) throw ProtocolFailure("UPDATE_CERT_MISMATCH")
    }
}

class AndroidApkInspector(private val context: Context) : ApkInspector {
    override val ownPackage: String get() = context.packageName
    private fun facts(info: android.content.pm.PackageInfo?): ApkFacts? {
        info ?: return null
        val signing = info.signingInfo ?: return null
        val signers = signing.apkContentsSigners
            .map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { b -> "%02x".format(b) } }
        return ApkFacts(info.packageName, info.longVersionCode, signers, signing.hasMultipleSigners())
    }
    override fun inspect(file: File): ApkFacts? = try {
        facts(context.packageManager.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNING_CERTIFICATES))
    } catch (_: Exception) { null }
    override fun installed(): ApkFacts = facts(context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES))
        ?: throw ProtocolFailure("UPDATE_CERT_MISMATCH")

}
