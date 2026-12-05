import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { parseCustomProviderSpec, type StudioCustomProviderSpec } from "../../../../../../shared/studio-custom-providers"
import { compatSpec, recipeSpec } from "../../../../../../shared/__tests__/studio-custom-fixtures"
import { estimateStudioCost, type StudioModel } from "../../../../../../shared/studio"
import { StudioFailure } from "../../../errors"
import type { StudioRequest } from "../../types"
import { createCustomAdapter } from "../adapter"
import { startFakeServer, type FakeServer, type Handler } from "./fake-server"

const KEY = "sk-custom-key-0123456789"
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)])
const spec = (input: unknown): StudioCustomProviderSpec => {
  const parsed = parseCustomProviderSpec(input)
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues))
  return parsed.spec
}
const edit = (base: () => unknown, change: (s: any) => void): unknown => { const s = structuredClone(base()) as any; change(s); return s }

const request = (over: Partial<StudioRequest> = {}): StudioRequest => ({
  prompt: "a fox", count: 1, kind: "image", audioKind: null, voice: null, language: null, speed: null, instructions: null, lyrics: null, instrumental: null,
  format: null, timestamps: "none", diarize: false, timeoutMs: 30_000, ...over,
})
const noInputs = { images: [], audio: null }
const signal = () => new AbortController().signal

let server: FakeServer | null = null
let dir = ""
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "custom-adapter-")) })
afterEach(async () => { await server?.close(); server = null; rmSync(dir, { recursive: true, force: true }) })

async function adapterFor(input: unknown, handler: Handler, extra: { pricesConfirmed?: boolean; now?: () => number } = {}) {
  const parsed = spec(input)
  server = await startFakeServer(handler, new URL(parsed.baseUrl).hostname)
  const adapter = createCustomAdapter(`custom:${parsed.id}`, parsed, { fetch: server.fetch, guard: async () => {}, pricesConfirmed: () => extra.pricesConfirmed ?? false, ...(extra.now ? { now: extra.now } : {}) })
  return { adapter, server }
}
const modelOf = async (adapter: ReturnType<typeof createCustomAdapter>, kind: "image" | "video" | "transcript" | "audio", id: string): Promise<StudioModel> => {
  const found = (await adapter.listModels(KEY, kind)).find((m) => m.id === id)
  if (!found) throw new Error(`no model ${id}`)
  return found
}

