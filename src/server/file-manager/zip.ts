/**
 * Minimal ZIP writer and reader for the file manager (no dependency).
 *
 * Writer: streaming, entries are written one after another with a data
 * descriptor (sizes and CRC follow the data), deflate or stored, UTF-8 names,
 * ZIP64 records when a size, an offset or the entry count needs them. The
 * output is a plain Node `Writable` sink (an HTTP response or a file).
 *
 * Reader: parses the central directory (ZIP64 aware) of a file on disk and
 * streams single entries out through inflate, verifying the CRC and never
 * producing more bytes than the entry declares (zip-bomb guard). It does not
 * decide where an entry may go: callers validate names (`safeEntryPath`).
 */
import { createReadStream, type ReadStream } from "node:fs"
import { open } from "node:fs/promises"
import { Transform, type Readable, type Writable } from "node:stream"
import * as zlib from "node:zlib"
import { tm } from "../../main/lib/i18n"

// ---------------------------------------------------------------- CRC-32

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()
const nativeCrc = (zlib as unknown as { crc32?: (data: Uint8Array, value?: number) => number }).crc32

/** CRC-32 (IEEE) of `data`, continuing from `previous`. */
export function crc32(data: Uint8Array, previous = 0): number {
  if (nativeCrc) return nativeCrc(data, previous) >>> 0
  let c = ~previous
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)
  return ~c >>> 0
}

// ---------------------------------------------------------------- writer

const U32 = 0xffffffff
const U16 = 0xffff

function dosDateTime(ms: number): { time: number; date: number } {
  const d = new Date(ms)
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107)
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

/** Types already compressed: stored, not deflated (saves CPU, same size). */
const STORED_EXT = /\.(jpe?g|png|gif|webp|heic|heif|avif|mp4|m4v|mov|mkv|webm|avi|mp3|m4a|aac|ogg|opus|flac|zip|gz|tgz|bz2|xz|7z|rar|zst|docx|xlsx|pptx|odt|ods|odp|epub|jar|apk|pdf)$/i

interface CentralRecord { name: Buffer; crc: number; compressed: number; size: number; offset: number; method: number; time: number; date: number; dir: boolean; mode: number }

export interface ZipWriter {
  /** Add a file from a readable stream (its bytes are read once); `size` is the expected length (ZIP64 when it nears 4 GiB). */
  addFile(name: string, source: Readable, options: { size: number; mtimeMs?: number; mode?: number; store?: boolean }): Promise<void>
  /** Add an (empty) directory entry; `name` without the trailing slash. */
  addDirectory(name: string, options?: { mtimeMs?: number }): Promise<void>
  /** Write the central directory; the sink is ended. */
  finish(): Promise<void>
  /** Bytes written so far. */
  readonly written: number
}

