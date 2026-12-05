/**
 * A small streaming .tar.gz writer and a defensive extractor for project
 * import («С этого Mac»). No shell and no third-party tar: the Mac writes
 * ustar entries (pax headers for long or non-ASCII names) and the server
 * reads them back under strict rules:
 *
 *  - paths are relative, posix, without `..` segments or NUL (an archive with
 *    an absolute or escaping path is refused as a whole);
 *  - regular files and directories are written with the server user's
 *    ownership (never the archive's uid/gid, like `tar --no-same-owner`) and
 *    modes 0644/0755 only; files are opened with O_NOFOLLOW;
 *  - symbolic links are created last, only with relative targets, and kept
 *    only if they resolve (realpath) inside the destination; hard links,
 *    devices and FIFOs are skipped;
 *  - entry count and unpacked bytes are capped (zip-bomb guard).
 */
import { once } from "node:events"
import { constants, createReadStream, createWriteStream } from "node:fs"
import { lstat, mkdir, open, readlink, realpath, symlink, unlink } from "node:fs/promises"
import { dirname, isAbsolute, join, posix, relative, sep } from "node:path"
import { pipeline } from "node:stream/promises"
import { createGunzip, createGzip, type Gzip } from "node:zlib"
import { ProjectCreateError } from "./errors"
import { tm } from "../i18n"

const BLOCK = 512

export type TarEntryKind = "file" | "dir" | "symlink"

export interface TarSourceEntry {
  /** Relative posix path inside the archive. */
  path: string
  kind: TarEntryKind
  /** Absolute path of the file on disk (kind file). */
  abs?: string
  size?: number
  /** Unix mode bits (only the executable bit survives extraction). */
  mode?: number
  mtimeMs?: number
  /** Symlink target as stored (kind symlink). */
  target?: string
}

// ── Writer ───────────────────────────────────────────────────────────────

function octal(value: number, width: number): string {
  return Math.max(0, Math.floor(value)).toString(8).padStart(width - 1, "0").slice(-(width - 1)) + "\0"
}

function writeString(header: Buffer, value: string, offset: number, width: number) {
  header.write(value.slice(0, width), offset, width, "ascii")
}

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  const bodyLength = Buffer.byteLength(body, "utf8")
  let length = bodyLength + 1
  while (String(length).length + bodyLength !== length) length = String(length).length + bodyLength
  return Buffer.from(`${length}${body}`, "utf8")
}

const isPlainAscii = (value: string) => /^[\x20-\x7e]*$/.test(value)
const MAX_OCTAL_SIZE = 0o77777777777

function rawHeader(fields: { name: string; mode: number; size: number; mtime: number; type: string; linkname?: string }): Buffer {
  const header = Buffer.alloc(BLOCK, 0)
  writeString(header, fields.name, 0, 100)
  header.write(octal(fields.mode, 8), 100, 8, "ascii")
  header.write(octal(0, 8), 108, 8, "ascii")
  header.write(octal(0, 8), 116, 8, "ascii")
  header.write(octal(Math.min(fields.size, MAX_OCTAL_SIZE), 12), 124, 12, "ascii")
  header.write(octal(fields.mtime, 12), 136, 12, "ascii")
  header.write("        ", 148, 8, "ascii")
  header.write(fields.type, 156, 1, "ascii")
  if (fields.linkname) writeString(header, fields.linkname, 157, 100)
  header.write("ustar\0", 257, 6, "ascii")
  header.write("00", 263, 2, "ascii")
  let sum = 0
  for (const byte of header) sum += byte
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii")
  return header
}

function entryHeaders(entry: { path: string; type: string; size: number; mode: number; mtime: number; linkname?: string }): Buffer[] {
  const records: Buffer[] = []
  if (!isPlainAscii(entry.path) || Buffer.byteLength(entry.path) > 100) records.push(paxRecord("path", entry.path))
  if (entry.linkname && (!isPlainAscii(entry.linkname) || Buffer.byteLength(entry.linkname) > 100)) records.push(paxRecord("linkpath", entry.linkname))
  if (entry.size > MAX_OCTAL_SIZE) records.push(paxRecord("size", String(entry.size)))
  const headers: Buffer[] = []
  if (records.length) {
    const body = Buffer.concat(records)
    headers.push(rawHeader({ name: "PaxHeader", mode: 0o644, size: body.length, mtime: entry.mtime, type: "x" }), body, padding(body.length))
  }
  const fallbackName = isPlainAscii(entry.path) ? entry.path : entry.path.replace(/[^\x20-\x7e]/g, "_")
  headers.push(rawHeader({ name: fallbackName, mode: entry.mode, size: entry.type === "0" ? entry.size : 0, mtime: entry.mtime, type: entry.type, linkname: entry.linkname }))
  return headers
}

