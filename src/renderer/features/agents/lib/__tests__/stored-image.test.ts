import { afterEach, describe, expect, it, vi } from "vitest"
import { hasStoredImage, readStoredImageBase64, storedImageUrl } from "../stored-image"

describe("stored-image", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("shows an inline payload as a data URL and a saved picture through gora-asset://", () => {
    expect(storedImageUrl({ base64Data: "QUJD", mediaType: "image/png" })).toBe("data:image/png;base64,QUJD")
    expect(storedImageUrl({ assetId: "abc12345", mediaType: "image/png" })).toBe("gora-asset://abc12345")
    expect(storedImageUrl({ url: "https://x/y.png" })).toBe("https://x/y.png")
    expect(storedImageUrl({ mediaType: "image/png" })).toBe("")
    expect(hasStoredImage({ assetId: "abc12345" })).toBe(true)
    expect(hasStoredImage(undefined)).toBe(false)
  })

  it("reads the payload inline, else fetches the asset, else null", async () => {
    expect(await readStoredImageBase64({ base64Data: "QUJD" })).toBe("QUJD")
    expect(await readStoredImageBase64({ mediaType: "image/png" })).toBeNull()
    const fetchMock = vi.fn(async () => ({ ok: false }))
    vi.stubGlobal("fetch", fetchMock)
    expect(await readStoredImageBase64({ assetId: "abc12345" })).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith("gora-asset://abc12345")
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline") }))
    expect(await readStoredImageBase64({ assetId: "abc12345" })).toBeNull()
  })
})
