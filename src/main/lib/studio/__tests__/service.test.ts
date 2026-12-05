import { afterEach, describe, expect, it, vi } from "vitest"
import type { StudioGenerateInput } from "../../../../shared/studio"
import { STUDIO_INPUT_KIND, STUDIO_OWNER } from "../../assets/ids"
import { createStudioCatalogs, CATALOG_TTL_MS } from "../catalog"
import { StudioFailure } from "../errors"
import { createStudioService } from "../service"
import { adaptersWith, imageModel, keysWith, KEY, newRow, PNG, setup, videoModel } from "./harness"

let env: ReturnType<typeof setup>
afterEach(() => env?.cleanup())

function rig(options: { models?: ReturnType<typeof imageModel>[]; keys?: ReturnType<typeof keysWith>; adapters?: ReturnType<typeof adaptersWith> } = {}) {
  env = setup()
  const models = options.models ?? [imageModel(), videoModel()]
  const listModels = vi.fn(async (_key: string, kind: string) => models.filter((m) => m.kind === kind))
  const adapters = options.adapters ?? adaptersWith({ openrouter: { listModels: listModels as never } })
  const keys = options.keys ?? keysWith()
  const catalogs = createStudioCatalogs({ adapters, keys, now: env.now })
  const jobs = { enqueue: vi.fn(), cancel: vi.fn(async () => {}), start: vi.fn(), stop: vi.fn() }
  const service = createStudioService({ store: env.store, adapters, keys, catalogs, jobs, assets: env.assets, now: env.now })
  return { service, jobs, keys, catalogs, adapters, listModels }
}

const request = (over: Partial<StudioGenerateInput> = {}): StudioGenerateInput => ({ provider: "openrouter", model: "vendor/image-1", kind: "image", prompt: "a fox", inputAssetIds: [], count: 1, ...over })
const refused = async (promise: Promise<unknown>) => ((await promise.catch((e) => e)) as StudioFailure)
const addRef = () => env.assets.createFromBuffer({ kind: STUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, name: "ref.png", mime: "image/png", data: PNG })

