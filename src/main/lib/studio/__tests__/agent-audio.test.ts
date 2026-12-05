import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_AGENT_SPEND_GUARD, type AgentSpendGuard, type AgentStudioDefaults } from "../../../../shared/agent-toolsets"
import { readStudioAgentNote } from "../../../../shared/studio-agent-note"
import { withStudioModelDefaults, type StudioModel, type StudioProviderId, type StudioTranscript } from "../../../../shared/studio"
import { STUDIO_AUDIO_KIND, STUDIO_OWNER } from "../../assets/ids"
import { createChatFiles } from "../../chat-files/service"
import { createStudioAgent, IMAGE_WAIT_MS, type AgentAudioInputPort, type StudioAgentDeps } from "../agent"
import {
  audioCallProblem, audioInputMime, describeAudioModel, extensionForMime, musicCall, renderTranscriptFile, soundCall, speechCall, transcriptTimestamps, waitsInCall,
} from "../agent-audio"
import { createStudioCatalogs } from "../catalog"
import { createStudioService } from "../service"
import { adaptersWith, KEY, keysWith, setup } from "./harness"

let env: ReturnType<typeof setup>
afterEach(() => env?.cleanup())

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)])

const LOCAL = { engine: "speaches", target: "server" as const, lane: "light" as const, expectedSeconds: null, realTimeFactor: 3.9, license: "MIT", commercialOk: true, measured: true }
const cloudSpeech = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "fal", id: "tts-1", kind: "audio", audioKind: "speech", label: "TTS One", price: { unit: "kchars", usd: 0.015 },
  voices: [{ id: "alloy", label: "Alloy", language: null }, { id: "nova", label: "Nova", language: null }], textMax: 4096, formats: ["mp3", "wav"], languages: ["en", "ru"], ...over,
})
const localSpeech = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "local-server", id: "piper-ru", kind: "audio", audioKind: "speech", label: "Piper ru", price: { unit: "free", usd: 0 }, free: true,
  voices: [{ id: "denis", label: "Denis", language: "ru" }], textMax: 2000, local: LOCAL, ...over,
})
const music = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "fal", id: "music-1", kind: "audio", audioKind: "music", label: "Music One", price: { unit: "second", usd: 0.01 }, lyrics: true, instrumental: true, durationMax: 240, ...over,
})
const sfx = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "fal", id: "sfx-1", kind: "audio", audioKind: "sfx", label: "Sound One", price: { unit: "request", usd: 0.02 }, durationMax: 22, ...over,
})
const cloudScribe = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "fal", id: "whisper-1", kind: "transcript", label: "Whisper", price: { unit: "minute", usd: 0.006 }, audioInput: "required", timestamps: ["segments"], languages: [], ...over,
})
const localScribe = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "local-server", id: "whisper-turbo", kind: "transcript", label: "Whisper turbo", price: { unit: "free", usd: 0 }, free: true, audioInput: "required", timestamps: ["segments", "words"],
  local: { ...LOCAL, realTimeFactor: 5.3 }, ...over,
})

const TRANSCRIPT: StudioTranscript = {
  language: "ru", durationSec: 125, text: "Привет всем. Начинаем встречу. Первый вопрос.", words: null, truncated: false,
  segments: [{ start: 0, end: 2, text: "Привет всем.", speaker: null }, { start: 2, end: 5, text: "Начинаем встречу.", speaker: null }, { start: 65, end: 70, text: "Первый вопрос.", speaker: null }],
}

interface RigOptions {
  guard?: Partial<AgentSpendGuard>
  defaults?: Partial<AgentStudioDefaults>
  models?: StudioModel[]
  durationSec?: number
  probe?: AgentAudioInputPort["probe"]
  onSleep?: (rig: any) => void | Promise<void>
}

