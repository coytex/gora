import { createHash, randomBytes } from "node:crypto"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../renderer/lib/i18n", () => ({ translate: (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ""}` }))

import { uploadFile, UploadError } from "./uploader"

type Fault = "throw" | "503" | "stale" | "lose-chunk"

/** The resumable upload API of src/server/uploads.ts, in memory, with faults on demand. */
function fakeServer(options: { faults?: Fault[]; committed?: string } = {}) {
  const faults = [...(options.faults ?? [])]
  const uploads = new Map<string, { size: number; sha256: string; data: Buffer[]; received: number }>()
  const calls: string[] = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetchImpl = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? "GET"
    calls.push(`${method} ${path}`)
    if (path === "/uploads" && method === "POST") {
      const body = JSON.parse(String(init.body)) as { sha256: string; size: number }
      if (options.committed) return json(200, { uploadId: "u1", received: body.size, size: body.size, committedAssetId: options.committed })
      const id = `u${body.sha256.slice(0, 8)}`
      const known = uploads.get(id) ?? { size: body.size, sha256: body.sha256, data: [], received: 0 }
      uploads.set(id, known)
      return json(known.received ? 200 : 201, { uploadId: id, received: known.received, size: known.size, committedAssetId: null })
    }
    const match = /^\/uploads\/([^/]+)(\/commit)?$/.exec(path)
    const upload = match ? uploads.get(decodeURIComponent(match[1]!)) : undefined
    if (!match || !upload) return json(404, { error: "not_found" })
    if (match[2]) {
      const all = Buffer.concat(upload.data)
      if (all.length !== upload.size) return json(409, { error: "incomplete", received: all.length })
      if (createHash("sha256").update(all).digest("hex") !== upload.sha256) return json(400, { error: "sha256_mismatch" })
      return json(200, { asset: { id: match[1], kind: "file-upload", name: "x", mime: "x", size: upload.size, sha256: upload.sha256, url: `/assets/${match[1]}` } })
    }
    if (method === "GET") return json(200, { uploadId: match[1], received: upload.received, size: upload.size })
    const fault = faults.shift()
    if (fault === "throw") throw new TypeError("Failed to fetch")
    if (fault === "503") return json(503, { error: "busy" })
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String((init.headers as Record<string, string>)["content-range"]))!
    const start = Number(range[1])
    if (start !== upload.received) return json(409, { error: "range", received: upload.received })
    const bytes = Buffer.from(await (init.body as Blob).arrayBuffer())
    if (fault === "stale") {
      // The chunk reached the server but the answer was lost: the client retries the same range and gets a 409.
      upload.data.push(bytes)
      upload.received += bytes.length
      throw new TypeError("Failed to fetch")
    }
    if (fault === "lose-chunk") return json(200, { received: upload.received })
    upload.data.push(bytes)
    upload.received += bytes.length
    return json(200, { received: upload.received })
  }
  return { fetch: fetchImpl, calls, uploads }
}

const spec = { kind: "file-upload", ownerType: "file-manager", ownerId: "drive", name: "big.bin" }
const noSleep = async () => {}

