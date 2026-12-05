package com.gora.mobile.update

import com.gora.mobile.live.OwnerClient
import com.gora.mobile.live.ProtocolFailure
import kotlinx.serialization.json.*
import java.io.OutputStream

/**
 * The phone's side of `updates.latest` ({product, channel, currentVersion, currentBuild}) and the authenticated Range download route,
 * both through the device token on the existing tunnel. A server without the procedure (404) is UPDATE_UNAVAILABLE.
 */
class ClientUpdateSource(private val client: OwnerClient) : UpdateSource {
    override fun latest(product: String, channel: String, currentVersion: String, currentBuild: Long): UpdateOffer? {
        val input = buildJsonObject { put("product", product); put("channel", channel); put("currentVersion", currentVersion); put("currentBuild", currentBuild) }
        val reply = try { client.call("updates.latest", input, false) } catch (failure: ProtocolFailure) {
            throw if (failure.code == "HTTP_404" || failure.code == "HTTP_400") ProtocolFailure("UPDATE_UNAVAILABLE") else failure
        }
        return parseOffer(reply)
    }
    override fun fetch(path: String, offset: Long, sink: (Boolean) -> OutputStream, cancelled: () -> Boolean, progress: (Long, Long) -> Unit): Long =
        client.updateStream(path, offset, sink, cancelled, progress)

    companion object {
        /**
         * The server's reply (gora src/main/lib/updates/service.ts LatestAnswer, shared contract):
         * `{status: "available"|"up-to-date"|"blocked"|"none"|"unavailable", channel, serverVersion, release?: {manifestText, signature, artifactPath, ...}}`.
         * Only `available` with a release is an offer; every other status (or no release) means nothing newer. `release.manifestText` is the exact
         * signed text; the object `release.manifest` is never trusted or read.
         */
        fun parseOffer(reply: JsonElement): UpdateOffer? {
            val top = reply as? JsonObject ?: throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
            val status = (top["status"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
            if (status != "available") return null
            val node = top["release"] as? JsonObject ?: return null
            fun str(vararg names: String): String? = names.firstNotNullOfOrNull { n -> (node[n] as? JsonPrimitive)?.takeIf { it.isString }?.content }
            val manifest = str("manifestText") ?: throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
            val signature = str("signature") ?: throw ProtocolFailure("UPDATE_SIGNATURE_BAD")
            val download = str("artifactPath") ?: throw ProtocolFailure("UPDATE_MANIFEST_INVALID")
            val serverVersion = (top["serverVersion"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.take(64)
            return UpdateOffer(manifest.toByteArray(Charsets.UTF_8), ManifestVerifier.decodeSignature(signature), UpdateManifestParser.checkedDownloadPath(download), serverVersion)
        }
    }
}
