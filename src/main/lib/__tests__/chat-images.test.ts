/** Pasted pictures moved out of the transcript into the asset store. SQLite: run under Electron's Node. */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

describe.skipIf(!process.versions.electron)("chat-images", () => {
  let dir: string
  let images: typeof import("../chat-images")
  let service: typeof import("../assets/service")
  let store: InstanceType<typeof import("../assets/service").AssetStore>

  const base64 = Buffer.alloc(6000, 7).toString("base64")
  const userWith = (id: string) => ({
    id,
    role: "user",
    parts: [{ type: "text", text: "see" }, { type: "data-image", data: { base64Data: base64, mediaType: "image/png", filename: "shot.png" } }],
  })

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "gora-chat-images-"))
    images = await import("../chat-images")
    service = await import("../assets/service")
    store = new service.AssetStore({
      roots: () => ({ assets: join(dir, "assets"), staging: join(dir, "staging") }),
      repo: service.createMemoryAssetRepository(),
    })
  })

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it("moves an inline payload into the store and keeps {assetId, mediaType, filename}", () => {
    const original = [userWith("m1")]
    const { messages, moved } = images.externalizeInlineImages(original, "sub1", { store: () => store })
    expect(moved).toBe(1)
    const part = (messages[0] as any).parts[1]
    expect(part.data.base64Data).toBeUndefined()
    expect(part.data).toMatchObject({ mediaType: "image/png", filename: "shot.png", digest: images.base64Digest(base64) })
    expect(typeof part.data.assetId).toBe("string")
    const record = store.get(part.data.assetId)!
    expect(record).toMatchObject({ kind: "chat-image", ownerType: "sub-chat", ownerId: "sub1", mime: "image/png" })
    // The input is untouched and the stored JSON is small.
    expect((original[0] as any).parts[1].data.base64Data).toBe(base64)
    expect(JSON.stringify(messages).length).toBeLessThan(1000)
  })

  it("maps the same picture saved again to the same asset", () => {
    const first = images.externalizeInlineImages([userWith("a")], "sub2", { store: () => store })
    const second = images.externalizeInlineImages([userWith("a")], "sub2", { store: () => store })
    expect((second.messages[0] as any).parts[1].data.assetId).toBe((first.messages[0] as any).parts[1].data.assetId)
    expect(store.list({ kind: "chat-image", ownerId: "sub2" })).toHaveLength(1)
  })

  it("keeps small payloads and non-image parts inline and returns the same array", () => {
    const small = [{ id: "s", role: "user", parts: [{ type: "data-image", data: { base64Data: "AAAA", mediaType: "image/png" } }] }]
    const result = images.externalizeInlineImages(small, "sub3", { store: () => store })
    expect(result.moved).toBe(0)
    expect(result.messages).toBe(small)
  })

  it("leaves the payload inline when the store fails", () => {
    const result = images.externalizeInlineImages([userWith("f")], "sub4", { store: () => { throw new Error("no runtime") } })
    expect(result.moved).toBe(0)
    expect((result.messages[0] as any).parts[1].data.base64Data).toBe(base64)
  })

  it("stored digest of an externalized picture equals the digest of its payload", () => {
    const { messages } = images.externalizeInlineImages([userWith("d")], "sub5", { store: () => store })
    expect(images.storedImageDigest((messages[0] as any).parts[1].data)).toBe(images.base64Digest(base64))
    expect(images.storedImageDigest({ base64Data: base64 })).toBe(images.base64Digest(base64))
  })
})
