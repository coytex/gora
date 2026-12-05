import { describe, expect, it } from "vitest"
import { createTranslator, type Translate } from "../../../shared/i18n"
import { catalogs } from "../../../shared/i18n/catalogs"
import { STUDIO_LIMITS, studioGenerateInput, withStudioParamsDefaults, type StudioAudioInput, type StudioVoice } from "../../../shared/studio"
import {
  audioInputMime, audioOffer, buildGenerateInput, downloadName, EMPTY_STUDIO_FORM, engineBlockReason, estimateLabel, etaLabel, formFromGeneration, galleryTiles,
  generateBlocker, groupModels, inputFromGeneration, isOpenableTile, languageName, localBadges, normalizeForm, paramsLine, priceNote, promptLimit,
  speechFormFromTranscript, speechPartCount, transcribeFormFrom, transcribeOffer, voiceGroups,
} from "./studio-model"
import { generation, model } from "./studio-test-fixtures"

const translate = createTranslator(catalogs)
const ru: Translate = (key, params) => translate("ru", key, params)
const en: Translate = (key, params) => translate("en", key, params)
const form = (patch = {}) => ({ ...EMPTY_STUDIO_FORM, prompt: "hello", ...patch })

const voices: StudioVoice[] = [
  { id: "irina", label: "Ирина", language: "ru", gender: "f" },
  { id: "denis", label: "Денис", language: "ru", gender: "m" },
  { id: "ryan", label: "Ryan", language: "en", gender: "m" },
]
const speech = (patch = {}) => model({
  provider: "local-server", id: "piper", kind: "audio", audioKind: "speech", label: "Piper", voices, languages: ["ru", "en"], textMax: 1000, formats: ["wav", "mp3"],
  speed: { min: 0.5, max: 2 }, instructions: false, price: { unit: "free", usd: 0 }, free: true,
  local: { engine: "speaches", target: "server", lane: "light", expectedSeconds: 20, realTimeFactor: 5, license: "CC0", commercialOk: true, measured: true },
  ...patch,
})
const music = (patch = {}) => model({ kind: "audio", audioKind: "music", id: "m1", label: "Music", lyrics: true, instrumental: true, instructions: true, durationMax: 120, formats: ["mp3"], price: { unit: "second", usd: 0.01 }, ...patch })
const sfx = (patch = {}) => model({ kind: "audio", audioKind: "sfx", id: "s1", label: "SFX", durationMax: 22, price: { unit: "second", usd: 0.02 }, ...patch })
const whisper = (patch = {}) => model({ provider: "local-server", id: "whisper", kind: "transcript", label: "Whisper", audioInput: "required", timestamps: ["segments", "words"], diarize: true, price: { unit: "minute", usd: 0.006 }, ...patch })
const input = (patch: Partial<StudioAudioInput> = {}): StudioAudioInput => ({ assetId: "in1", mime: "audio/mpeg", bytes: 1_000_000, durationSec: 120, hasVideo: false, ...patch })

describe("what a sound model offers", () => {
  it("offers voices, languages, speeds and formats of a speech model, and nothing a music model has", () => {
    expect(audioOffer(speech())).toMatchObject({ audioKind: "speech", languages: ["ru", "en"], speeds: [0.75, 1, 1.25, 1.5, 2], formats: ["mp3", "wav"], durations: [], lyrics: false })
    expect(audioOffer(speech()).voices).toHaveLength(3)
    expect(audioOffer(music())).toMatchObject({ audioKind: "music", voices: [], speeds: [], lyrics: true, instrumental: true, instructions: true, durations: [15, 30, 60, 120] })
    expect(audioOffer(model())).toMatchObject({ audioKind: null, voices: [], durations: [] })
    expect(audioOffer(null).audioKind).toBeNull()
  })

  it("caps lengths by the model and the kind of sound, and offers none when the model gives no cap", () => {
    expect(audioOffer(sfx()).durations).toEqual([2, 5, 10, 20])
    expect(audioOffer(sfx({ durationMax: 1000 })).durations).toEqual([2, 5, 10, 20, 30])
    expect(audioOffer(sfx({ durationMax: 1 })).durations).toEqual([1])
    expect(audioOffer(music({ durationMax: null })).durations).toEqual([])
  })

  it("groups voices by language in the order given", () => {
    expect(voiceGroups(voices).map((group) => [group.language, group.voices.map((voice) => voice.id)])).toEqual([["ru", ["irina", "denis"]], ["en", ["ryan"]]])
    expect(voiceGroups([{ id: "a", label: "A", language: null }])[0]!.language).toBeNull()
  })

  it("offers the model's languages for a transcript, else the common ones, and a timestamps choice only if the model gives times", () => {
    expect(transcribeOffer(whisper())).toMatchObject({ timestamps: ["none", "segments", "words"], diarize: true })
    expect(transcribeOffer(whisper()).languages).toContain("ru")
    expect(transcribeOffer(whisper({ languages: ["ru"], timestamps: [], diarize: false }))).toEqual({ languages: ["ru"], timestamps: [], diarize: false })
    expect(transcribeOffer(model())).toEqual({ languages: [], timestamps: [], diarize: false })
  })

  it("names languages in the owner's language", () => {
    expect(languageName("ru", "en-US")).toBe("Russian")
    expect(languageName("ru", "ru-RU")).toBe("русский")
  })
})

