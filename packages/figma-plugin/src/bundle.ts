/** Puts image bytes into the JSON text as base64 strings without ever holding one giant string: the result is a list of parts for a Blob. */
import { B64_MARK } from "./protocol"

export function toBase64(bytes: Uint8Array): string {
  let out = ""
  const step = 3 * 8192
  for (let i = 0; i < bytes.length; i += step) {
    let bin = ""
    const end = Math.min(i + step, bytes.length)
    for (let j = i; j < end; j++) bin += String.fromCharCode(bytes[j] as number)
    out += btoa(bin)
  }
  return out
}

/** Only a mark in the `"base64"` key position is replaced: a layer's text can never produce that (its quotes come out escaped). */
const MARK = new RegExp(`"base64":"${B64_MARK}([^"]*)"`, "g")

/** `blobs` is keyed like the marks in the JSON (`img:<hash>`, `render:<id>`). A mark with no bytes becomes an empty string. */
export function assembleParts(docJson: string, blobs: Map<string, Uint8Array>): string[] {
  const parts: string[] = []
  let last = 0
  for (const m of docJson.matchAll(MARK)) {
    const at = m.index as number
    parts.push(docJson.slice(last, at))
    const bytes = blobs.get(m[1] as string)
    parts.push(`"base64":"${bytes ? toBase64(bytes) : ""}"`)
    last = at + m[0].length
  }
  parts.push(docJson.slice(last))
  return parts
}

export function fileNameFor(name: string, now = new Date()): string {
  const safe = name.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "figma"
  return `${safe}-${now.toISOString().slice(0, 16).replace(/[-:T]/g, "")}.gora-figma.json`
}
