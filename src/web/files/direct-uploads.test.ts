import { randomBytes } from "node:crypto"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../renderer/lib/i18n", () => ({ translate: (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ""}` }))

import { FILE_UPLOAD_KIND, FILE_UPLOAD_OWNER, STUDIO_AUDIO_INPUT_KIND, STUDIO_OWNER } from "./constants"
import { createDirectUploads, STUDIO_AUDIO_UPLOAD_BYTES_MAX } from "./direct-uploads"
import { FileRegistry } from "./registry"

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

function server() {
  const begins: Array<Record<string, unknown>> = []
  let received = 0
  const fetchImpl = async (path: string, init: RequestInit = {}) => {
    if (path === "/uploads") {
      begins.push(JSON.parse(String(init.body)))
      received = 0
      return json(201, { uploadId: "upabcdef123", received: 0 })
    }
    if (path.endsWith("/commit")) return json(200, { asset: { id: "upabcdef123" } })
    received += (init.body as Blob).size
    return json(200, { received })
  }
  return { fetchImpl, begins }
}

describe("constants", () => {
  it("are the ones the server and the Mac use", async () => {
    const ids = await import("../../main/lib/assets/ids")
    expect(FILE_UPLOAD_KIND).toBe(ids.FILE_UPLOAD_KIND)
    expect(FILE_UPLOAD_OWNER).toBe(ids.FILE_UPLOAD_OWNER)
    expect(STUDIO_AUDIO_INPUT_KIND).toBe(ids.STUDIO_AUDIO_INPUT_KIND)
    expect(STUDIO_OWNER).toBe(ids.STUDIO_OWNER)
  })
})

describe("direct uploads", () => {
  it("a chat attachment: uploaded, imported into the folder, progress by key, the path comes back", async () => {
    const registry = new FileRegistry()
    const { fetchImpl, begins } = server()
    const calls: Array<{ path: string; input: unknown }> = []
    const uploads = createDirectUploads({ registry, fetch: fetchImpl, call: (async (_t: string, path: string, input: unknown) => { calls.push({ path, input }); return { name: "a.png", path: "library/chat-attachments/a.png" } }) as never })
    const path = registry.addFile(new File([randomBytes(2000)], "a.png"))
    const entry = await uploads.upload({ dir: "library/chat-attachments", localPath: path, key: "k1" })
    expect(entry).toMatchObject({ path: "library/chat-attachments/a.png" })
    expect(begins[0]).toMatchObject({ kind: "file-upload", ownerType: "file-manager", ownerId: "drive", name: "a.png", size: 2000 })
    expect(calls[0]).toEqual({ path: "fileManager.importUpload", input: { uploadId: "upabcdef123", dir: "library/chat-attachments", name: "a.png" } })
    expect(uploads.progress(["k1", "other"])).toEqual({ k1: { received: 2000, size: 2000, state: "done" } })
  })

  it("an empty file is created by the server, a failure is remembered", async () => {
    const registry = new FileRegistry()
    const calls: string[] = []
    const uploads = createDirectUploads({ registry, fetch: server().fetchImpl, call: (async (_t: string, path: string) => { calls.push(path); if (path === "fileManager.createFile") throw new Error("boom"); return {} }) as never })
    await expect(uploads.upload({ dir: "lib", localPath: registry.addFile(new File([], "e.txt")), key: "k2" })).rejects.toThrow("boom")
    expect(uploads.progress(["k2"]).k2).toMatchObject({ state: "failed", error: "boom" })
    await expect(uploads.upload({ dir: "lib", localPath: "/web-upload/gone/x", key: "k3" })).rejects.toThrow()
  })

  it("Studio audio becomes a studio-input-audio asset, with the 200 MB cap", async () => {
    const registry = new FileRegistry()
    const { fetchImpl, begins } = server()
    const uploads = createDirectUploads({ registry, fetch: fetchImpl, call: (async () => ({})) as never })
    const path = registry.addFile(new File([randomBytes(500)], "talk.m4a"))
    expect(await uploads.uploadStudioAudio({ localPath: path })).toEqual({ assetId: "upabcdef123" })
    expect(begins[0]).toMatchObject({ kind: "studio-input-audio", ownerType: "studio", ownerId: "studio" })
    const big = new File([new Uint8Array(1)], "big.wav")
    Object.defineProperty(big, "size", { value: STUDIO_AUDIO_UPLOAD_BYTES_MAX + 1 })
    await expect(uploads.uploadStudioAudio({ localPath: registry.addFile(big) })).rejects.toThrow("audioTooLarge")
  })
})
