import { beforeEach, describe, expect, it, vi } from "vitest"

const fake = vi.hoisted(() => ({
  revision: 1,
  timeouts: [] as Array<number | undefined>,
  ok: true,
  release: null as null | (() => void),
}))

vi.mock("../subagents/catalog", () => ({ getSubagentCatalog: async () => ({ providers: [] }) }))
vi.mock("../provider-credentials", () => ({ getProviderCredentialService: () => ({ revision: fake.revision }) }))
vi.mock("./local-providers", () => ({
  LOCAL_REASONS: { noModels: "Не отвечает" },
  listLocalChatProviders: async ({ timeoutMs }: { timeoutMs?: number } = {}) => {
    fake.timeouts.push(timeoutMs)
    if (timeoutMs === undefined && fake.release) await new Promise<void>((resolve) => { fake.release = resolve })
    return [{ id: "openai:lfm", name: "L", defaultModel: "m", models: ["m"], ok: fake.ok, ...(fake.ok ? {} : { reason: "Не отвечает — сервер недоступен" }) }]
  },
}))

const { getModelCatalog, resetModelCatalogCacheForTests } = await import("./config")
const { withLocale } = await import("../i18n")
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  resetModelCatalogCacheForTests()
  fake.revision = 1
  fake.timeouts = []
  fake.ok = true
  fake.release = null
  vi.restoreAllMocks()
})

describe("getModelCatalog keeps local discovery off the turn path", () => {
  it("cold: a short wait for local servers; a down one is asked again at once in the background with the full timeout", async () => {
    fake.ok = false
    const catalog = await getModelCatalog()
    expect(catalog.providers[0]).toMatchObject({ id: "openai:lfm", available: false })
    await flush()
    expect(fake.timeouts).toEqual([1500, undefined])
  })

  it("expired: the cached catalog is served at once and refreshed in the background", async () => {
    let now = 1_000_000
    vi.spyOn(Date, "now").mockImplementation(() => now)
    await getModelCatalog()
    expect(fake.timeouts).toEqual([1500])
    now += 11 * 60_000
    fake.ok = false
    fake.release = () => {}
    const served = await getModelCatalog()
    expect(served.providers[0].available).toBe(true) // the old catalog, without waiting
    expect(fake.timeouts).toEqual([1500, undefined])
    // A second caller meanwhile shares the running refresh.
    await getModelCatalog()
    expect(fake.timeouts).toEqual([1500, undefined])
    fake.release!()
    await flush()
    expect((await getModelCatalog()).providers[0].available).toBe(false)
    vi.restoreAllMocks()
  })

  it("refresh (Settings) waits for every server; a credential change rebuilds at once", async () => {
    await getModelCatalog({ refresh: true })
    expect(fake.timeouts).toEqual([undefined])
    await getModelCatalog()
    expect(fake.timeouts).toEqual([undefined])
    fake.revision = 2
    await getModelCatalog()
    expect(fake.timeouts).toEqual([undefined, 1500])
  })

  it("a cached catalog gives each reason in the language of the call, not the one it was built in", async () => {
    fake.ok = false
    const ru = await getModelCatalog()
    const en = await withLocale("en", () => getModelCatalog())
    expect(ru.providers[0]).toMatchObject({ reasonCode: "not-responding", reason: "Не отвечает — список моделей не получен, переподключите" })
    expect(en.providers[0]).toMatchObject({ reasonCode: "not-responding", reason: "Not responding — couldn't get the model list, reconnect" })
    await flush()
    expect(fake.timeouts).toEqual([1500, undefined]) // one cold build and its background retry: the English call was served from the cache
  })
})