function padding(size: number): Buffer {
  const rest = size % BLOCK
  return Buffer.alloc(rest === 0 ? 0 : BLOCK - rest, 0)
}

async function push(gzip: Gzip, chunk: Buffer) {
  if (chunk.length === 0) return
  if (!gzip.write(chunk)) await once(gzip, "drain")
}

export interface WriteProgress {
  entries: number
  bytes: number
}

/**
 * Write `entries` as a gzip-compressed tar to `outFile`. A file that shrinks
 * while it is read is padded with zeros, one that grows is cut at the size
 * recorded in its header, so the archive is always well-formed.
 */
export async function writeTarGz(
  entries: Iterable<TarSourceEntry>,
  outFile: string,
  options: { onProgress?: (progress: WriteProgress) => void; signal?: AbortSignal } = {},
): Promise<WriteProgress> {
  const gzip = createGzip({ level: 6 })
  const sink = createWriteStream(outFile, { mode: 0o600 })
  const finished = pipeline(gzip, sink)
  finished.catch(() => {})
  const progress: WriteProgress = { entries: 0, bytes: 0 }
  try {
    for (const entry of entries) {
      options.signal?.throwIfAborted()
      const mtime = Math.floor((entry.mtimeMs ?? Date.now()) / 1000)
      if (entry.kind === "dir") {
        for (const block of entryHeaders({ path: entry.path.replace(/\/*$/, "/"), type: "5", size: 0, mode: 0o755, mtime })) await push(gzip, block)
      } else if (entry.kind === "symlink") {
        for (const block of entryHeaders({ path: entry.path, type: "2", size: 0, mode: 0o777, mtime, linkname: entry.target ?? "" })) await push(gzip, block)
      } else {
        const size = entry.size ?? 0
        const mode = (entry.mode ?? 0o644) & 0o111 ? 0o755 : 0o644
        for (const block of entryHeaders({ path: entry.path, type: "0", size, mode, mtime })) await push(gzip, block)
        let written = 0
        if (size > 0) {
          for await (const chunk of createReadStream(entry.abs!, { end: size - 1 })) {
            const buffer = chunk as Buffer
            const part = buffer.length > size - written ? buffer.subarray(0, size - written) : buffer
            await push(gzip, part)
            written += part.length
            progress.bytes += part.length
          }
        }
        if (written < size) {
          await push(gzip, Buffer.alloc(size - written, 0))
          progress.bytes += size - written
        }
        await push(gzip, padding(size))
      }
      progress.entries += 1
      options.onProgress?.({ ...progress })
    }
    await push(gzip, Buffer.alloc(BLOCK * 2, 0))
    gzip.end()
    await finished
    return progress
  } catch (error) {
    gzip.destroy()
    sink.destroy()
    await finished.catch(() => {})
    throw error
  }
}

// ── Reader ───────────────────────────────────────────────────────────────

class ByteReader {
  private chunks: Buffer[] = []
  private length = 0
  private done = false
  private readonly iterator: AsyncIterator<Buffer>

  constructor(source: AsyncIterable<Buffer>) {
    this.iterator = source[Symbol.asyncIterator]()
  }

  private async fill(wanted: number): Promise<void> {
    while (this.length < wanted && !this.done) {
      const next = await this.iterator.next()
      if (next.done) {
        this.done = true
        break
      }
      const chunk = next.value as Buffer
      if (chunk.length) {
        this.chunks.push(chunk)
        this.length += chunk.length
      }
    }
  }

  private take(count: number): Buffer {
    const parts: Buffer[] = []
    let left = count
    while (left > 0) {
      const head = this.chunks[0]!
      if (head.length <= left) {
        parts.push(head)
        this.chunks.shift()
        left -= head.length
      } else {
        parts.push(head.subarray(0, left))
        this.chunks[0] = head.subarray(left)
        left = 0
      }
    }
    this.length -= count
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts, count)
  }

  /** Exactly `count` bytes, or null at a clean end of input before any byte. */
  async read(count: number): Promise<Buffer | null> {
    await this.fill(count)
    if (this.length === 0 && this.done) return null
    if (this.length < count) throw corrupt()
    return this.take(count)
  }

  /** `count` bytes as a sequence of chunks (file contents). */
  async *chunksOf(count: number): AsyncGenerator<Buffer> {
    let left = count
    while (left > 0) {
      if (this.length === 0) await this.fill(1)
      if (this.length === 0) throw corrupt()
      const piece = this.take(Math.min(left, this.chunks[0]!.length))
      left -= piece.length
      yield piece
    }
  }

  async skip(count: number): Promise<void> {
    for await (const _ of this.chunksOf(count)) { /* discard */ }
  }
}

const corrupt = () => new ProjectCreateError("BAD_REQUEST", tm("srvFiles.tar.corrupt"))

function cString(buffer: Buffer, offset: number, width: number): string {
  const slice = buffer.subarray(offset, offset + width)
  const end = slice.indexOf(0)
  return slice.subarray(0, end === -1 ? width : end).toString("utf8")
}

function parseNumber(buffer: Buffer, offset: number, width: number): number {
  const field = buffer.subarray(offset, offset + width)
  if (field[0]! & 0x80) {
    // GNU base-256 for values that do not fit in octal.
    let value = field[0]! & 0x7f
    for (let i = 1; i < field.length; i++) value = value * 256 + field[i]!
    return value
  }
  const text = field.toString("ascii").replace(/\0.*$/s, "").trim()
  if (!text) return 0
  if (!/^[0-7]+$/.test(text)) throw corrupt()
  return parseInt(text, 8)
}

function checksumMatches(header: Buffer): boolean {
  const stored = parseNumber(header, 148, 8)
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]!
  return sum === stored
}

function parsePax(body: Buffer): Record<string, string> {
  const result: Record<string, string> = {}
  let offset = 0
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset)
    if (space === -1) break
    const length = parseInt(body.subarray(offset, space).toString("ascii"), 10)
    if (!Number.isFinite(length) || length <= 0 || offset + length > body.length) throw corrupt()
    const record = body.subarray(space + 1, offset + length - 1).toString("utf8")
    const equals = record.indexOf("=")
    if (equals > 0) result[record.slice(0, equals)] = record.slice(equals + 1)
    offset += length
  }
  return result
}

const unsafePaths = () => new ProjectCreateError("BAD_REQUEST", tm("srvFiles.tar.unsafePaths"))

/** The entry's relative path, null for the root itself; throws on an unsafe path. */
export function safeEntryPath(raw: string): string | null {
  if (raw.includes("\0")) throw unsafePaths()
  let path = raw.replace(/^(\.\/)+/, "")
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) throw unsafePaths()
  path = path.replace(/\/+$/, "")
  if (path === "" || path === ".") return null
  const segments = path.split("/")
  if (segments.some((segment) => segment === "..")) throw unsafePaths()
  const normal = posix.normalize(path)
  if (normal.startsWith("../") || normal === ".." || posix.isAbsolute(normal)) throw unsafePaths()
  return normal === "." ? null : normal
}

function inside(root: string, candidate: string): boolean {
  if (candidate === root) return true
  const rel = relative(root, candidate)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export interface ExtractLimits {
  maxEntries: number
  maxBytes: number
}

export const DEFAULT_EXTRACT_LIMITS: ExtractLimits = { maxEntries: 500_000, maxBytes: 20 * 1024 * 1024 * 1024 }

export interface ExtractResult {
  files: number
  dirs: number
  symlinks: number
  skipped: number
  bytes: number
}

/**
 * Unpack a .tar.gz into `dest` (an existing, empty directory created by the
 * caller). Throws ProjectCreateError (Russian) for unsafe or corrupt
 * archives; the caller removes `dest` on failure.
 */
export async function extractTarGz(
  archive: string,
  dest: string,
  options: { limits?: Partial<ExtractLimits>; onProgress?: (result: ExtractResult) => void; signal?: AbortSignal } = {},
): Promise<ExtractResult> {
  const limits = { ...DEFAULT_EXTRACT_LIMITS, ...options.limits }
  const root = await realpath(dest)
  const result: ExtractResult = { files: 0, dirs: 0, symlinks: 0, skipped: 0, bytes: 0 }
  const verifiedDirs = new Set<string>([root])
  const links: Array<{ path: string; target: string }> = []

  const ensureParent = async (abs: string) => {
    const parent = dirname(abs)
    if (verifiedDirs.has(parent)) return
    await mkdir(parent, { recursive: true })
    const real = await realpath(parent)
    if (!inside(root, real)) throw unsafePaths()
    verifiedDirs.add(parent)
  }

  const gunzip = createGunzip()
  const source = createReadStream(archive)
  source.on("error", (error) => gunzip.destroy(error))
  source.pipe(gunzip)
  const reader = new ByteReader(gunzip as AsyncIterable<Buffer>)
  let pax: Record<string, string> = {}
  let longName: string | null = null
  let longLink: string | null = null
  let entries = 0

  try {
    for (;;) {
      options.signal?.throwIfAborted()
      const header = await reader.read(BLOCK)
      if (!header) break
      if (header.every((byte) => byte === 0)) break
      if (!checksumMatches(header)) throw corrupt()
      const type = String.fromCharCode(header[156]!) || "0"
      let size = parseNumber(header, 124, 12)
      if (pax.size && /^\d+$/.test(pax.size)) size = Number(pax.size)
      const padded = size + (size % BLOCK === 0 ? 0 : BLOCK - (size % BLOCK))

      if (type === "x" || type === "g" || type === "L" || type === "K") {
        if (size > 1024 * 1024) throw corrupt()
        const body = (await reader.read(padded)) ?? Buffer.alloc(0)
        const content = body.subarray(0, size)
        if (type === "x") pax = { ...pax, ...parsePax(content) }
        else if (type === "L") longName = cString(content, 0, content.length)
        else if (type === "K") longLink = cString(content, 0, content.length)
        continue
      }

      entries += 1
      if (entries > limits.maxEntries) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.zip.tooManyFiles"))
      const magic = header.subarray(257, 262).toString("ascii")
      const prefix = magic === "ustar" ? cString(header, 345, 155) : ""
      const baseName = cString(header, 0, 100)
      const name = pax.path ?? longName ?? (prefix ? `${prefix}/${baseName}` : baseName)
      const linkTarget = pax.linkpath ?? longLink ?? cString(header, 157, 100)
      const mode = parseNumber(header, 100, 8)
      pax = {}
      longName = null
      longLink = null

      const rel = safeEntryPath(name)
      const abs = rel ? join(root, ...rel.split("/")) : root

      if (type === "5") {
        if (rel) {
          await ensureParent(abs)
          await mkdir(abs, { recursive: true })
          if (!inside(root, await realpath(abs))) throw unsafePaths()
          verifiedDirs.add(abs)
          result.dirs += 1
        }
        await reader.skip(padded)
      } else if (type === "0" || type === "\0" || type === "7") {
        if (!rel) throw corrupt()
        result.bytes += size
        if (result.bytes > limits.maxBytes) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.tar.tooBig"))
        await ensureParent(abs)
        const handle = await open(abs, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, mode & 0o111 ? 0o755 : 0o644)
        try {
          for await (const chunk of reader.chunksOf(size)) await handle.write(chunk)
        } finally {
          await handle.close()
        }
        await reader.skip(padded - size)
        result.files += 1
      } else if (type === "2") {
        if (rel && linkTarget && !isAbsolute(linkTarget) && !linkTarget.includes("\0")) links.push({ path: abs, target: linkTarget })
        else result.skipped += 1
        await reader.skip(padded)
      } else {
        // Hard links, devices, FIFOs and unknown types are never recreated.
        result.skipped += 1
        await reader.skip(padded)
      }
      options.onProgress?.({ ...result })
    }

    // Links last, so no file above was ever written through one.
    for (const link of links) {
      options.signal?.throwIfAborted()
      try {
        await ensureParent(link.path)
        try {
          await lstat(link.path)
          result.skipped += 1
          continue
        } catch { /* free: create it */ }
        await symlink(link.target, link.path)
        let keep = false
        try {
          keep = inside(root, await realpath(link.path)) && (await readlink(link.path)) === link.target
        } catch {
          keep = false
        }
        if (keep) result.symlinks += 1
        else {
          await unlink(link.path).catch(() => {})
          result.skipped += 1
        }
      } catch (error) {
        if (error instanceof ProjectCreateError) throw error
        result.skipped += 1
      }
    }
    options.onProgress?.({ ...result })
    return result
  } catch (error) {
    if (error instanceof ProjectCreateError) throw error
    if ((error as { name?: string }).name === "AbortError") throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOSPC") throw new ProjectCreateError("INTERNAL_SERVER_ERROR", tm("srvFiles.create.noSpace"))
    if (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR" || code === "ELOOP") throw corrupt()
    if (code === "EACCES" || code === "EPERM") throw new ProjectCreateError("INTERNAL_SERVER_ERROR", tm("srvFiles.tar.noWritePermission"))
    throw corrupt()
  } finally {
    source.destroy()
    gunzip.destroy()
  }
}