describe("studio generate", () => {
  it("queues a valid request at once, stores what was asked and hands the job to the runner", async () => {
    const r = rig()
    const ref = await addRef()
    const { id } = await r.service.generate(request({ aspectRatio: "16:9", resolution: "2K", count: 2, seed: 4, inputAssetIds: [ref.id] }))
    expect(r.jobs.enqueue).toHaveBeenCalledWith(id)
    expect(r.service.get(id)).toMatchObject({
      status: "queued", kind: "image", provider: "openrouter", model: "vendor/image-1", modelLabel: "Image One", prompt: "a fox", inputAssetIds: [ref.id],
      params: { aspectRatio: "16:9", resolution: "2K", duration: null, count: 2, audio: null, seed: 4 }, outputs: [], costUsd: null, favorite: false,
    })
  })

  it("refuses without a key, for an unknown model, and for the wrong kind", async () => {
    const noKey = rig({ keys: keysWith({}) })
    expect((await refused(noKey.service.generate(request()))).code).toBe("no-key")
    env.cleanup()
    const r = rig()
    expect((await refused(r.service.generate(request({ model: "vendor/ghost" })))).code).toBe("unsupported")
    expect((await refused(r.service.generate(request({ model: "vendor/video-1", kind: "image" })))).code).toBe("unsupported")
    expect(r.jobs.enqueue).not.toHaveBeenCalled()
  })

  it("refuses what the model cannot take, before anything is queued", async () => {
    const r = rig({ models: [imageModel(), imageModel({ id: "vendor/text-only", imageInput: "none", maxInputImages: 0 }), imageModel({ id: "vendor/edit-only", imageInput: "required" }), videoModel()] })
    const ref = await addRef()
    const bad = async (over: Partial<StudioGenerateInput>) => (await refused(r.service.generate(request(over)))).message
    expect(await bad({ count: 5 })).toMatch(/at most 4/)
    expect(await bad({ aspectRatio: "21:9" })).toMatch(/aspect ratio 21:9/)
    expect(await bad({ resolution: "8K" })).toMatch(/resolution 8K/)
    expect(await bad({ model: "vendor/text-only", inputAssetIds: [ref.id] })).toMatch(/does not take reference images/)
    expect(await bad({ model: "vendor/edit-only" })).toMatch(/needs a reference image/)
    expect(await bad({ model: "vendor/video-1", kind: "video", duration: 5 })).toMatch(/5 s length/)
    expect(await bad({ model: "vendor/video-1", kind: "video", count: 2 })).toMatch(/at most 1/)
    expect(await bad({ audio: true })).toMatch(/cannot generate sound/)
    expect((await refused(r.service.generate(request({ model: "vendor/video-1", kind: "video", duration: 4, aspectRatio: "9:16" })))).code).toBe("bad-request")
    expect(r.jobs.enqueue).not.toHaveBeenCalled()
    expect(r.service.list({ kind: "all", favorites: false, limit: 10 }).items).toEqual([])
    // The same video request with what the model offers goes through.
    await expect(r.service.generate(request({ model: "vendor/video-1", kind: "video", duration: 4, aspectRatio: "16:9", resolution: "720p", audio: true }))).resolves.toHaveProperty("id")
  })

  it("accepts only Студия's own PNG, JPEG or WebP pictures as references", async () => {
    const r = rig()
    const ok = await addRef()
    const chat = await env.assets.createFromBuffer({ kind: "chat-image", ownerType: "sub-chat", ownerId: "s1", name: "c.png", mime: "image/png", data: PNG })
    const gif = await env.assets.createFromBuffer({ kind: STUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, name: "a.gif", mime: "image/gif", data: PNG })
    const video = await env.assets.createFromBuffer({ kind: "studio-video", ownerType: STUDIO_OWNER, ownerId: "g1", name: "v.mp4", mime: "video/mp4", data: PNG })
    const gone = await addRef()
    env.assets.remove(gone.id)
    for (const id of [chat.id, gif.id, video.id, gone.id, "nosuchasset0000"]) expect((await refused(r.service.generate(request({ inputAssetIds: [id] })))).code, id).toBe("bad-request")
    expect((await refused(r.service.generate(request({ inputAssetIds: [ok.id, ok.id] })))).code).toBe("bad-request")
    await expect(r.service.generate(request({ inputAssetIds: [ok.id] }))).resolves.toHaveProperty("id")
  })

  it("lets an earlier generation's picture be a reference", async () => {
    const r = rig()
    const output = await env.assets.createFromBuffer({ kind: "studio-image", ownerType: STUDIO_OWNER, ownerId: "g1", name: "o.png", mime: "image/png", data: PNG })
    await expect(r.service.generate(request({ inputAssetIds: [output.id] }))).resolves.toHaveProperty("id")
  })

  it("surfaces the provider's failure when its catalog cannot be had", async () => {
    const adapters = adaptersWith({ openrouter: { listModels: async () => { throw new StudioFailure("unauthorized", "Bad key") } } })
    const r = rig({ adapters })
    expect((await refused(r.service.generate(request()))).code).toBe("unauthorized")
  })
})

describe("studio reference pictures", () => {
  const png64 = PNG.toString("base64")
  it("stores a picture as a studio-input asset", async () => {
    const r = rig()
    const { assetId } = await r.service.addInput({ name: "ref.png", mime: "image/png", base64: png64 })
    expect(env.assets.get(assetId)).toMatchObject({ kind: STUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, ownerId: null, mime: "image/png", name: "ref.png" })
  })

  it("trusts the bytes, not the declared type, and refuses an oversized or empty file", async () => {
    const r = rig()
    expect((await refused(r.service.addInput({ name: "x.jpg", mime: "image/jpeg", base64: png64 }))).code).toBe("bad-request")
    expect((await refused(r.service.addInput({ name: "x.png", mime: "image/png", base64: Buffer.from("not a picture").toString("base64") }))).code).toBe("bad-request")
    const big = Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]).toString("base64")
    expect((await refused(r.service.addInput({ name: "big.png", mime: "image/png", base64: big }))).code).toBe("too-large")
    expect((await refused(r.service.addInput({ name: "e.png", mime: "image/png", base64: "=" }))).code).toBe("too-large")
  })
})

