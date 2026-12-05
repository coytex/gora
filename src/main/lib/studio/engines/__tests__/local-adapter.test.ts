import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createLocalAdapter, mapVerboseTranscript } from "../../adapters/local"
import { createStudioAdapters } from "../../adapters"
import type { StudioRequest } from "../../adapters/types"
import { withStudioModelDefaults } from "../../../../../shared/studio"
import { StudioFailure } from "../../errors"
import type { StudioEnginesLocal } from "../service"
import { engineSim, tempProfile, type EngineSim } from "./fakes"

let profile: Awaited<ReturnType<typeof tempProfile>>
let sim: EngineSim
let released = 0
let acquired: Array<{ engineId: string; modelId?: string }> = []
let diagnosis: "engine-out-of-memory" | "engine-offline" | null = null
let states: Array<{ target: "server"; state: string }> = [{ target: "server", state: "ready" }]

const engines = (): StudioEnginesLocal => {
  const stub: Partial<StudioEnginesLocal> = {
  request: (r) => sim.fetch(r),
  sdcppRun: () => undefined,
  stagingDir: async () => join(profile.dir, "_staging"),
  acquire: async (engineId, options) => { acquired.push({ engineId, modelId: options?.modelId }); return { baseUrl: "http://172.21.0.1:20999", apiKey: "k".repeat(64), release: () => { released += 1 } } },
  diagnose: async () => diagnosis,
  models: async () => [],
  overview: async () => ({ specs: [], engines: states, host: {} }) as never,
}
  return stub as StudioEnginesLocal
}

const request = (over: Partial<StudioRequest> = {}): StudioRequest => ({
  prompt: "hello", count: 1, kind: "audio", audioKind: "speech", voice: null, language: null, speed: null, instructions: null, lyrics: null, instrumental: null,
  format: null, timestamps: "none", diarize: false, timeoutMs: 5000, ...over,
})
const model = (id: string, kind: "audio" | "transcript" | "image", extra = {}) => withStudioModelDefaults({ provider: "local-server", id, kind, label: id, free: true, ...extra })
const signal = () => new AbortController().signal

beforeEach(async () => { profile = await tempProfile(); sim = engineSim(); released = 0; acquired = []; diagnosis = null; states = [{ target: "server", state: "ready" }] })
afterEach(async () => { await profile.cleanup() })

describe("local adapter: speech", () => {
  it("asks the engine for speech with the voice, format and speed, and returns the bytes", async () => {
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines() })
    const m = model("speaches/speaches-ai/piper-ru_RU-denis-medium", "audio", { audioKind: "speech", voices: [{ id: "denis", label: "Denis", language: "ru" }] })
    const result = await adapter.submit("", m, request({ prompt: "Привет", format: "ogg", speed: 1.25 }), { images: [], audio: null }, signal())
    expect(result).toMatchObject({ state: "done", files: [{ kind: "bytes" }] })
    const call = sim.requests.find((r) => r.path === "/v1/audio/speech")!
    expect(JSON.parse(call.body)).toEqual({ model: "speaches-ai/piper-ru_RU-denis-medium", input: "Привет", voice: "denis", response_format: "opus", speed: 1.25 })
    expect(acquired).toEqual([{ engineId: "speaches", modelId: "speaches-ai/piper-ru_RU-denis-medium" }])
    expect(released).toBe(1)
  })

  it("returns a staged file when the engine's answer was spilled", async () => {
    const path = join(profile.dir, "big.bin")
    await writeFile(path, "x")
    sim.routes.push({ match: (_m, p) => p === "/v1/audio/speech", reply: () => ({ file: path, body: null }) })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines() })
    const result = await adapter.submit("", model("speaches/m", "audio"), request({ format: "wav" }), { images: [], audio: null }, signal())
    expect(result).toEqual({ state: "done", files: [{ kind: "file", path, mime: "audio/wav" }] })
  })

  it("releases the engine and keeps the failure when the engine refuses", async () => {
    sim.routes.push({ match: (_m, p) => p === "/v1/audio/speech", reply: () => { throw new StudioFailure("bad-request", "no such voice") } })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines() })
    await expect(adapter.submit("", model("speaches/m", "audio"), request(), { images: [], audio: null }, signal())).rejects.toMatchObject({ code: "bad-request" })
    expect(released).toBe(1)
  })

  it("says the engine ran out of memory when the connection dropped and the container was OOM-killed", async () => {
    diagnosis = "engine-out-of-memory"
    sim.routes.push({ match: (_m, p) => p === "/v1/audio/speech", reply: () => { throw new StudioFailure("unreachable", "socket hang up") } })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines() })
    await expect(adapter.submit("", model("speaches/m", "audio"), request(), { images: [], audio: null }, signal())).rejects.toMatchObject({ code: "engine-out-of-memory" })
  })
})

