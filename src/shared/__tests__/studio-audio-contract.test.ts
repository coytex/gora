/** The shared Студия contract for audio and transcripts: cost estimate, input rules, presets, defaults. */
import { describe, expect, it } from "vitest"
import {
  STUDIO_AUDIO_INPUT_MIMES, STUDIO_ERROR_CODES, STUDIO_KINDS, STUDIO_LIMITS, STUDIO_PROCEDURES, STUDIO_PROVIDERS, STUDIO_PROVIDER_PRESETS,
  estimateStudioCost, isStudioFree, studioAddAudioInputInput, studioGenerateInput, studioListInput, withStudioModelDefaults, withStudioParamsDefaults,
  type StudioModel, type StudioPrice,
} from "../studio"
import { engineLimitsInput, engineRemoveInput } from "../studio-engines"

const model = (kind: StudioModel["kind"], price: StudioPrice | null, patch: Partial<StudioModel> = {}): StudioModel =>
  withStudioModelDefaults({ provider: "openai", id: "m", kind, label: "M", price, ...patch })
const q = { count: 1, duration: null, chars: null, audioSeconds: null }

describe("estimateStudioCost", () => {
  it("free models cost 0, whatever else is missing, and a free flag beats a price", () => {
    expect(estimateStudioCost(model("transcript", { unit: "free", usd: 0 }), q)).toBe(0)
    expect(estimateStudioCost(model("audio", null, { free: true }), q)).toBe(0)
    expect(estimateStudioCost(model("audio", { unit: "kchars", usd: 1 }, { free: true }), { ...q, chars: 5000 })).toBe(0)
    expect(isStudioFree(model("audio", { unit: "free", usd: 0 }))).toBe(true)
    expect(isStudioFree(model("audio", { unit: "image", usd: 1 }))).toBe(false)
    expect(isStudioFree(model("audio", null))).toBe(false)
  })
  it("kchars is per thousand characters; null without a text length", () => {
    const m = model("audio", { unit: "kchars", usd: 0.015 })
    expect(estimateStudioCost(m, { ...q, chars: 2000 })).toBeCloseTo(0.03)
    expect(estimateStudioCost(m, { ...q, chars: 0 })).toBe(0)
    expect(estimateStudioCost(m, q)).toBeNull()
    expect(estimateStudioCost(m, { count: 1 })).toBeNull()
  })
  it("minute is per minute of the input audio; null without its length", () => {
    const m = model("transcript", { unit: "minute", usd: 0.006 })
    expect(estimateStudioCost(m, { ...q, audioSeconds: 90 })).toBeCloseTo(0.009)
    expect(estimateStudioCost(m, { ...q, audioSeconds: 0 })).toBe(0)
    expect(estimateStudioCost(m, q)).toBeNull()
  })
  it("the older units behave as before", () => {
    expect(estimateStudioCost(model("image", { unit: "image", usd: 0.04 }), { ...q, count: 3 })).toBeCloseTo(0.12)
    expect(estimateStudioCost(model("image", { unit: "request", usd: 0.5 }), { ...q, count: 3 })).toBe(0.5)
    expect(estimateStudioCost(model("video", { unit: "second", usd: 0.1 }), { ...q, duration: 8 })).toBeCloseTo(0.8)
    expect(estimateStudioCost(model("video", { unit: "second", usd: 0.1 }), q)).toBeNull()
    expect(estimateStudioCost(model("image", { unit: "megapixel", usd: 0.1 }), q)).toBeNull()
    expect(estimateStudioCost(model("image", null), q)).toBeNull()
  })
  it("a call from the old shape (no audio fields) still works", () => {
    expect(estimateStudioCost({ kind: "image", price: { unit: "image", usd: 0.1 } }, { count: 2 })).toBeCloseTo(0.2)
  })
})