describe("recipe: a synchronous image answered in base64", () => {
  const handler: Handler = () => ({ json: { images: [{ b64: PNG.toString("base64") }, { b64: `data:image/png;base64,${PNG.toString("base64")}` }] } })

  it("sends the templated body with typed values and the key, and returns the bytes", async () => {
    const { adapter, server } = await adapterFor(recipeSpec(), handler)
    const model = await modelOf(adapter, "image", "img-1")
    const result = await adapter.submit(KEY, model, request({ count: 2, seed: 7 }), noInputs, signal())
    expect(result).toMatchObject({ state: "done", costUsd: null })
    if (result.state !== "done") throw new Error("state")
    expect(result.files).toHaveLength(2)
    expect(result.files[0]).toMatchObject({ kind: "bytes" })
    const seen = server.seen[0]!
    expect(seen.method).toBe("POST")
    expect(seen.url).toBe("/v1/images")
    expect(seen.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(seen.headers["content-type"]).toBe("application/json")
    // n and seed keep their type; the missing aspect/resolution falls to the default.
    expect(seen.json).toEqual({ model: "img-1", prompt: "a fox", n: 2, size: "1024x1024", seed: 7 })
  })

  it("leaves out what the request does not have, and a prompt can never leave its own field", async () => {
    const { adapter, server } = await adapterFor(recipeSpec(), handler)
    const model = await modelOf(adapter, "image", "img-1")
    const hostile = "x\", \"model\": \"evil\", \"extra\": {{prompt}} \\ \n }}{{seed}} ../../etc"
    await adapter.submit(KEY, model, request({ prompt: hostile }), noInputs, signal())
    expect(server.seen[0]!.json).toEqual({ model: "img-1", prompt: hostile, n: 1, size: "1024x1024" })
    expect(Object.keys(server.seen[0]!.json as object)).toEqual(["model", "prompt", "n", "size"])
  })

  it("refuses an answer with no files, and reads the provider's message", async () => {
    const { adapter } = await adapterFor(edit(recipeSpec, (s) => { s.operations.image.recipe.result.errorPath = "$.note" }), () => ({ json: { images: [], note: "no credits for this" } }))
    const model = await modelOf(adapter, "image", "img-1")
    await expect(adapter.submit(KEY, model, request(), noInputs, signal())).rejects.toMatchObject({ code: "provider-error", message: "no credits for this" })
  })
})

describe("recipe: an asynchronous video", () => {
  let jobId = "job/../1"
  const handler: Handler = (seen) => {
    if (seen.method === "POST" && seen.url.endsWith("/video/jobs")) return { json: { id: jobId } }
    if (seen.method === "DELETE") return { json: {} }
    const state = (globalThis as any).__videoState as { status: string }
    if (state.status === "running") return { json: { status: "running", progress: 40 } }
    if (state.status === "failed") return { json: { status: "failed", error: { message: "content blocked" } } }
    return { json: { status: "succeeded", output: { urls: ["https://cdn.acme.example/v.mp4", "https://cdn.acme.example/v.mp4"] } } }
  }
  beforeEach(() => { (globalThis as any).__videoState = { status: "running" }; jobId = "job/../1" })

  it("submits with the first frame as a data URL, keeps the job id, polls with it encoded, and finishes with the URLs", async () => {
    const { adapter, server } = await adapterFor(recipeSpec(), handler)
    const model = await modelOf(adapter, "video", "vid-1")
    const submitted = await adapter.submit(KEY, model, request({ kind: "video", duration: 10 }), { images: [{ mime: "image/png", bytes: PNG }], audio: null }, signal())
    expect(submitted.state).toBe("pending")
    if (submitted.state !== "pending") throw new Error("state")
    expect(submitted.ref).toMatchObject({ id: "job/../1", _model: "vid-1", _op: "video" })
    expect(Object.values(submitted.ref).join(" ")).not.toContain(KEY)
    const body = server.seen[0]!.json as Record<string, unknown>
    expect(body).toMatchObject({ model: "vid-1", duration: 10 })
    expect(String(body.first_frame)).toMatch(/^data:image\/png;base64,/)

    const running = await adapter.poll(KEY, submitted.ref)
    expect(running).toEqual({ state: "running", progress: 0.4 })
    // The id is one path segment: it cannot climb out of /video/jobs/.
    expect(server.seen[1]!.url).toBe("/v1/video/jobs/job%2F..%2F1")

    ;(globalThis as any).__videoState.status = "succeeded"
    const done = await adapter.poll(KEY, submitted.ref)
    expect(done).toMatchObject({ state: "done", costUsd: null })
    if (done.state !== "done") throw new Error("state")
    expect(done.files).toEqual([{ kind: "url", url: "https://cdn.acme.example/v.mp4" }])
  })

  it("a failed job carries the provider's message; cancel sends the DELETE", async () => {
    const { adapter, server } = await adapterFor(recipeSpec(), handler)
    const model = await modelOf(adapter, "video", "vid-1")
    const submitted = await adapter.submit(KEY, model, request({ kind: "video", duration: 5 }), noInputs, signal())
    if (submitted.state !== "pending") throw new Error("state")
    ;(globalThis as any).__videoState.status = "failed"
    expect(await adapter.poll(KEY, submitted.ref)).toMatchObject({ state: "failed", error: { code: "provider-error", message: "content blocked" } })
    await adapter.cancel!(KEY, submitted.ref)
    expect(server.seen.at(-1)).toMatchObject({ method: "DELETE", url: "/v1/video/jobs/job%2F..%2F1" })
  })

  it("a job id that is only dots cannot be used in a path", async () => {
    jobId = ".."
    const { adapter } = await adapterFor(recipeSpec(), handler)
    const model = await modelOf(adapter, "video", "vid-1")
    const submitted = await adapter.submit(KEY, model, request({ kind: "video", duration: 5 }), noInputs, signal())
    if (submitted.state !== "pending") throw new Error("state")
    await expect(adapter.poll(KEY, submitted.ref)).rejects.toMatchObject({ code: "bad-request" })
  })

  it("says how often to poll and how long to wait, when the spec says", async () => {
    const { adapter } = await adapterFor(recipeSpec(), handler)
    expect(adapter.pollPolicy("video", null)).toEqual({ intervalMs: 2000 })
    expect(adapter.pollPolicy("image", null)).toEqual({})
  })

  it("a submit answer without the job id is an error, not a stuck job", async () => {
    const { adapter } = await adapterFor(recipeSpec(), () => ({ json: { nothing: true } }))
    const model = await modelOf(adapter, "video", "vid-1")
    await expect(adapter.submit(KEY, model, request({ kind: "video", duration: 5 }), noInputs, signal())).rejects.toMatchObject({ code: "provider-error" })
  })
})

describe("speech and transcription", () => {
  const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(40, 1)])

  it("a recipe whose whole answer is the audio file", async () => {
    const speechSpec = edit(recipeSpec, (s) => {
      s.operations.speech = { shape: "http-recipe", recipe: { submit: { method: "POST", path: "/tts/{{voice}}", body: { type: "json", json: { text: "{{prompt}}", model_id: "{{model}}", speed: "{{speed}}" } } }, result: { responseType: "bytes" } } }
      s.models.push({ id: "tts-1", operation: "speech", voices: [{ id: "v1", label: "Voice 1" }], speed: { min: 0.5, max: 2 }, price: { unit: "kchars", usd: 0.2 } })
    })
    const { adapter, server } = await adapterFor(speechSpec, () => ({ body: MP3, headers: { "content-type": "audio/mpeg" } }))
    const models = await adapter.listModels(KEY, "audio")
    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({ kind: "audio", audioKind: "speech", voices: [{ id: "v1", label: "Voice 1", language: null }], speed: { min: 0.5, max: 2 } })
    const result = await adapter.submit(KEY, models[0]!, request({ kind: "audio", audioKind: "speech", prompt: "Hello", voice: "v1" }), noInputs, signal())
    expect(result).toMatchObject({ state: "done", files: [{ kind: "bytes" }] })
    if (result.state !== "done" || result.files[0]!.kind !== "bytes") throw new Error("state")
    expect(result.files[0]!.bytes.equals(MP3)).toBe(true)
    expect(server.seen[0]!.url).toBe("/v1/tts/v1")
    expect(server.seen[0]!.json).toEqual({ text: "Hello", model_id: "tts-1" })
  })

  it("a recipe that answers with JSON instead of a file is refused", async () => {
    const speechSpec = edit(recipeSpec, (s) => {
      s.operations.speech = { shape: "http-recipe", recipe: { submit: { method: "POST", path: "/tts", body: { type: "json", json: { text: "{{prompt}}" } } }, result: { responseType: "bytes" } } }
      s.models.push({ id: "tts-1", operation: "speech" })
    })
    const { adapter } = await adapterFor(speechSpec, () => ({ json: { error: "nope" } }))
    const [model] = await adapter.listModels(KEY, "audio")
    await expect(adapter.submit(KEY, model!, request({ kind: "audio", audioKind: "speech" }), noInputs, signal())).rejects.toMatchObject({ code: "provider-error" })
  })

  it("a recipe transcription uploads the recording as multipart and shifts the times of a chunk", async () => {
    const audioPath = join(dir, "a.mp3")
    writeFileSync(audioPath, MP3)
    const { adapter, server } = await adapterFor(recipeSpec(), () => ({ json: { text: "Hello world", language: "en", duration: 12.5, segments: [{ start: 0, end: 1.5, text: "Hello" }, { start: 1.5, end: 3, text: "world" }] } }))
    const model = await modelOf(adapter, "transcript", "stt-1")
    const result = await adapter.submit(KEY, model, request({ kind: "transcript", prompt: "", language: "en" }), { images: [], audio: { mime: "audio/mpeg", path: audioPath, durationSec: 12.5, offsetSec: 60 } }, signal())
    expect(result.state).toBe("done")
    if (result.state !== "done" || !result.transcript) throw new Error("state")
    expect(result.transcript).toMatchObject({ language: "en", durationSec: 12.5, text: "Hello world", words: null })
    expect(result.transcript.segments.map((s) => [s.start, s.end, s.text])).toEqual([[60, 61.5, "Hello"], [61.5, 63, "world"]])
    const form = server.seen[0]!.form!
    expect(form.get("model")).toBe("stt-1")
    expect(form.get("language")).toBe("en")
    const file = form.get("file") as File
    expect(file.name).toBe("audio.mp3")
    expect(Buffer.from(await file.arrayBuffer()).equals(MP3)).toBe(true)
  })

  it("the openai-compatible shape speaks the same wire as OpenAI: images, speech bytes, multipart transcription", async () => {
    const audioPath = join(dir, "b.mp3")
    writeFileSync(audioPath, MP3)
    const { adapter: own, server: server_ } = await adapterFor(compatSpec(), (seen) => {
      if (seen.url.endsWith("/images/generations")) return { json: { data: [{ b64_json: PNG.toString("base64") }, { url: "https://cdn.together-like.example/x.png" }] } }
      if (seen.url.endsWith("/audio/speech")) return { body: MP3, headers: { "content-type": "audio/mpeg" } }
      return { json: { text: "hi there" } }
    })
    const image = await own.submit(KEY, (await own.listModels(KEY, "image"))[0]!, request({ count: 2, aspectRatio: "1:1" }), noInputs, signal())
    if (image.state !== "done") throw new Error("state")
    expect(image.files.map((f) => f.kind)).toEqual(["bytes", "url"])
    expect(server_.seen[0]!.json).toEqual({ model: "flux", prompt: "a fox", n: 2, size: "1024x1024" })
    expect(server_.seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
    const speech = await own.submit(KEY, (await own.listModels(KEY, "audio"))[0]!, request({ kind: "audio", audioKind: "speech", prompt: "Hello" }), noInputs, signal())
    if (speech.state !== "done" || speech.files[0]!.kind !== "bytes") throw new Error("state")
    expect(speech.files[0]!.bytes.equals(MP3)).toBe(true)
    expect(server_.seen[1]!.json).toMatchObject({ model: "tts", input: "Hello", voice: "alloy", response_format: "mp3" })
    const text = await own.submit(KEY, (await own.listModels(KEY, "transcript"))[0]!, request({ kind: "transcript", prompt: "" }), { images: [], audio: { mime: "audio/mpeg", path: audioPath, durationSec: 3, offsetSec: 0 } }, signal())
    if (text.state !== "done") throw new Error("state")
    expect(text.transcript).toMatchObject({ text: "hi there" })
    expect(server_.seen[2]!.form!.get("model")).toBe("whisper")
  })
})

