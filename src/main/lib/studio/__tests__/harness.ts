/** Shared parts for the job runner and service tests: a real (in-memory) database and asset store, scripted providers. */
import Database from "better-sqlite3"
import { vi } from "vitest"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"
import { withStudioModelDefaults, type StudioModel, type StudioProviderId } from "../../../../shared/studio"
import type { StudioEngineStatus, StudioEnginesOverview } from "../../../../shared/studio-engines"
import type { StudioAdapter } from "../adapters/types"
import type { StudioEngines } from "../engines/types"
import type { StudioAdapters } from "../adapters"
import type { StudioKeys } from "../keys"
import { createStudioStore, type NewGeneration } from "../store"

export const KEY = "sk-or-test-key-0123456789"

export const PNG = (() => {
  const b = Buffer.alloc(40, 3)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b)
  b.write("IHDR", 12, "latin1")
  b.writeUInt32BE(640, 16)
  b.writeUInt32BE(480, 20)
  return b
})()

export const imageModel = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "openrouter", id: "vendor/image-1", kind: "image", label: "Image One", description: null, imageInput: "optional", maxInputImages: 4,
  aspectRatios: ["1:1", "16:9"], resolutions: ["1K", "2K"], durations: [], maxCount: 4, audio: false, price: { unit: "image", usd: 0.04 }, ...over,
})
export const videoModel = (over: Partial<StudioModel> = {}): StudioModel => imageModel({
  id: "vendor/video-1", kind: "video", label: "Video One", imageInput: "optional", maxInputImages: 2, aspectRatios: ["16:9"], resolutions: ["720p"], durations: [4, 8], maxCount: 1, audio: true,
  price: { unit: "second", usd: 0.1 }, ...over,
})

export function setup() {
  const db = drizzle(new Database(":memory:"), { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  const dir = mkdtempSync(join(tmpdir(), "gora-studio-"))
  const assets = new AssetStore({ roots: () => ({ assets: join(dir, "assets"), staging: join(dir, "staging") }), repo: createMemoryAssetRepository() })
  const store = createStudioStore(() => db as never)
  let clock = 1_800_000_000_000
  return {
    db, dir, assets, store,
    now: () => clock,
    advance: (ms: number) => { clock += ms },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

let counter = 0
export function newRow(over: Partial<NewGeneration> = {}): NewGeneration {
  counter += 1
  return {
    id: `gen${String(counter).padStart(6, "0")}`, kind: "image", provider: "openrouter", model: "vendor/image-1", modelLabel: "Image One", prompt: "a fox",
    params: { aspectRatio: null, resolution: null, duration: null, count: 1, audio: null, seed: null }, inputAssetIds: [], createdAt: 1_800_000_000_000 + counter, ...over,
  }
}

export const keysWith = (resolved: Partial<Record<StudioProviderId, string>> = { openrouter: KEY }): StudioKeys & { saved: Record<string, string> } => {
  const saved: Record<string, string> = {}
  return {
    saved,
    resolve: async (provider) => {
      const key = saved[provider] || resolved[provider]
      return key ? { key, source: saved[provider] ? "studio" : "reused", reusedFrom: saved[provider] ? null : "Test connection" } : null
    },
    save: async (provider, key) => { if (key) saved[provider] = key; else delete saved[provider] },
  }
}

/** All four adapters as scripted fakes; override the ones a test cares about. */
export function adaptersWith(overrides: Partial<Record<StudioProviderId, Partial<StudioAdapter>>> = {}): StudioAdapters {
  const stub = (id: StudioProviderId): StudioAdapter => ({
    id,
    listModels: async () => [],
    test: async () => {},
    submit: async () => { throw new Error(`unexpected submit on ${id}`) },
    poll: async () => { throw new Error(`unexpected poll on ${id}`) },
    ...overrides[id],
  })
  return { openrouter: stub("openrouter"), fal: stub("fal"), replicate: stub("replicate"), openai: stub("openai"), "local-server": stub("local-server"), "local-mac": stub("local-mac") }
}

// ── Sound and local engines ────────────────────────────────────────────────

export const speechModel = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "openai", id: "tts-test", kind: "audio", audioKind: "speech", label: "Speech One", price: { unit: "kchars", usd: 0.015 },
  voices: [{ id: "alloy", label: "Alloy", language: null }, { id: "irina", label: "Irina", language: "ru", gender: "f" }],
  languages: ["ru", "en"], textMax: 4000, textTotalMax: 12000, speed: { min: 0.5, max: 2 }, instructions: false, formats: ["mp3", "wav"], ...over,
})
export const musicModel = (over: Partial<StudioModel> = {}): StudioModel => speechModel({
  id: "music-test", audioKind: "music", label: "Music One", voices: [], languages: [], textMax: null, textTotalMax: null, speed: null,
  lyrics: true, instrumental: true, instructions: true, durationMax: 120, formats: [], price: { unit: "second", usd: 0.01 }, ...over,
})
export const sfxModel = (over: Partial<StudioModel> = {}): StudioModel => musicModel({ id: "sfx-test", audioKind: "sfx", label: "Sound One", lyrics: false, instrumental: false, durationMax: null, ...over })
export const transcriptModel = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "openai", id: "stt-test", kind: "transcript", label: "Transcribe One", price: { unit: "minute", usd: 0.006 },
  audioInput: "required", languages: [], timestamps: ["segments"], diarize: false, maxInputBytes: 25 * 1024 * 1024, ...over,
})
export const localModel = (over: Partial<StudioModel> = {}): StudioModel => speechModel({
  provider: "local-server", id: "speaches/piper-ru", label: "Piper", price: { unit: "free", usd: 0 }, free: true,
  local: { engine: "speaches", target: "server", lane: "light", expectedSeconds: null, realTimeFactor: 10, license: "CC0", commercialOk: true, measured: true }, ...over,
})

