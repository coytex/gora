/**
 * Reads a plugin archive in memory with hard limits. The central directory is parsed first (names, sizes, flags, modes), so an
 * archive is refused from its declared contents before one byte is inflated; the bytes are then counted while they inflate,
 * because a declared size can lie. Nothing is ever written by this module: the caller gets a map of normalized path to bytes.
 *
 * Refused: absolute paths, `..`, backslashes, control characters, drive letters, symbolic links, duplicate or case-colliding
 * names, encrypted entries, too many entries, too big a file or total, a compression ratio over the limit.
 */
import JSZip from "jszip"
import { EXT_LIMITS } from "../../../../shared/plugin-ext"

export class ZipError extends Error {
  constructor(readonly reason: "not_zip" | "too_large" | "unsafe_archive", detail = "") {
    super(detail ? `${reason}: ${detail}` : reason)
    this.name = "ZipError"
  }
}

interface CdEntry { name: string; flags: number; method: number; compressed: number; size: number; madeBy: number; external: number }

const SIG_EOCD = 0x06054b50
const SIG_CD = 0x02014b50

function readCentralDirectory(buf: Buffer): CdEntry[] {
  if (buf.length < 22 || (buf.readUInt32LE(0) !== 0x04034b50 && buf.readUInt32LE(0) !== SIG_EOCD)) throw new ZipError("not_zip", "no local header")
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) { eocd = i; break }
  }
  if (eocd < 0) throw new ZipError("not_zip", "no end of central directory")
  const total = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  // Zip64 is not needed for an archive of 5 MB, and it hides sizes from this check.
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50) throw new ZipError("unsafe_archive", "zip64")
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError("unsafe_archive", "zip64")
  if (total > EXT_LIMITS.entries) throw new ZipError("unsafe_archive", `more than ${EXT_LIMITS.entries} entries`)
  if (cdOffset + cdSize > eocd) throw new ZipError("not_zip", "bad central directory")
  const entries: CdEntry[] = []
  let at = cdOffset
  for (let n = 0; n < total; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== SIG_CD) throw new ZipError("not_zip", "bad central directory entry")
    const nameLen = buf.readUInt16LE(at + 28), extraLen = buf.readUInt16LE(at + 30), commentLen = buf.readUInt16LE(at + 32)
    if (at + 46 + nameLen > buf.length) throw new ZipError("not_zip", "bad central directory entry")
    entries.push({
      name: buf.subarray(at + 46, at + 46 + nameLen).toString("utf8"),
      flags: buf.readUInt16LE(at + 8), method: buf.readUInt16LE(at + 10),
      compressed: buf.readUInt32LE(at + 20), size: buf.readUInt32LE(at + 24),
      madeBy: buf.readUInt16LE(at + 4), external: buf.readUInt32LE(at + 38),
    })
    at += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

/** The normalized relative path of an entry, or throws. A trailing slash marks a folder (returned with it). */
export function checkEntryName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new ZipError("unsafe_archive", "control character in a name")
  if (raw.includes("\\")) throw new ZipError("unsafe_archive", "backslash in a name")
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) throw new ZipError("unsafe_archive", "absolute path")
  const parts = raw.split("/")
  const isDir = raw.endsWith("/")
  const segments = isDir ? parts.slice(0, -1) : parts
  if (!segments.length || segments.some((part) => part === "" || part === "." || part === "..")) throw new ZipError("unsafe_archive", "path segment")
  if (raw.length > 240 || segments.some((part) => part.length > 120)) throw new ZipError("unsafe_archive", "name too long")
  return segments.join("/") + (isDir ? "/" : "")
}

async function inflateCounted(zip: JSZip, name: string, limit: number): Promise<Buffer> {
  const entry = zip.file(name)
  if (!entry) throw new ZipError("not_zip", "entry vanished")
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    const stream = entry.nodeStream("nodebuffer")
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) { stream.pause(); reject(new ZipError("unsafe_archive", `${name} is larger than it says`)); return }
      chunks.push(chunk)
    })
    stream.on("end", () => resolve(Buffer.concat(chunks)))
    stream.on("error", () => reject(new ZipError("not_zip", `${name} cannot be read`)))
  })
}

/** Normalized path -> bytes of every file of the archive (folders are dropped). */
export async function readZipSafe(buf: Buffer): Promise<Map<string, Buffer>> {
  if (buf.length > EXT_LIMITS.archiveBytes) throw new ZipError("too_large", "archive")
  const cd = readCentralDirectory(buf)
  const seen = new Set<string>(), seenLower = new Set<string>()
  let declaredTotal = 0
  const files: CdEntry[] = []
  for (const entry of cd) {
    const name = checkEntryName(entry.name)
    if (entry.flags & 1) throw new ZipError("unsafe_archive", "encrypted entry")
    // Unix madeBy (3): the high 16 bits of the external attributes are the mode.
    if ((entry.madeBy >> 8) === 3) {
      const mode = (entry.external >>> 16) & 0xffff
      const type = mode & 0o170000
      if (type === 0o120000) throw new ZipError("unsafe_archive", "symbolic link")
      if (type !== 0 && type !== 0o100000 && type !== 0o040000) throw new ZipError("unsafe_archive", "special file")
    }
    if (seen.has(name) || seenLower.has(name.toLowerCase())) throw new ZipError("unsafe_archive", "duplicate name")
    seen.add(name); seenLower.add(name.toLowerCase())
    if (name.endsWith("/")) continue
    if (entry.size > EXT_LIMITS.fileBytes) throw new ZipError("too_large", name)
    if (entry.compressed > 0 && entry.size > 4096 && entry.size / entry.compressed > EXT_LIMITS.ratio) throw new ZipError("unsafe_archive", "compression ratio")
    declaredTotal += entry.size
    if (declaredTotal > EXT_LIMITS.totalBytes) throw new ZipError("too_large", "total size")
    files.push({ ...entry, name })
  }
  let zip: JSZip
  try { zip = await JSZip.loadAsync(buf, { checkCRC32: true, createFolders: false }) } catch { throw new ZipError("not_zip", "unreadable") }
  const out = new Map<string, Buffer>()
  let actual = 0
  for (const entry of files) {
    const bytes = await inflateCounted(zip, entry.name, Math.min(EXT_LIMITS.fileBytes, entry.size))
    actual += bytes.length
    if (actual > EXT_LIMITS.totalBytes) throw new ZipError("too_large", "total size")
    out.set(entry.name, bytes)
  }
  return out
}
