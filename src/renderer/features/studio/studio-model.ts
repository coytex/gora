/**
 * Студия, the logic without React: prices, the model list, what a model offers, the request built from the form,
 * the gallery's tiles and days. Everything here is pure, so the page only draws what these functions return.
 */
import {
  estimateStudioCost,
  isStudioFree,
  STUDIO_AUDIO_INPUT_MIMES,
  STUDIO_ERROR_CODES,
  STUDIO_LIMITS,
  STUDIO_KINDS,
  STUDIO_CUSTOM_PREFIX,
  isCustomStudioProvider,
  studioPresetOf,
  STUDIO_PROVIDER_PRESETS,
  STUDIO_PROVIDERS,
  type StudioAudioFormat,
  type StudioAudioInput,
  type StudioAudioKind,
  type StudioError,
  type StudioErrorCode,
  type StudioGenerateInput,
  type StudioGeneration,
  type StudioKind,
  type StudioModel,
  type StudioOutput,
  type StudioEngineState,
  type StudioProviderId,
  type StudioTimestamps,
  type StudioVoice,
} from "../../../shared/studio"
import type { Translate } from "../../../shared/i18n"

export const studioAssetUrl = (assetId: string): string => `gora-asset://${assetId}`
export const modelKey = (model: Pick<StudioModel, "provider" | "id">): string => `${model.provider}:${model.id}`
/** The key of the model a generation was made with (its own `id` is the generation's). */
export const generationModelKey = (generation: Pick<StudioGeneration, "provider" | "model">): string => `${generation.provider}:${generation.model}`

/** Reference images the owner may upload (studio.addInput takes exactly these). */
export const STUDIO_INPUT_MIMES = ["image/png", "image/jpeg", "image/webp"] as const
export type StudioInputMime = (typeof STUDIO_INPUT_MIMES)[number]
export const isStudioInputMime = (mime: string): mime is StudioInputMime => (STUDIO_INPUT_MIMES as readonly string[]).includes(mime)

/** Recordings and videos a transcript takes (the picker's `accept`, and the check before an upload starts). */
export const isStudioAudioInputMime = (mime: string): boolean => (STUDIO_AUDIO_INPUT_MIMES as readonly string[]).includes(mime.toLowerCase())
const AUDIO_EXTENSION_MIMES: Record<string, string> = {
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/opus", flac: "audio/flac",
  weba: "audio/webm", webm: "video/webm", mp4: "video/mp4", mov: "video/quicktime",
}
/** The mime of a dropped file: the browser's when it knows one, else a guess from the extension (macOS often gives none for m4a, flac, opus). */
export function audioInputMime(file: Pick<File, "name" | "type">): string | null {
  const given = file.type.toLowerCase()
  if (given && isStudioAudioInputMime(given)) return given
  const extension = file.name.split(".").pop()?.toLowerCase() ?? ""
  return AUDIO_EXTENSION_MIMES[extension] ?? null
}

// ── Money ────────────────────────────────────────────────────────────────

/** "$3.40", "$0.04", "$0.045", "$0.003": two decimals, more only while the sum is too small for them. */
export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0"
  if (usd < 0.0001) return "<$0.0001"
  const digits = usd >= 0.1 ? 2 : usd >= 0.01 ? 3 : 4
  const fixed = usd.toFixed(digits)
  const [whole, fraction = ""] = fixed.split(".")
  const trimmed = fraction.replace(/0+$/, "").padEnd(2, "0")
  return `$${whole}.${trimmed}`
}

/** «$0.04 / фото», «$0.40 / сек»; null when the provider gives no price. */
export function priceLabel(model: Pick<StudioModel, "price">, t: Translate): string | null {
  if (!model.price) return null
  const label = t(`studio.price.${model.price.unit}`, { price: formatUsd(model.price.usd) })
  // A price an agent declared for its own provider, not confirmed by the owner yet.
  return model.price.unverified ? `${label} · ${t("studio.customProviders.declared")}` : label
}

/** Small hints under a model's name: what it can take and make. */
export function capabilityHints(model: Pick<StudioModel, "imageInput" | "audio" | "kind">, t: Translate): string[] {
  const hints: string[] = []
  if (model.imageInput === "optional") hints.push(t("studio.hint.fromImage"))
  if (model.imageInput === "required") hints.push(t("studio.hint.imageOnly"))
  if (model.kind === "video" && model.audio) hints.push(t("studio.hint.audio"))
  return hints
}

const ETA_ROUNDING = [[90, 5], [600, 30], [Infinity, 60]] as const

/** «≈ 2 мин», «≈ 40 сек»: a rough wait, rounded so a guess does not look exact. */
export function etaLabel(seconds: number, t: Translate): string {
  const step = ETA_ROUNDING.find(([limit]) => seconds < limit)![1]
  const rounded = Math.max(step, Math.round(seconds / step) * step)
  return rounded < 90 ? t("studioAudio.eta.seconds", { count: rounded }) : t("studioAudio.eta.minutes", { count: Math.round(rounded / 60) })
}