describe("models", () => {
  it("static models carry their declared price as unverified until the owner confirms; an unverified price is unknown to an agent's guard", async () => {
    const { adapter } = await adapterFor(recipeSpec(), () => ({}))
    const [img] = await adapter.listModels(KEY, "image")
    expect(img!.price).toEqual({ unit: "image", usd: 0.04, estimated: true, unverified: true })
    expect(estimateStudioCost(img!, { count: 1 })).toBeNull()
    expect(estimateStudioCost(img!, { count: 1, allowUnverified: true })).toBeCloseTo(0.04)
    const confirmed = await adapterFor(recipeSpec(), () => ({}), { pricesConfirmed: true })
    const [priced] = await confirmed.adapter.listModels(KEY, "image")
    expect(priced!.price).toEqual({ unit: "image", usd: 0.04, estimated: true })
    expect(estimateStudioCost(priced!, { count: 2 })).toBeCloseTo(0.08)
  })

  it("abilities are capped by what the template sends", async () => {
    const { adapter } = await adapterFor(recipeSpec(), () => ({}))
    const [img] = await adapter.listModels(KEY, "image")
    // The image template never sends a reference picture or an aspect ratio.
    expect(img).toMatchObject({ imageInput: "none", maxInputImages: 0, aspectRatios: [], maxCount: 2, resolutions: ["1024x1024"] })
    const [vid] = await adapter.listModels(KEY, "video")
    expect(vid).toMatchObject({ imageInput: "optional", maxInputImages: 1, durations: [5, 10] })
    const [stt] = await adapter.listModels(KEY, "transcript")
    expect(stt).toMatchObject({ audioInput: "required", timestamps: ["segments"] })
  })

  it("a list endpoint is mapped with JSONPath, filtered, given the defaults, and merged with the static ones", async () => {
    const listSpec = edit(compatSpec, (s) => {
      s.modelLists = [{ operation: "image", path: "/models", itemsPath: "$.data[*]", idPath: "$.id", labelPath: "$.display_name", filterPath: "$.type", filterEquals: "image", defaults: { maxCount: 3, price: { unit: "image", usd: 0.01 } }, limit: 3 }]
    })
    const { adapter, server } = await adapterFor(listSpec, () => ({ json: { data: [
      { id: "flux", display_name: "Flux dupe", type: "image" }, { id: "sd", display_name: "SD", type: "image" }, { id: "chat-1", type: "chat" },
      { id: "sd2", type: "image" }, { id: "sd3", type: "image" }, { type: "image" },
    ] } }))
    const models = await adapter.listModels(KEY, "image")
    // The list stops at its limit (3 entries read); the static "flux" wins over the listed one.
    expect(models.map((m) => m.id)).toEqual(["flux", "sd", "sd2"])
    expect(models.find((m) => m.id === "sd")).toMatchObject({ label: "SD", maxCount: 3, price: { unit: "image", usd: 0.01, estimated: true, unverified: true } })
    expect(models.find((m) => m.id === "flux")!.price!.usd).toBe(0.003)
    expect(server.seen).toHaveLength(1)
    expect(server.seen[0]).toMatchObject({ method: "GET", url: "/v1/models" })
  })
})