export function createZipWriter(sink: Writable, options: { level?: number; signal?: AbortSignal } = {}): ZipWriter {
  let offset = 0
  const central: CentralRecord[] = []
  const level = options.level ?? 6

  function write(chunk: Buffer): Promise<void> {
    options.signal?.throwIfAborted()
    offset += chunk.length
    if (sink.write(chunk)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = () => { sink.off("drain", done); sink.off("close", closed); sink.off("error", failed); resolve() }
      const closed = () => { sink.off("drain", done); sink.off("error", failed); reject(new Error("closed")) }
      const failed = (error: Error) => { sink.off("drain", done); sink.off("close", closed); reject(error) }
      sink.once("drain", done); sink.once("close", closed); sink.once("error", failed)
    })
  }

  function localHeader(name: Buffer, method: number, time: number, date: number, zip64: boolean, descriptor: boolean): Buffer {
    const extra = zip64 ? Buffer.alloc(20) : Buffer.alloc(0)
    if (zip64) { extra.writeUInt16LE(0x0001, 0); extra.writeUInt16LE(16, 2) /* sizes follow in the descriptor */ }
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(zip64 ? 45 : 20, 4)
    header.writeUInt16LE((descriptor ? 0x0008 : 0) | 0x0800, 6)
    header.writeUInt16LE(method, 8)
    header.writeUInt16LE(time, 10)
    header.writeUInt16LE(date, 12)
    // crc and sizes are 0 here (data descriptor), or 0xFFFFFFFF with a ZIP64 extra.
    if (zip64) { header.writeUInt32LE(U32, 18); header.writeUInt32LE(U32, 22) }
    header.writeUInt16LE(name.length, 26)
    header.writeUInt16LE(extra.length, 28)
    return Buffer.concat([header, name, extra])
  }

  const api: ZipWriter = {
    get written() { return offset },

    async addDirectory(raw, opts = {}) {
      const name = Buffer.from(`${raw.replace(/\/+$/, "")}/`, "utf8")
      const { time, date } = dosDateTime(opts.mtimeMs ?? Date.now())
      const start = offset
      await write(localHeader(name, 0, time, date, false, false))
      central.push({ name, crc: 0, compressed: 0, size: 0, offset: start, method: 0, time, date, dir: true, mode: 0o40755 })
    },

    async addFile(raw, source, opts) {
      const name = Buffer.from(raw, "utf8")
      const store = opts.store ?? STORED_EXT.test(raw)
      const method = store ? 0 : 8
      const { time, date } = dosDateTime(opts.mtimeMs ?? Date.now())
      const start = offset
      // ZIP64 local extra when the file may reach 4 GiB; decided before the
      // bytes, so a file that grows past it while being read fails loudly.
      const zip64 = opts.size >= 0xf0000000
      await write(localHeader(name, method, time, date, zip64, true))
      let crc = 0, size = 0, compressed = 0
      const deflate = store ? null : zlib.createDeflateRaw({ level })
      const pump = async (chunk: Buffer) => { compressed += chunk.length; await write(chunk) }
      if (deflate) {
        const out: Promise<void> = (async () => { for await (const chunk of deflate) await pump(chunk as Buffer) })()
        out.catch(() => {}) // observed below; this only keeps an early failure from being "unhandled"
        try {
          for await (const chunk of source) {
            const buf = chunk as Buffer
            crc = crc32(buf, crc); size += buf.length
            // The sink may fail while deflate waits for its consumer: never wait on drain alone.
            if (!deflate.write(buf)) await Promise.race([new Promise<void>((resolve) => deflate.once("drain", resolve)), out])
          }
          deflate.end()
          await out
        } catch (error) { deflate.destroy(); await out.catch(() => {}); throw error }
      } else {
        for await (const chunk of source) { const buf = chunk as Buffer; crc = crc32(buf, crc); size += buf.length; await pump(buf) }
      }
      if (!zip64 && (size >= U32 || compressed >= U32)) throw new Error("file grew past 4 GiB while being archived")
      const descriptor = Buffer.alloc(zip64 ? 24 : 16)
      descriptor.writeUInt32LE(0x08074b50, 0)
      descriptor.writeUInt32LE(crc, 4)
      if (zip64) { descriptor.writeBigUInt64LE(BigInt(compressed), 8); descriptor.writeBigUInt64LE(BigInt(size), 16) }
      else { descriptor.writeUInt32LE(compressed, 8); descriptor.writeUInt32LE(size, 12) }
      await write(descriptor)
      central.push({ name, crc, compressed, size, offset: start, method, time, date, dir: false, mode: 0o100000 | ((opts.mode ?? 0o644) & 0o777) })
    },

    async finish() {
      const cdStart = offset
      for (const entry of central) {
        const needs64 = entry.size >= U32 || entry.compressed >= U32 || entry.offset >= U32
        const extraParts: Buffer[] = []
        if (needs64) {
          const fields: bigint[] = []
          if (entry.size >= U32) fields.push(BigInt(entry.size))
          if (entry.compressed >= U32) fields.push(BigInt(entry.compressed))
          if (entry.offset >= U32) fields.push(BigInt(entry.offset))
          const extra = Buffer.alloc(4 + fields.length * 8)
          extra.writeUInt16LE(0x0001, 0); extra.writeUInt16LE(fields.length * 8, 2)
          fields.forEach((value, i) => extra.writeBigUInt64LE(value, 4 + i * 8))
          extraParts.push(extra)
        }
        const extra = Buffer.concat(extraParts)
        const header = Buffer.alloc(46)
        header.writeUInt32LE(0x02014b50, 0)
        header.writeUInt16LE((3 << 8) | 45, 4) // made by Unix, spec 4.5
        header.writeUInt16LE(needs64 ? 45 : 20, 6)
        header.writeUInt16LE((entry.dir ? 0 : 0x0008) | 0x0800, 8)
        header.writeUInt16LE(entry.method, 10)
        header.writeUInt16LE(entry.time, 12)
        header.writeUInt16LE(entry.date, 14)
        header.writeUInt32LE(entry.crc, 16)
        header.writeUInt32LE(entry.compressed >= U32 ? U32 : entry.compressed, 20)
        header.writeUInt32LE(entry.size >= U32 ? U32 : entry.size, 24)
        header.writeUInt16LE(entry.name.length, 28)
        header.writeUInt16LE(extra.length, 30)
        header.writeUInt32LE(((entry.mode << 16) | (entry.dir ? 0x10 : 0)) >>> 0, 38)
        header.writeUInt32LE(entry.offset >= U32 ? U32 : entry.offset, 42)
        await write(Buffer.concat([header, entry.name, extra]))
      }
      const cdSize = offset - cdStart
      const count = central.length
      if (count >= U16 || cdStart >= U32 || cdSize >= U32) {
        const zip64Eocd = offset
        const record = Buffer.alloc(56)
        record.writeUInt32LE(0x06064b50, 0)
        record.writeBigUInt64LE(44n, 4)
        record.writeUInt16LE((3 << 8) | 45, 12)
        record.writeUInt16LE(45, 14)
        record.writeBigUInt64LE(BigInt(count), 24)
        record.writeBigUInt64LE(BigInt(count), 32)
        record.writeBigUInt64LE(BigInt(cdSize), 40)
        record.writeBigUInt64LE(BigInt(cdStart), 48)
        const locator = Buffer.alloc(20)
        locator.writeUInt32LE(0x07064b50, 0)
        locator.writeBigUInt64LE(BigInt(zip64Eocd), 8)
        locator.writeUInt32LE(1, 16)
        await write(Buffer.concat([record, locator]))
      }
      const end = Buffer.alloc(22)
      end.writeUInt32LE(0x06054b50, 0)
      end.writeUInt16LE(Math.min(count, U16), 8)
      end.writeUInt16LE(Math.min(count, U16), 10)
      end.writeUInt32LE(Math.min(cdSize, U32), 12)
      end.writeUInt32LE(Math.min(cdStart, U32), 16)
      await write(end)
      await new Promise<void>((resolve, reject) => { sink.once("error", reject); sink.end(() => resolve()) })
    },
  }
  return api
}

