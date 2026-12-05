/** Agents adding providers: the tools over the real registry (fake server, memory kv and keys): proposals, the owner's answer, tests behind the spend guard, no key reaches an agent. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { findStudioPendingProvider } from "../../../../shared/agent-toolsets"
import { compatSpec, recipeSpec } from "../../../../shared/__tests__/studio-custom-fixtures"
import type { StudioCustomProviderSpecInput } from "../../../../shared/studio-custom-providers"
import { readAgentContext } from "../agent"
import { createStudioProviderAgent } from "../agent-providers"
import { createCustomProviders, type CustomKeyPort, type CustomKvPort } from "../custom-providers"
import { versionOf } from "./harness"
import { startFakeServer, type FakeServer, type Handler } from "../adapters/custom/__tests__/fake-server"

const KEY = "sk-owner-secret-0123456789"
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)])
const ctx = { chatId: "chat1", subChatId: "sub1" }
const edit = (base: () => StudioCustomProviderSpecInput, change: (s: any) => void): StudioCustomProviderSpecInput => { const s = structuredClone(base()) as any; change(s); return s }

let servers: FakeServer[] = []
afterEach(async () => { await Promise.all(servers.map((s) => s.close())); servers = [] })

function memoryKv(): CustomKvPort & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, get: (key) => data.get(key) ?? null, set: (key, value) => { if (value === null) data.delete(key); else data.set(key, value) } }
}
function memoryKeys(): CustomKeyPort {
  const data: Record<string, Record<string, string>> = {}
  return { get: async (id, slot) => data[id]?.[slot] ?? null, set: async (id, slot, value) => { (data[id] ??= {})[slot] = value }, clear: async (id) => { delete data[id] } }
}

const compatHandler: Handler = (seen) => {
  if (seen.url.endsWith("/models")) return { json: { data: [{ id: "flux" }] } }
  if (seen.url.endsWith("/images/generations")) return { json: { data: [{ b64_json: PNG.toString("base64") }] } }
  return { status: 404, json: {} }
}

async function rig(handler: Handler = compatHandler, host = "api.together-like.example", guard: (estimate: number | null, id: string) => { ok: true } | { ok: false; code: string; error: string } = () => ({ ok: true })) {
  const server = await startFakeServer(handler, host)
  servers.push(server)
  const kv = memoryKv()
  const agentKv = memoryKv()
  const custom = createCustomProviders({
    kv, keys: memoryKeys(), fetch: server.fetch, guard: async () => {}, resolve: async () => ["93.184.216.34"], now: () => 1_800_000_000_000, sleep: async () => {}, log: () => {},
  })
  const guardTest = vi.fn(guard)
  let n = 0
  const agent = createStudioProviderAgent({
    registry: custom,
    chat: { info: (chatId) => (chatId === "chat1" ? { label: "Fox project", subChatId: "sub1" } : null) },
    kv: agentKv, spend: { guardTest }, newId: () => `id${++n}`,
  })
  const detach = agent.attach()
  return { custom, agent, server, guardTest, agentKv, detach }
}

describe("studio_provider_add", () => {
  it("dryRun checks the spec and creates nothing", async () => {
    const r = await rig()
    const result = await r.agent.add(ctx, { spec: compatSpec() as never, dryRun: true })
    expect(result).toMatchObject({ ok: true, dryRun: true, valid: true, summary: { host: "api.together-like.example", keySlot: "api_key" } })
    expect(await r.custom.list()).toEqual([])
    expect(findStudioPendingProvider(result)).toBeNull()
  })

  it("refuses bad specs with the reasons: http, a private address, an unknown placeholder, a secret header", async () => {
    const r = await rig()
    const bad = async (change: (s: any) => void) => r.agent.add(ctx, { spec: edit(recipeSpec, change) as never })
    const http = await bad((s) => { s.baseUrl = "http://api.acme.example/v1" })
    expect(http).toMatchObject({ ok: false, code: "invalid-spec", issues: [expect.stringContaining("baseUrl")] })
    expect(await bad((s) => { s.baseUrl = "https://10.0.0.5/v1" })).toMatchObject({ ok: false, code: "invalid-spec" })
    expect(await bad((s) => { s.baseUrl = "https://localhost/v1" })).toMatchObject({ ok: false, code: "invalid-spec" })
    expect(await bad((s) => { s.operations.image.recipe.submit.body.json.prompt = "{{ secret }}" })).toMatchObject({ ok: false, code: "invalid-spec" })
    expect(await bad((s) => { s.operations.image.recipe.submit.headers = { Authorization: "Bearer abc" } })).toMatchObject({ ok: false, code: "invalid-spec" })
    expect(await bad((s) => { s.operations.image.recipe.submit.path = "/../admin" })).toMatchObject({ ok: false, code: "invalid-spec" })
    expect(await r.custom.list()).toEqual([])
  })

  it("a valid spec becomes a card for the owner (found in the result like a paid request) and the provider is not usable yet", async () => {
    const r = await rig(() => ({ json: {} }), "api.acme.example")
    const result = await r.agent.add(ctx, { spec: recipeSpec() as never })
    expect(result).toMatchObject({ ok: true, pendingProvider: true, id: "acme-media", providerId: "custom:acme-media", kind: "add", summary: { host: "api.acme.example", pricesDeclared: true } })
    expect(findStudioPendingProvider({ content: [{ type: "text", text: JSON.stringify(result) }] })).toMatchObject({ id: "acme-media" })
    expect(r.custom.ids()).toEqual([])
    expect(r.custom.adapter("custom:acme-media")).toBeNull()
    expect(r.server.seen).toHaveLength(0)
    const [view] = await r.custom.list()
    expect(view).toMatchObject({ state: "awaiting-approval", createdBy: { kind: "agent", chatId: "chat1", subChatId: "sub1", label: "Fox project" } })
    // the same id again is not a second proposal
    expect(await r.agent.add(ctx, { spec: recipeSpec() as never })).toMatchObject({ ok: false, code: "exists" })
  })

  it("a provider added by an agent that is not in any known chat still gets a creator (sub-chat from the call)", async () => {
    const r = await rig(() => ({ json: {} }), "api.acme.example")
    await r.agent.add({ chatId: "unknown", subChatId: "subX" }, { spec: recipeSpec() as never })
    const [view] = await r.custom.list()
    expect(view!.createdBy).toEqual({ kind: "agent", chatId: "unknown", subChatId: "subX", label: null })
  })
})

describe("the owner's answer reaches the agent that asked", () => {
  it("approve and decline become lines of that chat's next turn, nobody else's", async () => {
    const r = await rig(() => ({ json: {} }), "api.acme.example")
    await r.agent.add(ctx, { spec: recipeSpec() as never })
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    const approved = readAgentContext(r.agentKv, "chat1")
    expect(approved?.text).toMatch(/owner allowed your Studio provider "acme-media".*enters the API key/s)
    approved!.commit()
    expect(readAgentContext(r.agentKv, "chat1")).toBeNull()
    expect(readAgentContext(r.agentKv, "chat2")).toBeNull()

    await r.agent.add(ctx, { spec: edit(recipeSpec, (s) => { s.id = "second-one"; s.label = "Second" }) as never })
    await r.custom.decline("second-one", await versionOf(r.custom, "second-one"))
    expect(readAgentContext(r.agentKv, "chat1")?.text).toMatch(/declined your Studio provider "second-one".*discarded/s)
    expect((await r.custom.list()).map((view) => view.id)).toEqual(["acme-media"])
  })

  it("an owner-made provider tells no agent anything, and after detach nothing is written", async () => {
    const r = await rig(() => ({ json: {} }), "api.acme.example")
    await r.custom.add(recipeSpec())
    await r.custom.remove("acme-media")
    expect(readAgentContext(r.agentKv, "chat1")).toBeNull()
    r.detach()
    await r.agent.add(ctx, { spec: recipeSpec() as never })
    await r.custom.decline("acme-media", await versionOf(r.custom, "acme-media"))
    expect(readAgentContext(r.agentKv, "chat1")).toBeNull()
  })
})

describe("studio_provider_update and studio_provider_remove", () => {
  it("a minor change applies at once and un-confirms prices; a host change waits for the owner and the old spec stays", async () => {
    const r = await rig(compatHandler)
    await r.agent.add(ctx, { spec: compatSpec() as never })
    await r.custom.approve("together-like", await versionOf(r.custom, "together-like"))
    await r.custom.confirmPrices("together-like")
    expect((await r.custom.detail("together-like"))!.pricesConfirmed).toBe(true)

    const minor = await r.agent.update(ctx, { spec: edit(compatSpec, (s) => { s.label = "Renamed"; s.models[0].price.usd = 0.004 }) as never })
    expect(minor).toMatchObject({ ok: true, applied: true, id: "together-like" })
    expect(findStudioPendingProvider(minor)).toBeNull()
    expect(await r.custom.detail("together-like")).toMatchObject({ label: "Renamed", pricesConfirmed: false })

    const material = await r.agent.update(ctx, { spec: edit(compatSpec, (s) => { s.baseUrl = "https://api.elsewhere.example/v1" }) as never })
    expect(material).toMatchObject({ ok: true, pendingProvider: true, kind: "update", changes: expect.arrayContaining(["host"]) })
    const detail = await r.custom.detail("together-like")
    expect(detail!.spec!.baseUrl).toContain("together-like")
    expect(detail!.pending).toMatchObject({ kind: "update" })
  })

  it("agents cannot change or remove the owner's own provider, and an unknown id is not found", async () => {
    const r = await rig(compatHandler)
    await r.custom.add(compatSpec())
    expect(await r.agent.update(ctx, { spec: edit(compatSpec, (s) => { s.label = "Mine now" }) as never })).toMatchObject({ ok: false, code: "owner-provider" })
    expect(await r.agent.remove(ctx, { id: "together-like" })).toMatchObject({ ok: false, code: "owner-provider" })
    expect(await r.agent.update(ctx, { spec: edit(recipeSpec, () => {}) as never })).toMatchObject({ ok: false, code: "not-found" })
    expect(await r.agent.remove(ctx, { id: "nothing-here" })).toMatchObject({ ok: false, code: "not-found" })
    expect((await r.custom.detail("together-like"))!.label).toBe("Together-like")
  })

  it("an agent withdraws its own provider", async () => {
    const r = await rig(compatHandler)
    await r.agent.add(ctx, { spec: compatSpec() as never })
    expect(await r.agent.remove(ctx, { id: "together-like" })).toEqual({ ok: true, removed: "together-like" })
    expect(await r.custom.list()).toEqual([])
    expect(readAgentContext(r.agentKv, "chat1")?.text).toMatch(/was removed/)
  })
})

describe("studio_provider_test", () => {
  it("nothing is tested before approval, nor before the owner entered the key", async () => {
    const r = await rig()
    await r.agent.add(ctx, { spec: compatSpec() as never })
    expect(await r.agent.test(ctx, { id: "together-like" })).toMatchObject({ ok: false, code: "not-approved" })
    await r.custom.approve("together-like", await versionOf(r.custom, "together-like"))
    expect(await r.agent.test(ctx, { id: "together-like" })).toMatchObject({ ok: false, code: "no-key", error: expect.stringContaining("api_key") })
    expect(await r.agent.test(ctx, { id: "no-such" })).toMatchObject({ ok: false, code: "not-found" })
    expect(r.server.seen).toHaveLength(0)
    expect(r.guardTest).not.toHaveBeenCalled()
  })

  it("with the key it checks the key for free; a paid test also needs confirmed prices and the spend guard, and books the price", async () => {
    const r = await rig()
    await r.agent.add(ctx, { spec: compatSpec() as never })
    await r.custom.approve("together-like", await versionOf(r.custom, "together-like"))
    await r.custom.setKey("together-like", KEY)
    const keyOnly = await r.agent.test(ctx, { id: "together-like" })
    expect(keyOnly).toMatchObject({ ok: true, tested: "key" })
    expect(r.guardTest).not.toHaveBeenCalled()

    // declared prices are unconfirmed: no paid test from an agent
    expect(await r.agent.test(ctx, { id: "together-like", operation: "image", model: "flux" })).toMatchObject({ ok: false, code: "prices-unconfirmed" })
    expect(r.guardTest).not.toHaveBeenCalled()

    await r.custom.confirmPrices("together-like")
    const sent = r.server.seen.length
    const tested = await r.agent.test(ctx, { id: "together-like", operation: "image", model: "flux" })
    expect(tested).toMatchObject({ ok: true, tested: "image", model: "flux", estimatedCostUsd: 0.003, output: { mime: "image/png" } })
    expect(r.guardTest).toHaveBeenCalledWith(0.003, expect.stringMatching(/^provider-test:/))
    expect(r.server.seen.length).toBeGreaterThan(sent)
    // the default model is the first the spec lists for that operation
    expect(await r.agent.test(ctx, { id: "together-like", operation: "image" })).toMatchObject({ ok: true, model: "flux" })
    // a speech test is priced per 1000 characters
    r.guardTest.mockClear()
    await r.agent.test(ctx, { id: "together-like", operation: "speech", model: "tts" }).catch(() => {})
    expect(r.guardTest).toHaveBeenCalledWith(0.015, expect.any(String))
  })

  it("the spend guard's refusal stops the call before anything is sent; a transcript is never test-run; an unpriced model is refused", async () => {
    const r = await rig(compatHandler, "api.together-like.example", () => ({ ok: false, code: "cap", error: "The agents' monthly generation limit is reached." }))
    await r.agent.add(ctx, { spec: compatSpec() as never })
    await r.custom.approve("together-like", await versionOf(r.custom, "together-like"))
    await r.custom.setKey("together-like", KEY)
    await r.custom.confirmPrices("together-like")
    const before = r.server.seen.length
    expect(await r.agent.test(ctx, { id: "together-like", operation: "image", model: "flux" })).toMatchObject({ ok: false, code: "cap" })
    expect(r.server.seen.length).toBe(before)
    expect(await r.agent.test(ctx, { id: "together-like", operation: "transcript", model: "whisper" })).toMatchObject({ ok: false, code: "bad-request", error: expect.stringContaining("recording") })
    expect(await r.agent.test(ctx, { id: "together-like", operation: "video", model: "x" })).toMatchObject({ ok: false, code: "bad-request" })

    // a model with no declared price: unknown, so the guard sees null (and refuses)
    const free = await rig(compatHandler, "api.together-like.example", (estimate) => (estimate === null ? { ok: false, code: "unpriced", error: "unknown price" } : { ok: true }))
    await free.agent.add(ctx, { spec: edit(compatSpec, (s) => { delete s.models[0].price }) as never })
    await free.custom.approve("together-like", await versionOf(free.custom, "together-like"))
    await free.custom.setKey("together-like", KEY)
    await free.custom.confirmPrices("together-like")
    expect(await free.agent.test(ctx, { id: "together-like", operation: "image", model: "flux" })).toMatchObject({ ok: false, code: "unpriced" })
    expect(free.guardTest).toHaveBeenCalledWith(null, expect.any(String))
  })

  it("a provider that echoes the key back never shows it to the agent; no tool result carries a key", async () => {
    const echo: Handler = (seen) => ({ status: 401, json: { error: { message: `bad key ${String(seen.headers.authorization).replace("Bearer ", "")} for you` } } })
    const r = await rig(echo)
    await r.agent.add(ctx, { spec: compatSpec() as never })
    await r.custom.approve("together-like", await versionOf(r.custom, "together-like"))
    await r.custom.setKey("together-like", KEY).catch(() => {})
    const results = [
      await r.agent.test(ctx, { id: "together-like" }).catch((error) => ({ error: String(error?.message) })),
      await r.agent.list(ctx, {}),
      await r.agent.list(ctx, { id: "together-like" }),
    ]
    expect(JSON.stringify(results)).not.toContain(KEY)
    expect(JSON.stringify(results)).not.toContain("0123456789")
    expect(await r.agent.list(ctx, { id: "together-like" })).toMatchObject({ ok: true, provider: { id: "together-like", addedBy: "an agent (this chat)" } })
  })
})

describe("studio_provider_list", () => {
  it("shows the states, who added each, and the spec of one provider (never a key)", async () => {
    const r = await rig(compatHandler)
    expect(await r.agent.list(ctx, {})).toMatchObject({ ok: true, providers: [], note: expect.any(String) })
    await r.agent.add(ctx, { spec: compatSpec() as never })
    const awaiting = await r.agent.list(ctx, {})
    expect(awaiting).toMatchObject({ providers: [{ id: "together-like", state: "awaiting-approval", pendingApproval: "add", addedBy: "an agent (this chat)", keySet: false }] })
    await r.custom.approve("together-like", await versionOf(r.custom, "together-like"))
    await r.custom.setKey("together-like", KEY)
    const one = await r.agent.list({ chatId: "chat2" }, { id: "custom:together-like" })
    expect(one).toMatchObject({ ok: true, provider: { state: "ready", keySet: true, addedBy: "an agent", pricesConfirmed: false }, spec: { id: "together-like" } })
    expect(await r.agent.list(ctx, { id: "ghost" })).toMatchObject({ ok: false, code: "not-found" })
  })
})
