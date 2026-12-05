/** Downloads a plugin archive: HTTPS only, public addresses only (every hop), at most 5 MB, 30 s; the content is judged by its bytes. */
import { createHash } from "node:crypto"
import { EXT_LIMITS } from "../../../../shared/plugin-ext"
import { fetchBytes, NetError, type NetOptions } from "../hub/net"
import { ExtError } from "./errors"
import { ZipError } from "./safe-zip"

export async function fetchPluginZip(url: string, net: NetOptions = {}): Promise<{ bytes: Buffer; sha256: string; url: string }> {
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new ZipError("not_zip", "not a URL") }
  // https only; plain http is refused by the net layer unless a test names the host.
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new ZipError("not_zip", "https only")
  if (parsed.username || parsed.password) throw new ZipError("not_zip", "credentials in the address")
  try {
    const got = await fetchBytes(parsed.toString(), { maxBytes: EXT_LIMITS.archiveBytes, timeoutMs: 30_000, maxRedirects: 3, net })
    // Content-Type is ignored: servers label archives however they like; the magic bytes decide.
    if (got.bytes.length < 4 || got.bytes[0] !== 0x50 || got.bytes[1] !== 0x4b) throw new ZipError("not_zip", "no PK header")
    return { bytes: got.bytes, sha256: createHash("sha256").update(got.bytes).digest("hex"), url: got.url }
  } catch (error) {
    if (error instanceof ZipError) throw error
    if (error instanceof NetError) {
      if (error.reason === "private_host") throw new ExtError("private_host")
      if (error.reason === "too_large") throw new ZipError("too_large", "archive")
    }
    throw new ZipError("not_zip", error instanceof Error ? error.message : "download failed")
  }
}
