import { afterEach, describe, expect, it, vi } from "vitest"
import { createNativeInstallAdapters } from "../capabilities/native-install"

afterEach(() => vi.unstubAllGlobals())
// The bottle is picked for the Mac this runs on (arm64_tahoe here).
const onMac = process.platform === "darwin" && process.arch === "arm64"
describe("typed install source resolution", () => {
  it.runIf(onMac)("resolves formulae to a host-compatible official bottle, never upstream source", async () => {
    const sha = "a".repeat(64), identity = { kind: "brew-formula" as const, identifier: "example", displayName: "Example", source: "homebrew/core" }
    vi.stubGlobal("fetch", async (url: string) => ({ ok: true, url, json: async () => ({ versions: { stable: "1.2.3" }, urls: { stable: { url: "https://publisher.example/source.tar.gz", checksum: "b".repeat(64) } }, bottle: { stable: { files: { arm64_tahoe: { url: "https://ghcr.io/v2/homebrew/core/example/blobs/sha256:abc", sha256: sha, cellar: ":any_skip_relocation" } } } } }) }))
    expect(await createNativeInstallAdapters().resolveReviewedSource(identity, new AbortController().signal)).toMatchObject({ payload: { kind: "brew-bottle" }, sha256: sha, bottleTag: "arm64_tahoe", downloadUrl: "https://ghcr.io/v2/homebrew/core/example/blobs/sha256:abc" })
  })
  it("pins official cask metadata to the exact owner-reviewed digest", async () => {
    const sha = "a".repeat(64), identity = { kind: "brew-cask" as const, identifier: "example", displayName: "Example", source: "homebrew/cask", expectedTeamId: "ABCDE12345", expectedSha256: sha }
    const fetch = vi.fn(async (url: string) => ({ ok: true, url, json: async () => ({ url: "https://publisher.example/app.dmg", version: "1.2.3", sha256: sha, artifacts: [{ app: ["Example.app"] }] }) }))
    vi.stubGlobal("fetch", fetch)
    const adapter = createNativeInstallAdapters(), signal = new AbortController().signal
    expect(await adapter.resolveReviewedSource(identity, signal)).toMatchObject({ identity, downloadUrl: "https://publisher.example/app.dmg", payload: { kind: "dmg-app", appName: "Example.app" } })
    expect(fetch.mock.calls[0][0]).toBe("https://formulae.brew.sh/api/cask/example.json")
    expect(await adapter.resolveReviewedSource({ ...identity, expectedSha256: "b".repeat(64) }, signal)).toBeUndefined()
  })
  it("rejects source redirect and non-HTTPS downloads", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, url: "https://different.example/app" }))
    const adapter = createNativeInstallAdapters(), signal = new AbortController().signal
    await expect(adapter.fetchDownload("https://publisher.example/app", signal)).rejects.toThrow()
    await expect(adapter.fetchDownload("file:///Applications/app", signal)).rejects.toThrow()
  })
})
