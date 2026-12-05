import { describe, expect, it, vi } from "vitest"
import { withStudioModelDefaults, type StudioKind, type StudioProviderId } from "../../../../shared/studio"
import { createStudioCatalogs } from "../catalog"
import { adaptersWith, imageModel, keysWith } from "./harness"

const local = (id: string, kind: StudioKind = "audio") => withStudioModelDefaults({ provider: "local-server", id, kind, label: id, price: { unit: "free", usd: 0 }, free: true })
const keyless = { resolve: async (provider: StudioProviderId) => (provider === "local-server" ? { key: "", source: "none" as const, reusedFrom: null } : null), save: async () => {} }

describe("studio catalogs", () => {
  it("lists a keyed provider once an hour per kind, and only providers that offer the kind", async () => {
    const listModels = vi.fn(async () => [imageModel()])
    let clock = 1000
    const catalogs = createStudioCatalogs({ adapters: adaptersWith({ openrouter: { listModels } }), keys: keysWith(), now: () => clock })
    await catalogs.get("image")
    await catalogs.get("image")
    expect(listModels).toHaveBeenCalledTimes(1)
    clock += 61 * 60_000
    await catalogs.get("image")
    expect(listModels).toHaveBeenCalledTimes(2)
    // OpenAI does not offer videos in the presets: no call for a kind it does not list.
    const openai = vi.fn(async () => [imageModel()])
    const other = createStudioCatalogs({ adapters: adaptersWith({ openai: { listModels: openai } }), keys: keysWith(), now: () => clock })
    await other.get("video")
    expect(openai).not.toHaveBeenCalled()
  })

  it("lists a keyless provider's models when its adapter says it is available", async () => {
    const available = vi.fn(async () => ({ ok: true, reasonKey: null }))
    const listModels = vi.fn(async (_key: string, kind: StudioKind) => [local("piper", kind)])
    const catalogs = createStudioCatalogs({ adapters: adaptersWith({ "local-server": { listModels, available } }), keys: keyless })
    const catalog = await catalogs.get("audio")
    expect(catalog.models.map((m) => m.id)).toEqual(["piper"])
    expect(catalog.errors).toEqual([])
    expect(listModels.mock.calls[0]![0]).toBe("")
  })

  it("does not list an unavailable keyless provider, shows no error for it, and does not cache the empty answer", async () => {
    let ok = false
    const listModels = vi.fn(async (_key: string, kind: StudioKind) => [local("piper", kind)])
    const catalogs = createStudioCatalogs({ adapters: adaptersWith({ "local-server": { listModels, available: async () => ({ ok, reasonKey: "x" }) } }), keys: keyless })
    expect((await catalogs.get("audio")).models).toEqual([])
    expect((await catalogs.get("audio")).errors).toEqual([])
    expect(listModels).not.toHaveBeenCalled()
    expect(await catalogs.find("local-server", "audio", "piper")).toBeNull()
    ok = true
    expect((await catalogs.get("audio")).models.map((m) => m.id)).toEqual(["piper"])
  })

  it("skips a provider with no key, and a keyless provider that cannot answer available()", async () => {
    const catalogs = createStudioCatalogs({ adapters: adaptersWith({ "local-server": { available: async () => { throw new Error("boom") }, listModels: async () => [local("a")] } }), keys: keyless })
    // A throwing available() is treated as «no answer»: the list is still asked for.
    expect((await catalogs.get("audio")).models.map((m) => m.id)).toEqual(["a"])
    const none = createStudioCatalogs({ adapters: adaptersWith(), keys: keysWith({}) })
    expect((await none.get("image")).models).toEqual([])
  })

  it("forget(provider) clears every kind, so the next list is fetched again", async () => {
    const listModels = vi.fn(async (_key: string, kind: StudioKind) => [local(`m-${kind}`, kind)])
    const catalogs = createStudioCatalogs({ adapters: adaptersWith({ "local-server": { listModels } }), keys: keyless })
    for (const kind of ["image", "audio", "transcript"] as const) await catalogs.get(kind)
    expect(listModels).toHaveBeenCalledTimes(3)
    for (const kind of ["image", "audio", "transcript"] as const) await catalogs.get(kind)
    expect(listModels).toHaveBeenCalledTimes(3)
    catalogs.forget("local-server")
    for (const kind of ["image", "audio", "transcript"] as const) await catalogs.get(kind)
    expect(listModels).toHaveBeenCalledTimes(6)
  })

  it("finds one model from the cache, and falls back to an older list when a refresh fails", async () => {
    let fail = false
    let clock = 0
    const listModels = vi.fn(async () => { if (fail) throw new Error("outage"); return [imageModel()] })
    const catalogs = createStudioCatalogs({ adapters: adaptersWith({ openrouter: { listModels } }), keys: keysWith(), now: () => clock })
    expect((await catalogs.find("openrouter", "image", "vendor/image-1"))?.label).toBe("Image One")
    expect(await catalogs.find("openrouter", "image", "nope")).toBeNull()
    clock += 2 * 60 * 60_000
    fail = true
    expect((await catalogs.find("openrouter", "image", "vendor/image-1"))?.label).toBe("Image One")
  })
})