// ---------------------------------------------------------------- reader

export interface ZipEntry {
  /** Raw name as stored (UTF-8 or CP437 decoded best-effort). */
  name: string
  directory: boolean
  symlink: boolean
  encrypted: boolean
  method: number
  crc: number
  compressedSize: number
  size: number
  localHeaderOffset: number
  mtimeMs: number
  /** Unix permission bits when the archive was made on Unix, else null. */
  mode: number | null
}

export class ZipFormatError extends Error {
  constructor(message: string) { super(message); this.name = "ZipFormatError" }
}

function fromDos(time: number, date: number): number {
  const year = ((date >> 9) & 0x7f) + 1980, month = ((date >> 5) & 0x0f) - 1, day = date & 0x1f
  const value = new Date(year, month, day || 1, (time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2).getTime()
  return Number.isFinite(value) ? value : Date.now()
}

/** Read the central directory of the zip at `path` (at most `maxEntries`). */
export async function readZipDirectory(path: string, options: { maxEntries?: number; maxDirectoryBytes?: number } = {}): Promise<ZipEntry[]> {
  const maxEntries = options.maxEntries ?? 100_000
  const maxDirectoryBytes = options.maxDirectoryBytes ?? 64 * 1024 * 1024
  const handle = await open(path, "r")
  try {
    const { size: fileSize } = await handle.stat()
    if (fileSize < 22) throw new ZipFormatError(tm("srvFiles.zip.notZip"))
    const tailLength = Math.min(fileSize, 22 + 65_535 + 20)
    const tail = Buffer.alloc(tailLength)
    await handle.read(tail, 0, tailLength, fileSize - tailLength)
    let eocd = -1
    for (let i = tailLength - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    if (eocd < 0) throw new ZipFormatError(tm("srvFiles.zip.notZip"))
    let count = tail.readUInt16LE(eocd + 10)
    let cdSize = tail.readUInt32LE(eocd + 12)
    let cdOffset = tail.readUInt32LE(eocd + 16)
    if (count === U16 || cdSize === U32 || cdOffset === U32) {
      const locatorAt = eocd - 20
      if (locatorAt < 0 || tail.readUInt32LE(locatorAt) !== 0x07064b50) throw new ZipFormatError(tm("srvFiles.zip.corrupt"))
      const recordOffset = Number(tail.readBigUInt64LE(locatorAt + 8))
      const record = Buffer.alloc(56)
      await handle.read(record, 0, 56, recordOffset)
      if (record.readUInt32LE(0) !== 0x06064b50) throw new ZipFormatError(tm("srvFiles.zip.corrupt"))
      count = Number(record.readBigUInt64LE(32))
      cdSize = Number(record.readBigUInt64LE(40))
      cdOffset = Number(record.readBigUInt64LE(48))
    }
    if (count > maxEntries) throw new ZipFormatError(tm("srvFiles.zip.tooManyFiles"))
    if (cdSize > maxDirectoryBytes || cdOffset + cdSize > fileSize) throw new ZipFormatError(tm("srvFiles.zip.corrupt"))
    const cd = Buffer.alloc(cdSize)
    await handle.read(cd, 0, cdSize, cdOffset)
    const entries: ZipEntry[] = []
    let p = 0
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ZipFormatError(tm("srvFiles.zip.corrupt"))
      const madeBy = cd.readUInt16LE(p + 4) >> 8
      const flags = cd.readUInt16LE(p + 8)
      const method = cd.readUInt16LE(p + 10)
      const time = cd.readUInt16LE(p + 12), date = cd.readUInt16LE(p + 14)
      const crc = cd.readUInt32LE(p + 16)
      let compressedSize = cd.readUInt32LE(p + 20)
      let size = cd.readUInt32LE(p + 24)
      const nameLength = cd.readUInt16LE(p + 28), extraLength = cd.readUInt16LE(p + 30), commentLength = cd.readUInt16LE(p + 32)
      const external = cd.readUInt32LE(p + 38)
      let localHeaderOffset = cd.readUInt32LE(p + 42)
      const nameBytes = cd.subarray(p + 46, p + 46 + nameLength)
      const extra = cd.subarray(p + 46 + nameLength, p + 46 + nameLength + extraLength)
      // ZIP64 extended information: present fields follow in this order.
      for (let e = 0; e + 4 <= extra.length;) {
        const id = extra.readUInt16LE(e), length = extra.readUInt16LE(e + 2)
        if (id === 0x0001) {
          let q = e + 4
          if (size === U32 && q + 8 <= e + 4 + length) { size = Number(extra.readBigUInt64LE(q)); q += 8 }
          if (compressedSize === U32 && q + 8 <= e + 4 + length) { compressedSize = Number(extra.readBigUInt64LE(q)); q += 8 }
          if (localHeaderOffset === U32 && q + 8 <= e + 4 + length) { localHeaderOffset = Number(extra.readBigUInt64LE(q)); q += 8 }
        }
        e += 4 + length
      }
      const name = flags & 0x0800 ? nameBytes.toString("utf8") : decodeLegacyName(nameBytes)
      const unixMode = madeBy === 3 ? (external >>> 16) & 0xffff : null
      const fileType = unixMode === null ? 0 : unixMode & 0o170000
      entries.push({
        name, method, crc, compressedSize, size, localHeaderOffset, mtimeMs: fromDos(time, date),
        directory: name.endsWith("/") || (external & 0x10) !== 0 || fileType === 0o040000,
        symlink: fileType === 0o120000,
        encrypted: (flags & 0x0001) !== 0,
        mode: unixMode === null ? null : unixMode & 0o777,
      })
      p += 46 + nameLength + extraLength + commentLength
    }
    return entries
  } finally { await handle.close() }
}

/** Names without the UTF-8 flag: valid UTF-8 is taken as is (most modern tools), else CP866 (Russian Windows), else latin1. */
function decodeLegacyName(bytes: Buffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes) } catch { /* not UTF-8 */ }
  try { return new TextDecoder("ibm866").decode(bytes) } catch { return bytes.toString("latin1") }
}

