/** Custom providers through the real catalog, service, key resolution, job runner and the agent's spend guard. */
import { mkdirSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { recipeSpec } from "../../../../shared/__tests__/studio-custom-fixtures"
import { DEFAULT_AGENT_SPEND_GUARD, type AgentSpendGuard } from "../../../../shared/agent-toolsets"
import type { StudioCustomCreator, StudioCustomProviderSpecInput } from "../../../../shared/studio-custom-providers"
import { createChatFiles } from "../../chat-files/service"
import { createStudioAgent } from "../agent"
import { createCustomProviders, type CustomKeyPort, type CustomKvPort } from "../custom-providers"
import { createStudioAdapters } from "../adapters"
import { createStudioCatalogs } from "../catalog"
import { createStudioJobs } from "../jobs"
import { createStudioKeys } from "../keys"
import { createStudioService } from "../service"
import { startFakeServer, type FakeServer } from "../adapters/custom/__tests__/fake-server"
import { PNG, setup, versionOf } from "./harness"

const KEY = "sk-owner-secret-0123456789"
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(40)])
const agentA: StudioCustomCreator = { kind: "agent", chatId: "chat1", subChatId: "sub-chat1", label: "Fox project" }
const edit = (change: (s: any) => void): StudioCustomProviderSpecInput => { const s = structuredClone(recipeSpec()) as any; change(s); return s }

let env: ReturnType<typeof setup>
let server: FakeServer | null = null
afterEach(async () => { env?.cleanup(); await server?.close(); server = null })

async function rig(options: { guard?: Partial<AgentSpendGuard> } = {}) {
  env = setup()
  const polls = { status: "running" }
  server = await startFakeServer((seen) => {
    if (seen.url.endsWith("/images")) return { json: { images: [{ b64: PNG.toString("base64") }, { b64: PNG.toString("base64") }] } }
    if (seen.url.endsWith("/video/jobs") && seen.method === "POST") return { json: { id: "job-7" } }
    if (seen.url.includes("/video/jobs/job-7")) return polls.status === "running" ? { json: { status: "running", progress: 50 } } : { json: { status: "succeeded", output: { urls: ["https://cdn.acme.example/v.mp4"] } } }
    return { json: {} }
  })
  const data = new Map<string, string>()
  const kv: CustomKvPort = { get: (key) => data.get(key) ?? null, set: (key, value) => { if (value === null) data.delete(key); else data.set(key, value) } }
  const secrets: Record<string, Record<string, string>> = {}
  const keyPort: CustomKeyPort = { get: async (id, slot) => secrets[id]?.[slot] ?? null, set: async (id, slot, value) => { (secrets[id] ??= {})[slot] = value }, clear: async (id) => { delete secrets[id] } }
  const custom = createCustomProviders({ kv, keys: keyPort, fetch: server.fetch, guard: async () => {}, resolve: async () => ["93.184.216.34"], now: env.now, log: () => {} })
  const adapters = createStudioAdapters({}, { custom: (provider) => custom.adapter(provider) })
  const realKeys = createStudioKeys(custom)
  // Built-in providers hold no key in this test (and need no credential service): only custom ones resolve.
  const keys = { resolve: async (provider: string) => (provider.startsWith("custom:") ? realKeys.resolve(provider as never) : null), save: realKeys.save }
  const catalogs = createStudioCatalogs({ adapters, keys, custom, now: env.now })
  custom.attach(catalogs)
  const sleeps: number[] = []
  const downloads: string[] = []
  const jobs = createStudioJobs({
    store: env.store, adapters, keys, catalogs, assets: env.assets, now: env.now, log: () => {},
    sleep: async (ms) => { sleeps.push(ms); env.advance(ms); await new Promise((resolve) => setTimeout(resolve, 0)) },
    download: async (url, options) => { downloads.push(`${url} auth=${options.authorization?.(new URL("https://api.acme.example/f")) ?? null}`); writeFileSync(options.destPath, MP4); return { bytes: MP4.length, mime: "video/mp4" } },
    probeVideo: async () => ({ width: 1280, height: 720, durationSec: 5 }),
  })
  const service = createStudioService({ store: env.store, adapters, keys, catalogs, jobs, assets: env.assets, custom, now: env.now, timeZone: () => "UTC" })
  return { custom, service, catalogs, jobs, adapters, keys, sleeps, downloads, polls, secrets }
}

async function until<T>(read: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 200; i += 1) { const value = read(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 10)) }
  throw new Error("timed out")
}
const finished = (service: Awaited<ReturnType<typeof rig>>["service"], id: string) => until(() => { const g = service.get(id); return g && ["done", "failed", "canceled"].includes(g.status) ? g : null })

