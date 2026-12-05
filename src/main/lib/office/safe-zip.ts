/**
 * Opens an OOXML package with the checks a hostile file needs: size of the
 * archive, number of entries, declared and actual sizes, compression ratio,
 * and no macros. Headers can lie, so every entry is also inflated once through a
 * counting stream (nothing is kept) before the package is handed out: the real
 * entry size, the real total and the real ratio are checked against the limits.
 * Everything that opens the same bytes afterwards (exceljs, mammoth, readBytes)
 * can therefore not inflate more than the verified, capped amount.
 */
import JSZip from "jszip"
import { OFFICE_LIMITS, OfficeError } from "./limits"

export interface SafeZip {
  zip: JSZip
  names: string[]
  has: (pattern: RegExp) => boolean
  readBytes: (name: string) => Promise<Uint8Array>
  readText: (name: string) => Promise<string>
}

interface EntryStream { on(event: string, fn: (arg: never) => void): EntryStream; pause(): void; resume(): void }
interface EntryData { uncompressedSize?: number; compressedSize?: number }

const MACRO_ENTRY = /(^|\/)vbaProject\.bin$/i

/** Inflates one entry through a counter, keeping nothing; stops at the entry limit. Returns the real size. */
function countEntry(zip: JSZip, name: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const file = zip.file(name)
    if (!file) return reject(new OfficeError(`Missing part ${name}`, "corrupt"))
    let size = 0
    let done = false
    const stream = (file as unknown as { internalStream: (type: "uint8array") => EntryStream }).internalStream("uint8array")
    stream.on("data", ((chunk: Uint8Array) => {
      if (done) return
      size += chunk.length
      if (size > OFFICE_LIMITS.zipEntryBytes) { done = true; stream.pause(); reject(new OfficeError(`Entry ${name} is over ${OFFICE_LIMITS.zipEntryBytes / 1048576} MB unpacked`, "zip_bomb")) }
    }) as (arg: never) => void)
    stream.on("error", ((error: Error) => { if (!done) { done = true; reject(new OfficeError(`Cannot unpack ${name}: ${error.message}`, "corrupt")) } }) as (arg: never) => void)
    stream.on("end", () => { if (!done) { done = true; resolve(size) } })
    stream.resume()
  })
}

export async function openSafeZip(buffer: Uint8Array | Buffer, options: { allowMacros?: boolean } = {}): Promise<SafeZip> {
  if (buffer.length > OFFICE_LIMITS.readBytes) throw new OfficeError(`File is over ${OFFICE_LIMITS.readBytes / 1048576} MB`, "too_large")
  let zip: JSZip
  try { zip = await JSZip.loadAsync(buffer) } catch { throw new OfficeError("Not a valid Office file (cannot open the archive)", "corrupt") }
  const entries = Object.values(zip.files)
  if (entries.length > OFFICE_LIMITS.zipEntries) throw new OfficeError(`Archive has ${entries.length} entries, the limit is ${OFFICE_LIMITS.zipEntries}`, "zip_bomb")
  let total = 0
  for (const entry of entries) {
    if (entry.dir) continue
    if (!options.allowMacros && MACRO_ENTRY.test(entry.name)) throw new OfficeError("The file contains macros (vbaProject.bin). Files with macros are refused.", "macro")
    const data = (entry as unknown as { _data?: EntryData })._data ?? {}
    const size = data.uncompressedSize ?? 0
    const packed = Math.max(1, data.compressedSize ?? 1)
    if (size > OFFICE_LIMITS.zipEntryBytes) throw new OfficeError(`Entry ${entry.name} is over ${OFFICE_LIMITS.zipEntryBytes / 1048576} MB unpacked`, "zip_bomb")
    if (size > OFFICE_LIMITS.ratioFloorBytes && size / packed > OFFICE_LIMITS.zipRatio) throw new OfficeError(`Entry ${entry.name} compresses suspiciously well (zip bomb)`, "zip_bomb")
    total += size
    if (total > OFFICE_LIMITS.zipTotalBytes) throw new OfficeError(`Archive is over ${OFFICE_LIMITS.zipTotalBytes / 1048576} MB unpacked`, "zip_bomb")
  }
  // The headers passed; now count what the entries really inflate to.
  let realTotal = 0
  for (const entry of entries) {
    if (entry.dir) continue
    const packed = Math.max(1, ((entry as unknown as { _data?: EntryData })._data ?? {}).compressedSize ?? 1)
    const real = await countEntry(zip, entry.name)
    if (real > OFFICE_LIMITS.ratioFloorBytes && real / packed > OFFICE_LIMITS.zipRatio) throw new OfficeError(`Entry ${entry.name} compresses suspiciously well (zip bomb)`, "zip_bomb")
    realTotal += real
    if (realTotal > OFFICE_LIMITS.zipTotalBytes) throw new OfficeError(`Archive is over ${OFFICE_LIMITS.zipTotalBytes / 1048576} MB unpacked`, "zip_bomb")
  }
  const names = entries.filter((entry) => !entry.dir).map((entry) => entry.name)
  const readBytes = (name: string) => new Promise<Uint8Array>((resolve, reject) => {
    const file = zip.file(name)
    if (!file) return reject(new OfficeError(`Missing part ${name}`, "corrupt"))
    const chunks: Uint8Array[] = []
    let size = 0
    const stream = (file as unknown as { internalStream: (type: "uint8array") => EntryStream }).internalStream("uint8array")
    stream.on("data", ((chunk: Uint8Array) => {
      size += chunk.length
      if (size > OFFICE_LIMITS.zipEntryBytes) { stream.pause(); reject(new OfficeError(`Entry ${name} is over ${OFFICE_LIMITS.zipEntryBytes / 1048576} MB unpacked`, "zip_bomb")); return }
      chunks.push(chunk)
    }) as (arg: never) => void)
    stream.on("error", ((error: Error) => reject(new OfficeError(`Cannot unpack ${name}: ${error.message}`, "corrupt"))) as (arg: never) => void)
    stream.on("end", () => resolve(Buffer.concat(chunks)))
    stream.resume()
  })
  return {
    zip, names,
    has: (pattern) => names.some((name) => pattern.test(name)),
    readBytes,
    readText: async (name) => Buffer.from(await readBytes(name)).toString("utf8"),
  }
}