describe("the sound form", () => {
  it("picks a voice the model has, the one of the chosen language first", () => {
    expect(normalizeForm(speech(), form({ voice: "ghost", language: "en" })).voice).toBe("ryan")
    expect(normalizeForm(speech(), form({ voice: "denis", language: "en" })).voice).toBe("denis")
    expect(normalizeForm(speech(), form()).voice).toBe("irina")
  })

  it("keeps only what the model takes", () => {
    const n = normalizeForm(speech(), form({ language: "de", speed: 3, format: "flac", instructions: "calm", lyrics: "la", instrumental: true, duration: 30, timestamps: "words", diarize: true, inputAudio: input() }))
    expect(n).toMatchObject({ language: null, speed: 1, format: "mp3", instructions: "", lyrics: "", instrumental: false, duration: null, timestamps: null, diarize: false, inputAudio: null })
    const m = normalizeForm(music(), form({ instrumental: true, lyrics: "la la" }))
    expect(m).toMatchObject({ instrumental: true, lyrics: "", duration: 30 })
    expect(normalizeForm(music(), form({ instrumental: false, lyrics: "la la" })).lyrics).toBe("la la")
    expect(normalizeForm(sfx(), form()).duration).toBe(5)
  })

  it("sends the request of a speech model", () => {
    expect(buildGenerateInput(speech(), form({ prompt: "  Привет  ", voice: "denis", language: "ru", speed: 1.25, format: "wav" }))).toEqual({
      provider: "local-server", model: "piper", kind: "audio", prompt: "Привет", inputAssetIds: [], count: 1, voice: "denis", language: "ru", speed: 1.25, format: "wav",
    })
    // The usual speed is not sent.
    expect(buildGenerateInput(speech(), form({ speed: 1 }))).not.toHaveProperty("speed")
  })

  it("sends the request of a music and a sound-effect model, and the server accepts both", () => {
    const m = buildGenerateInput(music(), form({ prompt: "calm piano", lyrics: " la la ", instructions: "slow", duration: 60 }))
    expect(m).toEqual({ provider: "openrouter", model: "m1", kind: "audio", prompt: "calm piano", inputAssetIds: [], count: 1, duration: 60, instructions: "slow", lyrics: "la la", instrumental: false, format: "mp3" })
    expect(studioGenerateInput.safeParse(m).success).toBe(true)
    const s = buildGenerateInput(sfx(), form({ prompt: "rain", duration: 10 }))
    expect(s).toMatchObject({ kind: "audio", duration: 10 })
    expect(s).not.toHaveProperty("voice")
    expect(studioGenerateInput.safeParse(s).success).toBe(true)
    expect(studioGenerateInput.safeParse(buildGenerateInput(speech(), form())).success).toBe(true)
  })

  it("sends the request of a transcript", () => {
    const sent = buildGenerateInput(whisper(), form({ prompt: " names: Ivan ", inputAudio: input(), language: "ru", timestamps: "words", diarize: true }))
    expect(sent).toEqual({ provider: "local-server", model: "whisper", kind: "transcript", prompt: "names: Ivan", inputAssetIds: [], count: 1, inputAudioAssetId: "in1", language: "ru", timestamps: "words", diarize: true })
    expect(studioGenerateInput.safeParse(sent).success).toBe(true)
    // Defaults: segments when offered, detection when no language is chosen, no diarization.
    expect(buildGenerateInput(whisper(), form({ prompt: "", inputAudio: input() }))).toMatchObject({ timestamps: "segments", prompt: "" })
    expect(buildGenerateInput(whisper(), form({ prompt: "", inputAudio: input() }))).not.toHaveProperty("language")
    expect(buildGenerateInput(whisper({ timestamps: [], diarize: false }), form({ inputAudio: input() }))).not.toHaveProperty("timestamps")
  })

  it("says why a sound or a transcript cannot start", () => {
    expect(generateBlocker(speech(), form({ prompt: " " }))).toBe("no-prompt")
    expect(generateBlocker(speech({ textTotalMax: 50 }), form({ prompt: "x".repeat(51) }))).toBe("prompt-too-long")
    expect(generateBlocker(speech(), form({ prompt: "x".repeat(STUDIO_LIMITS.speechTextMax) }))).toBeNull()
    expect(generateBlocker(music(), form({ prompt: "x".repeat(STUDIO_LIMITS.promptMax + 1) }))).toBe("prompt-too-long")
    expect(generateBlocker(whisper(), form({ prompt: "" }))).toBe("needs-audio")
    expect(generateBlocker(whisper(), form({ prompt: "", inputAudio: input() }))).toBeNull()
    expect(generateBlocker(whisper(), form({ prompt: "", inputAudio: input({ durationSec: STUDIO_LIMITS.inputMediaSecondsMax + 1 }) }))).toBe("input-too-long")
    expect(generateBlocker(whisper(), form({ prompt: "x".repeat(STUDIO_LIMITS.transcriptPromptMax + 1), inputAudio: input() }))).toBe("prompt-too-long")
    expect(promptLimit(speech({ textTotalMax: 7 }))).toBe(7)
    expect(promptLimit(whisper())).toBe(STUDIO_LIMITS.transcriptPromptMax)
  })

  it("counts the parts a long text is cut into", () => {
    expect(speechPartCount(speech(), "x".repeat(1000))).toBe(1)
    expect(speechPartCount(speech(), "x".repeat(2500))).toBe(3)
    expect(speechPartCount(speech({ textMax: null }), "x".repeat(2500))).toBe(1)
  })
})

