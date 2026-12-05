import { createReadStream } from "node:fs"
import { posix } from "node:path"
import { createGunzip } from "node:zlib"

const CONTROL = /gora.{0,100}(?:executor|relay|control)|(?:executor|relay|control).{0,100}gora|reverse[_ -]?shell|\bnc\s+-[a-z]*l|\bssh\s+[^\r\n]*-[a-zA-Z]*R/i
const safe = (path: string) => !!path && !path.startsWith("/") && !/[\x00-\x1f]/.test(path) && !path.split("/").some(p => p === "..")
const string = (bytes: Buffer) => bytes.toString("utf8").replace(/\0.*$/s, "")
function pax(text: string): Record<string, string> {
  const values: Record<string, string> = {}; let offset = 0
  while (offset < Buffer.byteLength(text)) {
    const raw = Buffer.from(text), space = raw.indexOf(32, offset), size = Number(raw.subarray(offset, space).toString())
    if (space < 0 || !Number.isSafeInteger(size) || size <= space - offset + 1 || offset + size > raw.length) throw new Error("Invalid PAX entry")
    const record = raw.subarray(space + 1, offset + size - 1).toString("utf8"), split = record.indexOf("=")
    if (split > 0) values[record.slice(0, split)] = record.slice(split + 1)
    offset += size
  }
  return values
}

/** Scan a checksum-pinned official bottle without extracting or executing it.
 * Bounds apply to decompressed bytes, headers and metadata. Unsafe paths/links,
 * devices and ambiguous header encodings fail closed before brew can pour. */
export async function inspectBottleArchive(path: string, identifier: string, signal: AbortSignal): Promise<{ containsAgentControl: boolean }> {
  const source = createReadStream(path, { signal }), unpacked = source.pipe(createGunzip())
  source.on("error", error => unpacked.destroy(error))
  let buffer = Buffer.alloc(0), count = 0, expanded = 0, padding = 0, ended = false, extensions: Record<string, string> = {}, control = false
  let pending: { type: string; remaining: number; padding: number; collect: boolean; text: Buffer[]; bytes: number; tail: string } | undefined
  try {
    for await (const piece of unpacked) {
      if (signal.aborted) throw new Error("Bottle inspection aborted")
      expanded += piece.length; if (expanded > 16 * 1024 ** 3) throw new Error("Bottle expanded limit")
      buffer = Buffer.concat([buffer, piece])
      while (buffer.length) {
        if (ended) { if (buffer.some(b => b !== 0)) throw new Error("Trailing archive payload"); buffer = Buffer.alloc(0); break }
        if (padding) { const take = Math.min(padding, buffer.length); padding -= take; buffer = buffer.subarray(take); continue }
        if (pending) {
          const take = Math.min(pending.remaining, buffer.length), bytes = buffer.subarray(0, take); buffer = buffer.subarray(take); pending.remaining -= take
          if (pending.collect) { pending.bytes += take; if (pending.bytes > 65536) throw new Error("Archive metadata limit"); pending.text.push(Buffer.from(bytes)) }
          else { const text = pending.tail + bytes.toString("utf8"); if (CONTROL.test(text)) control = true; pending.tail = text.slice(-256) }
          if (pending.remaining) continue
          if (pending.collect) {
            const text = Buffer.concat(pending.text).toString("utf8"), attributes = pending.type === "x" ? pax(text) : undefined
            if (attributes && Object.keys(attributes).some(key => !["path", "linkpath", "mtime", "atime", "ctime", "uid", "gid", "uname", "gname"].includes(key) && !key.startsWith("SCHILY.xattr."))) throw new Error("Unsupported archive extension")
            extensions = attributes ? { ...extensions, ...attributes } : pending.type === "L" ? { ...extensions, path: text.replace(/\0.*$/s, "") } : { ...extensions, linkpath: text.replace(/\0.*$/s, "") }
          }
          padding = pending.padding; pending = undefined; continue
        }
        if (buffer.length < 512) break
        const header = buffer.subarray(0, 512); buffer = buffer.subarray(512)
        if (header.every(b => b === 0)) { ended = true; continue }
        if (++count > 100000) throw new Error("Bottle entry limit")
        const checksum = Number.parseInt(string(header.subarray(148, 156)).trim(), 8)
        const actual = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0)
        if (!Number.isSafeInteger(checksum) || checksum !== actual || header[124] & 128) throw new Error("Archive header refused")
        const size = Number.parseInt(string(header.subarray(124, 136)).trim() || "0", 8), type = String.fromCharCode(header[156] || 48)
        if (!Number.isSafeInteger(size) || size < 0 || size > 16 * 1024 ** 3 || !["0", "1", "2", "5", "x", "L", "K"].includes(type)) throw new Error("Unsupported archive entry")
        const prefix = string(header.subarray(345, 500)), name = extensions.path ?? [prefix, string(header.subarray(0, 100))].filter(Boolean).join("/"), link = extensions.linkpath ?? string(header.subarray(157, 257))
        if (!["x", "L", "K"].includes(type)) {
          if (!safe(name) || !(name === identifier || name.startsWith(`${identifier}/`))) throw new Error("Bottle path escaped identity")
          if (["1", "2"].includes(type)) {
            if (link.startsWith("/") || /[\x00-\x1f]/.test(link)) throw new Error("Absolute bottle link")
            const target = posix.normalize(type === "1" ? link : posix.join(posix.dirname(name), link))
            if (!safe(target) || !(target === identifier || target.startsWith(`${identifier}/`))) throw new Error("Bottle link escaped identity")
          }
          extensions = {}
        }
        pending = { type, remaining: size, padding: (512 - size % 512) % 512, collect: ["x", "L", "K"].includes(type), text: [], bytes: 0, tail: "" }
        if (size === 0) pending = undefined
      }
    }
    if (pending || buffer.length || !ended) throw new Error("Truncated bottle")
    return { containsAgentControl: control }
  } finally { source.destroy(); unpacked.destroy() }
}