describe("studio history", () => {
  it("lists newest first with a cursor, filters by kind and favorites, and reports activity", async () => {
    const r = rig()
    const rows = [newRow({ createdAt: 100 }), newRow({ createdAt: 200, kind: "video", model: "vendor/video-1" }), newRow({ createdAt: 300 }), newRow({ createdAt: 400 })]
    for (const row of rows) env.store.insert(row)
    env.store.update(rows[0]!.id, { status: "done", favorite: true })
    env.store.update(rows[1]!.id, { status: "done" })
    env.store.update(rows[2]!.id, { status: "failed" })
    const first = r.service.list({ kind: "all", favorites: false, limit: 2 })
    expect(first.items.map((g) => g.createdAt)).toEqual([400, 300])
    expect(first).toMatchObject({ nextBefore: 300, active: true })
    const second = r.service.list({ kind: "all", favorites: false, before: first.nextBefore!, limit: 2 })
    expect(second.items.map((g) => g.createdAt)).toEqual([200, 100])
    expect(second.nextBefore).toBeNull()
    expect(r.service.list({ kind: "video", favorites: false, limit: 10 }).items.map((g) => g.createdAt)).toEqual([200])
    expect(r.service.list({ kind: "all", favorites: true, limit: 10 }).items.map((g) => g.createdAt)).toEqual([100])
    env.store.update(rows[3]!.id, { status: "done" })
    expect(r.service.list({ kind: "all", favorites: false, limit: 10 }).active).toBe(false)
  })

  it("marks favorites and answers null for an unknown id", () => {
    const r = rig()
    const row = newRow()
    env.store.insert(row)
    expect(r.service.setFavorite(row.id, true)).toMatchObject({ favorite: true })
    expect(r.service.setFavorite(row.id, false)).toMatchObject({ favorite: false })
    expect(r.service.setFavorite("nope", true)).toBeNull()
    expect(r.service.get("nope")).toBeNull()
  })

  it("cancels an active job through the runner and leaves a finished one alone", async () => {
    const r = rig()
    const active = newRow()
    const finished = newRow()
    env.store.insert(active)
    env.store.insert(finished)
    env.store.update(finished.id, { status: "done" })
    await r.service.cancel(active.id)
    await r.service.cancel(finished.id)
    expect(r.jobs.cancel).toHaveBeenCalledTimes(1)
    expect(r.jobs.cancel).toHaveBeenCalledWith(active.id)
    expect(r.service.get(finished.id)!.status).toBe("done")
    expect(await r.service.cancel("nope")).toBeNull()
  })

  it("removes the record and its outputs, keeping reference pictures", async () => {
    const r = rig()
    const ref = await addRef()
    const output = await env.assets.createFromBuffer({ kind: "studio-image", ownerType: STUDIO_OWNER, ownerId: "g", name: "o.png", mime: "image/png", data: PNG })
    const row = newRow({ inputAssetIds: [ref.id] })
    env.store.insert(row)
    env.store.update(row.id, { status: "done", outputs: [{ assetId: output.id, mime: "image/png", bytes: PNG.length, width: 1, height: 1, durationSec: null }] })
    await r.service.remove(row.id)
    expect(r.service.get(row.id)).toBeNull()
    expect(env.assets.resolveFile(output.id)).toBeNull()
    expect(env.assets.resolveFile(ref.id)).not.toBeNull()
    await expect(r.service.remove(row.id)).resolves.toBeUndefined()
  })

  it("cancels a running job before removing it", async () => {
    const r = rig()
    const row = newRow()
    env.store.insert(row)
    await r.service.remove(row.id)
    expect(r.jobs.cancel).toHaveBeenCalledWith(row.id)
    expect(r.service.get(row.id)).toBeNull()
  })
})