/**
 * What a local model adds to its row: where it runs, how long it takes, the licence caveat. Empty for cloud models.
 * «Только для личного использования» is shown unless the licence is known to allow commercial use.
 */
export function localBadges(model: Pick<StudioModel, "local" | "kind">, t: Translate): { eta: string | null; slow: boolean; personalOnly: boolean } | null {
  const info = model.local
  if (!info) return null
  const wait = info.expectedSeconds
  return {
    eta: wait && wait > 0 ? etaLabel(wait, t) : null,
    slow: info.lane === "heavy",
    personalOnly: info.commercialOk !== true,
  }
}

// ── The model list ───────────────────────────────────────────────────────

/** Every word of the query must be in the model's name, id or provider. */
export function filterModels(models: readonly StudioModel[], query: string, labels?: ProviderLabels): StudioModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...models]
  return models.filter((model) => {
    const haystack = `${model.label} ${model.id} ${providerName(model.provider, undefined, labels)}`.toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

/** Names of custom providers by provider id, from studio.providers. */
export type ProviderLabels = Readonly<Record<string, string>>

export interface StudioModelGroup { provider: StudioProviderId; name: string; models: StudioModel[] }

/** A group's name: the cloud provider's own, «Сервер Gora» / «Этот Mac» for the local ones (given `t`). */
export function providerName(provider: StudioProviderId, t?: Translate, labels?: ProviderLabels): string {
  const preset = studioPresetOf(provider)
  if (t && preset?.family === "local") return t(preset.target === "mac" ? "studio.local.mac" : "studio.local.server")
  // A custom provider (added by an agent or by hand) has no preset: its name is the label it was given.
  return preset?.name ?? labels?.[provider] ?? (isCustomStudioProvider(provider) ? provider.slice(STUDIO_CUSTOM_PREFIX.length) : provider)
}

/**
 * Models under their provider, providers in Gora's order; the provider's own order inside. With `keep` a provider whose
 * models are none still gets its (empty) group, so a local engine that is not set up can say so.
 */
export function groupModels(models: readonly StudioModel[], t?: Translate, keep: readonly StudioProviderId[] = [], labels?: ProviderLabels): StudioModelGroup[] {
  const builtin = STUDIO_PROVIDERS
    .map((provider) => ({ provider, name: providerName(provider, t, labels), models: models.filter((model) => model.provider === provider) }))
    .filter((group) => group.models.length > 0 || keep.includes(group.provider))
  // Custom providers follow the built-in ones, in the order their models first appear.
  const custom = [...new Set(models.map((model) => model.provider).filter(isCustomStudioProvider))]
    .map((provider) => ({ provider: provider as StudioProviderId, name: providerName(provider, t, labels), models: models.filter((model) => model.provider === provider) }))
  return [...builtin, ...custom]
}

/** The engine states of the local providers, as `studio.providers` reports them. */
export type StudioEngineStates = Partial<Record<StudioProviderId, StudioEngineState | null | undefined>>

/**
 * Why a local provider's models cannot be picked right now; null when they can (a stopped engine starts on its own when
 * a job needs it). The text is a language-pack key of studioAudio.engine.
 */
export function engineBlockReason(state: StudioEngineState | null | undefined): "absent" | "installing" | "error" | "offline" | "unavailable" | null {
  switch (state) {
    case "absent": return "absent"
    case "installing": return "installing"
    case "error": return "error"
    case "offline": return "offline"
    case "unavailable": return "unavailable"
    default: return null
  }
}

/** The model to show: the remembered one while the catalog still has it, else the first. */
export function pickModel(models: readonly StudioModel[], key: string | null | undefined): StudioModel | null {
  return models.find((model) => modelKey(model) === key) ?? models[0] ?? null
}

// ── The form ─────────────────────────────────────────────────────────────

export interface StudioFormState {
  prompt: string
  /** Asset ids of the reference images, in the owner's order. */
  refs: string[]
  aspectRatio: string | null
  resolution: string | null
  /** Video: the model's lengths. Music and sound: the wanted length. Seconds. */
  duration: number | null
  count: number
  audio: boolean
  /** Sound: which kind the form makes (speech, music, sound effect); the model list is that kind's. */
  audioKind: StudioAudioKind
  voice: string | null
  /** Speech and transcript: a language code; null is "the model decides" (a transcript: detect). */
  language: string | null
  speed: number | null
  instructions: string
  lyrics: string
  instrumental: boolean
  format: StudioAudioFormat | null
  timestamps: StudioTimestamps | null
  diarize: boolean
  /** Transcript: the uploaded recording. */
  inputAudio: StudioAudioInput | null
}

export const EMPTY_STUDIO_FORM: StudioFormState = {
  prompt: "", refs: [], aspectRatio: null, resolution: null, duration: null, count: 1, audio: true,
  audioKind: "speech", voice: null, language: null, speed: null, instructions: "", lyrics: "", instrumental: false, format: null,
  timestamps: null, diarize: false, inputAudio: null,
}

/** What the model lets the owner choose. A control is drawn only when its list here is not empty. */
export interface StudioOffer {
  images: "none" | "optional" | "required"
  maxImages: number
  aspectRatios: string[]
  resolutions: string[]
  durations: number[]
  maxCount: number
  audio: boolean
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function studioOffer(model: StudioModel | null): StudioOffer {
  if (!model) return { images: "none", maxImages: 0, aspectRatios: [], resolutions: [], durations: [], maxCount: 1, audio: false }
  const video = model.kind === "video"
  const image = model.kind === "image"
  return {
    images: model.imageInput,
    maxImages: model.imageInput === "none" ? 0 : clamp(Math.floor(model.maxInputImages) || 1, 1, STUDIO_LIMITS.inputImagesMax),
    aspectRatios: [...new Set(model.aspectRatios ?? [])],
    resolutions: [...new Set(model.resolutions ?? [])],
    durations: video ? [...new Set((model.durations ?? []).filter((s) => Number.isInteger(s) && s >= 1 && s <= STUDIO_LIMITS.durationMax))].sort((a, b) => a - b) : [],
    maxCount: image ? clamp(Math.floor(model.maxCount) || 1, 1, STUDIO_LIMITS.countMax) : 1,
    audio: video && model.audio === true,
  }
}

// ── Sound: what a speech, music or sound-effect model offers ─────────────

const MUSIC_DURATIONS = [15, 30, 60, 120, 180, 300, 600]
const SFX_DURATIONS = [2, 5, 10, 20, 30]
const SPEEDS = [0.75, 1, 1.25, 1.5, 2]
const FORMAT_ORDER: readonly StudioAudioFormat[] = ["mp3", "wav", "ogg", "flac"]
/** Languages Whisper-like models are usually asked for; used when a model lists none ("any"). */
export const COMMON_LANGUAGES = ["ru", "en", "uk", "de", "fr", "es", "it", "pt", "pl", "tr", "zh", "ja", "ko", "ar"] as const

export interface StudioAudioOffer {
  audioKind: StudioAudioKind | null
  voices: StudioVoice[]
  /** Speech languages to choose from; one or none means the voice decides. */
  languages: string[]
  speeds: number[]
  instructions: boolean
  lyrics: boolean
  instrumental: boolean
  formats: StudioAudioFormat[]
  /** Music and sound: the lengths offered, seconds; empty when the model takes no length. */
  durations: number[]
}

export function audioOffer(model: StudioModel | null): StudioAudioOffer {
  const none: StudioAudioOffer = { audioKind: null, voices: [], languages: [], speeds: [], instructions: false, lyrics: false, instrumental: false, formats: [], durations: [] }
  if (!model || model.kind !== "audio") return none
  const audioKind = model.audioKind
  const speech = audioKind === "speech"
  const range = model.speed
  const speeds = speech && range ? SPEEDS.filter((value) => value >= range.min && value <= range.max) : []
  const cap = Math.min(model.durationMax ?? Infinity, audioKind === "sfx" ? STUDIO_LIMITS.sfxDurationMax : STUDIO_LIMITS.audioDurationMax)
  const lengths = audioKind === "sfx" ? SFX_DURATIONS : MUSIC_DURATIONS
  const fitting = lengths.filter((value) => value <= cap)
  const durations = !speech && model.durationMax !== null && Number.isFinite(cap) ? (fitting.length > 0 ? fitting : [Math.max(1, Math.floor(cap))]) : []
  return {
    audioKind,
    voices: speech ? model.voices : [],
    languages: speech ? [...new Set(model.languages)] : [],
    speeds: speeds.length >= 2 ? speeds : [],
    instructions: model.instructions,
    lyrics: audioKind === "music" && model.lyrics,
    instrumental: audioKind === "music" && model.instrumental,
    formats: FORMAT_ORDER.filter((format) => model.formats.includes(format)),
    durations,
  }
}

/** The model does not make this file format itself: Gora converts the sound on the server (speech models with a known native format). */
export function convertsFormat(model: StudioModel | null, format: StudioAudioFormat | null): boolean {
  return Boolean(model && model.kind === "audio" && model.audioKind === "speech" && format && model.nativeFormats.length > 0 && !model.nativeFormats.includes(format))
}

export interface StudioTranscribeOffer {
  /** Languages to pick from (the model's own list, else the common ones); the first choice is always "detect". */
  languages: string[]
  timestamps: StudioTimestamps[]
  diarize: boolean
}

export function transcribeOffer(model: StudioModel | null): StudioTranscribeOffer {
  if (!model || model.kind !== "transcript") return { languages: [], timestamps: [], diarize: false }
  const listed = [...new Set(model.languages)]
  return {
    languages: listed.length > 0 ? listed : [...COMMON_LANGUAGES],
    timestamps: model.timestamps.length > 0 ? (["none", ...new Set(model.timestamps)] as StudioTimestamps[]) : [],
    diarize: model.diarize,
  }
}

/** The label of each timestamps choice. */
export const TIMESTAMP_KEYS = { none: "studioAudio.timestamps.none", segments: "studioAudio.timestamps.segments", words: "studioAudio.timestamps.words" } as const satisfies Record<StudioTimestamps, string>

/** Voices by language, in the order the model lists them: the select draws one group per language. */
export function voiceGroups(voices: readonly StudioVoice[]): { language: string | null; voices: StudioVoice[] }[] {
  const groups: { language: string | null; voices: StudioVoice[] }[] = []
  for (const voice of voices) {
    const group = groups.find((item) => item.language === (voice.language ?? null))
    if (group) group.voices.push(voice)
    else groups.push({ language: voice.language ?? null, voices: [voice] })
  }
  return groups
}

/** A language code as a name in the UI language: «русский», «English». Falls back to the code. */
export function languageName(code: string, intlLocale: string): string {
  try { return new Intl.DisplayNames([intlLocale], { type: "language" }).of(code) ?? code } catch { return code }
}

/** The number of requests a speech text is cut into (the server splits at sentences, so this is the least it makes). */
export function speechPartCount(model: Pick<StudioModel, "textMax"> | null, text: string): number {
  const max = model?.textMax
  const length = text.trim().length
  return max && max > 0 && length > max ? Math.ceil(length / max) : 1
}

/** How long a text or a context line may be for this model, in characters (a recording's length is checked in generateBlocker). */
export function promptLimit(model: StudioModel | null): number {
  if (model?.kind === "audio") return model.audioKind === "speech" ? model.textTotalMax ?? STUDIO_LIMITS.speechTextMax : STUDIO_LIMITS.promptMax
  if (model?.kind === "transcript") return STUDIO_LIMITS.transcriptPromptMax
  return STUDIO_LIMITS.promptMax
}

const preferred = <T,>(offered: readonly T[], current: T | null, favourites: readonly T[]): T | null => {
  if (offered.length === 0) return null
  if (current !== null && offered.includes(current)) return current
  return favourites.find((value) => offered.includes(value)) ?? offered[0]!
}

/** The form as the chosen model can take it: values it does not offer are dropped, missing ones get a usual default. */
export function normalizeForm(model: StudioModel | null, form: StudioFormState): StudioFormState {
  const offer = studioOffer(model)
  const video = model?.kind === "video"
  const sound = audioOffer(model)
  const hear = transcribeOffer(model)
  const speech = sound.audioKind === "speech"
  const voice = sound.voices.length === 0 ? null
    : sound.voices.find((item) => item.id === form.voice)?.id
      ?? sound.voices.find((item) => form.language && item.language === form.language)?.id
      ?? sound.voices[0]!.id
  return {
    prompt: form.prompt,
    refs: form.refs.slice(0, offer.maxImages),
    aspectRatio: preferred(offer.aspectRatios, form.aspectRatio, video ? ["16:9"] : ["1:1"]),
    resolution: preferred(offer.resolutions, form.resolution, video ? ["720p"] : ["1K", "1024x1024"]),
    duration: sound.audioKind ? preferred(sound.durations, form.duration, [sound.audioKind === "sfx" ? 5 : 30]) : preferred(offer.durations, form.duration, []),
    count: clamp(Math.floor(form.count) || 1, 1, offer.maxCount),
    audio: offer.audio ? form.audio : false,
    audioKind: model?.kind === "audio" && model.audioKind ? model.audioKind : form.audioKind,
    voice,
    language: speech
      ? (sound.languages.length > 1 && form.language && sound.languages.includes(form.language) ? form.language : null)
      : hear.languages.length > 0 && form.language && hear.languages.includes(form.language) ? form.language : null,
    speed: sound.speeds.length > 0 ? (form.speed !== null && sound.speeds.includes(form.speed) ? form.speed : 1) : null,
    instructions: sound.instructions ? form.instructions : "",
    lyrics: sound.lyrics && !(sound.instrumental && form.instrumental) ? form.lyrics : "",
    instrumental: sound.instrumental ? form.instrumental : false,
    format: sound.formats.length > 0 ? preferred(sound.formats, form.format, ["mp3"]) : null,
    timestamps: hear.timestamps.length > 0 ? preferred(hear.timestamps, form.timestamps, ["segments"]) : null,
    diarize: hear.diarize ? form.diarize : false,
    inputAudio: model?.kind === "transcript" ? form.inputAudio : null,
  }
}

export type StudioBlocker = "no-model" | "no-prompt" | "prompt-too-long" | "needs-image" | "needs-audio" | "input-too-long"

/** Why «Сгенерировать» cannot run yet; null when it can. */
export function generateBlocker(model: StudioModel | null, form: StudioFormState): StudioBlocker | null {
  if (!model) return "no-model"
  const prompt = form.prompt.trim()
  if (model.kind === "transcript") {
    if (!form.inputAudio) return "needs-audio"
    if (form.inputAudio.durationSec > STUDIO_LIMITS.inputMediaSecondsMax) return "input-too-long"
    if (prompt.length > promptLimit(model)) return "prompt-too-long"
    return null
  }
  if (studioOffer(model).images === "required" && normalizeForm(model, form).refs.length === 0) return "needs-image"
  if (!prompt) return "no-prompt"
  if (prompt.length > promptLimit(model)) return "prompt-too-long"
  return null
}

/** The request for studio.generate: only what the model offers is sent. */
export function buildGenerateInput(model: StudioModel, form: StudioFormState): StudioGenerateInput {
  const offer = studioOffer(model)
  const normal = normalizeForm(model, form)
  const base = { provider: model.provider, model: model.id, prompt: normal.prompt.trim(), inputAssetIds: [] as string[], count: 1 }

  if (model.kind === "audio") {
    const sound = audioOffer(model)
    const speech = sound.audioKind === "speech"
    const instructions = normal.instructions.trim()
    const lyrics = normal.lyrics.trim()
    return {
      ...base,
      kind: "audio",
      ...(normal.duration ? { duration: normal.duration } : {}),
      ...(speech && normal.voice ? { voice: normal.voice } : {}),
      ...(speech && normal.language ? { language: normal.language } : {}),
      ...(speech && normal.speed !== null && normal.speed !== 1 ? { speed: normal.speed } : {}),
      ...(instructions ? { instructions } : {}),
      ...(lyrics ? { lyrics } : {}),
      ...(sound.instrumental ? { instrumental: normal.instrumental } : {}),
      ...(normal.format ? { format: normal.format } : {}),
    }
  }

  if (model.kind === "transcript") {
    return {
      ...base,
      kind: "transcript",
      ...(normal.inputAudio ? { inputAudioAssetId: normal.inputAudio.assetId } : {}),
      ...(normal.language ? { language: normal.language } : {}),
      ...(normal.timestamps ? { timestamps: normal.timestamps } : {}),
      ...(normal.diarize ? { diarize: true } : {}),
    }
  }

  return {
    ...base,
    kind: model.kind,
    inputAssetIds: normal.refs,
    count: normal.count,
    ...(normal.aspectRatio ? { aspectRatio: normal.aspectRatio } : {}),
    ...(normal.resolution ? { resolution: normal.resolution } : {}),
    ...(normal.duration ? { duration: normal.duration } : {}),
    ...(offer.audio ? { audio: normal.audio } : {}),
  }
}

/** «≈ $0.40» beside the button; null when the model has no price Gora can count from (or it is free). */
export function estimateLabel(model: StudioModel | null, form: StudioFormState): string | null {
  if (!model) return null
  const normal = normalizeForm(model, form)
  const usd = estimateStudioCost(model, {
    count: normal.count,
    duration: normal.duration,
    chars: model.kind === "audio" ? normal.prompt.trim().length : null,
    audioSeconds: normal.inputAudio?.durationSec ?? null,
  })
  return usd === null || !Number.isFinite(usd) || usd <= 0 ? null : `≈ ${formatUsd(usd)}`
}

/**
 * The line under the button when Gora cannot count the total: the unit price when the provider gives one («$0.03 / Мп,
 * итог зависит от размера»), else a plain «the price is unknown», so "unknown" never looks like "free". A free local model
 * says so instead.
 */
export function priceNote(model: StudioModel | null, form: StudioFormState, t: Translate): string | null {
  if (!model || estimateLabel(model, form) !== null) return null
  if (isStudioFree(model)) return model.local ? t(model.provider === "local-mac" ? "studio.local.freeMac" : "studio.local.free") : null
  const unit = priceLabel(model, t)
  if (!unit || !(model.price && model.price.usd > 0)) return t("studio.form.priceUnknown")
  const key = { second: "studio.form.priceDependsOnLength", kchars: "studioAudio.priceDependsOnText", minute: "studioAudio.priceDependsOnRecording" }[model.price.unit as string] ?? "studio.form.priceDependsOnSize"
  return t(key, { price: unit })
}

const clean = (value: string | null | undefined, max: number): string | undefined => {
  const text = value?.trim()
  return text && text.length <= max ? text : undefined
}

const isAudioFormat = (value: unknown): value is StudioAudioFormat => typeof value === "string" && (FORMAT_ORDER as readonly string[]).includes(value)

/**
 * «Повторить»: the stored request narrowed to what the model offers now. A speed the model has no control for, a voice it dropped,
 * instructions it does not take or a format it does not offer would be refused before anything is sent; they are left out and the
 * model's own defaults (its default voice, speed 1) apply, which is the corrected request.
 */
export function retryInput(generation: StudioGeneration, model: StudioModel | null | undefined): StudioGenerateInput {
  const input = inputFromGeneration(generation)
  if (!model || input.kind !== "audio" || model.kind !== "audio" || model.audioKind !== "speech") return input
  const next: Record<string, unknown> = { ...input }
  const voice = typeof next.voice === "string" ? next.voice : null
  if (voice && model.voices.length > 0 && !model.voices.some((item) => item.id === voice)) delete next.voice
  const speed = typeof next.speed === "number" ? next.speed : null
  if (speed !== null && (!model.speed || speed === 1 || speed < model.speed.min || speed > model.speed.max)) delete next.speed
  if (next.instructions !== undefined && !model.instructions) delete next.instructions
  if (typeof next.format === "string" && model.formats.length > 0 && !model.formats.includes(next.format as StudioAudioFormat)) delete next.format
  return next as StudioGenerateInput
}

/** The very request a generation was made with, to run it again as it was. */
export function inputFromGeneration(generation: StudioGeneration): StudioGenerateInput {
  const params = generation.params
  const kind = generation.kind
  const duration = params?.duration
  const seed = params?.seed
  const base = {
    provider: generation.provider,
    model: generation.model,
    prompt: generation.prompt.trim(),
    inputAssetIds: [...(generation.inputAssetIds ?? [])].slice(0, STUDIO_LIMITS.inputImagesMax),
    count: kind === "image" ? clamp(Math.floor(params?.count ?? 1) || 1, 1, STUDIO_LIMITS.countMax) : 1,
  }

  if (kind === "audio") {
    const voice = clean(params?.voice, 200)
    const language = clean(params?.language, 16)
    const instructions = clean(params?.instructions, STUDIO_LIMITS.instructionsMax)
    const lyrics = clean(params?.lyrics, STUDIO_LIMITS.lyricsMax)
    const speed = params?.speed
    return {
      ...base,
      kind,
      inputAssetIds: [],
      ...(typeof duration === "number" && Number.isInteger(duration) && duration >= 1 && duration <= STUDIO_LIMITS.audioDurationMax ? { duration } : {}),
      ...(voice ? { voice } : {}),
      ...(language ? { language } : {}),
      ...(typeof speed === "number" && speed >= 0.5 && speed <= 2 ? { speed } : {}),
      ...(instructions ? { instructions } : {}),
      ...(lyrics ? { lyrics } : {}),
      ...(typeof params?.instrumental === "boolean" ? { instrumental: params.instrumental } : {}),
      ...(isAudioFormat(params?.format) ? { format: params.format } : {}),
    }
  }

  if (kind === "transcript") {
    const language = clean(params?.language, 16)
    return {
      ...base,
      kind,
      inputAssetIds: [],
      ...(params?.inputAudioAssetId ? { inputAudioAssetId: params.inputAudioAssetId } : {}),
      ...(language ? { language } : {}),
      ...(params?.timestamps ? { timestamps: params.timestamps } : {}),
      ...(params?.diarize === true ? { diarize: true } : {}),
    }
  }

  const aspectRatio = clean(params?.aspectRatio, 12)
  const resolution = clean(params?.resolution, 16)
  return {
    ...base,
    kind,
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(resolution ? { resolution } : {}),
    ...(typeof duration === "number" && Number.isInteger(duration) && duration >= 1 && duration <= STUDIO_LIMITS.durationMax ? { duration } : {}),
    ...(typeof params?.audio === "boolean" ? { audio: params.audio } : {}),
    ...(typeof seed === "number" && Number.isInteger(seed) && seed >= 0 ? { seed } : {}),
  }
}

/** «Использовать снова»: the form a finished or failed generation was made from. */
export function formFromGeneration(generation: StudioGeneration): StudioFormState {
  const params = generation.params
  const assetId = params.inputAudioAssetId
  return {
    prompt: generation.prompt,
    refs: [...generation.inputAssetIds],
    aspectRatio: params.aspectRatio ?? null,
    resolution: params.resolution ?? null,
    duration: params.duration ?? null,
    count: params.count || 1,
    audio: params.audio ?? true,
    audioKind: params.audioKind ?? EMPTY_STUDIO_FORM.audioKind,
    voice: params.voice ?? null,
    language: params.language ?? null,
    speed: params.speed ?? null,
    instructions: params.instructions ?? "",
    lyrics: params.lyrics ?? "",
    instrumental: params.instrumental ?? false,
    format: params.format ?? null,
    timestamps: params.timestamps ?? null,
    diarize: params.diarize ?? false,
    // Only the id and the length survive in the row; the recording itself is still in the asset store.
    inputAudio: assetId ? { assetId, mime: "", bytes: 0, durationSec: params.inputSeconds ?? 0, hasVideo: false } : null,
  }
}

/** «Расшифровать» on a speech result: the recording goes into the transcript form as it is (an output of an earlier generation). */
export function transcribeFormFrom(output: Pick<StudioOutput, "assetId" | "mime" | "bytes" | "durationSec">, generation: Pick<StudioGeneration, "params">): Partial<StudioFormState> {
  return {
    inputAudio: { assetId: output.assetId, mime: output.mime, bytes: output.bytes, durationSec: output.durationSec ?? 0, hasVideo: false },
    language: generation.params.language ?? null,
    prompt: "",
  }
}

/** «Озвучить» on a transcript: its text goes into the speech form, cut to what the model takes. */
export function speechFormFromTranscript(generation: Pick<StudioGeneration, "transcript">, limit: number): Partial<StudioFormState> | null {
  const text = generation.transcript?.text.trim()
  if (!text) return null
  return { audioKind: "speech", prompt: text.length > limit ? text.slice(0, limit) : text, language: generation.transcript?.language ?? null }
}

/** «Сделать видео» keeps the current video model when it takes a picture, else the first one that does. */
export function videoModelForImage(models: readonly StudioModel[], currentKey: string | null | undefined): StudioModel | null {
  const takesImage = (model: StudioModel) => model.kind === "video" && model.imageInput !== "none"
  const current = models.find((model) => modelKey(model) === currentKey)
  if (current && takesImage(current)) return current
  return models.find(takesImage) ?? null
}

/** «Взять как исходное фото» keeps the current photo model when it takes a picture, else the first one that does. */
export function imageModelForImage(models: readonly StudioModel[], currentKey: string | null | undefined): StudioModel | null {
  const takesImage = (model: StudioModel) => model.kind === "image" && model.imageInput !== "none"
  const current = models.find((model) => modelKey(model) === currentKey)
  if (current && takesImage(current)) return current
  return models.find(takesImage) ?? null
}

// ── Errors ───────────────────────────────────────────────────────────────

const camel = (code: string) => code.replace(/-(\w)/g, (_m, letter: string) => letter.toUpperCase())
/** The language-pack key of an error code: "insufficient-credits" → "studio.error.insufficientCredits". */
export function errorKey(code: StudioErrorCode | string): string {
  const known = (STUDIO_ERROR_CODES as readonly string[]).includes(code) ? code : "internal"
  return `studio.error.${camel(known)}`
}
export const errorText = (error: Pick<StudioError, "code"> | null | undefined, t: Translate): string => t(errorKey(error?.code ?? "internal"))

const isErrorCode = (value: unknown): value is StudioErrorCode => typeof value === "string" && (STUDIO_ERROR_CODES as readonly string[]).includes(value)
const TRPC_CODES: Record<string, StudioErrorCode> = { TIMEOUT: "timeout", TOO_MANY_REQUESTS: "rate-limited", BAD_REQUEST: "bad-request", PAYLOAD_TOO_LARGE: "too-large", CLIENT_CLOSED_REQUEST: "canceled" }

/**
 * What a thrown studio call failed with. The server puts the StudioErrorCode into the tRPC error's `data.reason`
 * (routers/studio.ts `guarded`); without one, the tRPC code itself says a little, and the rest is "internal".
 */
export function studioErrorFrom(error: unknown): StudioError {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : null
  let current: unknown = error
  let trpcCode: unknown
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const candidate = current as { data?: { reason?: unknown; code?: unknown } | null; shape?: { data?: { reason?: unknown; code?: unknown } | null } | null; cause?: unknown }
    const reason = candidate.data?.reason ?? candidate.shape?.data?.reason
    if (isErrorCode(reason)) return { code: reason, message: message || null }
    trpcCode ??= candidate.data?.code ?? candidate.shape?.data?.code
    current = candidate.cause
  }
  return { code: (typeof trpcCode === "string" && TRPC_CODES[trpcCode]) || "internal", message: message || null }
}

/** A toast's second line: the localized reason, then the provider's own words when it has any. */
export function failureText(error: unknown, t: Translate): string {
  const failure = studioErrorFrom(error)
  const line = errorText(failure, t)
  const detail = failure.message?.trim()
  if (!detail || detail === line) return line
  return `${line}. ${detail.length > 200 ? `${detail.slice(0, 200)}…` : detail}`
}

// ── The gallery ──────────────────────────────────────────────────────────

/** One cell of the gallery: a finished picture, video or sound, or the card of a job that runs, failed or was canceled. A finished transcript has no file: its tile has no output, and `isOpenable` is true. */
export interface StudioTile {
  key: string
  generation: StudioGeneration
  /** null: a card (no result to show). */
  output: StudioOutput | null
  outputIndex: number
}

/** A tile the viewer can open: one with a result file, or a finished transcript. */
export const isOpenableTile = (tile: StudioTile): boolean => tile.output !== null || (tile.generation.kind === "transcript" && tile.generation.status === "done")

export function galleryTiles(items: readonly StudioGeneration[]): StudioTile[] {
  const tiles: StudioTile[] = []
  for (const generation of items) {
    const outputs = generation.status === "done" ? generation.outputs ?? [] : []
    if (outputs.length === 0) tiles.push({ key: generation.id, generation, output: null, outputIndex: 0 })
    else outputs.forEach((output, outputIndex) => tiles.push({ key: `${generation.id}:${outputIndex}`, generation, output, outputIndex }))
  }
  return tiles
}

/** The first page (fresh from the poll) over the older pages: newest first, each generation once, the fresh copy wins. */
export function mergeGenerations(fresh: readonly StudioGeneration[], older: readonly StudioGeneration[]): StudioGeneration[] {
  const byId = new Map<string, StudioGeneration>()
  for (const item of older) byId.set(item.id, item)
  for (const item of fresh) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
}

export const startOfDay = (ms: number): number => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime() }

export interface StudioDay { dayStart: number; tiles: StudioTile[] }

/** Tiles under their day, in the order given (newest first). */
export function groupByDay(tiles: readonly StudioTile[]): StudioDay[] {
  const days: StudioDay[] = []
  for (const tile of tiles) {
    const dayStart = startOfDay(tile.generation.createdAt)
    const last = days[days.length - 1]
    if (last && last.dayStart === dayStart) last.tiles.push(tile)
    else days.push({ dayStart, tiles: [tile] })
  }
  return days
}

/** «Сегодня», «Вчера», «12 ноября», «12 ноября 2025». */
export function dayLabel(dayStart: number, now: number, t: Translate, intlLocale: string): string {
  const today = startOfDay(now)
  if (dayStart === today) return t("common.today")
  if (dayStart === startOfDay(today - 12 * 3600_000)) return t("common.yesterday")
  const sameYear = new Date(dayStart).getFullYear() === new Date(now).getFullYear()
  return new Date(dayStart).toLocaleDateString(intlLocale, sameYear ? { day: "numeric", month: "long" } : { day: "numeric", month: "long", year: "numeric" })
}

/** A clock for running jobs and video lengths: "0:42", "12:05", "1:02:03". */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

export const elapsedSeconds = (generation: Pick<StudioGeneration, "startedAt" | "createdAt">, now: number): number =>
  Math.max(0, (now - (generation.startedAt ?? generation.createdAt)) / 1000)

const EXTENSIONS: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/opus": "opus", "audio/flac": "flac",
  "audio/mp4": "m4a", "audio/aac": "aac", "audio/webm": "weba",
  "text/plain": "txt", "text/vtt": "vtt", "application/x-subrip": "srt", "application/json": "json",
}
const DEFAULT_EXTENSION: Partial<Record<StudioKind, string>> = { video: "mp4", audio: "mp3", transcript: "txt" }

