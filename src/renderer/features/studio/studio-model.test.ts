import { describe, expect, it } from "vitest"
import { createTranslator, type Translate } from "../../../shared/i18n"
import { catalogs } from "../../../shared/i18n/catalogs"
import { STUDIO_ERROR_CODES, STUDIO_LIMITS, withStudioParamsDefaults } from "../../../shared/studio"
import {
  buildGenerateInput, capabilityHints, dayLabel, downloadName, EMPTY_STUDIO_FORM, errorKey, errorText, estimateLabel, filterModels, formatClock, formatUsd,
  formFromGeneration, galleryTiles, generateBlocker, generationModelKey, groupByDay, groupModels, keyLooksOff, mergeGenerations, normalizeForm, paramsLine, pickModel,
  priceLabel, studioOffer, videoModelForImage, failureText, imageModelForImage, inputFromGeneration, retryInput, priceNote, studioErrorFrom,
} from "./studio-model"
import { studioGenerateInput } from "../../../shared/studio"
import { generation, model } from "./studio-test-fixtures"

const translate = createTranslator(catalogs)
const ru: Translate = (key, params) => translate("ru", key, params)
const en: Translate = (key, params) => translate("en", key, params)
const form = (patch = {}) => ({ ...EMPTY_STUDIO_FORM, prompt: "a fox", ...patch })

describe("money", () => {
  it("shows two decimals, and more only for sums too small for them", () => {
    expect(formatUsd(3.4)).toBe("$3.40")
    expect(formatUsd(0.4)).toBe("$0.40")
    expect(formatUsd(0.04)).toBe("$0.04")
    expect(formatUsd(0.045)).toBe("$0.045")
    expect(formatUsd(0.003)).toBe("$0.003")
    expect(formatUsd(12)).toBe("$12.00")
    expect(formatUsd(0)).toBe("$0")
    expect(formatUsd(0.00001)).toBe("<$0.0001")
  })

  it("names the unit a model is billed by", () => {
    expect(priceLabel(model({ price: { unit: "image", usd: 0.04 } }), ru)).toBe("$0.04 / фото")
    expect(priceLabel(model({ price: { unit: "second", usd: 0.4 } }), ru)).toBe("$0.40 / сек")
    expect(priceLabel(model({ price: { unit: "megapixel", usd: 0.003 } }), en)).toBe("$0.003 / MP")
    expect(priceLabel(model({ price: { unit: "request", usd: 1 } }), en)).toBe("$1.00 / request")
    expect(priceLabel(model(), ru)).toBeNull()
  })

  it("estimates a request from the model's price", () => {
    expect(estimateLabel(model({ price: { unit: "image", usd: 0.04 }, maxCount: 4 }), form({ count: 3 }))).toBe("≈ $0.12")
    // The count is clamped to what the model takes, so the estimate is too.
    expect(estimateLabel(model({ price: { unit: "image", usd: 0.04 }, maxCount: 1 }), form({ count: 3 }))).toBe("≈ $0.04")
    expect(estimateLabel(model({ kind: "video", price: { unit: "second", usd: 0.05 }, durations: [4, 8] }), form({ duration: 8 }))).toBe("≈ $0.40")
    // No length chosen yet: the first offered one is what will be sent.
    expect(estimateLabel(model({ kind: "video", price: { unit: "second", usd: 0.05 }, durations: [8, 4] }), form())).toBe("≈ $0.20")
    expect(estimateLabel(model({ kind: "video", price: { unit: "second", usd: 0.05 } }), form())).toBeNull()
    expect(estimateLabel(model({ price: { unit: "megapixel", usd: 0.003 } }), form())).toBeNull()
    expect(estimateLabel(model(), form())).toBeNull()
    expect(estimateLabel(null, form())).toBeNull()
  })
})