describe("local adapter: transcription", () => {
  const verbose = {
    language: "ru", duration: 12.5, text: " привет мир ",
    segments: [{ start: 0, end: 2.5, text: " привет ", words: [{ word: " привет", start: 0, end: 1 }] }, { start: 2.5, end: 5, text: "мир", words: [{ word: "мир", start: 2.6, end: 3 }] }, { start: 5, end: 6, text: "  " }],
  }

  it("streams the file as multipart with the model and granularities, and shifts times by the chunk's offset", async () => {
    const path = join(profile.dir, "a.wav")
    await writeFile(path, Buffer.from("RIFFxxxx"))
    sim.routes.push({ match: (_m, p) => p === "/v1/audio/transcriptions", reply: () => ({ json: verbose }) })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines() })
    const result = await adapter.submit("", model("voice-server/deepdml/faster-whisper-large-v3-turbo-ct2", "transcript"), request({ kind: "transcript", audioKind: null, prompt: "Gora", language: "ru", timestamps: "words" }),
      { images: [], audio: { mime: "audio/wav", path, durationSec: 12.5, offsetSec: 600 } }, signal())
    const body = sim.requests.find((r) => r.path === "/v1/audio/transcriptions")!.body
    expect(body).toContain('name="model"\r\n\r\ndeepdml/faster-whisper-large-v3-turbo-ct2')
    expect(body).toContain('name="response_format"\r\n\r\nverbose_json')
    expect(body.match(/name="timestamp_granularities\[\]"/g)).toHaveLength(2)
    expect(body).toContain('name="language"\r\n\r\nru')
    expect(body).toContain('name="prompt"\r\n\r\nGora')
    expect(body).toContain("RIFFxxxx")
    expect(result).toMatchObject({ state: "done", files: [] })
    if (result.state !== "done") throw new Error("pending")
    expect(result.transcript).toEqual({
      language: "ru", durationSec: 12.5, text: "привет мир", truncated: false,
      segments: [{ start: 600, end: 602.5, text: "привет", speaker: null }, { start: 602.5, end: 605, text: "мир", speaker: null }],
      words: [{ start: 600, end: 601, word: "привет" }, { start: 2.6 + 600, end: 3 + 600, word: "мир" }],
    })
  })

  it("keeps no words unless they were asked for, and needs an audio input", async () => {
    expect(mapVerboseTranscript(verbose, { mime: "audio/wav", path: "x", durationSec: null, offsetSec: 0 }, false).words).toBeNull()
    expect(mapVerboseTranscript({ text: "t" }, { mime: "audio/wav", path: "x", durationSec: 7, offsetSec: 0 }, true)).toMatchObject({ text: "t", durationSec: 7, segments: [], words: null })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines() })
    await expect(adapter.submit("", model("voice-server/m", "transcript"), request({ kind: "transcript" }), { images: [], audio: null }, signal())).rejects.toMatchObject({ code: "bad-request" })
  })
})