describe("a custom provider in the catalog and the provider list", () => {
  it("is offered only once approved, enabled and given a key; its models carry declared prices as unverified", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    expect((await r.service.catalog("image")).models).toEqual([])
    expect((await r.service.providers()).filter((p) => p.id.startsWith("custom:"))).toEqual([])
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    expect((await r.service.catalog("image")).models).toEqual([])
    await r.service.setKey("custom:acme-media", KEY)
    r.catalogs.forget("custom:acme-media")
    const catalog = await r.service.catalog("image")
    expect(catalog.models.map((m) => [m.provider, m.id, m.price])).toEqual([["custom:acme-media", "img-1", { unit: "image", usd: 0.04, estimated: true, unverified: true }]])
    expect((await r.service.catalog("video")).models.map((m) => m.id)).toEqual(["vid-1"])
    expect((await r.service.catalog("audio")).models).toEqual([])
    expect(await r.service.providers()).toContainEqual(expect.objectContaining({ id: "custom:acme-media", connected: true, keySource: "studio", keyTail: "6789", custom: expect.objectContaining({ label: "Acme Media", addedByAgent: true }) }))
    await r.custom.setEnabled("acme-media", false)
    expect((await r.service.catalog("image")).models).toEqual([])
    expect(await r.service.providers()).toContainEqual(expect.objectContaining({ id: "custom:acme-media", connected: false }))
  })

  it("built-in providers are listed exactly as before", async () => {
    const r = await rig()
    const providers = await r.service.providers()
    expect(providers.map((p) => p.id)).toEqual(["openrouter", "fal", "replicate", "openai", "local-server", "local-mac"])
  })

  it("setKey, clearKey and testKey of the generic procedures reach a custom provider", async () => {
    const r = await rig()
    await r.custom.add(recipeSpec())
    expect(await r.service.setKey("custom:acme-media", KEY)).toMatchObject({ id: "custom:acme-media", connected: true })
    expect(await r.service.testKey("custom:acme-media")).toEqual({ ok: true })
    expect(await r.service.clearKey("custom:acme-media")).toMatchObject({ connected: false })
    expect(await r.service.testKey("custom:acme-media")).toMatchObject({ ok: false, error: { code: "no-key" } })
  })
})

describe("a job through a custom provider", () => {
  it("a synchronous image: stored, and costed from the declared price (the books use it even unconfirmed)", async () => {
    const r = await rig()
    await r.custom.add(recipeSpec())
    await r.custom.setKey("acme-media", KEY)
    const { id } = await r.service.generate({ provider: "custom:acme-media", model: "img-1", kind: "image", prompt: "a fox", inputAssetIds: [], count: 2, seed: 5 })
    r.jobs.start()
    const done = await finished(r.service, id)
    expect(done).toMatchObject({ status: "done", provider: "custom:acme-media", modelLabel: "Image One", costUsd: 0.08, costEstimated: true })
    expect(done.outputs).toHaveLength(2)
    expect(done.outputs[0]!.mime).toBe("image/png")
    expect(server!.seen[0]!.json).toEqual({ model: "img-1", prompt: "a fox", n: 2, size: "1024x1024", seed: 5 })
    expect(r.service.spend().byProvider).toEqual([{ provider: "custom:acme-media", monthUsd: 0.08 }])
  })

  it("an asynchronous video: the spec's poll interval is used, progress is kept, the URL goes through the guarded download", async () => {
    const r = await rig()
    await r.custom.add(recipeSpec())
    await r.custom.setKey("acme-media", KEY)
    const { id } = await r.service.generate({ provider: "custom:acme-media", model: "vid-1", kind: "video", prompt: "a ball", inputAssetIds: [], count: 1, duration: 10 })
    r.jobs.start()
    await until(() => (r.service.get(id)?.status === "running" && r.sleeps.length >= 2 ? true : null))
    expect(r.sleeps[0]).toBe(2000)
    expect(r.service.get(id)).toMatchObject({ status: "running", progress: 0.5 })
    r.polls.status = "succeeded"
    const done = await finished(r.service, id)
    expect(done).toMatchObject({ status: "done", costUsd: 1, costEstimated: true })
    expect(r.downloads).toEqual(["https://cdn.acme.example/v.mp4 auth=Bearer " + KEY])
  })

  it("a provider that is not approved, is disabled, or was removed cannot take a job", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    const input = { provider: "custom:acme-media" as const, model: "img-1", kind: "image" as const, prompt: "a fox", inputAssetIds: [] as string[], count: 1 }
    await expect(r.service.generate(input)).rejects.toMatchObject({ code: "no-key" })
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    await r.custom.setKey("acme-media", KEY)
    await r.custom.setEnabled("acme-media", false)
    await expect(r.service.generate(input)).rejects.toMatchObject({ code: "unsupported" })
    await r.custom.setEnabled("acme-media", true)
    await r.custom.remove("acme-media")
    await expect(r.service.generate(input)).rejects.toMatchObject({ code: "no-key" })
    expect(server!.seen).toHaveLength(0)
  })
})