describe("the model list", () => {
  const models = [
    model({ id: "black-forest-labs/flux.2-pro", label: "FLUX.2 Pro" }),
    model({ provider: "fal", id: "fal-ai/flux/dev", label: "FLUX.1 dev" }),
    model({ provider: "openai", id: "gpt-image-2", label: "GPT Image 2" }),
    model({ provider: "fal", id: "fal-ai/recraft-v3", label: "Recraft V3" }),
  ]

  it("finds by name, id and provider, every word of the query", () => {
    expect(filterModels(models, "").length).toBe(4)
    expect(filterModels(models, "flux").map((m) => m.id)).toEqual(["black-forest-labs/flux.2-pro", "fal-ai/flux/dev"])
    expect(filterModels(models, "FLUX fal").map((m) => m.id)).toEqual(["fal-ai/flux/dev"])
    expect(filterModels(models, "openai").map((m) => m.id)).toEqual(["gpt-image-2"])
    expect(filterModels(models, "black-forest").map((m) => m.id)).toEqual(["black-forest-labs/flux.2-pro"])
    expect(filterModels(models, "nothing")).toEqual([])
  })

  it("groups under providers in Gora's order and leaves empty providers out", () => {
    expect(groupModels(models).map((group) => [group.name, group.models.map((m) => m.label)])).toEqual([
      ["OpenRouter", ["FLUX.2 Pro"]],
      ["fal.ai", ["FLUX.1 dev", "Recraft V3"]],
      ["OpenAI", ["GPT Image 2"]],
    ])
  })

  it("keeps the remembered model while the catalog has it", () => {
    expect(pickModel(models, "fal:fal-ai/recraft-v3")?.label).toBe("Recraft V3")
    expect(pickModel(models, "fal:gone")?.label).toBe("FLUX.2 Pro")
    expect(pickModel([], "fal:gone")).toBeNull()
  })

  it("hints what a model can take and make", () => {
    expect(capabilityHints(model({ imageInput: "optional" }), ru)).toEqual(["из фото"])
    expect(capabilityHints(model({ kind: "video", imageInput: "required", audio: true }), ru)).toEqual(["только из фото", "со звуком"])
    expect(capabilityHints(model(), ru)).toEqual([])
  })

  it("picks a video model that can start from a picture", () => {
    const videos = [model({ kind: "video", id: "t2v" }), model({ kind: "video", id: "i2v", imageInput: "required" }), model({ kind: "video", id: "both", imageInput: "optional" })]
    expect(videoModelForImage(videos, "openrouter:t2v")?.id).toBe("i2v")
    expect(videoModelForImage(videos, "openrouter:both")?.id).toBe("both")
    expect(videoModelForImage([videos[0]!], null)).toBeNull()
  })
})

describe("the form", () => {
  it("offers only what the model offers", () => {
    expect(studioOffer(model())).toEqual({ images: "none", maxImages: 0, aspectRatios: [], resolutions: [], durations: [], maxCount: 1, audio: false })
    expect(studioOffer(model({ imageInput: "optional", maxInputImages: 20, aspectRatios: ["1:1", "16:9", "1:1"], resolutions: ["1K", "2K"], maxCount: 9, durations: [5], audio: true }))).toEqual({
      images: "optional", maxImages: STUDIO_LIMITS.inputImagesMax, aspectRatios: ["1:1", "16:9"], resolutions: ["1K", "2K"], durations: [], maxCount: STUDIO_LIMITS.countMax, audio: false,
    })
    expect(studioOffer(model({ kind: "video", durations: [8, 4, 0, 500], maxCount: 4, audio: true }))).toMatchObject({ durations: [4, 8], maxCount: 1, audio: true })
    expect(studioOffer(null).maxCount).toBe(1)
  })

  it("drops values the model does not offer and fills the usual defaults", () => {
    const m = model({ aspectRatios: ["9:16", "1:1", "16:9"], resolutions: ["2K", "1K"], maxCount: 2, imageInput: "optional", maxInputImages: 1 })
    expect(normalizeForm(m, form({ aspectRatio: "21:9", resolution: "8K", count: 4, refs: ["a", "b"], duration: 8, audio: true }))).toEqual({
      ...EMPTY_STUDIO_FORM, prompt: "a fox", refs: ["a"], aspectRatio: "1:1", resolution: "1K", duration: null, count: 2, audio: false,
    })
    expect(normalizeForm(m, form({ aspectRatio: "9:16" })).aspectRatio).toBe("9:16")
    expect(normalizeForm(model({ kind: "video", aspectRatios: ["1:1", "16:9"], resolutions: ["480p", "1080p"], durations: [6, 10] }), form())).toMatchObject({ aspectRatio: "16:9", resolution: "480p", duration: 6 })
    expect(normalizeForm(model(), form({ aspectRatio: "1:1", refs: ["a"] }))).toMatchObject({ aspectRatio: null, resolution: null, refs: [] })
  })

  it("says why the button cannot run", () => {
    expect(generateBlocker(null, form())).toBe("no-model")
    expect(generateBlocker(model(), form({ prompt: "   " }))).toBe("no-prompt")
    expect(generateBlocker(model({ imageInput: "required", maxInputImages: 1 }), form())).toBe("needs-image")
    expect(generateBlocker(model({ imageInput: "required", maxInputImages: 1 }), form({ refs: ["a"] }))).toBeNull()
    expect(generateBlocker(model({ imageInput: "optional", maxInputImages: 1 }), form())).toBeNull()
    expect(generateBlocker(model(), form({ prompt: "x".repeat(STUDIO_LIMITS.promptMax + 1) }))).toBe("prompt-too-long")
    expect(generateBlocker(model(), form())).toBeNull()
  })

  it("sends only what the model offers", () => {
    expect(buildGenerateInput(model(), form({ prompt: "  a fox  ", aspectRatio: "1:1", refs: ["a"], duration: 5, audio: true, count: 3 }))).toEqual({
      provider: "openrouter", model: "black-forest-labs/flux.2-pro", kind: "image", prompt: "a fox", inputAssetIds: [], count: 1,
    })
    const video = model({ kind: "video", id: "google/veo-3.1", imageInput: "optional", maxInputImages: 1, aspectRatios: ["16:9", "9:16"], resolutions: ["720p", "1080p"], durations: [4, 8], audio: true })
    expect(buildGenerateInput(video, form({ refs: ["a", "b"], aspectRatio: "9:16", duration: 8, audio: false }))).toEqual({
      provider: "openrouter", model: "google/veo-3.1", kind: "video", prompt: "a fox", inputAssetIds: ["a"], count: 1, aspectRatio: "9:16", resolution: "720p", duration: 8, audio: false,
    })
  })

  it("fills the form back from a generation", () => {
    const g = generation({ prompt: "p", inputAssetIds: ["x"], params: withStudioParamsDefaults({ aspectRatio: "16:9", resolution: null, duration: 8, count: 2, audio: false, seed: 5 }) })
    expect(formFromGeneration(g)).toEqual({ ...EMPTY_STUDIO_FORM, prompt: "p", refs: ["x"], aspectRatio: "16:9", resolution: null, duration: 8, count: 2, audio: false })
    expect(generationModelKey(g)).toBe("openrouter:black-forest-labs/flux.2-pro")
  })
})