describe("local adapter: images", () => {
  const imageModel = () => model("sdcpp/flux2-klein-4b-q4_0", "image")

  it("submits an async job with the model's recipe, polls it and returns the image bytes", async () => {
    sim = engineSim({ jobStatuses: ["queued", "generating", "completed"] })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines(), pollMs: 1 })
    const result = await adapter.submit("", imageModel(), request({ kind: "image", audioKind: null, prompt: "a cat", aspectRatio: "16:9", resolution: "768", seed: 7 }), { images: [], audio: null }, signal())
    expect(result).toEqual({ state: "done", files: [{ kind: "bytes", bytes: Buffer.from("png") }] })
    const submit = JSON.parse(sim.requests.find((r) => r.path === "/sdcpp/v1/img_gen")!.body)
    expect(submit).toMatchObject({ prompt: "a cat", width: 768, height: 448, seed: 7, batch_count: 1, sample_params: { sample_steps: 4, sample_method: "euler", guidance: { txt_cfg: 1 } } })
    expect(sim.requests.filter((r) => r.path === "/sdcpp/v1/jobs/job1")).toHaveLength(3)
    expect(acquired).toEqual([{ engineId: "sdcpp", modelId: "flux2-klein-4b-q4_0" }])
  })

  it("maps a failed job and cancels the engine's job when the request is aborted", async () => {
    sim = engineSim({ jobStatuses: ["failed"] })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines(), pollMs: 1 })
    await expect(adapter.submit("", imageModel(), request({ kind: "image", audioKind: null }), { images: [], audio: null }, signal())).rejects.toMatchObject({ code: "provider-error", message: "bad" })

    sim = engineSim({ jobStatuses: Array(1000).fill("generating") })
    const abort = new AbortController()
    const adapter2 = createLocalAdapter({ id: "local-server", target: "server", engines: engines(), pollMs: 5 })
    const pending = adapter2.submit("", imageModel(), request({ kind: "image", audioKind: null }), { images: [], audio: null }, abort.signal)
    setTimeout(() => abort.abort(new StudioFailure("canceled", null)), 30)
    await expect(pending).rejects.toMatchObject({ code: "canceled" })
    expect(sim.requests.some((r) => r.method === "POST" && r.path === "/sdcpp/v1/jobs/job1/cancel")).toBe(true)
  })

  it("gives up with a timeout", async () => {
    sim = engineSim({ jobStatuses: Array(1000).fill("generating") })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines(), pollMs: 2 })
    await expect(adapter.submit("", imageModel(), request({ kind: "image", audioKind: null, timeoutMs: 20 }), { images: [], audio: null }, signal())).rejects.toMatchObject({ code: "timeout" })
  })
})

describe("local adapter: orphan sd.cpp jobs", () => {
  const imageModel = () => model("sdcpp/flux2-klein-4b-q4_0", "image")

  it("cancels the engine's job when the poll times out", async () => {
    sim = engineSim({ jobStatuses: Array(1000).fill("generating") })
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines(), pollMs: 2 })
    await expect(adapter.submit("", imageModel(), request({ kind: "image", audioKind: null, timeoutMs: 20 }), { images: [], audio: null }, signal())).rejects.toMatchObject({ code: "timeout" })
    expect(sim.requests.some((r) => r.method === "POST" && r.path === "/sdcpp/v1/jobs/job1/cancel")).toBe(true)
  })

  it("restarts the engine when the request is aborted while the job is being sent", async () => {
    sim = engineSim()
    const abort = new AbortController()
    const restarted: string[] = []
    const stub = engines()
    const real = stub.request
    ;(stub as { request: typeof real }).request = (r) => { if (r.url.endsWith("/sdcpp/v1/img_gen")) { abort.abort(new StudioFailure("canceled", null)); throw new StudioFailure("canceled", null) } return real(r) }
    ;(stub as { onRestartInterrupted: (id: string) => Promise<void> }).onRestartInterrupted = async (id) => { restarted.push(id) }
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: stub, pollMs: 1 })
    await expect(adapter.submit("", imageModel(), request({ kind: "image", audioKind: null }), { images: [], audio: null }, abort.signal)).rejects.toBeDefined()
    expect(restarted).toEqual(["sdcpp"])
  })
})

describe("local adapter: availability and wiring", () => {
  it("is available when an engine is ready or startable, and test() refuses otherwise", async () => {
    const adapter = createLocalAdapter({ id: "local-server", target: "server", engines: engines() })
    expect(await adapter.available!()).toEqual({ ok: true, reasonKey: null })
    await expect(adapter.test("")).resolves.toBeUndefined()
    states = [{ target: "server", state: "absent" }, { target: "server", state: "installing" }]
    expect(await adapter.available!()).toEqual({ ok: false, reasonKey: "studio.engines.noneReady" })
    await expect(adapter.test("")).rejects.toMatchObject({ code: "engine-unavailable" })
    states = [{ target: "server", state: "stopped" }]
    expect((await adapter.available!()).ok).toBe(true)
  })

  it("createStudioAdapters wires the local adapter only when the engine runtime is given", () => {
    expect(createStudioAdapters()["local-server"].available).toBeDefined()
    const without = createStudioAdapters()
    expect(without["local-mac"].id).toBe("local-mac")
    const withEngines = createStudioAdapters({}, { engines: engines() })
    expect(withEngines["local-server"]).not.toBe(without["local-server"])
    expect(Object.keys(withEngines).sort()).toEqual(["fal", "local-mac", "local-server", "openai", "openrouter", "replicate"])
  })
})