/** The file name «Скачать» offers: gora-studio-20261127-1405-2.png */
export function downloadName(generation: Pick<StudioGeneration, "createdAt" | "kind" | "outputs">, output: Pick<StudioOutput, "mime">, outputIndex: number): string {
  const d = new Date(generation.createdAt)
  const two = (n: number) => String(n).padStart(2, "0")
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`
  const extension = EXTENSIONS[output.mime?.toLowerCase() ?? ""] ?? DEFAULT_EXTENSION[generation.kind] ?? "png"
  const suffix = (generation.outputs?.length ?? 0) > 1 ? `-${outputIndex + 1}` : ""
  return `gora-studio-${stamp}${suffix}.${extension}`
}

/** «16:9 · 1080p · 8 сек · со звуком»: only what the request had. */
export function paramsLine(generation: Pick<StudioGeneration, "params" | "kind">, t: Translate): string {
  const p = generation.params
  const parts: string[] = []
  if (p?.aspectRatio) parts.push(p.aspectRatio)
  if (p?.resolution) parts.push(p.resolution)
  if (p?.duration) parts.push(t("studio.form.seconds", { count: p.duration }))
  if (generation.kind === "video" && p?.audio === true) parts.push(t("studio.hint.audio"))
  if (generation.kind === "image" && (p?.count ?? 1) > 1) parts.push(t("studio.viewer.countOf", { count: p.count }))
  if (generation.kind === "audio") {
    if (p?.voice) parts.push(p.voice)
    if (p?.speed && p.speed !== 1) parts.push(`×${p.speed}`)
    if (p?.language) parts.push(p.language)
    if (p?.instrumental === true) parts.push(t("studioAudio.params.instrumental"))
    if (p?.format) parts.push(p.format.toUpperCase())
  }
  if (generation.kind === "transcript") {
    if (p?.language) parts.push(p.language)
    if (p?.timestamps && p.timestamps !== "none") parts.push(t(TIMESTAMP_KEYS[p.timestamps]))
    if (p?.diarize === true) parts.push(t("studioAudio.params.diarize"))
  }
  return parts.join(" · ")
}

/** «Агент · Каталог»: who asked for a generation when it was not the owner; null for the owner's own. */
export function sourceLine(generation: Pick<StudioGeneration, "source">, t: Translate): string | null {
  const source = generation.source
  if (!source || source.kind !== "agent") return null
  const label = source.label?.trim()
  return label ? t("studio.source.agentIn", { label }) : t("studio.source.agent")
}

/** A provider's key that does not look like its usual keys (a soft warning, the key is still accepted). */
export function keyLooksOff(provider: StudioProviderId, key: string): boolean {
  const prefix = STUDIO_PROVIDER_PRESETS[provider]?.keyPrefix
  const value = key.trim()
  return Boolean(prefix) && value.length > 0 && !value.startsWith(prefix!)
}

export const isStudioKind = (value: unknown): value is StudioKind => typeof value === "string" && (STUDIO_KINDS as readonly string[]).includes(value)
