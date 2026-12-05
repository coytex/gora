/** A tiny PNG encoder/decoder and a picture diff for tests (no dependency): 8-bit RGB/RGBA, no interlace, which is what Chromium writes. */
import { deflateSync, inflateSync } from "node:zlib"

const crcTable = (() => { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
const crc32 = (buf: Buffer): number => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

export interface Raster { width: number; height: number; /** RGBA */ data: Uint8Array }

export function encodePng(r: Raster): Buffer {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(r.width, 0); head.writeUInt32BE(r.height, 4); head[8] = 8; head[9] = 6
  const rows = Buffer.alloc((r.width * 4 + 1) * r.height)
  for (let y = 0; y < r.height; y++) { rows[y * (r.width * 4 + 1)] = 0; Buffer.from(r.data.buffer, r.data.byteOffset + y * r.width * 4, r.width * 4).copy(rows, y * (r.width * 4 + 1) + 1) }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))])
}

export function decodePng(buf: Buffer): Raster {
  let pos = 8
  let width = 0, height = 0, depth = 0, color = 0
  const idat: Buffer[] = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString("ascii", pos + 4, pos + 8); const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]!; color = data[9]!; if (data[12] !== 0) throw new Error("interlaced PNG") }
    else if (type === "IDAT") idat.push(Buffer.from(data))
    pos += 12 + len
  }
  if (depth !== 8 || (color !== 2 && color !== 6)) throw new Error(`unsupported PNG: depth ${depth} colour ${color}`)
  const bpp = color === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const out = new Uint8Array(width * height * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0
      let add = 0
      if (f === 1) add = a; else if (f === 2) add = b; else if (f === 3) add = (a + b) >> 1
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      line[i] = (line[i]! + add) & 0xff
    }
    for (let x = 0; x < width; x++) { const o = (y * width + x) * 4; out[o] = line[x * bpp]!; out[o + 1] = line[x * bpp + 1]!; out[o + 2] = line[x * bpp + 2]!; out[o + 3] = bpp === 4 ? line[x * bpp + 3]! : 255 }
    prev = line
  }
  return { width, height, data: out }
}

/** A raster from a per-pixel function (used for the fixture picture). */
export function makeRaster(width: number, height: number, px: (x: number, y: number) => [number, number, number, number]): Raster {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(px(x, y), (y * width + x) * 4)
  return { width, height, data }
}

function blur3(r: Raster): Float32Array {
  const out = new Float32Array(r.width * r.height * 4)
  for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) for (let c = 0; c < 4; c++) {
    let sum = 0, n = 0
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy
      if (xx < 0 || yy < 0 || xx >= r.width || yy >= r.height) continue
      sum += r.data[(yy * r.width + xx) * 4 + c]!; n++
    }
    out[(y * r.width + x) * 4 + c] = sum / n
  }
  return out
}

/**
 * The share of pixels that differ after a 1 px blur (so anti-aliasing noise does not count): a pixel differs when any channel of the
 * blurred pictures is further apart than `threshold` (0..1 of 255). Rasters of different size differ entirely.
 */
export function diffRatio(a: Raster, b: Raster, threshold = 0.1): number {
  if (a.width !== b.width || a.height !== b.height) return 1
  const A = blur3(a), B = blur3(b)
  let bad = 0
  for (let i = 0; i < a.width * a.height; i++) {
    for (let c = 0; c < 4; c++) if (Math.abs(A[i * 4 + c]! - B[i * 4 + c]!) > threshold * 255) { bad++; break }
  }
  return bad / (a.width * a.height)
}