describe("errors", () => {
  it("has a line in both languages for every error code", () => {
    for (const code of STUDIO_ERROR_CODES) {
      const key = errorKey(code)
      expect(ru(key), code).not.toBe(key)
      expect(en(key), code).not.toBe(key)
      expect(ru(key), code).toMatch(/[А-Яа-я]/)
      expect(en(key), code).not.toMatch(/[А-Яа-я]/)
    }
    expect(new Set(STUDIO_ERROR_CODES.map((code) => ru(errorKey(code)))).size).toBeGreaterThanOrEqual(STUDIO_ERROR_CODES.length - 1)
  })

  it("says what a speech model refused, in Russian, one line per case", () => {
    expect(errorText({ code: "voice-required" }, ru)).toBe("Модели нужен голос — выберите голос")
    expect(errorText({ code: "speed-unsupported" }, ru)).toBe("Модель не поддерживает скорость")
    expect(errorText({ code: "format-unsupported" }, ru)).toMatch(/формат/)
    expect(errorText({ code: "instructions-unsupported" }, ru)).toMatch(/указания/)
    expect(errorText({ code: "speech-convert-failed" }, ru)).toMatch(/формат/)
  })

  it("maps a code to its text, an unknown one to the general line", () => {
    expect(errorKey("insufficient-credits")).toBe("studio.error.insufficientCredits")
    expect(errorText({ code: "insufficient-credits" }, ru)).toBe("На счёте сервиса не хватает денег")
    expect(errorText({ code: "unauthorized" }, en)).toBe("The service did not accept the key")
    expect(errorKey("something-new")).toBe("studio.error.internal")
    expect(errorText(null, ru)).toBe(ru("studio.error.internal"))
  })
})

describe("a thrown studio call", () => {
  const trpcError = (data: Record<string, unknown>, message = "Incorrect API key provided") => Object.assign(new Error(message), { data, shape: { data } })

  it("takes the server's reason from the tRPC error, wherever the client keeps it", () => {
    expect(studioErrorFrom(trpcError({ code: "PRECONDITION_FAILED", reason: "unauthorized" }))).toEqual({ code: "unauthorized", message: "Incorrect API key provided" })
    expect(studioErrorFrom(Object.assign(new Error("no money"), { shape: { data: { reason: "insufficient-credits" } } })).code).toBe("insufficient-credits")
    expect(studioErrorFrom(Object.assign(new Error("wrapped"), { cause: trpcError({ reason: "unreachable" }) })).code).toBe("unreachable")
  })

  it("falls back to the tRPC code, then to the general line; an unknown reason is not trusted", () => {
    expect(studioErrorFrom(trpcError({ code: "TIMEOUT" })).code).toBe("timeout")
    expect(studioErrorFrom(trpcError({ code: "BAD_REQUEST", reason: "made-up" })).code).toBe("bad-request")
    expect(studioErrorFrom(trpcError({ code: "NOT_FOUND" }, "Generation not found"))).toEqual({ code: "internal", message: "Generation not found" })
    expect(studioErrorFrom(new Error("boom"))).toEqual({ code: "internal", message: "boom" })
    expect(studioErrorFrom(undefined)).toEqual({ code: "internal", message: null })
  })

  it("a toast says the reason in the owner's language first, then the provider's words, cut short", () => {
    expect(failureText(trpcError({ reason: "unauthorized" }), ru)).toBe("Сервис не принял ключ. Incorrect API key provided")
    expect(failureText(undefined, ru)).toBe("Что-то пошло не так")
    const long = failureText(trpcError({ reason: "bad-request" }, "x".repeat(900)), ru)
    expect(long.length).toBeLessThan(260)
    expect(long.endsWith("…")).toBe(true)
  })
})

