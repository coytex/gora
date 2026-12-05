#!/usr/bin/env node
// Checks that a desktop artifact really contains the build it is about to be published as: the main bundle carries the
// literal `gora-build-marker=<version>+<build>` (electron.vite.config.ts) and every marker found must equal the expected one.
// Run it before `gora-release publish`, with the same --build and --version the publisher gets.
//
//   node scripts/release/verify-desktop-artifact.mjs --build 1762900000 --version 0.0.114 --zip Gora-0.0.114-mac-arm64.zip
//   node scripts/release/verify-desktop-artifact.mjs --build N --version V --asar path/to/app.asar   (also out/main/index.js)
//
// A .zip is read directly (no unzip needed on the server): the entry Contents/Resources/app.asar of the macOS bundle is
// inflated and scanned. AppImage and installer payloads are compressed, so verify the asar or the out/ directory they
// were built from (--asar accepts any file).
import { createReadStream } from "node:fs"
import { open } from "node:fs/promises"
import { createInflateRaw } from "node:zlib"

/**
 * Stream of the (inflated) zip entry whose name ends with `suffix`, or null. Reads the central directory, so it works
 * for archives written with data descriptors (ditto). zip64 archives (over 4 GB) are not supported and say so.
 */
export async function zipEntryStream(zipPath, suffix) {
  const fh = await open(zipPath, "r")
  try {
    const { size } = await fh.stat()
    const tailLength = Math.min(size, 65557)
    const tail = Buffer.alloc(tailLength)
    await fh.read(tail, 0, tailLength, size - tailLength)
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (eocd < 0) throw new Error("not a zip file (no end of central directory)")
    const entries = tail.readUInt16LE(eocd + 10)
    const dirSize = tail.readUInt32LE(eocd + 12)
    const dirOffset = tail.readUInt32LE(eocd + 16)
    if (entries === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) throw new Error("zip64 archives are not supported")
    const dir = Buffer.alloc(dirSize)
    await fh.read(dir, 0, dirSize, dirOffset)
    let pos = 0
    for (let i = 0; i < entries; i++) {
      if (dir.readUInt32LE(pos) !== 0x02014b50) throw new Error("corrupt zip central directory")
      const method = dir.readUInt16LE(pos + 10)
      const compressed = dir.readUInt32LE(pos + 20)
      const nameLength = dir.readUInt16LE(pos + 28)
      const extraLength = dir.readUInt16LE(pos + 30)
      const commentLength = dir.readUInt16LE(pos + 32)
      const localOffset = dir.readUInt32LE(pos + 42)
      const name = dir.toString("utf8", pos + 46, pos + 46 + nameLength)
      pos += 46 + nameLength + extraLength + commentLength
      if (!name.endsWith(suffix)) continue
      const local = Buffer.alloc(30)
      await fh.read(local, 0, 30, localOffset)
      if (local.readUInt32LE(0) !== 0x04034b50) throw new Error("corrupt zip local header")
      const start = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
      const raw = createReadStream(zipPath, { start, end: start + compressed - 1 })
      if (method === 0) return raw
      if (method === 8) return raw.pipe(createInflateRaw())
      throw new Error(`unsupported zip compression method ${method}`)
    }
    return null
  } finally {
    await fh.close()
  }
}

const MARKER = /gora-build-marker=([0-9A-Za-z.+-]+?)\+(\d+)/g

/** Scans a byte stream for build markers; returns every distinct "version+build" found. */
export async function scanMarkers(stream) {
  const found = new Set()
  let carry = ""
  for await (const chunk of stream) {
    const text = carry + Buffer.from(chunk).toString("latin1")
    for (const m of text.matchAll(MARKER)) found.add(`${m[1]}+${m[2]}`)
    carry = text.slice(-128)
  }
  for (const m of carry.matchAll(MARKER)) found.add(`${m[1]}+${m[2]}`)
  return [...found]
}

export function judge(found, version, build) {
  const expected = `${version}+${build}`
  if (found.length === 0) return { ok: false, reason: "no build marker found in the artifact (was it built with this repo's electron.vite.config.ts?)" }
  const other = found.filter((f) => f !== expected)
  if (other.length > 0) return { ok: false, reason: `the artifact says ${other.join(", ")}, expected ${expected}` }
  return { ok: true, reason: `artifact is build ${expected}` }
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const build = arg("build")
  const version = arg("version")
  if (!build || !/^[1-9]\d*$/.test(build) || !version) { console.error("usage: verify-desktop-artifact.mjs --build N --version V (--zip FILE | --asar FILE)"); process.exit(2) }
  const zip = arg("zip")
  const file = arg("asar")
  if (!zip === !file) { console.error("give exactly one of --zip or --asar"); process.exit(2) }
  let found
  if (zip) {
    let entry
    try { entry = await zipEntryStream(zip, "/Contents/Resources/app.asar") } catch (error) { console.error(`could not read ${zip}: ${error.message}`); process.exit(1) }
    if (!entry) { console.error("could not find Contents/Resources/app.asar in the zip"); process.exit(1) }
    found = await scanMarkers(entry)
  } else {
    found = await scanMarkers(createReadStream(file))
  }
  const verdict = judge(found, version, build)
  console[verdict.ok ? "log" : "error"](verdict.ok ? `ok: ${verdict.reason}` : `refused: ${verdict.reason}`)
  process.exit(verdict.ok ? 0 : 1)
}

import { fileURLToPath } from "node:url"
if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
