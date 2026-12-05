import { describe, expect, it } from "vitest"
import { imageSize, probeVideo, sniffMime } from "../media"

const png = (width: number, height: number) => {
  const b = Buffer.alloc(32)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b)
  b.write("IHDR", 12, "latin1")
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

describe("media sniffing", () => {
  it("recognizes the formats Studio stores from their first bytes", () => {
    expect(sniffMime(png(1, 1))).toBe("image/png")
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("image/jpeg")
    expect(sniffMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]))).toBe("image/webp")
    expect(sniffMime(Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom")]))).toBe("video/mp4")
    expect(sniffMime(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0]))).toBe("video/webm")
    expect(sniffMime(Buffer.from("<html>error page</html>"))).toBeNull()
  })

  it("reads picture sizes from the headers", () => {
    expect(imageSize(png(1024, 768), "image/png")).toEqual({ width: 1024, height: 768 })
    // JPEG: SOI, an APP0 segment to skip, then SOF0 with height 600 and width 800.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03])
    expect(imageSize(jpeg, "image/jpeg")).toEqual({ width: 800, height: 600 })
    // WebP lossless: the 14-bit width-1 and height-1 sit in the first four bytes after the signature byte.
    const webp = Buffer.alloc(30)
    webp.write("RIFF", 0, "latin1"); webp.write("WEBP", 8, "latin1"); webp.write("VP8L", 12, "latin1")
    webp.writeUInt32LE(499 | (299 << 14), 21)
    expect(imageSize(webp, "image/webp")).toEqual({ width: 500, height: 300 })
    expect(imageSize(Buffer.from("junk"), "image/png")).toBeNull()
  })

  it("probes a video through ffprobe and gives nulls when it is missing or fails", async () => {
    const ok = await probeVideo("/x.mp4", async () => ({ stdout: JSON.stringify({ streams: [{ width: 1280, height: 720 }], format: { duration: "5.04" } }) }))
    expect(ok).toEqual({ width: 1280, height: 720, durationSec: 5 })
    const missing = await probeVideo("/x.mp4", async () => { throw new Error("ENOENT") })
    expect(missing).toEqual({ width: null, height: null, durationSec: null })
  })
})