describe("what Gora cannot count", () => {
  it("says the unit price or that the price is unknown, and nothing when there is an estimate", () => {
    expect(priceNote(model({ price: { unit: "image", usd: 0.04 } }), form(), ru)).toBeNull()
    expect(priceNote(model({ price: null }), form(), ru)).toBe("Цену Gora не знает — смотрите у сервиса.")
    expect(priceNote(model({ price: { unit: "megapixel", usd: 0.03 } }), form(), ru)).toBe("$0.03 / Мп, итог зависит от размера.")
    expect(priceNote(model({ kind: "video", price: { unit: "second", usd: 0.4 }, durations: [] }), form(), ru)).toBe("$0.40 / сек, итог зависит от длительности.")
    expect(priceNote(model({ price: { unit: "image", usd: 0 } }), form(), ru)).toBe("Цену Gora не знает — смотрите у сервиса.")
    expect(priceNote(null, form(), ru)).toBeNull()
    expect(priceNote(model({ price: null }), form(), en)).not.toMatch(/[А-Яа-я]/)
  })
})

describe("running a generation again", () => {
  it("sends the same request, and one the server's schema accepts", () => {
    const video = generation({
      kind: "video", provider: "fal", model: "fal-ai/veo3", prompt: "  a fox runs  ", inputAssetIds: ["aaaaaaaa0001"],
      params: withStudioParamsDefaults({ aspectRatio: "16:9", resolution: "720p", duration: 8, count: 3, audio: true, seed: 42 }),
    })
    const input = inputFromGeneration(video)
    expect(input).toEqual({ provider: "fal", model: "fal-ai/veo3", kind: "video", prompt: "a fox runs", inputAssetIds: ["aaaaaaaa0001"], count: 1, aspectRatio: "16:9", resolution: "720p", duration: 8, audio: true, seed: 42 })
    expect(studioGenerateInput.safeParse(input).success).toBe(true)

    const bare = inputFromGeneration(generation({ params: withStudioParamsDefaults({ aspectRatio: null, resolution: null, duration: null, count: 9, audio: null, seed: null }) }))
    expect(bare).toEqual({ provider: "openrouter", model: "black-forest-labs/flux.2-pro", kind: "image", prompt: "a red fox in the snow", inputAssetIds: [], count: STUDIO_LIMITS.countMax })
    expect(studioGenerateInput.safeParse(bare).success).toBe(true)
  })

  it("a picture as the source of another picture keeps the current photo model when it takes one", () => {
    const plain = model({ id: "plain" })
    const edit = model({ id: "edit", imageInput: "optional", maxInputImages: 1 })
    const other = model({ provider: "openai", id: "gpt-image-2", imageInput: "optional", maxInputImages: 8 })
    expect(imageModelForImage([plain, edit, other], "openai:gpt-image-2")).toBe(other)
    expect(imageModelForImage([plain, edit, other], "openrouter:plain")).toBe(edit)
    expect(imageModelForImage([plain], "openrouter:plain")).toBeNull()
    expect(imageModelForImage([model({ kind: "video", id: "v", imageInput: "required" })], null)).toBeNull()
  })
})