describe("studio spend", () => {
  it("sums today, this month and per provider, and says when estimates are in it", () => {
    const r = rig()
    const now = new Date(env.now())
    const day = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12).getTime()
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 12).getTime()
    const add = (createdAt: number, provider: "openrouter" | "fal", costUsd: number | null, costEstimated = false) => {
      const row = newRow({ createdAt, provider })
      env.store.insert(row)
      env.store.update(row.id, { status: "done", costUsd, costEstimated })
    }
    add(day(0), "openrouter", 0.5)
    add(day(0), "fal", 0.25, true)
    add(Math.max(monthStart, day(-1)) === day(-1) && day(-1) >= monthStart ? day(-1) : monthStart, "openrouter", 1)
    add(monthStart - 5 * 86_400_000, "openrouter", 99)
    add(day(0), "openrouter", null)
    const spend = r.service.spend()
    expect(spend.todayUsd).toBeCloseTo(0.75)
    expect(spend.monthUsd).toBeCloseTo(day(-1) >= monthStart || monthStart === new Date(now.getFullYear(), now.getMonth(), 1, 12).getTime() ? 1.75 : 0.75)
    expect(spend.byProvider.find((p) => p.provider === "fal")!.monthUsd).toBeCloseTo(0.25)
    expect(spend.includesEstimates).toBe(true)
  })

  it("is zero with no history", () => {
    expect(rig().service.spend()).toEqual({ todayUsd: 0, monthUsd: 0, byProvider: [], includesEstimates: false })
  })
})

describe("studio keys in the service", () => {
  it("reports source, reuse and the last four characters, never the key", async () => {
    const r = rig()
    const [openrouter, fal] = await r.service.providers()
    expect(openrouter).toEqual({ id: "openrouter", connected: true, keySource: "reused", reusedFrom: "Test connection", keyTail: KEY.slice(-4), lastError: null })
    expect(fal).toMatchObject({ id: "fal", connected: false, keySource: null, keyTail: null })
    expect(JSON.stringify(await r.service.providers())).not.toContain(KEY)
  })

  it("tests a key before saving it, and saves only a working one", async () => {
    const test = vi.fn(async (key: string) => { if (key !== "r8_goodgoodgood1234") throw new StudioFailure("unauthorized", `Invalid ${key}`) })
    const r = rig({ adapters: adaptersWith({ replicate: { test } }) })
    const error = await refused(r.service.setKey("replicate", "r8_badbadbadbad1234"))
    expect(error.code).toBe("unauthorized")
    expect(error.message).not.toContain("r8_badbadbadbad1234")
    expect(r.keys.saved).toEqual({})
    const status = await r.service.setKey("replicate", "  r8_goodgoodgood1234  ")
    expect(status).toMatchObject({ id: "replicate", connected: true, keySource: "studio", reusedFrom: null, keyTail: "1234" })
    expect(r.keys.saved).toEqual({ replicate: "r8_goodgoodgood1234" })
    expect(test).toHaveBeenLastCalledWith("r8_goodgoodgood1234")
  })

  it("clears the Студия key and forgets the cached catalog; a reused key stays", async () => {
    const r = rig()
    await r.catalogs.get("image")
    await r.service.setKey("openrouter", "sk-or-brand-new-key-5555")
    await r.catalogs.get("image")
    expect(r.listModels).toHaveBeenCalledTimes(2)
    const cleared = await r.service.clearKey("openrouter")
    expect(cleared).toMatchObject({ connected: true, keySource: "reused" })
    await r.catalogs.get("image")
    expect(r.listModels).toHaveBeenCalledTimes(3)
  })

  it("tests the key in use and remembers a failure for the provider list", async () => {
    let fail = true
    const r = rig({ adapters: adaptersWith({ openrouter: { test: async () => { if (fail) throw new StudioFailure("insufficient-credits", "No credits") } } }) })
    expect(await r.service.testKey("openrouter")).toEqual({ ok: false, error: { code: "insufficient-credits", message: "No credits" } })
    expect((await r.service.providers())[0]!.lastError).toEqual({ code: "insufficient-credits", message: "No credits" })
    fail = false
    expect(await r.service.testKey("openrouter")).toEqual({ ok: true })
    expect((await r.service.providers())[0]!.lastError).toBeNull()
    expect(await r.service.testKey("fal")).toEqual({ ok: false, error: { code: "no-key", message: null } })
  })
})