describe("the network rules", () => {
  it("never sends anything to a private address: the guard answers before a byte leaves", async () => {
    let sent = 0
    const adapter = createCustomAdapter("custom:acme-media", spec(recipeSpec()), {
      fetch: (async () => { sent += 1; return new Response("{}") }) as typeof fetch,
      resolve: async () => ["10.1.2.3"],
    })
    const [img] = await adapter.listModels(KEY, "image")
    await expect(adapter.submit(KEY, img!, request(), noInputs, signal())).rejects.toMatchObject({ code: "bad-request" })
    expect(sent).toBe(0)
    for (const address of ["127.0.0.1", "169.254.169.254", "100.64.0.9", "192.168.0.1", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1"]) {
      const probe = createCustomAdapter("custom:acme-media", spec(compatSpec()), { fetch: (async () => { sent += 1; return new Response("{}") }) as typeof fetch, resolve: async () => ["93.184.216.34", address] })
      await expect(probe.test(KEY), address).rejects.toBeInstanceOf(StudioFailure)
    }
    expect(sent).toBe(0)
  })

  it("lets a public address through", async () => {
    let sent = 0
    const adapter = createCustomAdapter("custom:acme-media", spec(compatSpec()), { fetch: (async () => { sent += 1; return new Response("{\"data\":[]}", { headers: { "content-type": "application/json" } }) }) as typeof fetch, resolve: async () => ["93.184.216.34"] })
    await adapter.test(KEY)
    expect(sent).toBe(1)
  })

  it("does not follow a redirect, least of all to an internal address", async () => {
    const { adapter, server } = await adapterFor(recipeSpec(), () => ({ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" }, body: "" }))
    const [img] = await adapter.listModels(KEY, "image")
    await expect(adapter.submit(KEY, img!, request(), noInputs, signal())).rejects.toMatchObject({ code: "unreachable" })
    expect(server.seen).toHaveLength(1)
  })

  it("the key never shows in an error, even when the provider echoes it", async () => {
    const { adapter } = await adapterFor(recipeSpec(), () => ({ status: 401, json: { error: { message: `Invalid key ${KEY} for Bearer ${KEY}` } } }))
    const [img] = await adapter.listModels(KEY, "image")
    const failure = (await adapter.submit(KEY, img!, request(), noInputs, signal()).catch((error) => error)) as StudioFailure
    expect(failure).toBeInstanceOf(StudioFailure)
    expect(failure.code).toBe("unauthorized")
    expect(JSON.stringify(failure.toError())).not.toContain(KEY)
    expect(failure.message).not.toContain("0123456789")
  })

  it("an auth scheme can put the key in a header with a prefix or in the query, and no template can read it", async () => {
    const headerSpec = edit(compatSpec, (s) => { s.auth = { scheme: "header", name: "X-Api-Key", prefix: "Token " } })
    const viaHeader = await adapterFor(headerSpec, () => ({ json: { data: [] } }))
    await viaHeader.adapter.test(KEY)
    expect(viaHeader.server.seen[0]!.headers["x-api-key"]).toBe(`Token ${KEY}`)
    expect(viaHeader.server.seen[0]!.headers.authorization).toBeUndefined()
    await viaHeader.server.close()
    const viaQuery = await adapterFor(edit(compatSpec, (s) => { s.auth = { scheme: "query", name: "api_key" } }), () => ({ status: 403, json: { error: { message: `bad ${KEY}` } } }))
    const error = await viaQuery.adapter.test(KEY).catch((e) => e as StudioFailure)
    expect(viaQuery.server.seen[0]!.url).toBe(`/v1/models?api_key=${KEY}`)
    expect(JSON.stringify((error as StudioFailure).toError())).not.toContain(KEY)
  })

  it("sends the provider's own Authorization only to its own hosts when downloading a result", async () => {
    const { adapter } = await adapterFor(recipeSpec(), () => ({}))
    expect(adapter.downloadAuthorization!(KEY, new URL("https://api.acme.example/files/1"))).toBe(`Bearer ${KEY}`)
    expect(adapter.downloadAuthorization!(KEY, new URL("https://cdn.api.acme.example/files/1"))).toBe(`Bearer ${KEY}`)
    expect(adapter.downloadAuthorization!(KEY, new URL("https://evil.example/files/1"))).toBeNull()
    expect(adapter.downloadAuthorization!(KEY, new URL("https://acme.example.evil.com/f"))).toBeNull()
    expect(adapter.downloadAuthorization!(KEY, new URL("http://api.acme.example/f"))).toBeNull()
  })

  it("keeps to its own per-minute limit", async () => {
    let clock = 1_000_000
    const { adapter: limited, server } = await adapterFor(edit(compatSpec, (s) => { s.rateLimitPerMinute = 2 }), () => ({ json: { data: [] } }), { now: () => clock })
    await limited.test(KEY)
    await limited.test(KEY)
    await expect(limited.test(KEY)).rejects.toMatchObject({ code: "rate-limited" })
    expect(server.seen).toHaveLength(2)
    clock += 61_000
    await limited.test(KEY)
    expect(server.seen).toHaveLength(3)
  })

  it("a request that would leave the provider's base address is refused before it is sent", async () => {
    // A value that is only dots, or a base path that the path would climb out of, cannot reach the network.
    const { adapter, server } = await adapterFor(edit(recipeSpec, (s) => { s.operations.image.recipe.submit.path = "/images/{{model}}" }), () => ({ json: { images: [] } }))
    const [img] = await adapter.listModels(KEY, "image")
    await expect(adapter.submit(KEY, { ...img!, id: ".." }, request(), noInputs, signal())).rejects.toMatchObject({ code: "bad-request" })
    await adapter.submit(KEY, { ...img!, id: "../../admin" }, request(), noInputs, signal()).catch(() => {})
    expect(server.seen.every((s) => s.url.startsWith("/v1/images/"))).toBe(true)
    expect(server.seen[0]?.url).toBe("/v1/images/..%2F..%2Fadmin")
  })
})