describe("the agent's spend guard", () => {
  function agentRig(r: Awaited<ReturnType<typeof rig>>, guard: Partial<AgentSpendGuard> = {}) {
    const project = join(env.dir, "project")
    const profile = join(env.dir, "profile")
    mkdirSync(project, { recursive: true })
    mkdirSync(profile, { recursive: true })
    const files = createChatFiles({ store: () => env.assets as never, chatRoots: () => [project], profileRoot: () => profile, homes: () => [] })
    const memory = new Map<string, string>()
    const jobs = { enqueue: vi.fn(), cancel: vi.fn(async () => {}), start: vi.fn(), stop: vi.fn() }
    const studio = createStudioService({ store: env.store, adapters: r.adapters, keys: r.keys, catalogs: r.catalogs, jobs, assets: env.assets, custom: r.custom, now: env.now, timeZone: () => "UTC" })
    const spendGuard: AgentSpendGuard = { ...DEFAULT_AGENT_SPEND_GUARD, approveAboveUsd: 5, monthlyCapUsd: 100, ...guard }
    const agent = createStudioAgent({
      studio, assets: env.assets,
      settings: { guard: () => spendGuard, defaults: () => ({ image: null, video: null, speech: null, music: null, sfx: null, transcribe: null }) },
      kv: { get: (key) => memory.get(key) ?? null, set: (key, value) => { if (value === null) memory.delete(key); else memory.set(key, value) } },
      chat: {
        info: (chatId) => (chatId === "chat1" ? { hub: false, label: "Fox project", subChatId: "sub-chat1" } : null),
        locateInput: (chatId, path) => { const found = files.locate(chatId, path); return found.ok ? found : { ok: false, message: found.message } },
        locateOutput: (chatId, path) => files.locateOutput(chatId, path),
        base: (chatId) => files.defaultBase(chatId),
        importFile: (chatId, path) => files.importFile(chatId, path),
        readFile: (path) => readFile(path),
      },
      appendNote: () => true, changed: () => {}, wake: () => {}, now: env.now, newId: (() => { let n = 0; return () => `id${++n}` })(), timeZone: () => "UTC", log: () => {},
      sleep: async (ms) => { env.advance(ms) },
    })
    return { agent, jobs, studio }
  }

  it("an unconfirmed price is unknown to the guard: even a cheap call needs the owner's card; once confirmed it is an ordinary priced call", async () => {
    const r = await rig()
    await r.custom.propose(recipeSpec(), agentA)
    await r.custom.approve("acme-media", await versionOf(r.custom, "acme-media"))
    await r.custom.setKey("acme-media", KEY)
    const a = agentRig(r)
    const listed = await a.agent.models({ kind: "image" })
    expect(listed.models).toEqual([expect.objectContaining({ id: "custom:acme-media:img-1" })])
    const first = await a.agent.generateImage({ chatId: "chat1" }, { prompt: "a fox", model: "custom:acme-media:img-1" })
    expect(first).toMatchObject({ ok: true, pendingApproval: true })
    expect(a.jobs.enqueue).not.toHaveBeenCalled()
    await r.custom.confirmPrices("acme-media")
    const second = await a.agent.generateImage({ chatId: "chat1" }, { prompt: "a different fox", model: "custom:acme-media:img-1" })
    expect(second.pendingApproval).toBeUndefined()
    expect(a.jobs.enqueue).toHaveBeenCalledTimes(1)
  })

  it("the monthly cap applies to a custom provider too, confirmed or not", async () => {
    const r = await rig()
    await r.custom.add(recipeSpec(), { confirmPrices: true })
    await r.custom.setKey("acme-media", KEY)
    const a = agentRig(r, { monthlyCapUsd: 0.05, approveAboveUsd: 50 })
    const result = await a.agent.generateImage({ chatId: "chat1" }, { prompt: "a fox", model: "custom:acme-media:img-1", count: 2 })
    expect(result).toMatchObject({ ok: false, code: "cap" })
    expect(a.jobs.enqueue).not.toHaveBeenCalled()
    const zero = agentRig(r, { monthlyCapUsd: 0 })
    expect(await zero.agent.generateImage({ chatId: "chat1" }, { prompt: "a fox", model: "custom:acme-media:img-1" })).toMatchObject({ ok: false, code: "cap" })
  })
})

