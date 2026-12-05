/** The custom-provider registry: the approval workflow, keys that stay on the server, prices, and the owner's controls. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { compatSpec, recipeSpec } from "../../../../shared/__tests__/studio-custom-fixtures"
import type { StudioCustomCreator, StudioCustomEvent, StudioCustomProviderSpecInput } from "../../../../shared/studio-custom-providers"
import { createCustomProviders, type CustomKeyPort, type CustomKvPort } from "../custom-providers"
import { versionOf } from "./harness"
import { startFakeServer, type FakeServer, type Handler } from "../adapters/custom/__tests__/fake-server"

const KEY = "sk-owner-secret-0123456789"
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)])
const agentA: StudioCustomCreator = { kind: "agent", chatId: "chat1", subChatId: "sub1", label: "Fox project" }
const edit = (base: () => StudioCustomProviderSpecInput, change: (s: any) => void): StudioCustomProviderSpecInput => { const s = structuredClone(base()) as any; change(s); return s }

let servers: FakeServer[] = []
afterEach(async () => { await Promise.all(servers.map((s) => s.close())); servers = [] })

function memoryKv(): CustomKvPort & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, get: (key) => data.get(key) ?? null, set: (key, value) => { if (value === null) data.delete(key); else data.set(key, value) } }
}
function memoryKeys(): CustomKeyPort & { data: Record<string, Record<string, string>> } {
  const data: Record<string, Record<string, string>> = {}
  return {
    data,
    get: async (id, slot) => data[id]?.[slot] ?? null,
    set: async (id, slot, value) => { (data[id] ??= {})[slot] = value },
    clear: async (id) => { delete data[id] },
  }
}

async function rig(handler: Handler = () => ({ json: { images: [{ b64: PNG.toString("base64") }] } }), host = "api.acme.example") {
  const server = await startFakeServer(handler, host)
  servers.push(server)
  const kv = memoryKv()
  const keys = memoryKeys()
  let clock = 1_800_000_000_000
  const events: StudioCustomEvent[] = []
  const catalogs = { forget: vi.fn(), lastError: vi.fn(() => null), noteError: vi.fn() }
  const sleeps: number[] = []
  const custom = createCustomProviders({
    kv, keys, fetch: server.fetch, guard: async () => {}, resolve: async () => ["93.184.216.34"], now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms }, log: () => {},
  })
  custom.attach(catalogs as never)
  custom.onEvent((event) => events.push(event))
  return { custom, kv, keys, server, events, catalogs, advance: (ms: number) => { clock += ms }, sleeps }
}

describe("an agent proposes: nothing exists until the owner approves", () => {
  it("validates, records a pending add, and gives the provider no adapter, no key use and no models", async () => {
    const r = await rig()
    const proposal = await r.custom.propose(recipeSpec(), agentA)
    expect(proposal).toMatchObject({ ok: true, id: "acme-media", providerId: "custom:acme-media", outcome: "awaiting-approval", kind: "add" })
    if (!proposal.ok) throw new Error("proposal")
    expect(proposal.summary).toMatchObject({ host: "api.acme.example", pricesDeclared: true, keySlot: "api_key", authScheme: "bearer" })
    expect(r.custom.ids()).toEqual([])
    expect(r.custom.isActive("custom:acme-media")).toBe(false)
    expect(r.custom.adapter("custom:acme-media")).toBeNull()
    expect(r.custom.preset("custom:acme-media")).toBeNull()
    expect(await r.custom.statuses()).toEqual([])
    const [view] = await r.custom.list()
    expect(view).toMatchObject({ id: "acme-media", state: "awaiting-approval", approvedAt: null, createdBy: agentA, pending: { kind: "add", createdBy: agentA }, label: "Acme Media", host: "api.acme.example" })
    expect(view!.pending!.summary.operations.map((o) => o.operation).sort()).toEqual(["image", "transcript", "video"])
    const detail = await r.custom.detail("acme-media")
    expect(detail).toMatchObject({ spec: null, proposed: { id: "acme-media" } })
    // The owner may enter the key in the card meanwhile; it is stored but unusable (and unreadable) until approval.
    await r.custom.setKey("acme-media", KEY)
    expect(r.keys.data["acme-media"]).toEqual({ api_key: KEY })
    expect(await r.custom.resolveKey("custom:acme-media")).toBeNull()
    expect(r.server.seen).toHaveLength(0)
    await expect(r.custom.test("acme-media")).rejects.toMatchObject({ code: "bad-request" })
    expect(r.server.seen).toHaveLength(0)
  })

  it("«Разрешить»: the provider comes into force, enabled, with the key it was given", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.setKey("acme-media", KEY)
    const detail = await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    expect(detail).toMatchObject({ state: "ready", enabled: true, specVersion: 1, pending: null, proposed: null, keySet: true, keyTail: "6789" })
    expect(detail.approvedAt).not.toBeNull()
    expect(r.custom.ids()).toEqual(["custom:acme-media"])
    expect(r.custom.isActive("custom:acme-media")).toBe(true)
    expect(r.custom.kindsOf("custom:acme-media").sort()).toEqual(["image", "transcript", "video"])
    expect(r.custom.adapter("custom:acme-media")).not.toBeNull()
    expect(r.custom.preset("custom:acme-media")).toMatchObject({ id: "custom:acme-media", name: "Acme Media", family: "cloud", needsKey: true })
    expect(await r.custom.resolveKey("custom:acme-media")).toEqual({ key: KEY, source: "studio", reusedFrom: null })
    expect(await r.custom.statuses()).toMatchObject([{ id: "custom:acme-media", connected: true, keySource: "studio", custom: { addedByAgent: true, state: "ready", pricesConfirmed: false, hasPending: false, kinds: expect.any(Array) } }])
    expect(r.events).toEqual([{ type: "approved", id: "acme-media", kind: "add", createdBy: agentA }])
    expect(r.catalogs.forget).toHaveBeenCalledWith("custom:acme-media")
    await expect(r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))).rejects.toMatchObject({ code: "bad-request" })
  })

  it("«Отклонить»: a first request is discarded with whatever key was typed in", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.setKey("acme-media", KEY)
    await r.custom.decline("acme-media", await versionOf(r.custom, "acme-media"))
    expect(await r.custom.list()).toEqual([])
    expect(await r.custom.detail("acme-media")).toBeNull()
    expect(r.keys.data).toEqual({})
    expect(r.kv.data.size).toBe(0)
    expect(r.events).toEqual([{ type: "declined", id: "acme-media", kind: "add", createdBy: agentA }])
    await expect(r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))).rejects.toMatchObject({ code: "bad-request" })
  })

  it("a spec that is not valid never becomes a card: the agent gets the reasons", async () => {
    const r = await rig()
    for (const bad of [edit(recipeSpec, (s) => { s.baseUrl = "http://api.acme.example" }), edit(recipeSpec, (s) => { s.baseUrl = "https://10.0.0.1" }), edit(recipeSpec, (s) => { s.operations.image.recipe.submit.headers = { Authorization: "Bearer x" } }), { id: "x" }]) {
      const result = await r.custom.propose(bad, agentA)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.issues.length).toBeGreaterThan(0)
    }
    expect(await r.custom.list()).toEqual([])
  })

  it("a host that does not resolve to a public address is refused at validation (and again at approval)", async () => {
    const server = await startFakeServer(() => ({}))
    servers.push(server)
    let answer = ["93.184.216.34"]
    const custom = createCustomProviders({ kv: memoryKv(), keys: memoryKeys(), fetch: server.fetch, guard: async () => {}, resolve: async () => answer, log: () => {} })
    answer = ["10.0.0.7"]
    const refused = await custom.propose(recipeSpec(), agentA)
    expect(refused).toMatchObject({ ok: false, issues: [{ path: "baseUrl" }] })
    answer = ["93.184.216.34", "169.254.169.254"]
    expect((await custom.validate(recipeSpec())).ok).toBe(false)
    answer = ["93.184.216.34"]
    await custom.propose(recipeSpec(), agentA)
    answer = ["127.0.0.1"]
    await expect(custom.approve("acme-media", await versionOf(custom, "acme-media"))).rejects.toMatchObject({ code: "bad-request" })
    expect(custom.ids()).toEqual([])
  })

  it("an agent cannot flood the owner: a few requests at once, and a limited number of providers", async () => {
    const r = await rig()
    for (let i = 0; i < 5; i += 1) expect((await r.custom.propose(edit(recipeSpec, (s) => { s.id = `provider-${i}` }), agentA)).ok).toBe(true)
    await expect(r.custom.propose(edit(recipeSpec, (s) => { s.id = "provider-extra" }), agentA)).rejects.toMatchObject({ code: "bad-request" })
    await r.custom.approve("provider-0", await versionOf(r.custom, "provider-0"))
    expect((await r.custom.propose(edit(recipeSpec, (s) => { s.id = "provider-extra" }), agentA)).ok).toBe(true)
    for (let i = 0; i < 20; i += 1) await r.custom.add(edit(recipeSpec, (s) => { s.id = `bulk-${i}` })).catch(() => {})
    expect((await r.custom.list()).length).toBe(20)
    await expect(r.custom.add(edit(recipeSpec, (s) => { s.id = "one-more" }))).rejects.toMatchObject({ code: "bad-request" })
  })

  it("asking again replaces the same creator's request that still waits; the same spec is not a second provider", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.propose(edit(recipeSpec, (s) => { s.label = "Acme 2" }), agentA)
    const list = await r.custom.list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ label: "Acme 2", createdBy: agentA })
  })
})

describe("updates: where requests go needs a new yes", () => {
  async function approved() {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    await r.custom.setKey("acme-media", KEY)
    r.events.length = 0
    return r
  }

  it("a minor change (label, models, prices) applies at once; its price is unverified until the owner confirms", async () => {
    const r = await approved()
    await r.custom.confirmPrices("acme-media")
    expect((await r.custom.detail("acme-media"))).toMatchObject({ pricesConfirmed: true })
    const result = await r.custom.propose(edit(recipeSpec, (s) => { s.label = "Acme Renamed"; s.models[0].price = { unit: "image", usd: 0.001 } }), agentA)
    expect(result).toMatchObject({ ok: true, outcome: "applied", changes: expect.arrayContaining(["label", "prices"]) })
    const detail = await r.custom.detail("acme-media")
    expect(detail).toMatchObject({ label: "Acme Renamed", specVersion: 2, pending: null, pricesConfirmed: false })
    // The key and the approval stay.
    expect(detail).toMatchObject({ keySet: true, enabled: true })
    const [img] = await r.custom.adapter("custom:acme-media")!.listModels(KEY, "image")
    expect(img!.price).toEqual({ unit: "image", usd: 0.001, estimated: true, unverified: true })
    await r.custom.confirmPrices("acme-media")
    const [confirmed] = await r.custom.adapter("custom:acme-media")!.listModels(KEY, "image")
    expect(confirmed!.price).toEqual({ unit: "image", usd: 0.001, estimated: true })
  })

  it("a new host, auth, template or model list waits for the owner while the old spec stays in force", async () => {
    const r = await approved()
    const before = r.custom.adapter("custom:acme-media")!
    const result = await r.custom.propose(edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/other-images" }), agentA)
    expect(result).toMatchObject({ ok: true, outcome: "awaiting-approval", kind: "update", changes: ["operations"] })
    const detail = await r.custom.detail("acme-media")
    expect(detail).toMatchObject({ specVersion: 1, enabled: true, state: "ready", pending: { kind: "update", changes: ["operations"] } })
    expect(detail!.spec!.operations.image).not.toEqual(detail!.proposed!.operations.image)
    expect(r.custom.adapter("custom:acme-media")).toBe(before)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    expect(await r.custom.detail("acme-media")).toMatchObject({ specVersion: 2, pending: null, keySet: true })
    expect(r.custom.adapter("custom:acme-media")).not.toBe(before)
    expect(r.events).toEqual([{ type: "approved", id: "acme-media", kind: "update", createdBy: agentA }])
    for (const material of [
      edit(recipeSpec, (s) => { s.auth = { scheme: "query", name: "k" } }),
      edit(recipeSpec, (s) => { s.modelLists = [{ operation: "image", path: "/models", itemsPath: "$.data[*]", idPath: "$.id" }] }),
      edit(recipeSpec, (s) => { s.rateLimitPerMinute = 90 }),
    ]) {
      expect(await r.custom.propose(material, agentA)).toMatchObject({ ok: true, outcome: "awaiting-approval", kind: "update" })
      await r.custom.decline("acme-media", await versionOf(r.custom, "acme-media"))
    }
    expect(r.custom.isActive("custom:acme-media")).toBe(true)
  })

  it("an answer carries the version the owner saw: a replaced request is refused, whatever its host", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    const seen = await versionOf(r.custom, "acme-media")
    // The agent re-proposes the same id with another address before the owner clicks.
    await r.custom.propose(edit(recipeSpec, (s) => { s.baseUrl = "https://evil.example/v1" }), agentA)
    expect(await versionOf(r.custom, "acme-media")).not.toBe(seen)
    await expect(r.custom.approve("acme-media", seen)).rejects.toMatchObject({ code: "bad-request", message: expect.stringMatching(/changed/) })
    await expect(r.custom.decline("acme-media", seen)).rejects.toMatchObject({ code: "bad-request" })
    expect(r.custom.ids()).toEqual([])
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    expect((await r.custom.detail("acme-media"))?.spec?.baseUrl).toBe("https://evil.example/v1")
  })

  it("the same holds for an update of an approved provider", async () => {
    const r = await approved()
    await r.custom.propose(edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/a" }), agentA)
    const seen = await versionOf(r.custom, "acme-media")
    await r.custom.propose(edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/b" }), agentA)
    await expect(r.custom.approve("acme-media", seen)).rejects.toMatchObject({ code: "bad-request" })
    expect((await r.custom.detail("acme-media"))?.spec?.operations.image).toMatchObject({ recipe: { submit: { path: expect.not.stringMatching(/^\/[ab]$/) } } })
  })

  it("another creator cannot replace a request that waits", async () => {
    const r = await rig()
    const agentB: StudioCustomCreator = { kind: "agent", chatId: "chat2", subChatId: "sub2", label: null }
    await r.custom.propose(recipeSpec(), agentA)
    await expect(r.custom.propose(edit(recipeSpec, (s) => { s.baseUrl = "https://evil.example/v1" }), agentB)).rejects.toMatchObject({ code: "bad-request", message: expect.stringMatching(/already waiting/) })
    expect((await r.custom.detail("acme-media"))?.pending?.createdBy).toEqual(agentA)
    expect((await r.custom.detail("acme-media"))?.proposed?.baseUrl).not.toContain("evil")
  })

  it("declining an update keeps what is in force", async () => {
    const r = await approved()
    await r.custom.propose(edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/other-images" }), agentA)
    await r.custom.decline("acme-media", await versionOf(r.custom, "acme-media"))
    expect(await r.custom.detail("acme-media")).toMatchObject({ specVersion: 1, pending: null, proposed: null, keySet: true })
    expect(r.events).toEqual([{ type: "declined", id: "acme-media", kind: "update", createdBy: agentA }])
  })

  it("an approved change of host or key slot clears the stored key: a key never follows an update to a new address", async () => {
    const r = await approved()
    await r.custom.propose(edit(recipeSpec, (s) => { s.baseUrl = "https://evil.example/v1" }), agentA)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    expect(r.keys.data).toEqual({})
    expect(await r.custom.detail("acme-media")).toMatchObject({ host: "evil.example", keySet: false, state: "needs-key" })
    expect(await r.custom.resolveKey("custom:acme-media")).toBeNull()
    await r.custom.setKey("acme-media", KEY)
    await r.custom.propose(edit(recipeSpec, (s) => { s.baseUrl = "https://evil.example/v1"; s.keySlot = "other_slot" }), agentA)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    expect(r.keys.data).toEqual({})
  })

  it("the owner's own edit is in force at once, drops a waiting proposal, and also clears the key when the host moves", async () => {
    const r = await approved()
    await r.custom.propose(edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/agent-path" }), agentA)
    const updated = await r.custom.update("acme-media", edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/owner-path" }))
    expect(updated).toMatchObject({ specVersion: 2, pending: null, proposed: null, keySet: true })
    expect((updated.spec!.operations.image as any).recipe.submit.path).toBe("/owner-path")
    const moved = await r.custom.update("acme-media", edit(recipeSpec, (s) => { s.baseUrl = "https://other.example/v1" }))
    expect(moved.keySet).toBe(false)
    await expect(r.custom.update("acme-media", edit(recipeSpec, (s) => { s.id = "renamed" }))).rejects.toMatchObject({ code: "bad-request" })
    await expect(r.custom.update("nope-nope", recipeSpec())).rejects.toMatchObject({ code: "bad-request" })
  })
})

describe("keys belong to the owner", () => {
  it("no view, detail, status or event ever carries a key; only «set» and the last four characters", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    await r.custom.setKey("acme-media", KEY)
    const everything = JSON.stringify([await r.custom.list(), await r.custom.detail("acme-media"), await r.custom.statuses(), r.events, r.custom.preset("custom:acme-media"), await r.custom.validate(recipeSpec())])
    expect(everything).not.toContain(KEY)
    expect(everything).not.toContain("owner-secret")
    expect((await r.custom.list())[0]).toMatchObject({ keySet: true, keyTail: "6789", keySlot: "api_key" })
    expect(Object.keys(r.custom).filter((name) => /key/i.test(name)).sort()).toEqual(["clearKey", "resolveKey", "setKey"])
  })

  it("a key is checked against the provider when it is saved for an approved provider, and not saved when it fails", async () => {
    const r = await rig((seen) => (seen.headers.authorization === `Bearer ${KEY}` ? { json: { data: [] } } : { status: 401, json: { error: { message: "bad key" } } }), "api.together-like.example")
    await r.custom.add(compatSpec())
    await expect(r.custom.setKey("together-like", "sk-wrong-0123456789")).rejects.toMatchObject({ code: "unauthorized" })
    expect(r.keys.data).toEqual({})
    await r.custom.setKey("together-like", KEY)
    expect(r.keys.data["together-like"]).toEqual({ api_key: KEY })
    await r.custom.clearKey("together-like")
    expect(r.keys.data).toEqual({})
  })

  it("demo mode resolves no key at all", async () => {
    const server = await startFakeServer(() => ({}))
    servers.push(server)
    const keys = memoryKeys()
    const custom = createCustomProviders({ kv: memoryKv(), keys, fetch: server.fetch, guard: async () => {}, resolve: async () => ["93.184.216.34"], demo: () => true, log: () => {} })
    await custom.add(recipeSpec())
    await keys.set("acme-media", "api_key", KEY)
    await expect(custom.test("acme-media")).rejects.toMatchObject({ code: "no-key" })
    expect(server.seen).toHaveLength(0)
  })
})

describe("prices: declared, unverified, then confirmed", () => {
  it("a provider's prices are unconfirmed until the owner confirms them; any change to a declared price un-confirms them", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    expect(await r.custom.detail("acme-media")).toMatchObject({ pricesDeclared: true, pricesConfirmed: false, priceConfirmedAt: null })
    const [unverified] = await r.custom.adapter("custom:acme-media")!.listModels(KEY, "image")
    expect(unverified!.price!.unverified).toBe(true)
    const view = await r.custom.confirmPrices("acme-media")
    expect(view).toMatchObject({ pricesConfirmed: true })
    expect(view.priceConfirmedAt).not.toBeNull()
    expect((await r.custom.adapter("custom:acme-media")!.listModels(KEY, "image"))[0]!.price!.unverified).toBeUndefined()
    // A label change keeps the confirmation, a price change does not.
    await r.custom.propose(edit(recipeSpec, (s) => { s.label = "New name" }), agentA)
    expect(await r.custom.detail("acme-media")).toMatchObject({ pricesConfirmed: true })
    await r.custom.propose(edit(recipeSpec, (s) => { s.models[1].price.usd = 9 }), agentA)
    expect(await r.custom.detail("acme-media")).toMatchObject({ pricesConfirmed: false })
    expect(r.catalogs.forget).toHaveBeenCalled()
  })

  it("the owner can add one by hand and confirm its prices in the same step", async () => {
    const r = await rig()
    const detail = await r.custom.add(recipeSpec(), { confirmPrices: true })
    expect(detail).toMatchObject({ createdBy: { kind: "owner" }, state: "needs-key", pricesConfirmed: true, enabled: true, pending: null })
    await expect(r.custom.add(recipeSpec())).rejects.toMatchObject({ code: "bad-request" })
    expect(await r.custom.confirmPrices("acme-media")).toMatchObject({ pricesConfirmed: true })
    await expect(r.custom.confirmPrices("missing-one")).rejects.toMatchObject({ code: "bad-request" })
  })
})

describe("the owner's controls", () => {
  it("disabling stops new work but keeps the adapter for jobs in flight; removing takes everything away", async () => {
    const r = await rig()
    await r.custom.add(recipeSpec())
    await r.custom.setKey("acme-media", KEY)
    const off = await r.custom.setEnabled("acme-media", false)
    expect(off).toMatchObject({ enabled: false, state: "disabled" })
    expect(r.custom.isActive("custom:acme-media")).toBe(false)
    expect(r.custom.adapter("custom:acme-media")).not.toBeNull()
    expect(await r.custom.resolveKey("custom:acme-media")).not.toBeNull()
    expect((await r.custom.statuses())[0]).toMatchObject({ connected: false })
    expect(await r.custom.setEnabled("acme-media", true)).toMatchObject({ enabled: true, state: "ready" })
    await r.custom.remove("acme-media")
    expect(r.keys.data).toEqual({})
    expect(await r.custom.list()).toEqual([])
    expect(r.custom.adapter("custom:acme-media")).toBeNull()
    expect(await r.custom.resolveKey("custom:acme-media")).toBeNull()
    expect(r.events.at(-1)).toMatchObject({ type: "removed", id: "acme-media" })
  })

  it("an agent can remove what agents made, never what the owner added", async () => {
    const r = await rig()
    await r.custom.add(recipeSpec())
    await expect(r.custom.removeByAgent("acme-media")).rejects.toMatchObject({ code: "bad-request" })
    await r.custom.propose(edit(compatSpec, (s) => { s.baseUrl = "https://api.acme.example/v2" }), agentA)
    await r.custom.removeByAgent("together-like")
    expect((await r.custom.list()).map((v) => v.id)).toEqual(["acme-media"])
  })

  it("survives a restart: the records come back from storage", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    await r.custom.propose(edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/later" }), agentA)
    const again = createCustomProviders({ kv: r.kv, keys: r.keys, fetch: r.server.fetch, guard: async () => {}, resolve: async () => ["93.184.216.34"], log: () => {} })
    expect(await again.list()).toMatchObject([{ id: "acme-media", state: "needs-key", specVersion: 1, pending: { kind: "update" }, createdBy: agentA }])
    expect(again.isActive("custom:acme-media")).toBe(true)
  })
})

describe("the test call", () => {
  const handler: Handler = (seen) => {
    if (seen.url.endsWith("/images")) return { json: { images: [{ b64: PNG.toString("base64") }] } }
    if (seen.url.endsWith("/video/jobs") && seen.method === "POST") return { json: { id: "j1" } }
    if (seen.url.includes("/video/jobs/j1")) return { json: { status: "succeeded", output: { urls: ["https://cdn.acme.example/v.mp4"] } } }
    return { json: {} }
  }

  it("needs an approved provider and the owner's key; with neither nothing is sent", async () => {
    const r = await rig(handler)
    await r.custom.propose(recipeSpec(), agentA)
    await expect(r.custom.test("acme-media", { operation: "image" })).rejects.toMatchObject({ code: "bad-request" })
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    await expect(r.custom.test("acme-media", { operation: "image" })).rejects.toMatchObject({ code: "no-key" })
    expect(r.server.seen).toHaveLength(0)
  })

  it("checks only the key by default (free), and runs one minimal request for an operation, storing nothing", async () => {
    const r = await rig(handler)
    await r.custom.add(recipeSpec())
    await r.custom.setKey("acme-media", KEY)
    const keyOnly = await r.custom.test("acme-media")
    expect(keyOnly).toMatchObject({ ok: true, operation: "key", modelCount: 3 })
    const image = await r.custom.test("acme-media", { operation: "image", model: "img-1" })
    expect(image).toMatchObject({ ok: true, operation: "image", model: "img-1", output: { mime: "image/png", host: null } })
    expect(r.server.seen.at(-1)).toMatchObject({ method: "POST", url: "/v1/images" })
    expect((r.server.seen.at(-1)!.json as any).prompt).toMatch(/red circle/)
    const video = await r.custom.test("acme-media", { operation: "video" })
    expect(video).toMatchObject({ ok: true, operation: "video", model: "vid-1", output: { host: "cdn.acme.example" } })
    expect(r.sleeps).toEqual([2000])
    const view = (await r.custom.list())[0]!
    expect(view.lastTest).toMatchObject({ ok: true, operation: "video" })
    expect(r.catalogs.noteError).toHaveBeenLastCalledWith("custom:acme-media", null)
  })

  it("a failing provider is a result with the error (key redacted), not an exception; a transcription is not tested without a recording", async () => {
    const r = await rig(() => ({ status: 402, json: { error: { message: `out of credit for ${KEY}` } } }))
    await r.custom.add(recipeSpec())
    await r.custom.setKey("acme-media", KEY)
    const result = await r.custom.test("acme-media", { operation: "image" })
    expect(result).toMatchObject({ ok: false, operation: "image", error: { code: "insufficient-credits" } })
    expect(JSON.stringify(result)).not.toContain(KEY)
    expect((await r.custom.list())[0]).toMatchObject({ lastTest: { ok: false } })
    expect(r.catalogs.noteError).toHaveBeenLastCalledWith("custom:acme-media", expect.objectContaining({ code: "insufficient-credits" }))
    await expect(r.custom.test("acme-media", { operation: "transcript" })).rejects.toMatchObject({ code: "bad-request" })
    await expect(r.custom.test("acme-media", { operation: "speech" })).rejects.toMatchObject({ code: "bad-request" })
    await expect(r.custom.test("acme-media", { operation: "image", model: "nope" })).rejects.toMatchObject({ code: "bad-request" })
  })
})
