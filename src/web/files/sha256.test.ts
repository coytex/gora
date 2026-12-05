import { createHash, randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { Sha256, sha256Blob } from "./sha256"

const reference = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

describe("Sha256", () => {
  it("matches the known vectors", () => {
    expect(new Sha256().update(new Uint8Array()).digestHex()).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    expect(new Sha256().update(new TextEncoder().encode("abc")).digestHex()).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(new Sha256().update(new TextEncoder().encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).digestHex()).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
  })

  it("agrees with node:crypto around every padding boundary, however the input is split", () => {
    for (const size of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 4096, 65537]) {
      const bytes = new Uint8Array(randomBytes(size))
      expect(new Sha256().update(bytes).digestHex()).toBe(reference(bytes))
      // Odd split sizes exercise the partial block buffer.
      const hash = new Sha256()
      for (let offset = 0; offset < bytes.length; offset += 37) hash.update(bytes.subarray(offset, offset + 37))
      expect(hash.digestHex()).toBe(reference(bytes))
    }
  })

  it("hashes a Blob in pieces, reports progress and can be aborted", async () => {
    const bytes = new Uint8Array(randomBytes(3 * 1024 * 1024 + 123))
    const seen: number[] = []
    const digest = await sha256Blob(new Blob([bytes]), { pieceBytes: 1024 * 1024, onProgress: (hashed) => seen.push(hashed) })
    expect(digest).toBe(reference(bytes))
    expect(seen).toEqual([1024 * 1024, 2 * 1024 * 1024, 3 * 1024 * 1024, bytes.length])
    const controller = new AbortController()
    controller.abort()
    await expect(sha256Blob(new Blob([bytes]), { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" })
  })

  it("is fast enough for large files (50 MB under a few seconds)", async () => {
    const bytes = new Uint8Array(randomBytes(8 * 1024 * 1024))
    const started = Date.now()
    const hash = new Sha256()
    for (let i = 0; i < 6; i += 1) hash.update(bytes)
    hash.digestHex()
    expect(Date.now() - started).toBeLessThan(6000)
  })
})
