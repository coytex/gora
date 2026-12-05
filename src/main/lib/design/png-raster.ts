/** PNG in and out, a picture diff and thumbnails, for the fidelity report (no dependency): 8-bit grey, RGB, palette, RGBA, no interlace. */
import { deflateSync, inflateSync } from "node:zlib"

export interface Raster { width: number; height: number; /** RGBA */ data: Uint8Array }

const crcTable = (() => { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
const crc32 = (buf: Buffer): number => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
export const MAX_PIXELS = 40_000_000

export function encodePng(r: Raster): Buffer {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(r.width, 0); head.writeUInt32BE(r.height, 4); head[8] = 8; head[9] = 6
  const rows = Buffer.alloc((r.width * 4 + 1) * r.height)
  for (let y = 0; y < r.height; y++) Buffer.from(r.data.buffer, r.data.byteOffset + y * r.width * 4, r.width * 4).copy(rows, y * (r.width * 4 + 1) + 1)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))])
}

export function decodePng(buf: Buffer): Raster {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG")
  let pos = 8
  let width = 0, height = 0, depth = 0, color = 0
  let palette: Buffer | null = null
  let trns: Buffer | null = null
  const idat: Buffer[] = []
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString("ascii", pos + 4, pos + 8); const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]!; color = data[9]!; if (data[12] !== 0) throw new Error("interlaced PNG") }
    else if (type === "PLTE") palette = Buffer.from(data)
    else if (type === "tRNS") trns = Buffer.from(data)
    else if (type === "IDAT") idat.push(Buffer.from(data))
    pos += 12 + len
  }
  if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) throw new Error("PNG size is not supported")
  if (depth !== 8 || ![0, 2, 3, 4, 6].includes(color)) throw new Error(`unsupported PNG: depth ${depth} colour ${color}`)
  const bpp = color === 6 ? 4 : color === 2 ? 3 : color === 4 ? 2 : 1
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height })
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
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const s = x * bpp
      if (color === 6) { out[o] = line[s]!; out[o + 1] = line[s + 1]!; out[o + 2] = line[s + 2]!; out[o + 3] = line[s + 3]! }
      else if (color === 2) { out[o] = line[s]!; out[o + 1] = line[s + 1]!; out[o + 2] = line[s + 2]!; out[o + 3] = 255 }
      else if (color === 0) { out[o] = out[o + 1] = out[o + 2] = line[s]!; out[o + 3] = 255 }
      else if (color === 4) { out[o] = out[o + 1] = out[o + 2] = line[s]!; out[o + 3] = line[s + 1]! }
      else { const i = line[s]!; out[o] = palette?.[i * 3] ?? 0; out[o + 1] = palette?.[i * 3 + 1] ?? 0; out[o + 2] = palette?.[i * 3 + 2] ?? 0; out[o + 3] = trns && i < trns.length ? trns[i]! : 255 }
    }
    prev = line
  }
  return { width, height, data: out }
}

/** Alpha flattened on white: what a render looks like on a page (a transparent corner is not "black"). */
function flat(r: Raster): Float32Array {
  const out = new Float32Array(r.width * r.height * 3)
  for (let i = 0; i < r.width * r.height; i++) {
    const a = r.data[i * 4 + 3]! / 255
    for (let c = 0; c < 3; c++) out[i * 3 + c] = r.data[i * 4 + c]! * a + 255 * (1 - a)
  }
  return out
}
/** A 3 x 3 mean (horizontal then vertical pass), so one pixel of anti-aliasing noise does not count. */
function blur3(src: Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0
    for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx >= 0 && xx < w) { s += src[(y * w + xx) * 3 + c]!; n++ } }
    tmp[(y * w + x) * 3 + c] = s / n
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0
    for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy >= 0 && yy < h) { s += tmp[(yy * w + x) * 3 + c]!; n++ } }
    out[(y * w + x) * 3 + c] = s / n
  }
  return out
}

export interface RasterDiff { /** Share of pixels that match, 0..1 (the part only one picture covers counts as different). */ match: number; sizeMismatch: boolean; width: number; height: number; /** Red where they differ, the Gora picture faded elsewhere. */ diff: Raster }

export function diffRasters(a: Raster, b: Raster, threshold = 0.1): RasterDiff {
  const W = Math.max(a.width, b.width), H = Math.max(a.height, b.height)
  const ow = Math.min(a.width, b.width), oh = Math.min(a.height, b.height)
  const crop = (r: Raster): Raster => {
    if (r.width === ow && r.height === oh) return r
    const d = new Uint8Array(ow * oh * 4)
    for (let y = 0; y < oh; y++) d.set(r.data.subarray(y * r.width * 4, y * r.width * 4 + ow * 4), y * ow * 4)
    return { width: ow, height: oh, data: d }
  }
  const A = blur3(flat(crop(a)), ow, oh), B = blur3(flat(crop(b)), ow, oh)
  const diff = new Uint8Array(W * H * 4)
  const lim = threshold * 255
  let bad = 0
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4
    if (x >= ow || y >= oh) { diff.set([255, 0, 0, 255], o); bad++; continue }
    const i = y * ow + x
    let differs = false
    for (let c = 0; c < 3; c++) if (Math.abs(A[i * 3 + c]! - B[i * 3 + c]!) > lim) { differs = true; break }
    if (differs) { diff.set([255, 40, 60, 255], o); bad++ } else {
      const g = (A[i * 3]! + A[i * 3 + 1]! + A[i * 3 + 2]!) / 3
      const v = Math.round(255 - (255 - g) * 0.35)
      diff.set([v, v, v, 255], o)
    }
  }
  return { match: 1 - bad / (W * H), sizeMismatch: a.width !== b.width || a.height !== b.height, width: W, height: H, diff: { width: W, height: H, data: diff } }
}

/** Box-filtered thumbnail no larger than `max` on its long side (never scaled up). */
export function thumbnail(r: Raster, max = 320): Raster {
  const k = Math.max(r.width, r.height) / max
  if (k <= 1) return r
  const w = Math.max(1, Math.round(r.width / k)), h = Math.max(1, Math.round(r.height / k))
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * k), x1 = Math.max(x0 + 1, Math.min(r.width, Math.floor((x + 1) * k)))
    const y0 = Math.floor(y * k), y1 = Math.max(y0 + 1, Math.min(r.height, Math.floor((y + 1) * k)))
    const s = [0, 0, 0, 0]; let n = 0
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const o = (yy * r.width + xx) * 4; s[0]! += r.data[o]!; s[1]! += r.data[o + 1]!; s[2]! += r.data[o + 2]!; s[3]! += r.data[o + 3]!; n++ }
    out.set([s[0]! / n, s[1]! / n, s[2]! / n, s[3]! / n].map(Math.round), (y * w + x) * 4)
  }
  return { width: w, height: h, data: out }
}
