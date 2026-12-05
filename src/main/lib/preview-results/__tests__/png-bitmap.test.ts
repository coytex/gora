import { deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { cropPngRows } from "../crop"
import { decodePngBitmap } from "../png-bitmap"

const CRC = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0 }
  return table
})()
const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = CRC[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, "ascii")
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}

/** Rows of pixels (channels each) with a filter type per row. */
function makePng(width: number, rows: number[][][], colorType: number, filters: number[] = []): Buffer {
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType]!
  const stride = width * channels
  const raw: number[] = []
  let prev = new Array(stride).fill(0)
  rows.forEach((row, y) => {
    const flat = row.flat()
    const filter = filters[y] ?? 0
    raw.push(filter)
    flat.forEach((value, i) => {
      const a = i >= channels ? flat[i - channels]! : 0
      const b = prev[i]!
      const c = i >= channels ? prev[i - channels]! : 0
      const predictor = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? (() => { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c })() : 0
      raw.push((value - predictor) & 0xff)
    })
    prev = flat
  })
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(rows.length, 4); ihdr[8] = 8; ihdr[9] = colorType
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(raw))), chunk("IEND", Buffer.alloc(0))])
}

describe("decodePngBitmap", () => {
  const rgba = [[[10, 20, 30, 255], [40, 50, 60, 128]], [[70, 80, 90, 255], [100, 110, 120, 0]], [[1, 2, 3, 4], [5, 6, 7, 8]]]

  it("decodes RGBA with every row filter", () => {
    for (const filters of [[0, 0, 0], [1, 2, 3], [4, 4, 4], [1, 4, 2]]) {
      const bitmap = decodePngBitmap(makePng(2, rgba, 6, filters))!
      expect([bitmap.width, bitmap.height]).toEqual([2, 3])
      expect(Array.from(bitmap.data)).toEqual(rgba.flat(2))
    }
  })

  it("decodes RGB (opaque) and grey pictures", () => {
    const rgb = decodePngBitmap(makePng(2, [[[1, 2, 3], [4, 5, 6]]], 2))!
    expect(Array.from(rgb.data)).toEqual([1, 2, 3, 255, 4, 5, 6, 255])
    const grey = decodePngBitmap(makePng(2, [[[9], [200]]], 0))!
    expect(Array.from(grey.data)).toEqual([9, 9, 9, 255, 200, 200, 200, 255])
  })

  it("says null for what it does not handle: garbage, truncated data, 16-bit, interlaced", () => {
    expect(decodePngBitmap(Buffer.from("not a png at all, really not a png at all......"))).toBeNull()
    const good = makePng(2, rgba, 6)
    expect(decodePngBitmap(good.subarray(0, 60))).toBeNull()
    const sixteen = Buffer.from(good); sixteen[24] = 16
    expect(decodePngBitmap(sixteen)).toBeNull()
    const interlaced = Buffer.from(good); interlaced[28] = 1
    expect(decodePngBitmap(interlaced)).toBeNull()
  })

  it("agrees with the crop code on what a window of the picture holds", () => {
    const png = makePng(2, rgba, 6, [1, 2, 4])
    const window = decodePngBitmap(cropPngRows(png, 1, 2)!)!
    expect(Array.from(window.data)).toEqual(rgba.slice(1).flat(2))
  })
})