/**
 * A safe relative path for an archive entry, or null when it must be skipped:
 * backslashes count as separators; absolute paths, drive letters, `..` and
 * control characters are refused. `.` and empty segments are dropped.
 */
export function safeEntryPath(name: string): string[] | null {
  const normalized = name.normalize("NFC").replace(/\\/g, "/")
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized) || /[\u0000-\u001f\u007f]/.test(normalized)) return null
  const parts = normalized.split("/").filter((part) => part !== "" && part !== ".")
  if (!parts.length || parts.some((part) => part === "..")) return null
  return parts
}

/** Streams one entry's bytes; errors if the data is longer than declared or the CRC differs. */
export async function openZipEntry(path: string, entry: ZipEntry): Promise<Readable> {
  if (entry.encrypted) throw new ZipFormatError(tm("srvFiles.zip.encrypted"))
  if (entry.method !== 0 && entry.method !== 8) throw new ZipFormatError(tm("srvFiles.zip.badMethod"))
  const handle = await open(path, "r")
  let dataStart: number
  try {
    const header = Buffer.alloc(30)
    await handle.read(header, 0, 30, entry.localHeaderOffset)
    if (header.readUInt32LE(0) !== 0x04034b50) throw new ZipFormatError(tm("srvFiles.zip.corrupt"))
    dataStart = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
  } finally { await handle.close() }
  if (entry.compressedSize === 0) {
    const empty = new Transform({ transform(_c, _e, done) { done() } })
    empty.end()
    if (entry.size !== 0) throw new ZipFormatError(tm("srvFiles.zip.corrupt"))
    return empty
  }
  const raw: ReadStream = createReadStream(path, { start: dataStart, end: dataStart + entry.compressedSize - 1 })
  let produced = 0, crc = 0
  const guard = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      produced += chunk.length
      if (produced > entry.size) { done(new ZipFormatError(tm("srvFiles.zip.corruptOrBomb"))); return }
      crc = crc32(chunk, crc)
      done(null, chunk)
    },
    flush(done) {
      if (produced !== entry.size || crc !== entry.crc) { done(new ZipFormatError(tm("srvFiles.zip.crcMismatch"))); return }
      done()
    },
  })
  const fail = (error: Error) => guard.destroy(error)
  raw.once("error", fail)
  if (entry.method === 0) { raw.pipe(guard); return guard }
  // finishFlush: tolerate a missing final block the way unzip does; the length and CRC checks still apply.
  const inflate = zlib.createInflateRaw({ finishFlush: zlib.constants.Z_SYNC_FLUSH })
  inflate.once("error", (error) => fail(new ZipFormatError(tm("srvFiles.zip.corruptDetail", { detail: error.message }))))
  guard.once("close", () => { raw.destroy(); inflate.destroy() })
  raw.pipe(inflate).pipe(guard)
  return guard
}