describe("generate input", () => {
  const base = { provider: "openai", model: "tts-1", kind: "audio", prompt: "Hello" } as const
  it("an old image request parses unchanged, with its defaults", () => {
    const parsed = studioGenerateInput.parse({ provider: "fal", model: "x", kind: "image", prompt: "a fox" })
    expect(parsed).toEqual({ provider: "fal", model: "x", kind: "image", prompt: "a fox", inputAssetIds: [], count: 1 })
  })
  it("takes speech with its options and refuses unknown fields", () => {
    const ok = studioGenerateInput.parse({ ...base, voice: "alloy", language: "en", speed: 1.25, instructions: "calm", format: "mp3", instrumental: false })
    expect(ok).toMatchObject({ voice: "alloy", speed: 1.25, format: "mp3" })
    expect(() => studioGenerateInput.parse({ ...base, extra: 1 })).toThrow()
    expect(() => studioGenerateInput.parse({ ...base, format: "aac" })).toThrow()
    expect(() => studioGenerateInput.parse({ ...base, speed: 0.4 })).toThrow()
    expect(() => studioGenerateInput.parse({ ...base, speed: 2.1 })).toThrow()
    expect(() => studioGenerateInput.parse({ ...base, instructions: "x".repeat(1001) })).toThrow()
    expect(() => studioGenerateInput.parse({ ...base, lyrics: "x".repeat(4001) })).toThrow()
    expect(() => studioGenerateInput.parse({ ...base, timestamps: "chars" })).toThrow()
  })
  it("text limits: speech up to the speech cap, everything else up to the prompt cap, never empty", () => {
    expect(studioGenerateInput.safeParse({ ...base, prompt: "x".repeat(STUDIO_LIMITS.speechTextMax) }).success).toBe(true)
    expect(studioGenerateInput.safeParse({ ...base, prompt: "x".repeat(STUDIO_LIMITS.speechTextMax + 1) }).success).toBe(false)
    expect(studioGenerateInput.safeParse({ ...base, kind: "image", prompt: "x".repeat(STUDIO_LIMITS.promptMax + 1) }).success).toBe(false)
    expect(studioGenerateInput.safeParse({ ...base, prompt: "   " }).success).toBe(false)
    expect(studioGenerateInput.safeParse({ provider: "fal", model: "x", kind: "video" }).success).toBe(false)
  })
  it("duration: video up to 60 s, audio up to 600 s", () => {
    expect(studioGenerateInput.safeParse({ ...base, duration: 600 }).success).toBe(true)
    expect(studioGenerateInput.safeParse({ ...base, duration: 601 }).success).toBe(false)
    expect(studioGenerateInput.safeParse({ ...base, kind: "video", duration: 60 }).success).toBe(true)
    expect(studioGenerateInput.safeParse({ ...base, kind: "video", duration: 61 }).success).toBe(false)
    expect(studioGenerateInput.safeParse({ ...base, kind: "image", duration: 61 }).success).toBe(false)
    expect(studioGenerateInput.safeParse({ ...base, duration: 1.5 }).success).toBe(false)
  })
  it("a transcript needs an audio file, takes an optional short context, and no duration", () => {
    const t = { provider: "local-server", model: "whisper", kind: "transcript" } as const
    expect(studioGenerateInput.safeParse(t).success).toBe(false)
    expect(studioGenerateInput.safeParse({ ...t, inputAudioAssetId: "a1" }).success).toBe(true)
    expect(studioGenerateInput.safeParse({ ...t, inputAudioAssetId: "a1", prompt: "names: Анна, Gora", timestamps: "words", diarize: true, language: "ru" }).success).toBe(true)
    expect(studioGenerateInput.safeParse({ ...t, inputAudioAssetId: "a1", prompt: "x".repeat(1001) }).success).toBe(false)
    expect(studioGenerateInput.safeParse({ ...t, inputAudioAssetId: "a1", duration: 5 }).success).toBe(false)
  })
  it("only a transcript takes an audio file", () => {
    expect(studioGenerateInput.safeParse({ ...base, inputAudioAssetId: "a1" }).success).toBe(false)
  })
})

describe("list input and the legacy rule", () => {
  it("kinds is optional; an old request means image and video only (applied by the store)", () => {
    expect(studioListInput.parse({})).toEqual({ kind: "all", favorites: false, limit: 40 })
    expect(studioListInput.parse({ kinds: ["audio", "transcript"] }).kinds).toEqual(["audio", "transcript"])
    expect(studioListInput.safeParse({ kind: "audio" }).success).toBe(true)
    expect(studioListInput.safeParse({ kind: "sound" }).success).toBe(false)
    expect(studioListInput.safeParse({ kinds: ["sound"] }).success).toBe(false)
  })
})

