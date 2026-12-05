/**
 * Студия: reading what a model accepts from its OpenAPI input schema. fal.ai and Replicate describe each model's input this
 * way, and the fields differ per model (`aspect_ratio` here, `image_size` there, `image_url` or `image_urls`), so the adapters
 * look at the schema once, when they list the model, and remember which fields to fill.
 */
import { STUDIO_AUDIO_FORMATS, type StudioAudioFormat, type StudioAudioKind, type StudioKind, type StudioModel, type StudioTranscript, type StudioTranscriptSegment, type StudioTranscriptWord, type StudioVoice } from "../../../../shared/studio"
import { asArray, asNumber, asString, isRecord, type Json } from "../http"

/** `{ $ref: "#/components/schemas/X" }` → the schema X (a few hops at most), else the node itself. */
export function resolveSchema(doc: Json, node: unknown): Json | null {
  let current = node
  for (let hop = 0; hop < 5 && isRecord(current); hop += 1) {
    const ref = asString(current.$ref)
    if (!ref) return current
    let target: unknown = doc
    for (const part of ref.replace(/^#\//, "").split("/")) target = isRecord(target) ? target[part] : undefined
    current = target
  }
  return isRecord(current) ? current : null
}

/** The enum of a property, looking through `$ref`, `allOf`, `anyOf` and `oneOf` wrappers. */
export function enumOf(doc: Json, prop: unknown, depth = 0): unknown[] {
  const node = resolveSchema(doc, prop)
  if (!node || depth > 4) return []
  if (Array.isArray(node.enum)) return node.enum
  for (const key of ["allOf", "anyOf", "oneOf"] as const) {
    for (const member of asArray(node[key])) {
      const found = enumOf(doc, member, depth + 1)
      if (found.length) return found
    }
  }
  return []
}

/** `type` of a property, looking through the same wrappers (first typed member wins). */
export function typeOf(doc: Json, prop: unknown, depth = 0): string | null {
  const node = resolveSchema(doc, prop)
  if (!node || depth > 4) return null
  const type = asString(node.type)
  if (type) return type
  for (const key of ["allOf", "anyOf", "oneOf"] as const) {
    for (const member of asArray(node[key])) {
      const found = typeOf(doc, member, depth + 1)
      if (found && found !== "null") return found
    }
  }
  return null
}

export interface NumberRange { min: number | null; max: number | null }

export function rangeOf(doc: Json, prop: unknown): NumberRange {
  const node = resolveSchema(doc, prop) ?? {}
  return { min: asNumber(node.minimum), max: asNumber(node.maximum) }
}

/** The whole numbers a duration property takes: its enum ("5", "10s", 5), else every integer of a short min..max range. */
export function durationsOf(doc: Json, prop: unknown): number[] {
  const listed = enumOf(doc, prop)
  if (listed.length) return listed.map((item) => parseInt(String(item), 10)).filter((n) => Number.isInteger(n) && n > 0)
  const { min, max } = rangeOf(doc, prop)
  if (min !== null && max !== null && Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max - min <= 20) {
    return Array.from({ length: max - min + 1 }, (_, i) => min + i)
  }
  return []
}

/** Aspect ratios written as "16:9" (also "16_9" in fal's size names) found in a list of enum values. */
export function ratioOf(value: string): string | null {
  const match = /(\d{1,2})[:_x](\d{1,2})$/.exec(value)
  return match ? `${match[1]}:${match[2]}` : null
}

// ── What a model's input takes, and how to fill it ───────────────────────────

/** Which input fields of one model Studio fills, found in its schema (null: the model has no such field). */
export interface InputSpec {
  /** `aspect_ratio` takes the ratio itself (`byRatio` null); `image_size` takes a name per ratio. */
  aspect: { field: string; byRatio: Record<string, string> | null } | null
  resolutionField: string | null
  /** The value to send per whole second, as the schema spells it ("5", "5s" or 5). */
  duration: { field: string; labels: Record<number, string | number> } | null
  countField: string | null
  audioField: string | null
  seedField: string | null
  image: { field: string; multi: boolean } | null
  /** The field the prompt (or, for speech, the text to read) goes into; null: the model takes no text (a transcription without context). */
  textField: string | null
  /** Audio models. `fallback` is sent when the model requires a voice and the request names none. */
  voice: { field: string; fallback: string | null } | null
  languageField: string | null
  lyricsField: string | null
  instrumentalField: string | null
  instructionsField: string | null
  speedField: string | null
  /** The value to send per audio format, as the schema spells it ("mp3_44100_128" for "mp3"). */
  format: { field: string; byFormat: Partial<Record<StudioAudioFormat, string>> } | null
  /** `scale` turns seconds into the schema's unit (1000 for a field in milliseconds). */
  audioDuration: { field: string; scale: number } | null
  /** Transcription: the field the input audio's URL goes into. */
  audioInputField: string | null
  diarizeField: string | null
}

export const TEXT_ONLY_SPEC: InputSpec = {
  aspect: null, resolutionField: null, duration: null, countField: null, audioField: null, seedField: null, image: null,
  textField: "prompt", voice: null, languageField: null, lyricsField: null, instrumentalField: null, instructionsField: null,
  speedField: null, format: null, audioDuration: null, audioInputField: null, diarizeField: null,
}

const IMAGE_FIELDS = ["image_url", "image", "input_image", "start_image", "start_image_url", "first_frame_image", "first_frame_url", "input_image_url",
  "image_urls", "images", "image_input", "input_images", "input_image_urls", "reference_image_urls", "reference_images"]
const AUDIO_FIELDS = ["generate_audio", "enable_audio", "with_audio"]
const KNOWN_FIELDS = new Set(["prompt", "aspect_ratio", "image_size", "resolution", "duration", "num_images", "num_outputs", "seed", ...IMAGE_FIELDS, ...AUDIO_FIELDS])

/** fal's `image_size` names → the ratio each one is (`landscape_16_9` is wide, `portrait_16_9` is tall). */
function ratioOfSizeName(name: string): string | null {
  if (name === "square" || name === "square_hd") return "1:1"
  const match = /^(portrait|landscape)_(\d+)_(\d+)$/.exec(name)
  if (!match) return null
  return match[1] === "portrait" ? `${match[3]}:${match[2]}` : `${match[2]}:${match[3]}`
}

export interface InputDescription {
  spec: InputSpec
  aspectRatios: string[]
  resolutions: string[]
  durations: number[]
  maxCount: number
  audio: boolean
  imageInput: "none" | "optional" | "required"
  maxInputImages: number
  /** False when the model needs an input Studio cannot fill (a mask, a video to edit): it is left out of the catalog. */
  drivable: boolean
  /** Audio and transcript models: the capabilities found in the schema, to merge into the StudioModel. */
  extra?: Partial<StudioModel>
}

const strings = (values: unknown[]): string[] => values.filter((v): v is string => typeof v === "string")

/** Read the input schema (`{ properties, required }`) of one model out of its OpenAPI document. */
export function describeInput(doc: Json, input: Json, kind: StudioKind, audioKind: StudioAudioKind | null = null): InputDescription {
  if (kind === "audio" || kind === "transcript") return describeAudioInput(doc, input, kind, audioKind)
  const props = isRecord(input.properties) ? input.properties : {}
  const required = new Set(strings(asArray(input.required)))
  const spec: InputSpec = { ...TEXT_ONLY_SPEC }
  let aspectRatios: string[] = []

  if (props.aspect_ratio) {
    const values = strings(enumOf(doc, props.aspect_ratio)).filter((v) => ratioOf(v) !== null && v.includes(":"))
    if (values.length) { spec.aspect = { field: "aspect_ratio", byRatio: null }; aspectRatios = values }
  } else if (props.image_size) {
    const byRatio: Record<string, string> = {}
    for (const name of strings(enumOf(doc, props.image_size))) {
      const ratio = ratioOfSizeName(name)
      if (ratio && !byRatio[ratio]) byRatio[ratio] = name
    }
    if (Object.keys(byRatio).length) { spec.aspect = { field: "image_size", byRatio }; aspectRatios = Object.keys(byRatio) }
  }

  const resolutions = props.resolution ? strings(enumOf(doc, props.resolution)) : []
  if (resolutions.length) spec.resolutionField = "resolution"

  let durations: number[] = []
  if (props.duration) {
    const listed = enumOf(doc, props.duration)
    const values = durationsOf(doc, props.duration)
    if (values.length) {
      durations = values
      const labels: Record<number, string | number> = {}
      listed.forEach((item) => { const n = parseInt(String(item), 10); if (Number.isInteger(n)) labels[n] = item as string | number })
      for (const n of values) labels[n] ??= n
      spec.duration = { field: "duration", labels }
    }
  }

  let maxCount = 1
  const countField = kind === "image" ? (props.num_images ? "num_images" : props.num_outputs ? "num_outputs" : null) : null
  if (countField) {
    spec.countField = countField
    maxCount = Math.max(1, Math.min(4, rangeOf(doc, props[countField]).max ?? 4))
  }

  const audioField = AUDIO_FIELDS.find((name) => props[name])
  if (audioField) spec.audioField = audioField
  if (props.seed) spec.seedField = "seed"

  let imageInput: InputDescription["imageInput"] = "none"
  let maxInputImages = 0
  const imageField = IMAGE_FIELDS.find((name) => props[name])
  if (imageField) {
    const multi = typeOf(doc, props[imageField]) === "array"
    spec.image = { field: imageField, multi }
    imageInput = required.has(imageField) ? "required" : "optional"
    maxInputImages = multi ? Math.max(1, Math.min(8, asNumber((resolveSchema(doc, props[imageField]) ?? {}).maxItems) ?? 4)) : 1
  }

  const drivable = [...required].every((name) => KNOWN_FIELDS.has(name) || (resolveSchema(doc, props[name]) ?? {}).default !== undefined)
  return { spec, aspectRatios, resolutions, durations, maxCount, audio: spec.audioField !== null, imageInput, maxInputImages, drivable }
}

/** What `buildInput` reads of a request: the image and video fields, and the audio ones when the model has them. */
export interface InputRequest {
  prompt: string
  aspectRatio?: string
  resolution?: string
  duration?: number
  count: number
  audio?: boolean
  seed?: number
  kind?: StudioKind
  voice?: string | null
  language?: string | null
  speed?: number | null
  instructions?: string | null
  lyrics?: string | null
  instrumental?: boolean | null
  format?: StudioAudioFormat | null
  diarize?: boolean
}

/** The JSON input of a request, filled field by field from what this model's schema has. `audioUrl` is a transcription's input. */
export function buildInput(spec: InputSpec, request: InputRequest, images: string[], audioUrl: string | null = null): Json {
  const body: Json = {}
  // A transcription's prompt is optional context: it is sent only when there is one.
  if (spec.textField && (request.prompt || request.kind !== "transcript")) body[spec.textField] = request.prompt
  if (spec.aspect && request.aspectRatio) {
    const value = spec.aspect.byRatio ? spec.aspect.byRatio[request.aspectRatio] : request.aspectRatio
    if (value) body[spec.aspect.field] = value
  }
  if (spec.resolutionField && request.resolution) body[spec.resolutionField] = request.resolution
  if (spec.duration && request.duration) body[spec.duration.field] = spec.duration.labels[request.duration] ?? request.duration
  if (spec.countField && request.count > 1) body[spec.countField] = request.count
  if (spec.audioField && request.audio !== undefined) body[spec.audioField] = request.audio
  if (spec.seedField && request.seed !== undefined) body[spec.seedField] = request.seed
  if (spec.image && images.length) body[spec.image.field] = spec.image.multi ? images : images[0]
  if (spec.voice) {
    const voice = request.voice ?? spec.voice.fallback
    if (voice) body[spec.voice.field] = voice
  }
  if (spec.languageField && request.language) body[spec.languageField] = request.language
  if (spec.lyricsField && request.lyrics) body[spec.lyricsField] = request.lyrics
  if (spec.instrumentalField && (request.instrumental !== null && request.instrumental !== undefined)) body[spec.instrumentalField] = request.instrumental
  if (spec.instructionsField && request.instructions) body[spec.instructionsField] = request.instructions
  if (spec.speedField && request.speed !== null && request.speed !== undefined) body[spec.speedField] = request.speed
  if (spec.format && request.format) {
    const value = spec.format.byFormat[request.format]
    if (value) body[spec.format.field] = value
  }
  if (spec.audioDuration && request.kind === "audio" && request.duration) body[spec.audioDuration.field] = Math.round(request.duration * spec.audioDuration.scale)
  // Sent explicitly: some models turn speaker labels on by default.
  if (spec.diarizeField && request.diarize !== undefined) body[spec.diarizeField] = request.diarize
  if (spec.audioInputField && audioUrl) body[spec.audioInputField] = audioUrl
  return body
}

/** URLs found in a provider's result: a string, `{ url }`, or lists of either (nested under common keys). */
export function collectUrls(value: unknown, depth = 0): string[] {
  if (depth > 3 || value === null || value === undefined) return []
  if (typeof value === "string") return /^https?:\/\//i.test(value) ? [value] : []
  if (Array.isArray(value)) return value.flatMap((item) => collectUrls(item, depth + 1))
  if (!isRecord(value)) return []
  const url = asString(value.url)
  if (url) return [url]
  return ["images", "image", "video", "videos", "audio", "audio_url", "audio_file", "audio_out", "audios", "output", "outputs", "file", "files"].flatMap((key) => collectUrls(value[key], depth + 1))
}

// ── Audio models: speech, music, sound effects, transcription ────────────────

const TEXT_FIELDS: Record<StudioAudioKind | "transcript", string[]> = {
  speech: ["text", "prompt", "input", "text_input", "script"],
  music: ["prompt", "text", "description", "tags"],
  sfx: ["prompt", "text", "description"],
  transcript: ["prompt", "initial_prompt"],
}
const VOICE_FIELDS = ["voice", "voice_id", "voice_name", "voice_preset", "speaker"]
const LANGUAGE_FIELDS = ["language_code", "language", "lang", "language_id"]
const FORMAT_FIELDS = ["output_format", "response_format", "audio_format", "format"]
const DURATION_FIELDS = ["duration_seconds", "seconds_total", "duration", "audio_length_in_s", "music_length_ms", "duration_ms"]
const INSTRUMENTAL_FIELDS = ["force_instrumental", "instrumental", "make_instrumental"]
const DIARIZE_FIELDS = ["diarize", "enable_diarization", "diarization", "speaker_labels"]
const AUDIO_INPUT_FIELDS = ["audio_url", "audio", "audio_file", "input_audio", "audio_path", "file_url", "file"]
const WORD_TIMESTAMP_FIELDS = ["word_timestamps", "word_level_timestamps", "return_word_timestamps"]

const firstProp = (props: Json, names: string[]): string | null => names.find((name) => props[name] !== undefined) ?? null

/** A free-text string field: not a reference to a file (a `speaker` that is an audio sample for voice cloning is not a voice name). */
function isPlainString(doc: Json, prop: unknown): boolean {
  const node = resolveSchema(doc, prop) ?? {}
  return typeOf(doc, prop) === "string" && asString(node.format) !== "uri"
}

/** Preferred spelling per audio format among a schema's enum ("mp3_44100_128" wins over "mp3_22050_32" for mp3). */
function formatsOf(values: string[]): Partial<Record<StudioAudioFormat, string>> {
  const found: Partial<Record<StudioAudioFormat, string>> = {}
  for (const format of STUDIO_AUDIO_FORMATS) {
    const matches = values.filter((v) => v === format || v.startsWith(`${format}_`))
    if (matches.length === 0) continue
    found[format] = matches.find((v) => v.includes("44100_128")) ?? matches.find((v) => v.includes("128")) ?? matches[0]
  }
  return found
}

function describeAudioInput(doc: Json, input: Json, kind: "audio" | "transcript", audioKind: StudioAudioKind | null): InputDescription {
  const props = isRecord(input.properties) ? input.properties : {}
  const required = new Set(strings(asArray(input.required)))
  const spec: InputSpec = { ...TEXT_ONLY_SPEC, textField: null }
  const used = new Set<string>()
  const extra: Partial<StudioModel> = { audioKind: kind === "audio" ? audioKind : null }
  const take = (name: string | null): string | null => { if (name) used.add(name); return name }
  const defaulted = (name: string) => (resolveSchema(doc, props[name]) ?? {}).default !== undefined

  const textName = take(firstProp(props, TEXT_FIELDS[kind === "audio" ? audioKind ?? "speech" : "transcript"]))
  if (textName && (kind === "audio" || isPlainString(doc, props[textName]))) {
    spec.textField = textName
    const max = asNumber((resolveSchema(doc, props[textName]) ?? {}).maxLength)
    if (kind === "audio" && audioKind === "speech" && max) extra.textMax = max
  }

  const languageName = take(firstProp(props, LANGUAGE_FIELDS))
  if (languageName) {
    spec.languageField = languageName
    extra.languages = strings(enumOf(doc, props[languageName])).filter((v) => v !== "auto")
  }

  if (kind === "audio") {
    const voiceName = firstProp(props, VOICE_FIELDS)
    if (voiceName && isPlainString(doc, props[voiceName])) {
      const listed = strings(enumOf(doc, props[voiceName]))
      const fallback = listed[0] ?? null
      // A required voice with neither a default nor a list to pick from cannot be filled.
      if (!required.has(voiceName) || defaulted(voiceName) || listed.length) {
        take(voiceName)
        spec.voice = { field: voiceName, fallback: required.has(voiceName) && !defaulted(voiceName) ? fallback : null }
        extra.voices = listed.map((id): StudioVoice => ({ id, label: id, language: null }))
      }
    }
    const lyricsName = take(firstProp(props, ["lyrics"]))
    if (lyricsName) { spec.lyricsField = lyricsName; extra.lyrics = true }
    const instrumentalName = take(firstProp(props, INSTRUMENTAL_FIELDS))
    if (instrumentalName) { spec.instrumentalField = instrumentalName; extra.instrumental = true }
    const instructionsName = take(firstProp(props, ["instructions"]))
    if (instructionsName) { spec.instructionsField = instructionsName; extra.instructions = true }
    const speedName = firstProp(props, ["speed"])
    if (speedName && ["number", "integer"].includes(typeOf(doc, props[speedName]) ?? "")) {
      take(speedName)
      spec.speedField = speedName
      const range = rangeOf(doc, props[speedName])
      extra.speed = { min: range.min ?? 0.5, max: range.max ?? 2 }
    }
    const formatName = firstProp(props, FORMAT_FIELDS)
    if (formatName) {
      const byFormat = formatsOf(strings(enumOf(doc, props[formatName])))
      if (Object.keys(byFormat).length) {
        take(formatName)
        spec.format = { field: formatName, byFormat }
        extra.formats = Object.keys(byFormat) as StudioAudioFormat[]
      }
    }
    const durationName = firstProp(props, DURATION_FIELDS)
    if (durationName && ["number", "integer"].includes(typeOf(doc, props[durationName]) ?? "")) {
      take(durationName)
      const scale = durationName.endsWith("_ms") ? 1000 : 1
      spec.audioDuration = { field: durationName, scale }
      const max = rangeOf(doc, props[durationName]).max
      if (max) extra.durationMax = Math.floor(max / scale)
    }
  } else {
    const audioName = take(firstProp(props, AUDIO_INPUT_FIELDS))
    if (audioName) { spec.audioInputField = audioName; extra.audioInput = "required" }
    const diarizeName = take(firstProp(props, DIARIZE_FIELDS))
    if (diarizeName) { spec.diarizeField = diarizeName; extra.diarize = true }
    extra.timestamps = firstProp(props, WORD_TIMESTAMP_FIELDS) ? ["segments", "words"] : ["segments"]
  }

  const drivable = (kind === "audio" ? spec.textField !== null : spec.audioInputField !== null)
    && [...required].every((name) => used.has(name) || defaulted(name))
  return { spec, aspectRatios: [], resolutions: [], durations: [], maxCount: 1, audio: false, imageInput: "none", maxInputImages: 0, drivable, extra }
}

// ── Transcription results ────────────────────────────────────────────────────

const GAP_SEC = 1.0
const SEGMENT_CHARS_MAX = 300
const SEGMENT_SEC_SOFT = 12

/** Seconds from a number or numeric string; null for anything else. */
const seconds = (value: unknown): number | null => asNumber(value)

function readWords(list: unknown[]): StudioTranscriptWord[] {
  const words: StudioTranscriptWord[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    // fal's scribe also lists spaces and sound events in the same array.
    const type = asString(item.type)
    if (type && type !== "word") continue
    const word = asString(item.word) ?? asString(item.text)
    const start = seconds(item.start) ?? seconds(item.start_time)
    if (!word || start === null) continue
    words.push({ word: word.trim(), start, end: seconds(item.end) ?? seconds(item.end_time) ?? start })
  }
  return words
}

/** Group words into readable segments: a new one at a speaker change, a pause, or a long run that ends a sentence. */
function segmentsFromWords(list: unknown[], words: StudioTranscriptWord[]): StudioTranscriptSegment[] {
  const speakers = list.filter((item) => isRecord(item) && (!asString(item.type) || item.type === "word") && (asString(item.word) ?? asString(item.text)) && (seconds(item.start) ?? seconds(item.start_time)) !== null)
    .map((item) => (isRecord(item) ? asString(item.speaker_id) ?? asString(item.speaker) : null))
  const segments: StudioTranscriptSegment[] = []
  let current: { words: StudioTranscriptWord[]; speaker: string | null } | null = null
  const flush = () => {
    if (!current || current.words.length === 0) return
    const first = current.words[0]!
    const last = current.words[current.words.length - 1]!
    segments.push({ start: first.start, end: last.end, text: current.words.map((w) => w.word).join(" "), speaker: current.speaker })
  }
  words.forEach((word, index) => {
    const speaker = speakers[index] ?? null
    const previous = current?.words[current.words.length - 1]
    const chars = current ? current.words.reduce((n, w) => n + w.word.length + 1, 0) : 0
    const span = current && previous ? previous.end - current.words[0]!.start : 0
    const split = !current || speaker !== current.speaker || (previous !== undefined && word.start - previous.end >= GAP_SEC)
      || chars >= SEGMENT_CHARS_MAX || (span >= SEGMENT_SEC_SOFT && /[.!?…]$/.test(previous?.word ?? ""))
    if (split) { flush(); current = { words: [], speaker } }
    current!.words.push(word)
  })
  flush()
  return segments
}

function readSegments(list: unknown[]): StudioTranscriptSegment[] {
  const segments: StudioTranscriptSegment[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    const text = asString(item.text)?.trim()
    // `chunks` (the Hugging Face shape) carry [start, end]; the end of the last one can be null.
    const stamp = asArray(item.timestamp)
    const start = seconds(item.start) ?? seconds(stamp[0])
    if (!text || start === null) continue
    segments.push({ start, end: seconds(item.end) ?? seconds(stamp[1]) ?? start, text, speaker: asString(item.speaker) ?? asString(item.speaker_id) })
  }
  return segments
}

export interface ParseTranscriptOptions {
  /** Added to every time: the position of this chunk in the whole recording. */
  offsetSec?: number
  /** Used when the result states no duration. */
  durationSec?: number | null
  /** Keep word times (the request asked for them); otherwise they are dropped. */
  words?: boolean
}

/**
 * A transcription model's output → Studio's transcript. Models answer in different shapes: `{ text }`, Whisper's `segments`,
 * Hugging Face `chunks`, a `words` list (fal's scribe, with segments made from it), or a bare string. Null when the output has
 * none of them (that is a failed job, where an empty `text` is a recording with no speech).
 */
export function parseTranscript(value: unknown, options: ParseTranscriptOptions = {}): StudioTranscript | null {
  const offset = options.offsetSec ?? 0
  const shift = <T extends { start: number; end: number }>(item: T): T => (offset ? { ...item, start: item.start + offset, end: item.end + offset } : item)
  if (typeof value === "string") return value.trim() ? { language: null, durationSec: options.durationSec ?? null, text: value.trim(), segments: [], words: null, truncated: false } : null
  if (!isRecord(value)) return null
  // Some models wrap the answer one level down.
  const body = isRecord(value.output) ? value.output : isRecord(value.result) ? value.result : value
  const wordList = asArray(body.words)
  const segmentList = asArray(body.segments).length ? asArray(body.segments) : asArray(body.chunks)
  const words = readWords(wordList)
  let segments = readSegments(segmentList)
  if (segments.length === 0 && words.length) segments = segmentsFromWords(wordList, words)
  const given = asString(body.text) ?? asString(body.transcription) ?? asString(body.transcript)
  const recognized = given !== null || typeof body.text === "string" || typeof body.transcription === "string" || segmentList.length > 0 || wordList.length > 0
  if (!recognized) return null
  const text = (given ?? segments.map((s) => s.text).join(" ")).trim()
  return {
    language: asString(body.language) ?? asString(body.language_code) ?? asString(body.detected_language),
    durationSec: asNumber(body.duration) ?? options.durationSec ?? null,
    text,
    segments: segments.map(shift),
    words: options.words && words.length ? words.map(shift) : null,
    truncated: false,
  }
}