function makeRig(options: RigOptions = {}) {
  env = setup()
  const project = join(env.dir, "project")
  const profile = join(env.dir, "profile")
  mkdirSync(project, { recursive: true })
  mkdirSync(profile, { recursive: true })
  const models = options.models ?? [cloudSpeech(), localSpeech(), music(), sfx(), cloudScribe(), localScribe()]
  const listFor = (provider: StudioProviderId) => (async (_key: string, kind: string) => models.filter((model) => model.provider === provider && model.kind === kind)) as never
  const adapters = adaptersWith({
    fal: { listModels: listFor("fal") },
    "local-server": { listModels: listFor("local-server"), available: async () => ({ ok: true, reasonKey: null }) },
  })
  const base = keysWith({ fal: KEY })
  const keys = { ...base, resolve: async (provider: StudioProviderId) => (provider === "local-server" ? { key: "", source: "none" as const, reusedFrom: null } : base.resolve(provider)) }
  const catalogs = createStudioCatalogs({ adapters, keys, now: env.now })
  const jobs = { enqueue: vi.fn(), cancel: vi.fn(async () => {}), start: vi.fn(), stop: vi.fn() }
  const studio = createStudioService({
    store: env.store, adapters, keys, catalogs, jobs, assets: env.assets, now: env.now, timeZone: () => "UTC",
    engines: {} as never, sniffMime: () => "audio/mpeg", probeAudio: async () => ({ durationSec: options.durationSec ?? 60, hasAudio: true, hasVideo: false }),
  })
  const files = createChatFiles({ store: () => env.assets as never, chatRoots: () => [project], profileRoot: () => profile, homes: () => [] })
  const memory = new Map<string, string>()
  const guard: AgentSpendGuard = { ...DEFAULT_AGENT_SPEND_GUARD, ...options.guard }
  const notes: Array<{ subChatId: string; message: any }> = []
  const state = { sleeps: 0 }
  const store = vi.fn(async (path: string, name: string, mime: string) => ({ assetId: (await env.assets.createFromFile({ kind: "studio-input-audio", ownerType: STUDIO_OWNER, sourcePath: path, name, mime })).id }))
  const probe = vi.fn(options.probe ?? (async () => ({ durationSec: options.durationSec ?? 60, hasAudio: true, hasVideo: false })))
  const deps: StudioAgentDeps = {
    studio, assets: env.assets,
    settings: { guard: () => guard, defaults: () => ({ image: null, video: null, speech: "fal:tts-1", music: "fal:music-1", sfx: "fal:sfx-1", transcribe: "local-server:whisper-turbo", ...options.defaults }) },
    audioInput: { probe, store },
    kv: { get: (key) => memory.get(key) ?? null, set: (key, value) => { if (value === null) memory.delete(key); else memory.set(key, value) } },
    chat: {
      info: (chatId) => (chatId === "chat1" ? { hub: false, label: "Podcast", subChatId: "sub-chat1" } : null),
      locateInput: (chatId, path, o) => { const r = files.locate(chatId, path, o); return r.ok ? r : { ok: false, message: r.message } },
      locateOutput: (chatId, path) => files.locateOutput(chatId, path),
      base: (chatId) => files.defaultBase(chatId),
      importFile: (chatId, path) => files.importFile(chatId, path),
      readFile: (path) => readFile(path),
    },
    appendNote: (subChatId, message) => { notes.push({ subChatId, message }); return true },
    changed: vi.fn(), wake: vi.fn(), now: env.now, newId: (() => { let n = 0; return () => `id${++n}` })(),
    timeZone: () => "UTC", log: () => {},
    sleep: async (ms) => { env.advance(ms); state.sleeps += 1; await options.onSleep?.(rig) },
  }
  const agent = createStudioAgent(deps)
  const rig = { agent, studio, jobs, files, project, profile, memory, guard, notes, deps, state, store, probe }
  const ids = () => env.store.list({ kind: "all", kinds: ["image", "video", "audio", "transcript"], favorites: false, limit: 50 }).map((g) => g.id)
  const finishAudio = async (id: string, extra: { costUsd?: number | null; settle?: boolean } = {}) => {
    const asset = await env.assets.createFromBuffer({ kind: STUDIO_AUDIO_KIND, ownerType: STUDIO_OWNER, ownerId: id, name: "o.mp3", mime: "audio/mpeg", data: MP3 })
    env.store.update(id, { status: "done", outputs: [{ assetId: asset.id, mime: "audio/mpeg", bytes: asset.size, width: null, height: null, durationSec: 4 }], costUsd: extra.costUsd ?? null, costEstimated: false, finishedAt: env.now() })
    if (extra.settle !== false) agent.onSettled(id)
  }
  const finishTranscript = (id: string, transcript: StudioTranscript = TRANSCRIPT, costUsd: number | null = null) => {
    env.store.update(id, { status: "done", transcript, costUsd, costEstimated: false, finishedAt: env.now() })
    agent.onSettled(id)
  }
  return Object.assign(rig, { ids, finishAudio, finishTranscript })
}

const ctx = { chatId: "chat1" }
const settle = () => new Promise((resolve) => setTimeout(resolve, 150))
const writeAudio = (r: { project: string }, name = "talk.mp3") => { writeFileSync(join(r.project, name), MP3); return name }