describe("prices and local models", () => {
  it("is exactly nothing for a free local model, and says so under the button", () => {
    expect(estimateLabel(speech(), form())).toBeNull()
    expect(priceNote(speech(), form(), ru)).toBe("Бесплатно — считается на сервере Gora")
    expect(priceNote(speech({ local: null }), form(), ru)).toBeNull()
  })

  it("estimates speech by characters and a transcript by the length of the recording", () => {
    const paid = speech({ provider: "openai", local: null, free: false, price: { unit: "kchars", usd: 0.015 } })
    expect(estimateLabel(paid, form({ prompt: "x".repeat(2000) }))).toBe("≈ $0.03")
    expect(estimateLabel(whisper({ price: { unit: "minute", usd: 0.006 } }), form({ inputAudio: input({ durationSec: 600 }) }))).toBe("≈ $0.06")
    expect(estimateLabel(whisper({ price: { unit: "minute", usd: 0.006 } }), form())).toBeNull()
    expect(priceNote(whisper({ price: { unit: "minute", usd: 0.006 } }), form(), en)).toBe("$0.006 / min, the total depends on the recording length.")
    expect(priceNote(paid, form({ prompt: "" }), en)).toBe("$0.015 / 1K characters, the total depends on the text length.")
  })

  it("estimates music and effects by the second", () => {
    expect(estimateLabel(music(), form({ duration: 60 }))).toBe("≈ $0.60")
  })

  it("shows the wait, the slow lane and the licence caveat of a local model", () => {
    expect(localBadges(speech(), ru)).toEqual({ eta: "≈ 20 сек", slow: false, personalOnly: false })
    expect(localBadges(speech({ local: { ...speech().local!, lane: "heavy", commercialOk: null, expectedSeconds: 240 } }), ru)).toEqual({ eta: "≈ 4 мин", slow: true, personalOnly: true })
    expect(localBadges(model(), ru)).toBeNull()
    expect(etaLabel(8, en)).toBe("≈ 10 s")
    expect(etaLabel(2, en)).toBe("≈ 5 s")
    expect(etaLabel(100, en)).toBe("≈ 2 min")
  })

  it("names the groups of local providers and keeps a group for an engine that is not set up", () => {
    expect(groupModels([speech()], ru).map((group) => group.name)).toEqual(["Сервер Gora"])
    expect(groupModels([model()], ru, ["local-server"]).map((group) => [group.provider, group.models.length])).toEqual([["openrouter", 1], ["local-server", 0]])
    expect(groupModels([speech()]).map((group) => group.name)).toEqual(["Gora server"])
  })

  it("blocks a model only while its engine cannot take a job", () => {
    expect(["absent", "installing", "error", "offline", "unavailable"].map((state) => engineBlockReason(state as never))).toEqual(["absent", "installing", "error", "offline", "unavailable"])
    expect(["ready", "stopped", "starting", null, undefined].map((state) => engineBlockReason(state as never))).toEqual([null, null, null, null, null])
  })
})