describe("uploadFile", () => {
  it("uploads in chunks with the right Content-Range, hashes first and commits", async () => {
    const server = fakeServer()
    const bytes = randomBytes(300_000)
    const progress: number[] = []
    const prepared: number[] = []
    const asset = await uploadFile(new Blob([bytes]), spec, { fetch: server.fetch, chunkBytes: 128 * 1024, sleep: noSleep }, { onProgress: (received) => progress.push(received), onPrepare: (hashed) => prepared.push(hashed) })
    expect(asset.size).toBe(300_000)
    expect(progress).toEqual([0, 131072, 262144, 300000])
    expect(prepared.at(-1)).toBe(300_000)
    expect(server.calls.filter((call) => call.startsWith("PUT"))).toHaveLength(3)
    expect(Buffer.concat([...server.uploads.values()][0]!.data).equals(bytes)).toBe(true)
  })

  it("resumes after a dropped connection, a 503 and an answer lost on the way (409 stale offset)", async () => {
    const server = fakeServer({ faults: ["throw", "503", "stale"] })
    const bytes = randomBytes(500_000)
    const resumes: string[] = []
    const asset = await uploadFile(new Blob([bytes]), spec, { fetch: server.fetch, chunkBytes: 64 * 1024, sleep: noSleep }, { onResume: (_received, reason) => resumes.push(reason) })
    expect(asset.size).toBe(500_000)
    expect(resumes.length).toBeGreaterThanOrEqual(3)
    expect(Buffer.concat([...server.uploads.values()][0]!.data).equals(bytes)).toBe(true)
  })

  it("continues a pending upload of the same bytes from where the server stands (reload and pick again)", async () => {
    const server = fakeServer()
    const bytes = randomBytes(200_000)
    const controller = new AbortController()
    let puts = 0
    const aborting: typeof server.fetch = async (path, init) => {
      if (init?.method === "PUT" && (puts += 1) === 2) controller.abort()
      if (controller.signal.aborted) throw new DOMException("aborted", "AbortError")
      return server.fetch(path, init)
    }
    await expect(uploadFile(new Blob([bytes]), spec, { fetch: aborting, chunkBytes: 64 * 1024, sleep: noSleep }, { signal: controller.signal })).rejects.toBeDefined()
    const pending = [...server.uploads.values()][0]!
    expect(pending.received).toBeGreaterThan(0)
    expect(pending.received).toBeLessThan(200_000)
    const first = pending.received
    const resumed: number[] = []
    const asset = await uploadFile(new Blob([bytes]), spec, { fetch: server.fetch, chunkBytes: 64 * 1024, sleep: noSleep }, { onResume: (received) => resumed.push(received) })
    expect(resumed[0]).toBe(first)
    expect(asset.size).toBe(200_000)
    expect(Buffer.concat(pending.data).equals(bytes)).toBe(true)
  })

  it("gives up after too many failures with a message, not a hang", async () => {
    const server = fakeServer({ faults: Array.from({ length: 20 }, () => "throw" as const) })
    await expect(uploadFile(new Blob([randomBytes(1000)]), spec, { fetch: server.fetch, sleep: noSleep })).rejects.toMatchObject({ code: "too_many_failures" })
  })

  it("answers an already committed upload without sending a byte", async () => {
    const server = fakeServer({ committed: "assetabc12345" })
    const asset = await uploadFile(new Blob([randomBytes(100)]), spec, { fetch: server.fetch, sleep: noSleep })
    expect(asset.id).toBe("assetabc12345")
    expect(server.calls.some((call) => call.startsWith("PUT"))).toBe(false)
  })

  it("refuses an empty file, and a refused begin carries the reason", async () => {
    await expect(uploadFile(new Blob([]), spec, { fetch: fakeServer().fetch })).rejects.toMatchObject({ code: "empty_file" })
    const refusing = async () => new Response(JSON.stringify({ error: "too_large" }), { status: 413 })
    await expect(uploadFile(new Blob([randomBytes(10)]), spec, { fetch: refusing })).rejects.toBeInstanceOf(UploadError)
    await expect(uploadFile(new Blob([randomBytes(10)]), spec, { fetch: refusing })).rejects.toMatchObject({ code: "begin_failed", status: 413 })
  })

  it("keeps sending when an answer says the server has less than was sent", async () => {
    const server = fakeServer({ faults: ["lose-chunk"] })
    const bytes = randomBytes(150_000)
    const asset = await uploadFile(new Blob([bytes]), spec, { fetch: server.fetch, chunkBytes: 1_000_000, sleep: noSleep })
    expect(asset.size).toBe(150_000)
    expect(Buffer.concat([...server.uploads.values()][0]!.data).equals(bytes)).toBe(true)
  })
})