describe("the gallery", () => {
  const at = (day: number, hour: number) => new Date(2026, 10, day, hour).getTime()

  it("makes one tile per result and one card per job without results", () => {
    const tiles = galleryTiles([
      generation({ id: "run", status: "running", outputs: [] }),
      generation({ id: "two", outputs: [{ assetId: "a1", mime: "image/png", bytes: 1, width: null, height: null, durationSec: null }, { assetId: "a2", mime: "image/png", bytes: 1, width: null, height: null, durationSec: null }] }),
      generation({ id: "bad", status: "failed", error: { code: "moderation", message: null }, outputs: [] }),
    ])
    expect(tiles.map((tile) => [tile.key, tile.output?.assetId ?? null])).toEqual([["run", null], ["two:0", "a1"], ["two:1", "a2"], ["bad", null]])
  })

  it("groups by day, newest first, and names the days", () => {
    const merged = mergeGenerations(
      [generation({ id: "c", createdAt: at(27, 14) }), generation({ id: "b", createdAt: at(26, 23), favorite: true })],
      [generation({ id: "b", createdAt: at(26, 23) }), generation({ id: "a", createdAt: at(20, 9) }), generation({ id: "d", createdAt: at(27, 9) })],
    )
    expect(merged.map((g) => g.id)).toEqual(["c", "d", "b", "a"])
    // The fresh copy of a generation wins over the one in an older page.
    expect(merged.find((g) => g.id === "b")?.favorite).toBe(true)
    const days = groupByDay(galleryTiles(merged))
    expect(days.map((day) => day.tiles.map((tile) => tile.generation.id))).toEqual([["c", "d"], ["b"], ["a"]])
    const now = at(27, 18)
    expect(days.map((day) => dayLabel(day.dayStart, now, ru, "ru-RU"))).toEqual(["Сегодня", "Вчера", "20 ноября"])
    expect(dayLabel(new Date(2025, 0, 5).getTime(), now, en, "en-US")).toBe("January 5, 2025")
  })

  it("formats clocks, file names and the parameter line", () => {
    expect(formatClock(0)).toBe("0:00")
    expect(formatClock(42.9)).toBe("0:42")
    expect(formatClock(725)).toBe("12:05")
    expect(formatClock(3723)).toBe("1:02:03")
    const g = generation()
    expect(downloadName(g, g.outputs[0]!, 0)).toBe("gora-studio-20261127-1405.png")
    const many = generation({ kind: "video", outputs: [{ ...g.outputs[0]!, mime: "video/mp4" }, { ...g.outputs[0]!, mime: "application/x-unknown" }] })
    expect(downloadName(many, many.outputs[0]!, 0)).toBe("gora-studio-20261127-1405-1.mp4")
    expect(downloadName(many, many.outputs[1]!, 1)).toBe("gora-studio-20261127-1405-2.mp4")
    expect(paramsLine(generation({ kind: "video", params: withStudioParamsDefaults({ aspectRatio: "16:9", resolution: "1080p", duration: 8, count: 1, audio: true, seed: null }) }), ru)).toBe("16:9 · 1080p · 8 сек · со звуком")
    expect(paramsLine(generation(), ru)).toBe("")
  })

  it("warns softly about a key that does not look like the provider's", () => {
    expect(keyLooksOff("openrouter", "sk-or-v1-abc")).toBe(false)
    expect(keyLooksOff("openrouter", "r8_abc")).toBe(true)
    expect(keyLooksOff("openrouter", "")).toBe(false)
    expect(keyLooksOff("fal", "anything")).toBe(false)
  })
})

describe("«Повторить» on a speech card", () => {
  const speech = (patch = {}) => model({
    provider: "openrouter", id: "assemblyai/assemblyai-tts-1", kind: "audio", audioKind: "speech", label: "AssemblyAI", voices: [{ id: "aai-audrey", label: "aai-audrey", language: null }],
    voiceDefault: "aai-audrey", nativeFormats: ["mp3", "pcm"], formats: ["mp3", "wav"], speed: null, instructions: false, ...patch,
  })
  const failed = generation({
    kind: "audio", model: "assemblyai/assemblyai-tts-1", prompt: "Привет",
    params: withStudioParamsDefaults({ audioKind: "speech", voice: "gone", speed: 1.5, instructions: "calm", format: "wav" }),
  })

  it("drops the speed, the voice and the instructions the model does not take now, and keeps the rest", () => {
    const input = retryInput(failed, speech())
    expect(input).toEqual({ provider: "openrouter", model: "assemblyai/assemblyai-tts-1", kind: "audio", prompt: "Привет", inputAssetIds: [], count: 1, format: "wav" })
    expect(studioGenerateInput.safeParse(input).success).toBe(true)
  })

  it("keeps what the model still offers, and sends the stored request as it was without a model", () => {
    const keep = retryInput(failed, speech({ voices: [{ id: "gone", label: "gone", language: null }], speed: { min: 0.5, max: 2 }, instructions: true }))
    expect(keep).toMatchObject({ voice: "gone", speed: 1.5, instructions: "calm", format: "wav" })
    expect(retryInput(failed, null)).toEqual(inputFromGeneration(failed))
  })
})
