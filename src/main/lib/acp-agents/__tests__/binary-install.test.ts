/**
 * The real effects of an install against a local server: the download's hash and the unpacked binary's hash decide,
 * a mismatch leaves nothing on disk, and the npm lock's integrity is read the way npm writes it.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AcpAgentSpec, AcpInstallRecipe } from "../../../../shared/acp-agent-spec"
import { hashFile, installAcpBinary, lockedIntegrity } from "../binary-install"

const root = mkdtempSync(join(tmpdir(), "gora-acp-install-"))
const binary = Buffer.from("#!/bin/sh\necho 1.2.3\n")
const sha = (algo: "sha256" | "sha512", data: Buffer) => createHash(algo).update(data).digest("hex")

let server: Server
let base = ""
let archive: Buffer
beforeAll(async () => {
  // A tar.gz with one member, built with the system tar like a vendor would.
  const build = mkdtempSync(join(root, "build-"))
  const { writeFileSync, chmodSync } = await import("node:fs")
  writeFileSync(join(build, "antigravity"), binary)
  chmodSync(join(build, "antigravity"), 0o755)
  spawnSync("tar", ["-czf", join(build, "a.tar.gz"), "-C", build, "antigravity"])
  archive = readFileSync(join(build, "a.tar.gz"))
  server = createServer((req, res) => {
    if (req.url === "/tool.gz") return void res.end(gzipSync(binary))
    if (req.url === "/tool.tar.gz") return void res.end(archive)
    if (req.url === "/raw") return void res.end(binary)
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(() => { server.close(); rmSync(root, { recursive: true, force: true }) })

const spec = {} as AcpAgentSpec
const download = (file: Record<string, unknown>): AcpInstallRecipe => ({ kind: "download", version: "1.2.3", bin: "tool", files: { "linux-x64": file as never } })

describe("a download", () => {
  it("gzip: unpacked, the binary's hash checked, made executable", async () => {
    const dir = join(root, "gz")
    const rel = await installAcpBinary(spec, download({ url: `${base}/tool.gz`, pack: "gz", binaryHash: { algo: "sha256", value: sha("sha256", binary) } }), dir, "linux-x64")
    expect(rel).toBe("tool")
    expect(readFileSync(join(dir, rel))).toEqual(binary)
    expect(statSync(join(dir, rel)).mode & 0o111).not.toBe(0)
    expect(existsSync(join(dir, ".download"))).toBe(false)
  })

  it("tar.gz: the archive's hash and the member are used (sha512, like the vendor's manifest)", async () => {
    const dir = join(root, "tgz")
    const rel = await installAcpBinary(spec, download({ url: `${base}/tool.tar.gz`, pack: "tar.gz", member: "antigravity", hash: { algo: "sha512", value: sha("sha512", archive) } }), dir, "linux-x64")
    expect(readFileSync(join(dir, rel))).toEqual(binary)
    expect(existsSync(join(dir, ".extract"))).toBe(false)
  })

  it("a hash that differs is refused and the folder is removed", async () => {
    const dir = join(root, "bad")
    await expect(installAcpBinary(spec, download({ url: `${base}/tool.gz`, pack: "gz", binaryHash: { algo: "sha256", value: "0".repeat(64) } }), dir, "linux-x64")).rejects.toMatchObject({ code: "checksum" })
    expect(existsSync(dir)).toBe(false)
    await expect(installAcpBinary(spec, download({ url: `${base}/tool.tar.gz`, pack: "tar.gz", member: "antigravity", hash: { algo: "sha512", value: "f".repeat(128) } }), join(root, "bad2"), "linux-x64")).rejects.toMatchObject({ code: "checksum" })
    expect(existsSync(join(root, "bad2"))).toBe(false)
  })

  it("a file without any pinned hash is never installed", async () => {
    await expect(installAcpBinary(spec, download({ url: `${base}/raw`, pack: "raw" }), join(root, "nohash"), "linux-x64")).rejects.toMatchObject({ code: "checksum" })
  })

  it("a missing file, and a platform without an entry, are plain failures", async () => {
    await expect(installAcpBinary(spec, download({ url: `${base}/nope`, pack: "raw", hash: { algo: "sha256", value: "0".repeat(64) } }), join(root, "gone"), "linux-x64")).rejects.toMatchObject({ code: "download-failed" })
    await expect(installAcpBinary(spec, download({ url: `${base}/raw`, pack: "raw", hash: { algo: "sha256", value: "0".repeat(64) } }), join(root, "other"), "darwin-arm64")).rejects.toMatchObject({ code: "unsupported-platform" })
  })

  it("hashFile hashes what is on disk", async () => {
    const dir = join(root, "gz")
    expect(await hashFile(join(dir, "tool"), "sha256")).toBe(sha("sha256", binary))
  })
})

describe("npm", () => {
  it("reads the integrity npm recorded for a package, and nothing for a lock without it", () => {
    const lock = JSON.stringify({ packages: { "": {}, "node_modules/opencode-ai": { version: "1.19.6", integrity: "sha512-abc==" }, "node_modules/@qwen-code/qwen-code": { integrity: "sha512-def==" } } })
    expect(lockedIntegrity(lock, "opencode-ai")).toBe("sha512-abc==")
    expect(lockedIntegrity(lock, "@qwen-code/qwen-code")).toBe("sha512-def==")
    expect(lockedIntegrity(lock, "other")).toBeNull()
    expect(lockedIntegrity("not json", "opencode-ai")).toBeNull()
  })
})
