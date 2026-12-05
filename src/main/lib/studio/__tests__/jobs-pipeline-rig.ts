/** A job-runner rig for the audio and local tests: scripted adapters per provider, models by id, optional engines and lanes. */
import { vi } from "vitest"
import { withStudioModelDefaults, type StudioGeneration, type StudioModel, type StudioProviderId } from "../../../../shared/studio"
import type { StudioAdapter } from "../adapters/types"
import { createStudioJobs, type JobDeps } from "../jobs"
import { adaptersWith, newRow, setup } from "./harness"

export const MP3 = Buffer.concat([Buffer.from("ID3\u0004\u0000", "latin1"), Buffer.alloc(64, 7)])
export const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(32)])
export const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(40, 2)])

export const speechModel = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "openai", id: "tts-1", kind: "audio", audioKind: "speech", label: "Speech", price: { unit: "kchars", usd: 0.015 }, textMax: 4096, ...over,
})
export const musicModel = (over: Partial<StudioModel> = {}): StudioModel => speechModel({ id: "music-1", audioKind: "music", price: { unit: "second", usd: 0.01 }, textMax: null, ...over })
export const sfxModel = (over: Partial<StudioModel> = {}): StudioModel => speechModel({ id: "sfx-1", audioKind: "sfx", price: { unit: "request", usd: 0.05 }, textMax: null, ...over })
export const transcriptModel = (over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "openai", id: "whisper-1", kind: "transcript", audioKind: null, label: "Whisper", price: { unit: "minute", usd: 0.006 }, audioInput: "required", ...over,
})
export const imageModelFor = (provider: StudioProviderId, id: string, over: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider, id, kind: "image", label: id, price: { unit: "image", usd: 0.04 }, aspectRatios: ["1:1"], maxCount: 4, ...over,
})
export const localModel = (over: Partial<StudioModel> = {}, lane: "heavy" | "light" | "attach" = "heavy", engine = "sdcpp"): StudioModel => withStudioModelDefaults({
  provider: "local-server", id: `${engine}/model`, kind: "image", label: "Local", price: { unit: "free", usd: 0 }, free: true,
  local: { engine, target: "server", lane, expectedSeconds: null, realTimeFactor: null, license: null, commercialOk: null, measured: false },
  aspectRatios: ["1:1"], resolutions: [], maxCount: 1, ...over,
})

export interface Rig {
  env: ReturnType<typeof setup>
  jobs: ReturnType<typeof createStudioJobs>
  adapters: ReturnType<typeof adaptersWith>
  spies: Record<string, { submit: ReturnType<typeof vi.fn>; poll: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> }>
  run(over?: Parameters<typeof newRow>[0] & { model?: string }): string
  finished(id: string): Promise<void>
  row(id: string): StudioGeneration
  sleeps: number[]
}

export interface RigOptions {
  models: StudioModel[]
  adapters?: Partial<Record<StudioProviderId, Partial<StudioAdapter>>>
  deps?: Partial<JobDeps>
  /** Providers that resolve to the empty key of a keyless provider (the local ones by default); the rest get a test key. */
  keyless?: StudioProviderId[]
}

export function rigWith(options: RigOptions): Rig {
  const env = setup()
  const sleeps: number[] = []
  const spies: Rig["spies"] = {}
  const overrides: Partial<Record<StudioProviderId, Partial<StudioAdapter>>> = {}
  const providers = new Set<StudioProviderId>([...options.models.map((m) => m.provider), ...(Object.keys(options.adapters ?? {}) as StudioProviderId[])])
  for (const provider of providers) {
    const custom = options.adapters?.[provider] ?? {}
    const spy = {
      submit: vi.fn(custom.submit ?? (async () => { throw new Error(`unexpected submit on ${provider}`) })),
      poll: vi.fn(custom.poll ?? (async () => { throw new Error(`unexpected poll on ${provider}`) })),
      cancel: vi.fn(custom.cancel ?? (async () => {})),
    }
    spies[provider] = spy
    overrides[provider] = { ...custom, submit: spy.submit as never, poll: spy.poll as never, cancel: spy.cancel as never }
  }
  const adapters = adaptersWith(overrides)
  const keyless = new Set<StudioProviderId>(options.keyless ?? ["local-server", "local-mac"])
  const jobs = createStudioJobs({
    store: env.store, adapters,
    keys: {
      resolve: async (provider) => (keyless.has(provider) ? { key: "", source: "none", reusedFrom: null } : { key: "sk-test-key-0123456789", source: "reused", reusedFrom: "Test" }),
      save: async () => {},
    },
    catalogs: { find: async (provider, kind, id) => options.models.find((m) => m.provider === provider && m.kind === kind && m.id === id) ?? null },
    assets: env.assets, now: env.now,
    sleep: async (ms) => { sleeps.push(ms); env.advance(ms); await new Promise((resolve) => setTimeout(resolve, 0)) },
    probeVideo: async () => ({ width: 1280, height: 720, durationSec: 4 }),
    probeAudio: async () => ({ durationSec: 3.5, hasAudio: true, hasVideo: false }),
    log: () => {},
    ...options.deps,
  })
  return {
    env, jobs, adapters, spies, sleeps,
    run(over = {}) {
      const first = options.models[0]!
      const row = newRow({ kind: first.kind, provider: first.provider, model: first.id, ...over })
      env.store.insert(row)
      jobs.enqueue(row.id)
      return row.id
    },
    finished: (id) => vi.waitFor(() => { if (/^(queued|running)$/.test(env.store.get(id)!.generation.status)) throw new Error("still running") }, { timeout: 4000 }),
    row: (id) => env.store.get(id)!.generation,
  }
}