/** A tiny WAV: the bytes a sniffer reads. */
export const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.alloc(40, 1)])
export const sniffAudio = (head: Buffer): string | null => (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WAVE" ? "audio/wav" : head[0] === 0xff && head[1] === 0xd8 ? "image/jpeg" : null)
export const probeOf = (over: Partial<{ durationSec: number | null; hasAudio: boolean; hasVideo: boolean }> = {}) =>
  vi.fn(async (_path: string) => ({ durationSec: 90 as number | null, hasAudio: true, hasVideo: false, ...over }))

export function engineStatus(over: Partial<StudioEngineStatus> = {}): StudioEngineStatus {
  return {
    id: "speaches", target: "server", runtime: "docker", state: "ready", progress: null, models: [],
    limits: { memoryBytes: 8 * 2 ** 30, threads: 4, idleStopSec: 900 }, usage: { diskBytes: 0, memoryBytes: null, cpuPercent: null, lastUsedAt: null },
    preflight: { ok: true, reasonKey: null }, error: null, ...over,
  }
}

/** The engine runtime as a scripted fake. */
export function fakeEngines(statuses: StudioEngineStatus[] = [engineStatus()]): StudioEngines & { [K in keyof StudioEngines]: ReturnType<typeof vi.fn> } {
  const overview: StudioEnginesOverview = { specs: [], engines: statuses, host: { ramAvailableBytes: 0, diskFreeBytes: 0, diskBudgetBytes: 0, diskUsedBytes: 0, cgroupCpu: true } }
  return {
    overview: vi.fn(async () => overview), install: vi.fn(async () => {}), cancelInstall: vi.fn(async () => {}), remove: vi.fn(async () => {}),
    installModel: vi.fn(async () => {}), removeModel: vi.fn(async () => {}), start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
    setLimits: vi.fn(async () => {}), models: vi.fn(async () => []), acquire: vi.fn(async () => ({ baseUrl: "http://x", apiKey: null, release: () => {} })),
    reconcile: vi.fn(async () => {}), onRestartInterrupted: vi.fn(async () => {}),
    hfInspect: vi.fn(async () => { throw new Error("not scripted") }), hfPlan: vi.fn(async () => { throw new Error("not scripted") }), hfInstall: vi.fn(async () => ({ engineId: "speaches", modelId: "x" })),
  }
}

/** The version of the proposal that waits for the owner now (what a card that just loaded would send back). */
export const versionOf = async (custom: { detail(id: string): Promise<{ pending: { version: string } | null } | null> }, id: string): Promise<string> => (await custom.detail(id))?.pending?.version ?? "none"