describe("agent-audio rules", () => {
  it("maps file types for generated audio and for recordings", () => {
    expect(extensionForMime("audio/mpeg", {})).toBe("mp3")
    expect(extensionForMime("audio/wav; charset=x", {})).toBe("wav")
    expect(extensionForMime("image/png", { "image/png": "png" })).toBe("png")
    expect(extensionForMime("application/x-unknown", {})).toBe("bin")
    expect(audioInputMime("a.MP3", false)).toBe("audio/mpeg")
    expect(audioInputMime("clip.webm", true)).toBe("video/webm")
    expect(audioInputMime("clip.webm", false)).toBe("audio/webm")
    expect(audioInputMime("clip.mkv", true)).toBeNull()
    expect(audioInputMime("notes.txt", false)).toBeNull()
  })

  it("describes a model with its price, local speed, voices and limits", () => {
    const local = describeAudioModel(localSpeech(), "local-server:piper-ru")
    expect(local).toMatchObject({ id: "local-server:piper-ru", price: "free (local server)", free: true, local: "Gora server", audioKind: "speech", voices: ["denis (Denis) [ru]"] })
    expect(String(local.eta)).toMatch(/3\.9x real time/)
    const cloud = describeAudioModel(cloudSpeech(), "fal:tts-1")
    expect(cloud).toMatchObject({ price: "$0.015/1000 characters", free: false })
    expect(cloud.local).toBeUndefined()
    const slow = describeAudioModel(localScribe({ local: { ...LOCAL, lane: "heavy", realTimeFactor: null, expectedSeconds: 200 } }), "local-server:whisper-turbo")
    expect(slow).toMatchObject({ slow: true, timestamps: ["segments", "words"] })
    expect(String(slow.eta)).toMatch(/3 min per minute of audio/)
    expect(describeAudioModel(withStudioModelDefaults({ provider: "local-server", id: "x", kind: "audio", audioKind: "sfx", label: "X", price: { unit: "free", usd: 0 }, free: true, local: { ...LOCAL, target: "mac", commercialOk: false } }), "local-server:x"))
      .toMatchObject({ price: "free (this Mac)", local: "this Mac", personalUseOnly: true })
    const many = withStudioModelDefaults({ provider: "fal", id: "v", kind: "audio", audioKind: "speech", label: "V", voices: Array.from({ length: 60 }, (_, i) => ({ id: `v${i}`, label: `v${i}`, language: null })) })
    expect((describeAudioModel(many, "fal:v").voices as string[]).length).toBe(40)
    expect(describeAudioModel(many, "fal:v").voicesTruncated).toBe(20)
  })

  it("tells the agent a speech model's default voice, what it converts on the server, and that no speed means no speed control", () => {
    const entry = describeAudioModel(cloudSpeech({ voiceDefault: "alloy", nativeFormats: ["mp3", "pcm"], speed: null, instructions: false }), "openrouter:qwen/qwen3-tts-1.7b")
    expect(entry).toMatchObject({ defaultVoice: "alloy", formatsConvertedOnServer: ["wav"], formats: ["mp3", "wav"] })
    expect(entry).not.toHaveProperty("speed")
    expect(entry).not.toHaveProperty("instructions")
    expect(describeAudioModel(cloudSpeech({ nativeFormats: ["mp3", "wav"] }), "m")).not.toHaveProperty("formatsConvertedOnServer")
    const noSpeed = cloudSpeech({ speed: null })
    expect(audioCallProblem(noSpeed, speechCall({ text: "hi", speed: 1.5 }), "m")).toMatch(/no speed control/)
    // Speed 1 is the default and is never sent.
    expect(speechCall({ text: "hi", speed: 1 }).extra).not.toHaveProperty("speed")
    expect(audioCallProblem(noSpeed, speechCall({ text: "hi", speed: 1 }), "m")).toBeNull()
  })

  it("refuses a call the model cannot take, with a sentence the agent can act on", () => {
    const tts = cloudSpeech({ speed: { min: 0.5, max: 2 } })
    expect(audioCallProblem(tts, speechCall({ text: "hi", voice: "ghost" }), "fal:tts-1")).toMatch(/no voice "ghost".*alloy, nova/)
    expect(audioCallProblem(tts, speechCall({ text: "hi", speed: 3 }), "m")).toMatch(/speed from 0.5 to 2/)
    expect(audioCallProblem(tts, speechCall({ text: "hi", instructions: "calm" }), "m")).toMatch(/does not take instructions/)
    expect(audioCallProblem(tts, speechCall({ text: "hi", format: "wav" }), "m")).toBeNull()
    expect(audioCallProblem(cloudSpeech({ textTotalMax: 10 }), speechCall({ text: "x".repeat(11) }), "m")).toMatch(/at most 10/)
    expect(audioCallProblem(tts, musicCall({ prompt: "lofi" }), "fal:tts-1")).toMatch(/not a music model.*audioKind:"music"/)
    expect(audioCallProblem(music(), musicCall({ prompt: "lofi", lyrics: "la", instrumental: true }), "m")).toMatch(/cannot go together/)
    expect(audioCallProblem(music({ lyrics: false }), musicCall({ prompt: "lofi", lyrics: "la" }), "m")).toMatch(/does not take lyrics/)
    expect(audioCallProblem(music(), musicCall({ prompt: "lofi", durationSec: 300 }), "m")).toMatch(/at most 240/)
    expect(audioCallProblem(sfx({ durationMax: null }), soundCall({ prompt: "rain", durationSec: 31 }), "m")).toMatch(/at most 30/)
    expect(audioCallProblem(sfx(), soundCall({ prompt: "rain", durationSec: 10 }), "m")).toBeNull()
  })

  it("picks the transcript times: what was asked, else segments for subtitle files when the model has them", () => {
    const m = cloudScribe()
    expect(transcriptTimestamps(m, {})).toEqual({ ok: true, timestamps: "none" })
    expect(transcriptTimestamps(m, { format: "srt" })).toEqual({ ok: true, timestamps: "segments" })
    expect(transcriptTimestamps(cloudScribe({ timestamps: [] }), { format: "vtt" })).toEqual({ ok: true, timestamps: "none" })
    expect(transcriptTimestamps(m, { timestamps: "none", format: "srt" })).toEqual({ ok: true, timestamps: "none" })
    expect(transcriptTimestamps(m, { timestamps: "words" })).toMatchObject({ ok: false, error: expect.stringMatching(/not words.*"segments"/) })
    expect(transcriptTimestamps(cloudScribe({ timestamps: [] }), { timestamps: "segments" })).toMatchObject({ ok: false, error: expect.stringMatching(/no times/) })
  })

  it("writes a transcript as txt, srt, vtt or md", () => {
    expect(renderTranscriptFile(TRANSCRIPT, "txt", "none")).toBe("Привет всем.\nНачинаем встречу.\nПервый вопрос.")
    expect(renderTranscriptFile(TRANSCRIPT, "srt", "segments")).toMatch(/^1\n00:00:00,000 --> 00:00:02,000\nПривет всем\.\n\n2\n/)
    expect(renderTranscriptFile(TRANSCRIPT, "vtt", "segments")).toMatch(/^WEBVTT\n\n00:00:00\.000 --> 00:00:02\.000/)
    const md = renderTranscriptFile(TRANSCRIPT, "md", "none")
    expect(md).toMatch(/^# Transcript \(00:02:05, ru\)\n\nПривет всем\.\n\nНачинаем встречу\.\n\nПервый вопрос\.\n$/)
    expect(renderTranscriptFile(TRANSCRIPT, "md", "segments")).toMatch(/\[00:01:05\] Первый вопрос\./)
    expect(renderTranscriptFile({ ...TRANSCRIPT, segments: [] }, "md", "segments")).toContain("Привет всем. Начинаем встречу.")
  })

  it("waits in the call for speech, sound and short transcripts, never for music, video or a slow local job", () => {
    expect(waitsInCall(cloudSpeech(), "audio", { audioKind: "speech" })).toBe(true)
    expect(waitsInCall(sfx(), "audio", { audioKind: "sfx" })).toBe(true)
    expect(waitsInCall(music(), "audio", { audioKind: "music" })).toBe(false)
    expect(waitsInCall(cloudSpeech(), "video")).toBe(false)
    expect(waitsInCall(cloudScribe(), "transcript", { audioSeconds: 300 })).toBe(true)
    expect(waitsInCall(cloudScribe(), "transcript", { audioSeconds: 301 })).toBe(false)
    expect(waitsInCall(localScribe({ local: { ...LOCAL, lane: "heavy" } }), "transcript", { audioSeconds: 20 })).toBe(false)
    expect(waitsInCall(localSpeech({ local: { ...LOCAL, lane: "heavy" } }), "audio", { audioKind: "speech" })).toBe(false)
    expect(waitsInCall(cloudSpeech(), "image")).toBe(true)
  })
})

describe("studio_models for audio", () => {
  it("lists speech models with voices, local speed and the owner's default, filtered by audioKind", async () => {
    const r = makeRig()
    const result = await r.agent.models({ kind: "audio", audioKind: "speech" })
    expect(result).toMatchObject({ ok: true, kind: "audio", audioKind: "speech", default: "fal:tts-1" })
    const models = result.models as Array<Record<string, any>>
    expect(models.map((m) => m.id).sort()).toEqual(["fal:tts-1", "local-server:piper-ru"])
    expect(models.find((m) => m.id === "local-server:piper-ru")).toMatchObject({ price: "free (local server)", free: true, local: "Gora server" })
    expect(models.find((m) => m.id === "fal:tts-1")!.voices).toEqual(["alloy (Alloy)", "nova (Nova)"])
  })

  it("lists every audio kind with all three defaults, and transcript models with their times", async () => {
    const r = makeRig()
    const all = await r.agent.models({ kind: "audio" })
    expect(all.defaults).toEqual({ speech: "fal:tts-1", music: "fal:music-1", sfx: "fal:sfx-1" })
    expect((all.models as unknown[]).length).toBe(4)
    const scribes = await r.agent.models({ kind: "transcript" })
    expect(scribes).toMatchObject({ ok: true, default: "local-server:whisper-turbo" })
    expect((scribes.models as Array<Record<string, any>>).find((m) => m.id === "local-server:whisper-turbo")).toMatchObject({ free: true, timestamps: ["segments", "words"] })
  })
})

describe("generate_speech", () => {
  it("a free local voice runs with no card, no reserve and no cap, even at cap 0; the call waits and returns the saved audio", async () => {
    const r = makeRig({ guard: { monthlyCapUsd: 0 }, onSleep: async (rig) => { await rig.finishAudio(rig.ids()[0]!) } })
    const result = await r.agent.generateSpeech(ctx, { text: "Привет, мир", model: "local-server:piper-ru", voice: "denis" })
    expect(result).toMatchObject({ ok: true, costUsd: null })
    const files = result.files as Array<{ path: string; markdown: string }>
    expect(files[0]!.path).toMatch(/project\/generated\/studio\/\d{8}-\d{4}-привет-мир-1\.mp3$/)
    expect(existsSync(files[0]!.path)).toBe(true)
    expect(files[0]!.markdown).toMatch(/^\[.*\.mp3\]\(gora-asset:\/\/.+\)$/)
    // The sound also plays from a note with a player above the reply (a weak model pastes only a path); the result says so.
    expect(r.notes).toHaveLength(1)
    expect((r.notes[0] as { message: { metadata: { studio: { kind: string; files: unknown[] } } } }).message?.metadata.studio).toMatchObject({ kind: "audio" })
    expect(String(result.instruction)).toContain("already in the chat")
    const row = env.store.get(r.ids()[0]!)!.generation
    expect(row).toMatchObject({ kind: "audio", provider: "local-server", source: { kind: "agent", chatId: "chat1" }, params: { audioKind: "speech", voice: "denis" } })
  })

  it("a cheap cloud call runs at once; a dearer one becomes a card; the estimate is per 1000 characters", async () => {
    const r = makeRig({ guard: { approveAboveUsd: 0.05 }, onSleep: async (rig) => { await rig.finishAudio(rig.ids()[0]!, { costUsd: 0.03 }) } })
    // 2000 chars × 0.015/1000 = 0.03 <= 0.05
    const cheap = await r.agent.generateSpeech(ctx, { text: "a".repeat(2000), voice: "nova" })
    expect(cheap).toMatchObject({ ok: true, costUsd: 0.03 })
    const dear = await r.agent.generateSpeech(ctx, { text: "b".repeat(4000) })
    expect(dear).toMatchObject({ ok: true, pendingApproval: true })
    expect(r.agent.request(dear.requestId as string)).toMatchObject({ status: "awaiting", kind: "audio", audioKind: "speech", estimateUsd: 0.06, modelLabel: "TTS One" })
    expect(r.jobs.enqueue).toHaveBeenCalledTimes(1)
  })

  it("refuses an unknown voice, a wrong-kind model and a missing default before any job; says what to call", async () => {
    const r = makeRig({ defaults: { speech: null } })
    expect(await r.agent.generateSpeech(ctx, { text: "hi" })).toMatchObject({ ok: false, code: "bad-request", error: expect.stringMatching(/studio_models\(\{kind:"audio", audioKind:"speech"\}\)/) })
    expect(await r.agent.generateSpeech(ctx, { text: "hi", model: "fal:tts-1", voice: "ghost" })).toMatchObject({ ok: false, error: expect.stringMatching(/no voice "ghost"/) })
    expect(await r.agent.generateSpeech(ctx, { text: "hi", model: "fal:music-1" })).toMatchObject({ ok: false, error: expect.stringMatching(/not a speech model/) })
    expect(await r.agent.generateSpeech(ctx, { text: "hi", model: "fal:ghost" })).toMatchObject({ ok: false, code: "unsupported" })
    expect(await r.agent.generateSpeech(ctx, { text: "   ", model: "fal:tts-1" })).toMatchObject({ ok: false, error: "text is empty." })
    expect(await r.agent.generateSpeech({ chatId: "nobody" }, { text: "hi", model: "fal:tts-1" })).toMatchObject({ ok: false, code: "not-found" })
    expect(await r.agent.generateSpeech(ctx, { text: "hi", model: "fal:tts-1", saveTo: "../../evil.mp3" })).toMatchObject({ ok: false, code: "bad-request" })
    expect(r.jobs.enqueue).not.toHaveBeenCalled()
  })

  it("a slow local job returns the job id at once and posts its note with the audio, once", async () => {
    const heavy = localSpeech({ local: { ...LOCAL, lane: "heavy" } })
    const r = makeRig({ models: [heavy] })
    const started = await r.agent.generateSpeech(ctx, { text: "long text", model: "local-server:piper-ru" })
    expect(started).toMatchObject({ ok: true, jobId: expect.any(String), status: "running" })
    expect(String(started.note)).toMatch(/few minutes on the owner's own machine/)
    expect(r.state.sleeps).toBe(0)
    expect(r.agent.activeSubChats()).toEqual([{ chatId: "chat1", subChatId: "sub-chat1" }])
    await r.finishAudio(started.jobId as string)
    await settle()
    expect(r.notes).toHaveLength(1)
    const note = readStudioAgentNote(r.notes[0]!.message.metadata)!
    expect(note).toMatchObject({ kind: "audio", audioKind: "speech", status: "done", modelLabel: "Piper ru" })
    expect(note.files[0]!.markdown).toMatch(/\.mp3\]\(gora-asset:/)
    expect(r.notes[0]!.message.metadata.serviceJob).toMatchObject({ kind: "studio.audio", summary: "1 audio file" })
    expect(r.agent.activeSubChats()).toEqual([])
    expect(String(r.memory.get("studio.agentContext.chat1"))).toContain("(Piper ru) is ready and was already posted")
  })

  it("waits at most IMAGE_WAIT_MS and then lets the job post its note", async () => {
    const r = makeRig()
    const pending = await r.agent.generateSpeech(ctx, { text: "hello there", model: "fal:tts-1" })
    expect(pending).toMatchObject({ ok: true, pending: true })
    expect(env.now()).toBeGreaterThanOrEqual(1_800_000_000_000 + IMAGE_WAIT_MS)
    await r.finishAudio(pending.jobId as string, { costUsd: 0.001 })
    await settle()
    expect(r.notes).toHaveLength(1)
  })

  it("a failed local job reports the engine's code and no charge", async () => {
    const r = makeRig({ onSleep: async (rig) => {
      env.store.update(rig.ids()[0]!, { status: "failed", error: { code: "engine-out-of-memory", message: null }, finishedAt: env.now(), startedAt: env.now() })
      rig.agent.onSettled(rig.ids()[0]!)
    } })
    const result = await r.agent.generateSpeech(ctx, { text: "hello", model: "local-server:piper-ru" })
    expect(result).toMatchObject({ ok: false, code: "engine-out-of-memory" })
    expect(result.costUsd).toBeUndefined()
    // a free job that failed after it started is not put in the ledger (it cannot have cost money)
    expect(r.memory.get("studio.agentLedger")).toBeUndefined()
  })
})

describe("generate_music and generate_sound", () => {
  it("music returns at once, with its price estimate checked against the cap, and the note carries the track", async () => {
    const r = makeRig({ guard: { approveAboveUsd: 5, monthlyCapUsd: 5 } })
    const started = await r.agent.generateMusic(ctx, { prompt: "calm lofi beat", lyrics: "la la", durationSec: 120 })
    expect(started).toMatchObject({ ok: true, jobId: expect.any(String), status: "running" })
    expect(r.state.sleeps).toBe(0)
    const row = env.store.get(started.jobId as string)!.generation
    expect(row.params).toMatchObject({ audioKind: "music", lyrics: "la la", duration: 120 })
    await r.finishAudio(started.jobId as string, { costUsd: 1.2 })
    await settle()
    expect(readStudioAgentNote(r.notes[0]!.message.metadata)).toMatchObject({ kind: "audio", audioKind: "music", costUsd: 1.2 })
  })

  it("music without a duration has no known price and goes to the owner; over the cap it is refused", async () => {
    const r = makeRig({ guard: { approveAboveUsd: 1000, monthlyCapUsd: 1000 } })
    expect(await r.agent.generateMusic(ctx, { prompt: "epic" })).toMatchObject({ ok: true, pendingApproval: true })
    const capped = makeRig({ guard: { approveAboveUsd: 100, monthlyCapUsd: 1 } })
    expect(await capped.agent.generateMusic(ctx, { prompt: "epic", durationSec: 200 })).toMatchObject({ ok: false, code: "cap" })
    expect(capped.jobs.enqueue).not.toHaveBeenCalled()
  })

  it("a sound effect is waited for and returned like a picture", async () => {
    const r = makeRig({ onSleep: async (rig) => { await rig.finishAudio(rig.ids()[0]!, { costUsd: 0.02 }) } })
    const result = await r.agent.generateSound(ctx, { prompt: "door slam", durationSec: 3, saveTo: "sfx/door.mp3" })
    expect(result).toMatchObject({ ok: true, costUsd: 0.02 })
    expect((result.files as Array<{ path: string }>)[0]!.path).toBe(join(r.project, "sfx", "door.mp3"))
    expect(await r.agent.generateSound(ctx, { prompt: "x", durationSec: 25 })).toMatchObject({ ok: false, error: expect.stringMatching(/at most 22/) })
  })

  it("an approved audio request starts the stored Studio input, not a picture-shaped one", async () => {
    const r = makeRig({ guard: { approveAboveUsd: 0.01 } })
    const card = await r.agent.generateSpeech(ctx, { text: "z".repeat(2000), model: "fal:tts-1", voice: "nova", language: "ru", format: "wav", saveTo: "voice/" })
    expect(card).toMatchObject({ pendingApproval: true })
    const approved = await r.agent.approve(card.requestId as string)
    expect(approved).toMatchObject({ status: "approved", kind: "audio", audioKind: "speech" })
    const row = env.store.get(approved.generationId!)!.generation
    expect(row).toMatchObject({ kind: "audio", params: { voice: "nova", language: "ru", format: "wav", audioKind: "speech" }, source: { kind: "agent" } })
    expect(row.prompt).toHaveLength(2000)
    await r.finishAudio(approved.generationId!, { costUsd: 0.03 })
    await settle()
    expect(r.notes).toHaveLength(1)
    expect(readStudioAgentNote(r.notes[0]!.message.metadata)!.files[0]!.path).toMatch(/project\/voice\/\d{8}-\d{4}-z+-1\.mp3$/)
  })
})

describe("transcribe_audio", () => {
  it("a short recording on a free local model: the recording is probed, stored once, and the text comes back with the saved file", async () => {
    const r = makeRig({ durationSec: 125, onSleep: async (rig) => { rig.finishTranscript(rig.ids()[0]!) } })
    const name = writeAudio(r)
    const result = await r.agent.transcribeAudio(ctx, { path: name, model: "local-server:whisper-turbo" })
    expect(result).toMatchObject({ ok: true, transcript: "Привет всем. Начинаем встречу. Первый вопрос.", language: "ru", durationSec: 125, costUsd: null })
    expect(result.truncated).toBeUndefined()
    const files = result.files as Array<{ path: string; markdown: string }>
    expect(files[0]!.path).toMatch(/project\/generated\/studio\/\d{8}-\d{4}-talk-1\.md$/)
    expect(readFileSync(files[0]!.path, "utf8")).toMatch(/^# Transcript \(00:02:05, ru\)\n\nПривет всем\./)
    expect(String(result.instruction)).toMatch(/whole transcript/)
    expect(r.probe).toHaveBeenCalledTimes(1)
    expect(r.store).toHaveBeenCalledTimes(1)
    expect(r.store.mock.calls[0]![2]).toBe("audio/mpeg")
    const row = env.store.get(r.ids()[0]!)!.generation
    expect(row).toMatchObject({ kind: "transcript", provider: "local-server", params: { inputSeconds: 125, timestamps: "segments" } })
    expect(row.params.inputAudioAssetId).toBeTruthy()
    expect(r.notes).toHaveLength(0)
  })

  it("format srt asks for segment times and writes a subtitle file next to saveTo", async () => {
    const r = makeRig({ onSleep: async (rig) => { rig.finishTranscript(rig.ids()[0]!) } })
    const name = writeAudio(r, "interview.mp3")
    const result = await r.agent.transcribeAudio(ctx, { path: name, model: "local-server:whisper-turbo", format: "srt", saveTo: "subs/interview.srt", language: "ru" })
    const path = (result.files as Array<{ path: string }>)[0]!.path
    expect(path).toBe(join(r.project, "subs", "interview.srt"))
    expect(readFileSync(path, "utf8")).toMatch(/^1\n00:00:00,000 --> 00:00:02,000\nПривет всем\./)
    expect(env.store.get(r.ids()[0]!)!.generation.params).toMatchObject({ timestamps: "segments", language: "ru" })
  })

  it("a long transcript is cut for the result (4000 characters, the file keeps all) and says so", async () => {
    const long: StudioTranscript = { ...TRANSCRIPT, text: `${"слово ".repeat(1500)}`.trim(), segments: [{ start: 0, end: 10, text: "слово ".repeat(1500).trim(), speaker: null }] }
    const r = makeRig({ onSleep: async (rig) => { rig.finishTranscript(rig.ids()[0]!, long) } })
    const result = await r.agent.transcribeAudio(ctx, { path: writeAudio(r), model: "local-server:whisper-turbo" })
    expect(result).toMatchObject({ ok: true, truncated: true })
    expect(String(result.transcript).length).toBeLessThanOrEqual(4001)
    expect(String(result.transcript).endsWith("…")).toBe(true)
    expect(String(result.instruction)).toMatch(/first 4000 characters/)
    expect(readFileSync((result.files as Array<{ path: string }>)[0]!.path, "utf8")).toContain("слово ".repeat(1500).trim())
  })

  it("a recording with no speech says so", async () => {
    const r = makeRig({ onSleep: async (rig) => { rig.finishTranscript(rig.ids()[0]!, { ...TRANSCRIPT, text: "", segments: [] }) } })
    const result = await r.agent.transcribeAudio(ctx, { path: writeAudio(r), model: "local-server:whisper-turbo" })
    expect(result).toMatchObject({ ok: true, empty: true, transcript: "" })
    expect(String(result.instruction)).toMatch(/No speech/)
  })

  it("a long recording, or a slow local model, returns the job and posts the transcript as a note with an excerpt and the path", async () => {
    const r = makeRig({ durationSec: 1800 })
    const started = await r.agent.transcribeAudio(ctx, { path: writeAudio(r), model: "local-server:whisper-turbo", format: "txt" })
    expect(started).toMatchObject({ ok: true, jobId: expect.any(String), status: "running" })
    expect(r.state.sleeps).toBe(0)
    r.finishTranscript(started.jobId as string)
    await settle()
    expect(r.notes).toHaveLength(1)
    const message = r.notes[0]!.message
    const note = readStudioAgentNote(message.metadata)!
    expect(note).toMatchObject({ kind: "transcript", status: "done", transcriptExcerpt: "Привет всем. Начинаем встречу. Первый вопрос." })
    expect(note.transcriptPath).toMatch(/project\/generated\/studio\/\d{8}-\d{4}-talk-1\.txt$/)
    expect(existsSync(note.transcriptPath!)).toBe(true)
    expect(message.metadata.serviceJob).toMatchObject({ kind: "studio.transcript", title: expect.stringContaining("talk.mp3"), summary: "1 transcript" })
    expect(message.parts[0].text).toContain("> Привет всем.")
    expect(String(r.memory.get("studio.agentContext.chat1"))).toMatch(/Transcript, first 4000 characters/)
  })

  it("a priced cloud model: the minutes decide whether the owner is asked", async () => {
    // 60 s × $0.006/min = $0.006: below the threshold, runs; 3000 s = $0.30
    const cheap = makeRig({ durationSec: 60, guard: { approveAboveUsd: 0.1 }, defaults: { transcribe: "fal:whisper-1" }, onSleep: async (rig) => { rig.finishTranscript(rig.ids()[0]!, TRANSCRIPT, 0.006) } })
    expect(await cheap.agent.transcribeAudio(ctx, { path: writeAudio(cheap) })).toMatchObject({ ok: true, costUsd: 0.006 })
    const dear = makeRig({ durationSec: 3000, guard: { approveAboveUsd: 0.1 }, defaults: { transcribe: "fal:whisper-1" } })
    const card = await dear.agent.transcribeAudio(ctx, { path: writeAudio(dear, "long.mp3") })
    expect(card).toMatchObject({ ok: true, pendingApproval: true })
    expect(dear.agent.request(card.requestId as string)).toMatchObject({ kind: "transcript", estimateUsd: expect.closeTo(0.3, 5), prompt: "long.mp3", params: { audioSeconds: 3000 } })
    // the recording is stored for the card, so the job can start later
    expect(dear.store).toHaveBeenCalledTimes(1)
    expect(dear.jobs.enqueue).not.toHaveBeenCalled()
    // the same call again is the same card, not a second upload
    expect(await dear.agent.transcribeAudio(ctx, { path: "long.mp3" })).toMatchObject({ requestId: card.requestId })
    expect(dear.store).toHaveBeenCalledTimes(1)
    const approved = await dear.agent.approve(card.requestId as string)
    expect(approved.generationId).toBeTruthy()
    expect(env.store.get(approved.generationId!)!.generation).toMatchObject({ kind: "transcript", params: { inputSeconds: 3000, timestamps: "segments" } })
    dear.finishTranscript(approved.generationId!, TRANSCRIPT, 0.3)
    await settle()
    expect(dear.notes).toHaveLength(1)
    expect(existsSync(readStudioAgentNote(dear.notes[0]!.message.metadata)!.transcriptPath!)).toBe(true)
  })

  it("refuses what is not a recording, with codes the agent can read, and starts nothing", async () => {
    const r = makeRig()
    expect(await r.agent.transcribeAudio(ctx, { path: "missing.mp3" })).toMatchObject({ ok: false, code: "bad-request" })
    writeFileSync(join(r.project, "notes.txt"), "hello")
    const noMedia = makeRig({ probe: async () => null })
    writeAudio(noMedia)
    expect(await noMedia.agent.transcribeAudio(ctx, { path: "talk.mp3" })).toMatchObject({ ok: false, code: "unsupported-media" })
    const silent = makeRig({ probe: async () => ({ durationSec: 10, hasAudio: false, hasVideo: true }) })
    writeAudio(silent, "clip.mp4")
    expect(await silent.agent.transcribeAudio(ctx, { path: "clip.mp4" })).toMatchObject({ ok: false, code: "unsupported-media", error: expect.stringMatching(/no audio track/) })
    const wrongType = makeRig()
    writeAudio(wrongType, "voice.xyz")
    expect(await wrongType.agent.transcribeAudio(ctx, { path: "voice.xyz" })).toMatchObject({ ok: false, code: "unsupported-media", error: expect.stringMatching(/mp3, wav/) })
    const tooLong = makeRig({ durationSec: 5 * 3600 })
    writeAudio(tooLong)
    expect(await tooLong.agent.transcribeAudio(ctx, { path: "talk.mp3" })).toMatchObject({ ok: false, code: "input-too-long", error: expect.stringMatching(/media_trim/) })
    const noTimes = makeRig({ models: [localScribe({ timestamps: [] })] })
    writeAudio(noTimes)
    expect(await noTimes.agent.transcribeAudio(ctx, { path: "talk.mp3", timestamps: "words" })).toMatchObject({ ok: false, code: "bad-request", error: expect.stringMatching(/no times/) })
    for (const rig of [r, noMedia, silent, wrongType, tooLong, noTimes]) { expect(rig.jobs.enqueue).not.toHaveBeenCalled(); expect(rig.store).not.toHaveBeenCalled() }
  })

  it("answers that transcription is unavailable when the machine has no recording port", async () => {
    const r = makeRig()
    const bare = createStudioAgent({ ...r.deps, audioInput: undefined })
    expect(await bare.transcribeAudio(ctx, { path: "talk.mp3" })).toMatchObject({ ok: false, code: "unsupported" })
  })

  it("a file outside the chat's folders is refused", async () => {
    const r = makeRig()
    writeFileSync(join(r.profile, "secret.mp3"), MP3)
    expect(await r.agent.transcribeAudio(ctx, { path: join(r.profile, "secret.mp3") })).toMatchObject({ ok: false, code: "bad-request" })
    expect(r.probe).not.toHaveBeenCalled()
  })

  it("studio_job returns a finished transcript with its text and file", async () => {
    const r = makeRig({ durationSec: 1800 })
    const started = await r.agent.transcribeAudio(ctx, { path: writeAudio(r), model: "local-server:whisper-turbo" })
    const running = await r.agent.job(ctx, { id: started.jobId as string })
    expect(running).toMatchObject({ ok: true, status: "queued" })
    r.finishTranscript(started.jobId as string)
    await settle()
    const done = await r.agent.job(ctx, { id: started.jobId as string })
    expect(done).toMatchObject({ ok: true, transcript: expect.stringContaining("Привет всем") })
    expect(await r.agent.job({ chatId: "other" }, { id: started.jobId as string })).toMatchObject({ ok: false, code: "not-found" })
  })
})
