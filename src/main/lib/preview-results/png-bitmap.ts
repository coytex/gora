/**
 * PNG → raw pixels, with no image library: the server's headless Chromium writes PNGs and the «Было/Стало» diff
 * (src/main/lib/preview-host/shot-diff.ts) wants RGBA rows. Handles what a browser writes (8-bit, not interlaced,
 * grey / grey+alpha / RGB / RGBA / palette); anything else gives null.
 */
import { inflateSync } from "node:zlib"
import type { Bitmap } from "../preview-host/shot-diff"

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
/** A picture bigger than this is not decoded (the pictures are 1280 x 2400 at most). */
const MAX_PIXELS = 40_000_000

export function decodePngBitmap(png: Buffer): Bitmap | null {
  try {
    if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47 || png.toString("ascii", 12, 16) !== "IHDR") return null
    const width = png.readUInt32BE(16)
    const height = png.readUInt32BE(20)
    const bitDepth = png[24]!
    const colorType = png[25]!
    const channels = CHANNELS[colorType]
    if (!channels || bitDepth !== 8 || png[28] !== 0 || width < 1 || height < 1 || width * height > MAX_PIXELS) return null
    const idat: Buffer[] = []
    let palette: Buffer | null = null
    let trns: Buffer | null = null
    for (let at = 8; at + 12 <= png.length; ) {
      const length = png.readUInt32BE(at)
      const type = png.toString("ascii", at + 4, at + 8)
      const data = png.subarray(at + 8, at + 8 + length)
      if (type === "IDAT") idat.push(data)
      else if (type === "PLTE") palette = data
      else if (type === "tRNS") trns = data
      else if (type === "IEND") break
      at += 12 + length
    }
    const raw = inflateSync(Buffer.concat(idat))
    const stride = width * channels
    if (raw.length < (stride + 1) * height) return null
    const out = new Uint8Array(width * height * 4)
    let prev = new Uint8Array(stride)
    let cur = new Uint8Array(stride)
    for (let y = 0; y < height; y++) {
      const base = y * (stride + 1)
      const filter = raw[base]!
      for (let i = 0; i < stride; i++) {
        const x = raw[base + 1 + i]!
        const a = i >= channels ? cur[i - channels]! : 0
        const b = prev[i]!
        const c = i >= channels ? prev[i - channels]! : 0
        let value: number
        switch (filter) {
          case 0: value = x; break
          case 1: value = x + a; break
          case 2: value = x + b; break
          case 3: value = x + ((a + b) >> 1); break
          case 4: {
            const p = a + b - c
            const pa = Math.abs(p - a)
            const pb = Math.abs(p - b)
            const pc = Math.abs(p - c)
            value = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
            break
          }
          default: return null
        }
        cur[i] = value & 0xff
      }
      let o = y * width * 4
      for (let px = 0; px < width; px++, o += 4) {
        const s = px * channels
        if (colorType === 6) { out[o] = cur[s]!; out[o + 1] = cur[s + 1]!; out[o + 2] = cur[s + 2]!; out[o + 3] = cur[s + 3]! }
        else if (colorType === 2) { out[o] = cur[s]!; out[o + 1] = cur[s + 1]!; out[o + 2] = cur[s + 2]!; out[o + 3] = 255 }
        else if (colorType === 0) { out[o] = out[o + 1] = out[o + 2] = cur[s]!; out[o + 3] = 255 }
        else if (colorType === 4) { out[o] = out[o + 1] = out[o + 2] = cur[s]!; out[o + 3] = cur[s + 1]! }
        else {
          if (!palette) return null
          const index = cur[s]!
          out[o] = palette[index * 3] ?? 0
          out[o + 1] = palette[index * 3 + 1] ?? 0
          out[o + 2] = palette[index * 3 + 2] ?? 0
          out[o + 3] = trns?.[index] ?? 255
        }
      }
      const swap = prev
      prev = cur
      cur = swap
    }
    return { width, height, data: out }
  } catch {
    return null
  }
}
