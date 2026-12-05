import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { downloadFile, isAllowedHost, resolveUrl, SpeedMeter, verifyFile } from "../download"

const data = Buffer.alloc(100_000, 7)
const sha = createHash("sha256").update(data).digest("hex")
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "lm-dl-")) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/** A fake huggingface.co: redirects to a CDN host, honours Range. */
function fakeFetch(log: string[] = []): typeof fetch {
  return (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input))
    log.push(`${url.hostname} ${(init?.headers as Record<string, string> | undefined)?.Range ?? ""}`)
    if (url.hostname === "huggingface.co") return new Response(null, { status: 302, headers: { location: "https://cdn-lfs.hf.co/blob" } })
    const range = (init?.headers as Record<string, string> | undefined)?.Range
    if (range) {
      const from = Number(/bytes=(\d+)-/.exec(range)![1])
      return new Response(data.subarray(from), { status: 206 })
    }
    return new Response(data, { status: 200 })
  }) as typeof fetch
}
const spec = { path: "m-Q4_K_M.gguf", name: "m-Q4_K_M.gguf", size: data.length, sha256: sha }

describe("download", () => {
  it("allows only Hugging Face hosts", () => {
    expect(isAllowedHost("huggingface.co")).toBe(true)
    expect(isAllowedHost("cdn-lfs.hf.co")).toBe(true)
    for (const h of ["evil.com", "huggingface.co.evil.com", "nothf.co"]) expect(isAllowedHost(h)).toBe(false)
    expect(resolveUrl("a/b", "Q4/m.gguf")).toBe("https://huggingface.co/a/b/resolve/main/Q4/m.gguf")
    expect(() => resolveUrl("../b", "m.gguf")).toThrow()
  })

  it("downloads through a redirect and verifies the sha256", async () => {
    const log: string[] = []
    const path = await downloadFile({ repo: "a/b", file: spec, dir, onBytes: () => undefined, fetch: fakeFetch(log) })
    expect((await readFile(path)).equals(data)).toBe(true)
    expect(log.map((l) => l.split(" ")[0])).toEqual(["huggingface.co", "cdn-lfs.hf.co"])
    await expect(verifyFile(dir, spec)).resolves.toBeUndefined()
  })

  it("resumes from the bytes already on disk", async () => {
    await writeFile(join(dir, "m-Q4_K_M.gguf.part"), data.subarray(0, 40_000))
    const log: string[] = []
    await downloadFile({ repo: "a/b", file: spec, dir, onBytes: () => undefined, fetch: fakeFetch(log) })
    expect(log.some((l) => l.endsWith("bytes=40000-"))).toBe(true)
    expect((await readFile(join(dir, spec.name))).equals(data)).toBe(true)
  })

  it("refuses a redirect off Hugging Face", async () => {
    const evil = (async (input: URL | string) => new URL(String(input)).hostname === "huggingface.co"
      ? new Response(null, { status: 302, headers: { location: "https://evil.example/x" } }) : new Response(data)) as typeof fetch
    await expect(downloadFile({ repo: "a/b", file: spec, dir, onBytes: () => undefined, fetch: evil, attempts: 1 })).rejects.toThrow()
  })

  it("deletes a file whose checksum does not match", async () => {
    await writeFile(join(dir, spec.name), Buffer.alloc(data.length, 1))
    await expect(verifyFile(dir, spec)).rejects.toThrow()
    expect(await stat(join(dir, spec.name)).catch(() => null)).toBeNull()
  })

  it("measures speed and ETA over a window", () => {
    const meter = new SpeedMeter(5000)
    meter.push(0, 0)
    meter.push(10_000, 1000)
    expect(meter.bytesPerSec()).toBe(10_000)
    expect(meter.etaSec(50_000)).toBe(5)
  })
})