describe("studio catalog cache", () => {
  it("fetches once an hour per provider and kind, and again on refresh", async () => {
    const r = rig()
    const first = await r.service.catalog("image")
    await r.service.catalog("image")
    expect(r.listModels).toHaveBeenCalledTimes(1)
    expect(first).toMatchObject({ kind: "image", errors: [], fetchedAt: env.now() })
    expect(first.models.map((m) => m.id)).toEqual(["vendor/image-1"])
    await r.service.catalog("video")
    expect(r.listModels).toHaveBeenCalledTimes(2)
    await r.service.catalog("image", true)
    expect(r.listModels).toHaveBeenCalledTimes(3)
    env.advance(CATALOG_TTL_MS - 1)
    await r.service.catalog("image")
    expect(r.listModels).toHaveBeenCalledTimes(3)
    env.advance(2)
    const stale = await r.service.catalog("image")
    expect(r.listModels).toHaveBeenCalledTimes(4)
    expect(stale.fetchedAt).toBe(env.now())
  })

  it("shares one fetch between simultaneous callers", async () => {
    const r = rig()
    await Promise.all([r.service.catalog("image"), r.service.catalog("image"), r.service.catalog("image")])
    expect(r.listModels).toHaveBeenCalledTimes(1)
  })

  it("lists the providers that answered and names the ones that did not, caching nothing for a failure", async () => {
    let falDown = true
    const adapters = adaptersWith({
      openrouter: { listModels: async () => [imageModel()] },
      fal: { listModels: async () => { if (falDown) throw new StudioFailure("unreachable", "no route"); return [imageModel({ provider: "fal", id: "fal-ai/x" })] } },
      openai: { listModels: async () => { throw new Error(`boom ${KEY}`) } },
    })
    const r = rig({ adapters, keys: keysWith({ openrouter: KEY, fal: "fal-key-id:fal-key-secret", openai: KEY, replicate: undefined }) })
    const catalog = await r.service.catalog("image")
    expect(catalog.models.map((m) => m.id)).toEqual(["vendor/image-1"])
    expect(catalog.errors).toEqual([
      { provider: "fal", error: { code: "unreachable", message: "no route" } },
      { provider: "openai", error: { code: "internal", message: expect.not.stringContaining(KEY) } },
    ])
    expect((await r.service.providers()).find((p) => p.id === "fal")!.lastError).toEqual({ code: "unreachable", message: "no route" })
    falDown = false
    const again = await r.service.catalog("image")
    expect(again.models.map((m) => m.id).sort()).toEqual(["fal-ai/x", "vendor/image-1"])
    expect(again.errors.map((e) => e.provider)).toEqual(["openai"])
    expect((await r.service.providers()).find((p) => p.id === "fal")!.lastError).toBeNull()
  })

  it("does not list a provider without a key and does not ask the video catalog of an image-only provider", async () => {
    const r = rig({ keys: keysWith({ openai: KEY }), adapters: adaptersWith({ openai: { listModels: vi.fn(async () => [imageModel({ provider: "openai", id: "gpt-image-2" })]) } }) })
    expect((await r.service.catalog("image")).models.map((m) => m.id)).toEqual(["gpt-image-2"])
    expect(await r.service.catalog("video")).toMatchObject({ models: [], errors: [] })
    expect(r.adapters.openai.listModels).toHaveBeenCalledTimes(1)
  })
})