describe("providers, kinds and presets", () => {
  it("the old names are all still there, in the old order", () => {
    expect(STUDIO_PROVIDERS.slice(0, 4)).toEqual(["openrouter", "fal", "replicate", "openai"])
    expect(STUDIO_KINDS.slice(0, 2)).toEqual(["image", "video"])
    expect(STUDIO_PROCEDURES.slice(0, 13)).toContain("generate")
  })
  it("every provider has a preset that agrees with itself", () => {
    expect(Object.keys(STUDIO_PROVIDER_PRESETS).sort()).toEqual([...STUDIO_PROVIDERS].sort())
    for (const id of STUDIO_PROVIDERS) {
      const preset = STUDIO_PROVIDER_PRESETS[id]
      expect(preset.id).toBe(id)
      expect(preset.label).toBe(preset.name)
      expect(preset.kinds.length).toBeGreaterThan(0)
      for (const kind of preset.kinds) expect(STUDIO_KINDS).toContain(kind)
      if (preset.needsKey) {
        expect(preset.family).toBe("cloud")
        expect(preset.target).toBeNull()
        expect(preset.keyHint, id).toBeTruthy()
        expect(preset.keyUrl, id).toMatch(/^https:\/\//)
      } else {
        expect(preset.family).toBe("local")
        expect(preset.target === "server" || preset.target === "mac").toBe(true)
      }
    }
  })
  it("local providers are keyless, never offer video, and sit on their machine", () => {
    expect(STUDIO_PROVIDER_PRESETS["local-server"]).toMatchObject({ family: "local", needsKey: false, target: "server", kinds: ["image", "audio", "transcript"] })
    expect(STUDIO_PROVIDER_PRESETS["local-mac"]).toMatchObject({ family: "local", needsKey: false, target: "mac", kinds: ["image", "audio", "transcript"] })
  })
  it("the new error codes exist next to the old ones", () => {
    for (const code of ["engine-not-installed", "engine-unavailable", "engine-starting", "engine-out-of-memory", "engine-offline", "unsupported-media", "input-too-long", "interrupted-local", "interrupted", "internal"]) {
      expect(STUDIO_ERROR_CODES).toContain(code)
    }
  })
})

describe("model and params defaults", () => {
  it("a model from the few fields a source knows has neutral values for the rest", () => {
    const m = withStudioModelDefaults({ provider: "fal", id: "x", kind: "image", label: "X" })
    expect(m).toMatchObject({ description: null, imageInput: "none", maxInputImages: 0, maxCount: 1, audio: false, price: null, audioKind: null, voices: [], languages: [], free: false, local: null, audioInput: "none", timestamps: [], formats: [] })
    expect(withStudioModelDefaults({ provider: "fal", id: "x", kind: "image", label: "X", maxCount: 4 }).maxCount).toBe(4)
  })
  it("params of a row stored before audio existed read as null for every new field", () => {
    expect(withStudioParamsDefaults({ aspectRatio: "1:1", count: 2 })).toEqual({
      aspectRatio: "1:1", resolution: null, duration: null, count: 2, audio: null, seed: null,
      audioKind: null, voice: null, language: null, speed: null, instructions: null, lyrics: null, instrumental: null,
      format: null, inputAudioAssetId: null, timestamps: null, diarize: null, inputSeconds: null,
    })
  })
})

describe("audio input and engine inputs", () => {
  it("accepts the audio and video types of the contract", () => {
    for (const mime of ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/ogg", "audio/opus", "audio/flac", "audio/webm", "video/mp4", "video/quicktime", "video/webm"]) {
      expect(STUDIO_AUDIO_INPUT_MIMES).toContain(mime)
    }
    expect(STUDIO_AUDIO_INPUT_MIMES).not.toContain("image/png")
    expect(studioAddAudioInputInput.safeParse({ assetId: "a" }).success).toBe(true)
    expect(studioAddAudioInputInput.safeParse({ assetId: "a", extra: 1 }).success).toBe(false)
  })
  it("engine limits are bounded", () => {
    expect(engineLimitsInput.safeParse({ engineId: "e", memoryBytes: 1 << 30, threads: 8, idleStopSec: 0 }).success).toBe(true)
    expect(engineLimitsInput.safeParse({ engineId: "e", memoryBytes: (1 << 30) - 1 }).success).toBe(false)
    expect(engineLimitsInput.safeParse({ engineId: "e", memoryBytes: 49 * 2 ** 30 }).success).toBe(false)
    expect(engineLimitsInput.safeParse({ engineId: "e", threads: 0 }).success).toBe(false)
    expect(engineLimitsInput.safeParse({ engineId: "e", threads: 17 }).success).toBe(false)
    expect(engineLimitsInput.safeParse({ engineId: "e", idleStopSec: 86401 }).success).toBe(false)
    expect(engineRemoveInput.parse({ engineId: "e" })).toEqual({ engineId: "e", removeImage: false })
  })
})
