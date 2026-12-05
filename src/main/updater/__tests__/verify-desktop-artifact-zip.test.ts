import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { deflateRawSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { tempDir } from "./release-fixture"

// @ts-expect-error plain ESM script with no type declarations
import { scanMarkers, zipEntryStream } from "../../../../scripts/release/verify-desktop-artifact.mjs"

function crc32(buf: Buffer): number {
  let c = ~0
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) }
  return ~c >>> 0
}

/** A minimal zip writer (stored or deflated entries), enough to exercise the reader without zip tools. */
function makeZip(files: Array<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name)
    const body = f.deflate ? deflateRawSync(f.data) : f.data
    const method = f.deflate ? 8 : 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc32(f.data), 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(method, 10)
    cd.writeUInt32LE(crc32(f.data), 16); cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(f.data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42)
    locals.push(local, name, body)
    central.push(cd, name)
    offset += 30 + name.length + body.length
  }
  const dir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, dir, end])
}

const asarWith = (version: string, build: number) => Buffer.concat([Buffer.from("asar-header"), Buffer.alloc(5000, 7), Buffer.from(`gora-build-marker=${version}+${build}`), Buffer.alloc(100, 1)])

describe("verify-desktop-artifact reads a macOS zip without unzip", () => {
  it("finds app.asar among other entries, stored or deflated", async () => {
    const dir = await tempDir("zip")
    for (const deflate of [false, true]) {
      const zip = join(dir, `g-${deflate}.zip`)
      writeFileSync(zip, makeZip([
        { name: "Gora.app/Contents/Info.plist", data: Buffer.from("plist") },
        { name: "Gora.app/Contents/Resources/app.asar", data: asarWith("0.0.114", 123), deflate },
        { name: "Gora.app/Contents/Resources/other.asar", data: asarWith("9.9.9", 1), deflate },
      ]))
      const stream = await zipEntryStream(zip, "/Contents/Resources/app.asar")
      expect(await scanMarkers(stream)).toEqual(["0.0.114+123"])
      const run = (build: string) => spawnSync(process.execPath, [join(process.cwd(), "scripts/release/verify-desktop-artifact.mjs"), "--version", "0.0.114", "--build", build, "--zip", zip], { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } })
      expect(run("123").status).toBe(0)
      expect(run("124").status).toBe(1)
    }
  })
  it("says so when the zip has no app.asar or is not a zip", async () => {
    const dir = await tempDir("zip")
    const zip = join(dir, "none.zip")
    writeFileSync(zip, makeZip([{ name: "Gora.app/Contents/Info.plist", data: Buffer.from("plist") }]))
    expect(await zipEntryStream(zip, "/Contents/Resources/app.asar")).toBeNull()
    const junk = join(dir, "junk.zip")
    writeFileSync(junk, "not a zip at all")
    await expect(zipEntryStream(junk, "/x")).rejects.toThrow(/not a zip/)
  })
})
