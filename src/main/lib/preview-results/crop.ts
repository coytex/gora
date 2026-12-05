/**
 * A vertical slice of a PNG, with no image library: the pictures of a result card are whole pages (390 px wide, up to
 * 2400 px tall), the phone wants one screen of them around the changed place. Handles the PNGs the desktop's browser
 * writes (8-bit, not interlaced, grey / RGB / palette / alpha); anything else gives null and the caller sends the whole picture.
 */
import { deflateSync, inflateSync } from "node:zlib"
import type { ShotBox } from "../../../shared/preview-results"

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, "ascii")
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

export function pngSize(png: Buffer): { w: number; h: number } | null {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE) || png.toString("ascii", 12, 16) !== "IHDR") return null
  return { w: png.readUInt32BE(16), h: png.readUInt32BE(20) }
}

/** The rows `[top, top + height)` of the picture as a new PNG; null when the format is not one this handles. */
export function cropPngRows(png: Buffer, top: number, height: number): Buffer | null {
  try {
    const size = pngSize(png)
    if (!size) return null
    const bitDepth = png[24]!
    const colorType = png[25]!
    const interlace = png[28]!
    const channels = CHANNELS[colorType]
    if (!channels || bitDepth !== 8 || interlace !== 0) return null
    const { w, h } = size
    const y0 = Math.max(0, Math.min(h - 1, Math.round(top)))
    const rows = Math.max(1, Math.min(h - y0, Math.round(height)))
    const keep: Buffer[] = []
    const idat: Buffer[] = []
    for (let at = 8; at + 12 <= png.length; ) {
      const length = png.readUInt32BE(at)
      const type = png.toString("ascii", at + 4, at + 8)
      const data = png.subarray(at + 8, at + 8 + length)
      if (type === "IDAT") idat.push(data)
      else if (type === "PLTE" || type === "tRNS") keep.push(chunk(type, data))
      else if (type === "IEND") break
      at += 12 + length
    }
    const raw = inflateSync(Buffer.concat(idat))
    const stride = w * channels
    if (raw.length < (stride + 1) * h) return null
    // Unfilter row by row (each row needs the one above), keeping only the window
    const out = Buffer.alloc((stride + 1) * rows)
    let prev = Buffer.alloc(stride)
    let cur = Buffer.alloc(stride)
    for (let y = 0; y < y0 + rows; y++) {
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
      if (y >= y0) {
        const target = (y - y0) * (stride + 1)
        out[target] = 0
        cur.copy(out, target + 1)
      }
      const swap = prev
      prev = cur
      cur = swap
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(w, 0)
    ihdr.writeUInt32BE(rows, 4)
    ihdr[8] = 8
    ihdr[9] = colorType
    return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), ...keep, chunk("IDAT", deflateSync(out)), chunk("IEND", Buffer.alloc(0))])
  } catch {
    return null
  }
}

/** One phone screen is about twice as tall as wide. */
export const SCREEN_ASPECT = 2.1

/** Where a screen-sized window over a picture of `size` starts so the changed boxes are in it (the top of the page when nothing is known). */
export function screenWindow(size: { w: number; h: number }, boxes: readonly ShotBox[]): { top: number; height: number } {
  const height = Math.min(size.h, Math.round(size.w * SCREEN_ASPECT))
  const real = boxes.filter((box) => box.h > 0 && box.w > 0 && Number.isFinite(box.y))
  if (real.length === 0 || height >= size.h) return { top: 0, height }
  const minY = Math.min(...real.map((box) => box.y))
  const maxY = Math.max(...real.map((box) => box.y + box.h))
  const span = maxY - minY
  const top = span >= height - 80 ? minY - 40 : (minY + maxY) / 2 - height / 2
  return { top: Math.max(0, Math.min(size.h - height, Math.round(top))), height }
}
