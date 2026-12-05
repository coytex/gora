/** The service for local providers: no key, engine state in the provider list, demo mode, and the engine operations. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StudioGenerateInput, StudioModel } from "../../../../shared/studio"
import type { StudioCatalogs } from "../catalog"
import { StudioFailure } from "../errors"
import { createStudioService } from "../service"
import { adaptersWith, engineStatus, fakeEngines, keysWith, localModel, setup } from "./harness"

let env: ReturnType<typeof setup>
afterEach(() => env?.cleanup())

function rig(options: { statuses?: ReturnType<typeof engineStatus>[]; demo?: boolean; noEngines?: boolean; models?: StudioModel[]; available?: boolean; token?: { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn> } } = {}) {
  env = setup()
  const engines = fakeEngines(options.statuses)
  const adapters = adaptersWith({ "local-server": { available: async () => ({ ok: options.available ?? true, reasonKey: null }) } })
  const keys = keysWith({})
  const models = options.models ?? [localModel()]
  const catalogs: StudioCatalogs = {
    get: vi.fn(), find: vi.fn(async (provider, kind, id) => models.find((m) => m.provider === provider && m.kind === kind && m.id === id) ?? null),
    forget: vi.fn(), lastError: () => null, noteError: vi.fn(),
  }
  const jobs = { enqueue: vi.fn(), cancel: vi.fn(async () => {}), start: vi.fn(), stop: vi.fn() }
  const service = createStudioService({
    store: env.store, adapters, keys, catalogs, jobs, assets: env.assets, now: env.now,
    engines: options.noEngines ? null : engines, demo: () => options.demo === true, ...(options.token ? { hfToken: options.token as never } : {}),
  })
  return { service, engines, catalogs, jobs, keys }
}

const speech = (over: Partial<StudioGenerateInput> = {}): StudioGenerateInput =>
  ({ provider: "local-server", model: "speaches/piper-ru", kind: "audio", prompt: "Привет", inputAssetIds: [], count: 1, ...over })
const refused = async (promise: Promise<unknown>) => ((await promise.catch((e) => e)) as StudioFailure)

describe("local providers in the provider list", () => {
  it("shows a ready engine as connected, with no key anywhere", async () => {
    const list = await rig().service.providers()
    expect(list.find((p) => p.id === "local-server")).toEqual({
      id: "local-server", connected: true, keySource: "none", reusedFrom: null, keyTail: null, lastError: null, engine: { target: "server", state: "ready", online: null },
    })
    // The Mac side has no engine until wave 2.
    expect(list.find((p) => p.id === "local-mac")).toMatchObject({ connected: false, engine: { target: "mac", state: "unavailable" } })
    // Cloud providers carry no engine.
    expect(list.find((p) => p.id === "openrouter")).not.toHaveProperty("engine")
  })

  it("picks the most useful state across engines, and counts a stopped engine as connected", async () => {
    const mixed = rig({ statuses: [engineStatus({ id: "sdcpp", state: "absent" }), engineStatus({ id: "speaches", state: "stopped" })] })
    expect((await mixed.service.providers()).find((p) => p.id === "local-server")).toMatchObject({ connected: true, engine: { state: "stopped" } })
    const absent = rig({ statuses: [engineStatus({ state: "absent" })] })
    expect((await absent.service.providers()).find((p) => p.id === "local-server")).toMatchObject({ connected: false, engine: { state: "absent" } })
    const installing = rig({ statuses: [engineStatus({ state: "installing" })] })
    expect((await installing.service.providers()).find((p) => p.id === "local-server")).toMatchObject({ connected: false, engine: { state: "installing" } })
  })

  it("is unavailable without a runtime, in demo mode, and when the runtime fails, and never throws", async () => {
    for (const options of [{ noEngines: true }, { demo: true }]) {
      expect((await rig(options).service.providers()).find((p) => p.id === "local-server")).toMatchObject({ connected: false, engine: { state: "unavailable" } })
    }
    const broken = rig()
    broken.engines.overview.mockRejectedValue(new Error("docker is down"))
    expect((await broken.service.providers()).find((p) => p.id === "local-server")).toMatchObject({ connected: false, engine: { state: "unavailable" } })
  })

  it("has no key to set, clear or test; testing asks the engine", async () => {
    const r = rig()
    expect((await refused(r.service.setKey("local-server", "abcdefghijkl"))).code).toBe("bad-request")
    await expect(r.service.clearKey("local-server")).resolves.toMatchObject({ keySource: "none" })
    await expect(r.service.testKey("local-server")).resolves.toEqual({ ok: true })
    expect(r.keys.saved).toEqual({})
    await expect(rig({ available: false }).service.testKey("local-server")).resolves.toEqual({ ok: false, error: { code: "engine-unavailable", message: null } })
    await expect(rig({ demo: true }).service.testKey("local-server")).resolves.toMatchObject({ ok: false })
  })
})

describe("generating with a local model", () => {
  it("needs no key, and a free model is queued as it is", async () => {
    const r = rig()
    const { id } = await r.service.generate(speech({ voice: "irina", language: "ru" }))
    expect(r.jobs.enqueue).toHaveBeenCalledWith(id)
    expect(r.service.get(id)).toMatchObject({ provider: "local-server", kind: "audio", costUsd: null, params: { audioKind: "speech", voice: "irina" } })
  })

  it("is refused in demo mode and where no runtime exists", async () => {
    expect((await refused(rig({ demo: true }).service.generate(speech()))).code).toBe("engine-unavailable")
    expect((await refused(rig({ noEngines: true }).service.generate(speech()))).code).toBe("engine-unavailable")
  })

  it("tells «not installed» from «no such model»", async () => {
    const none = rig({ statuses: [engineStatus({ state: "absent" })], models: [] })
    expect((await refused(none.service.generate(speech()))).code).toBe("engine-not-installed")
    const installed = rig({ models: [] })
    expect((await refused(installed.service.generate(speech()))).code).toBe("unsupported")
    expect(installed.jobs.enqueue).not.toHaveBeenCalled()
  })

  it("refuses a kind the provider's preset does not list", async () => {
    expect((await refused(rig().service.generate(speech({ kind: "video", model: "x" })))).code).toBe("unsupported")
  })
})

describe("engine operations", () => {
  it("delegate to the runtime, and a change that alters the catalog forgets the local ones", async () => {
    const r = rig()
    await r.service.engineInstall("speaches")
    await r.service.engineInstallModel("speaches", "base")
    await r.service.engineRemoveModel("speaches", "base")
    await r.service.engineStart("speaches")
    await r.service.engineStop("speaches")
    await r.service.engineRemove("speaches", true)
    expect(r.engines.install).toHaveBeenCalledWith("speaches")
    expect(r.engines.installModel).toHaveBeenCalledWith("speaches", "base")
    expect(r.engines.removeModel).toHaveBeenCalledWith("speaches", "base")
    expect(r.engines.start).toHaveBeenCalledWith("speaches")
    expect(r.engines.stop).toHaveBeenCalledWith("speaches")
    expect(r.engines.remove).toHaveBeenCalledWith("speaches", true)
    expect(r.catalogs.forget).toHaveBeenCalledWith("local-server")
    expect(r.catalogs.forget).toHaveBeenCalledWith("local-mac")
    expect(r.catalogs.forget).not.toHaveBeenCalledWith("openrouter")
    await r.service.engineCancelInstall("speaches")
    await r.service.engineSetLimits({ engineId: "speaches", threads: 2 })
    expect(r.engines.cancelInstall).toHaveBeenCalledWith("speaches")
    expect(r.engines.setLimits).toHaveBeenCalledWith({ engineId: "speaches", threads: 2 })
    await expect(r.service.engines()).resolves.toMatchObject({ engines: [{ id: "speaches" }] })
  })

  it("keeps a failed install from forgetting the catalog, and maps the runtime's failures to Studio codes", async () => {
    const r = rig()
    r.engines.install.mockRejectedValue(new StudioFailure("engine-out-of-memory", "not enough RAM"))
    expect((await refused(r.service.engineInstall("speaches"))).code).toBe("engine-out-of-memory")
    expect(r.catalogs.forget).not.toHaveBeenCalled()
    r.engines.start.mockRejectedValue(new TypeError("fetch failed"))
    expect((await refused(r.service.engineStart("speaches"))).code).toBe("unreachable")
    r.engines.stop.mockRejectedValue(new Error("boom"))
    expect((await refused(r.service.engineStop("speaches"))).code).toBe("internal")
  })

  it("are all refused in demo mode and without a runtime, and never reach the runtime", async () => {
    for (const options of [{ demo: true }, { noEngines: true }]) {
      const r = rig(options)
      const calls = [
        () => r.service.engines(), () => r.service.engineInstall("a"), () => r.service.engineCancelInstall("a"), () => r.service.engineRemove("a", false),
        () => r.service.engineInstallModel("a", "m"), () => r.service.engineRemoveModel("a", "m"), () => r.service.engineStart("a"), () => r.service.engineStop("a"),
        () => r.service.engineSetLimits({ engineId: "a" }),
      ]
      for (const call of calls) expect((await refused(call())).code).toBe("engine-unavailable")
      for (const fn of Object.values(r.engines)) expect(fn).not.toHaveBeenCalled()
    }
  })
})

describe("Hugging Face token and add-from-link calls", () => {
  const token = () => ({ get: vi.fn(async () => null as string | null), set: vi.fn(async () => {}), clear: vi.fn(async () => {}) })

  it("shows only whether a token is set and its last four characters, never the token", async () => {
    const store = token()
    const { service } = rig({ token: store })
    expect(await service.engineHfTokenStatus()).toEqual({ set: false, tail: null })
    store.get.mockResolvedValue("hf_abcdefghijklmnop")
    expect(await service.engineHfTokenSet("hf_abcdefghijklmnop")).toEqual({ set: true, tail: "mnop" })
    expect(store.set).toHaveBeenCalledWith("hf_abcdefghijklmnop")
    store.get.mockResolvedValue(null)
    expect(await service.engineHfTokenClear()).toEqual({ set: false, tail: null })
    expect(store.clear).toHaveBeenCalled()
  })

  it("refuses everything in demo mode and where there is no runtime", async () => {
    for (const options of [{ demo: true, token: token() }, { noEngines: true, token: token() }]) {
      const { service, engines } = rig(options)
      expect((await refused(service.engineHfInspect({ url: "a/b", purpose: "model" }))).code).toBe("engine-unavailable")
      expect((await refused(service.engineHfTokenSet("hf_abcdefghijkl"))).code).toBe("engine-unavailable")
      expect((await refused(service.engineHfTokenStatus())).code).toBe("engine-unavailable")
      expect(options.token.set).not.toHaveBeenCalled()
      expect(engines.hfInspect).not.toHaveBeenCalled()
    }
  })

  it("forgets the local catalogs after an install starts, so the new model shows up", async () => {
    const { service, engines, catalogs } = rig({ token: token() })
    await service.engineHfInstall({ engineId: "speaches", fitId: "speaches:piper", url: "a/b", revision: "a".repeat(40), roles: {} })
    expect(engines.hfInstall).toHaveBeenCalled()
    expect(catalogs.forget).toHaveBeenCalledWith("local-server")
  })
})