describe("repeating and handing over", () => {
  const speechRow = generation({
    kind: "audio", prompt: "text", outputs: [{ assetId: "snd1", mime: "audio/mpeg", bytes: 5000, width: null, height: null, durationSec: 12 }],
    params: withStudioParamsDefaults({ audioKind: "speech", voice: "denis", language: "ru", speed: 1.5, format: "mp3", duration: 12 }),
  })

  it("repeats an audio request as it was made", () => {
    expect(inputFromGeneration(speechRow)).toEqual({ provider: "openrouter", model: "black-forest-labs/flux.2-pro", kind: "audio", prompt: "text", inputAssetIds: [], count: 1, duration: 12, voice: "denis", language: "ru", speed: 1.5, format: "mp3" })
    const row = generation({ kind: "transcript", prompt: "", params: withStudioParamsDefaults({ inputAudioAssetId: "in1", inputSeconds: 90, language: "en", timestamps: "words", diarize: true }), outputs: [] })
    const again = inputFromGeneration(row)
    expect(again).toMatchObject({ kind: "transcript", inputAudioAssetId: "in1", language: "en", timestamps: "words", diarize: true })
    expect(studioGenerateInput.safeParse(again).success).toBe(true)
    expect(studioGenerateInput.safeParse(inputFromGeneration(speechRow)).success).toBe(true)
  })

  it("brings an audio generation back into the form", () => {
    expect(formFromGeneration(speechRow)).toMatchObject({ audioKind: "speech", voice: "denis", language: "ru", speed: 1.5, format: "mp3", duration: 12, inputAudio: null })
    const row = generation({ kind: "transcript", params: withStudioParamsDefaults({ inputAudioAssetId: "in1", inputSeconds: 90 }) })
    expect(formFromGeneration(row).inputAudio).toEqual({ assetId: "in1", mime: "", bytes: 0, durationSec: 90, hasVideo: false })
  })

  it("hands a speech result to the transcript form and a transcript to the speech form", () => {
    expect(transcribeFormFrom(speechRow.outputs[0]!, speechRow)).toEqual({ inputAudio: { assetId: "snd1", mime: "audio/mpeg", bytes: 5000, durationSec: 12, hasVideo: false }, language: "ru", prompt: "" })
    const transcript = generation({ kind: "transcript", transcript: { language: "en", durationSec: 5, text: "  hello world  ", segments: [], words: null, truncated: false } })
    expect(speechFormFromTranscript(transcript, 100)).toEqual({ audioKind: "speech", prompt: "hello world", language: "en" })
    expect(speechFormFromTranscript(transcript, 5)).toMatchObject({ prompt: "hello" })
    expect(speechFormFromTranscript(generation({ kind: "transcript" }), 100)).toBeNull()
  })
})

describe("tiles, names and lines", () => {
  it("opens a finished transcript although it has no file", () => {
    const done = generation({ id: "t1", kind: "transcript", outputs: [] })
    const running = generation({ id: "t2", kind: "transcript", status: "running", outputs: [] })
    const [doneTile, runningTile, imageTile] = galleryTiles([done, running, generation({ id: "i1" })])
    expect([doneTile, runningTile, imageTile].map((tile) => isOpenableTile(tile!))).toEqual([true, false, true])
  })

  it("names a downloaded sound or transcript by its type", () => {
    const g = generation({ kind: "audio", createdAt: new Date(2026, 10, 27, 14, 5).getTime() })
    expect(downloadName(g, { mime: "audio/mpeg" }, 0)).toBe("gora-studio-20261127-1405.mp3")
    expect(downloadName(g, { mime: "audio/wav" }, 0)).toMatch(/\.wav$/)
    expect(downloadName(g, { mime: "audio/x-unknown" }, 0)).toMatch(/\.mp3$/)
    expect(downloadName(generation({ kind: "transcript" }), { mime: "application/x-subrip" }, 0)).toMatch(/\.srt$/)
  })

  it("describes the parameters of a sound and a transcript", () => {
    expect(paramsLine({ kind: "audio", params: withStudioParamsDefaults({ voice: "denis", speed: 1.5, language: "ru", format: "wav", duration: 12 }) }, ru)).toBe("12 сек · denis · ×1.5 · ru · WAV")
    expect(paramsLine({ kind: "transcript", params: withStudioParamsDefaults({ language: "ru", timestamps: "words", diarize: true }) }, ru)).toBe("ru · По словам · по голосам")
    expect(paramsLine({ kind: "transcript", params: withStudioParamsDefaults({ timestamps: "none" }) }, ru)).toBe("")
  })

  it("knows a recording by its type or, when the Mac gave none, its extension", () => {
    expect(audioInputMime({ name: "a.mp3", type: "audio/mpeg" })).toBe("audio/mpeg")
    expect(audioInputMime({ name: "a.M4A", type: "" })).toBe("audio/mp4")
    expect(audioInputMime({ name: "a.mov", type: "" })).toBe("video/quicktime")
    expect(audioInputMime({ name: "a.pdf", type: "application/pdf" })).toBeNull()
    expect(audioInputMime({ name: "noext", type: "" })).toBeNull()
  })
})
