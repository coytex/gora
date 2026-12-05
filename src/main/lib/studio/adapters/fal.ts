/**
 * Студия: fal.ai. Every model is one endpoint in the queue API: submit, poll the status URL, read the result URL.
 * The catalog comes from fal's public model list with each model's OpenAPI input schema, from which we learn the field names
 * (they differ per model) and what the model accepts. Status, result and cancel URLs are the ones submit returned: building
 * them from the model id answers 405 for models with a sub-path.
 */
import { readFile } from "node:fs/promises"
import { withStudioModelDefaults, type StudioAudioKind, type StudioKind, type StudioModel, type StudioPrice, type StudioVoice } from "../../../../shared/studio"
import { StudioFailure } from "../errors"
import { asArray, asNumber, asString, isRecord, providerJson, type Json } from "../http"
import { buildInput, collectUrls, describeInput, parseTranscript, resolveSchema, TEXT_ONLY_SPEC, type InputSpec } from "./schema"
import { dataUrl, type AdapterDeps, type StudioAdapter, type StudioExternalRef, type StudioInputAudio, type StudioOutputFile, type StudioPollResult } from "./types"

const QUEUE_HOST = "queue.fal.run"
const CATALOG = "https://api.fal.ai/v1"
const STORAGE_HOST = "rest.alpha.fal.ai"
const CATEGORIES: Record<StudioKind, string[]> = {
  image: ["text-to-image", "image-to-image"],
  video: ["text-to-video", "image-to-video"],
  // `text-to-audio` mixes speech, music and sound effects: classifyFalAudio sorts them.
  audio: ["text-to-speech", "text-to-audio"],
  transcript: ["speech-to-text"],
}
/** An input audio file up to this size travels inside the request as a data URL; a bigger one goes to fal's storage first. */
const INLINE_AUDIO_BYTES = 3 * 1024 * 1024
const PAGE_SIZE = 50
/** Pages read per category: the list is sorted by relevance, the long tail is not worth the download. */
const MAX_PAGES = 3

/** The input schema of an endpoint: the body of its POST in the OpenAPI document. */
function inputSchemaOf(doc: Json): Json | null {
  for (const [path, item] of Object.entries(isRecord(doc.paths) ? doc.paths : {})) {
    if (path.includes("/requests/") || !isRecord(item) || !isRecord(item.post)) continue
    const body = isRecord(item.post.requestBody) ? item.post.requestBody : null
    const content = body && isRecord(body.content) ? body.content : null
    const json = content && isRecord(content["application/json"]) ? content["application/json"] : null
    const schema = resolveSchema(doc, json?.schema)
    if (schema) return schema
  }
  return null
}

export function falPrice(unit: unknown, usd: number, kind: StudioKind = "image"): StudioPrice | null {
  const name = String(unit ?? "").toLowerCase()
  if (usd <= 0) return null
  if (kind === "audio" || kind === "transcript") {
    if (name.includes("char")) return { unit: "kchars", usd: /1000|1k|thousand/.test(name) ? usd : usd * 1000 }
    // Generated audio is billed by its length (the output minute is rounded up, so the per-second figure is an estimate);
    // a transcription by the length of the recording that goes in.
    if (name.startsWith("minute") || name === "min") return kind === "audio" ? { unit: "second", usd: usd / 60, estimated: true } : { unit: "minute", usd }
    if (name.startsWith("second")) return kind === "audio" ? { unit: "second", usd } : { unit: "minute", usd: usd * 60 }
    if (name === "request" || name === "generation") return { unit: "request", usd }
    return null
  }
  if (name.startsWith("image")) return { unit: "image", usd }
  if (name.startsWith("second")) return { unit: "second", usd }
  if (name.startsWith("megapixel")) return { unit: "megapixel", usd }
  if (name === "video" || name === "request" || name === "generation") return { unit: "request", usd }
  return null
}

/**
 * What fal's listing does not tell: the kind of audio a `text-to-audio` endpoint makes, and prices it leaves out. Keyed by the
 * endpoint without its `fal-ai/` prefix. Figures are fal's published ones (spike notes); the API's own price wins when it has one.
 */
const FAL_AUDIO_TABLE: Record<string, { audioKind?: StudioAudioKind; price?: StudioPrice }> = {
  "elevenlabs/tts/eleven-v3": { audioKind: "speech", price: { unit: "kchars", usd: 0.1, estimated: true } },
  "elevenlabs/speech-to-text/scribe-v2": { price: { unit: "minute", usd: 0.008 } },
  "elevenlabs/music": { audioKind: "music", price: { unit: "second", usd: 0.01, estimated: true } },
  "elevenlabs/music/v2.5": { audioKind: "music", price: { unit: "second", usd: 0.01, estimated: true } },
  "stable-audio-25/text-to-audio": { audioKind: "sfx" },
  "elevenlabs/sound-effects/v3": { audioKind: "sfx" },
  "chatterbox/text-to-speech": { audioKind: "speech", price: { unit: "kchars", usd: 0.025, estimated: true } },
  "minimax/speech-02-turbo": { audioKind: "speech", price: { unit: "kchars", usd: 0.06, estimated: true } },
  "inworld-tts": { audioKind: "speech", price: { unit: "kchars", usd: 0.01, estimated: true } },
  "ace-step": { audioKind: "music", price: { unit: "second", usd: 0.0002, estimated: true } },
  "cassetteai/music-generator": { audioKind: "music", price: { unit: "second", usd: 0.02 / 60, estimated: true } },
  "mirelo-ai/sfx2.0/text-to-audio": { audioKind: "sfx", price: { unit: "second", usd: 0.015, estimated: true } },
  "sonilo/v1.1/text-to-sound-effects": { audioKind: "sfx", price: { unit: "second", usd: 0.0018, estimated: true } },
}
const tableKey = (id: string) => id.replace(/^fal-ai\//, "")

/** ElevenLabs' premade voices, which fal takes by name (its schema gives a default and no list). */
const ELEVEN_VOICES: StudioVoice[] = ["Rachel", "Aria", "Roger", "Sarah", "Laura", "Charlie", "George", "Callum", "River", "Liam", "Charlotte", "Alice", "Matilda", "Will", "Jessica", "Eric", "Chris", "Brian", "Daniel", "Lily", "Bill"]
  .map((id) => ({ id, label: id, language: null }))

/** speech, music or sfx for an endpoint of the `text-to-speech` / `text-to-audio` categories; null when it cannot be told. */
export function classifyFalAudio(id: string, category: string, title: string, tags: string[]): StudioAudioKind | null {
  const known = FAL_AUDIO_TABLE[tableKey(id)]?.audioKind
  if (known) return known
  if (category === "text-to-speech") return "speech"
  const text = `${id} ${title} ${tags.join(" ")}`.toLowerCase()
  if (/sound.?effect|sfx|foley/.test(text)) return "sfx"
  if (/stable-audio/.test(text)) return "sfx"
  if (/music|song|lyria|musicgen|suno|diffrhythm|beatoven/.test(text)) return "music"
  if (/tts|speech|voice/.test(text)) return "speech"
  return null
}

function onQueue(url: string | undefined): string {
  let parsed: URL | null = null
  try { parsed = url ? new URL(url) : null } catch { parsed = null }
  if (!parsed || parsed.protocol !== "https:" || parsed.hostname !== QUEUE_HOST) throw new StudioFailure("internal", "The provider returned an unexpected job address")
  return parsed.toString()
}

export function createFalAdapter(deps: AdapterDeps = {}): StudioAdapter {
  const doFetch = deps.fetch ?? fetch
  const call = (key: string, url: string, init: { method?: "GET" | "POST" | "PUT"; body?: unknown } = {}) =>
    providerJson({ fetch: doFetch, url, headers: { Authorization: `Key ${key}` }, key, ...init })
  /** What to put in each model's input, learned when the model was listed. */
  const specs = new Map<string, InputSpec>()

  async function listCategory(key: string, category: string, kind: StudioKind): Promise<StudioModel[]> {
    const models: StudioModel[] = []
    let cursor: string | null = null
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query: string = `category=${category}&status=active&limit=${PAGE_SIZE}&expand=openapi-3.0${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`
      const { json } = await call(key, `${CATALOG}/models?${query}`)
      const body = isRecord(json) ? json : {}
      for (const raw of asArray(body.models)) {
        const model = mapFalModel(raw, kind, category, specs)
        if (model) models.push(model)
      }
      cursor = body.has_more === true ? asString(body.next_cursor) : null
      if (!cursor) break
    }
    return models
  }

  /** Prices are a separate call; a failure leaves the models without one rather than hiding them. */
  async function attachPrices(key: string, models: StudioModel[], kind: StudioKind): Promise<void> {
    for (let i = 0; i < models.length; i += PAGE_SIZE) {
      const batch = models.slice(i, i + PAGE_SIZE)
      try {
        const { json } = await call(key, `${CATALOG}/models/pricing?${batch.map((m) => `endpoint_id=${encodeURIComponent(m.id)}`).join("&")}`)
        const list = Array.isArray(json) ? json : isRecord(json) ? asArray(json.prices ?? json.data) : []
        for (const entry of list) {
          if (!isRecord(entry) || (asString(entry.currency) ?? "USD").toUpperCase() !== "USD") continue
          const usd = asNumber(entry.unit_price)
          const model = batch.find((m) => m.id === entry.endpoint_id)
          if (model && usd !== null) model.price = falPrice(entry.unit, usd, kind) ?? model.price
        }
      } catch {
        return
      }
    }
  }

  /** The URL fal reads an input audio file from: a data URL for a small file, else fal's storage (which hands out its own URL). */
  async function audioUrl(key: string, audio: StudioInputAudio, signal: AbortSignal): Promise<string> {
    const bytes = await readFile(audio.path)
    if (bytes.length <= INLINE_AUDIO_BYTES) return `data:${audio.mime};base64,${bytes.toString("base64")}`
    const { json } = await call(key, `https://${STORAGE_HOST}/storage/upload/initiate?storage_type=fal-cdn-v3`, { body: { content_type: audio.mime, file_name: `audio.${audio.mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin"}` } })
    const body = isRecord(json) ? json : {}
    const uploadUrl = asString(body.upload_url)
    const fileUrl = asString(body.file_url)
    let upload: URL | null = null
    let file: URL | null = null
    try { upload = uploadUrl ? new URL(uploadUrl) : null; file = fileUrl ? new URL(fileUrl) : null } catch { upload = null }
    if (!upload || !file || upload.protocol !== "https:" || file.protocol !== "https:") throw new StudioFailure("provider-error", "The provider did not accept the audio upload")
    try {
      // The upload address is pre-signed: the key is not sent to it.
      const response = await doFetch(upload, { method: "PUT", headers: { "Content-Type": audio.mime }, body: new Uint8Array(bytes), redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]) })
      if (!response.ok) throw new StudioFailure("provider-error", `The audio upload failed (${response.status})`)
    } catch (error) {
      if (error instanceof StudioFailure) throw error
      throw new StudioFailure("provider-error", "The audio upload failed")
    }
    return file.toString()
  }

  return {
    id: "fal",

    async listModels(key, kind) {
      const lists = await Promise.all(CATEGORIES[kind].map((category) => listCategory(key, category, kind)))
      const seen = new Set<string>()
      const models = lists.flat().filter((model) => (seen.has(model.id) ? false : (seen.add(model.id), true)))
      await attachPrices(key, models, kind)
      return models
    },

    async test(key) {
      // fal has no "who am I" call and its model list is public. An unknown request id is answered 401/403 for a key it does not
      // accept and 404 (or 400/422) for one it does, which costs nothing.
      try {
        await call(key, `https://${QUEUE_HOST}/fal-ai/flux/dev/requests/00000000-0000-0000-0000-000000000000/status`)
      } catch (error) {
        if (error instanceof StudioFailure && error.code === "bad-request") return
        throw error
      }
    },

    async submit(key, model, request, { images, audio }, signal) {
      const spec = specs.get(model.id) ?? TEXT_ONLY_SPEC
      if (model.kind === "transcript" && !audio) throw new StudioFailure("bad-request", "This model needs an audio file")
      const url = model.kind === "transcript" && audio ? await audioUrl(key, audio, signal) : null
      const { json } = await call(key, `https://${QUEUE_HOST}/${model.id}`, { body: buildInput(spec, request, images.map(dataUrl), url) })
      const body = isRecord(json) ? json : {}
      const requestId = asString(body.request_id)
      if (!requestId) throw new StudioFailure("provider-error", "The provider did not return a request id")
      const ref: StudioExternalRef = { requestId }
      // What `poll` needs to read a transcription: the model's own answer has no idea where in the recording a chunk sits.
      if (model.kind === "transcript") {
        ref.kind = "transcript"
        ref.offsetSec = String(audio?.offsetSec ?? 0)
        if (audio?.durationSec) ref.durationSec = String(audio.durationSec)
        if (request.timestamps === "words") ref.words = "1"
      }
      for (const [name, field] of [["statusUrl", "status_url"], ["resultUrl", "response_url"], ["cancelUrl", "cancel_url"]] as const) {
        const url = asString(body[field])
        if (url) ref[name] = onQueue(url)
      }
      // The job is accepted (and may be charged): a reply without the URLs must not strand it, so they are built from the request id.
      const app = model.id.split("/").slice(0, 2).join("/")
      const base = `https://${QUEUE_HOST}/${app}/requests/${encodeURIComponent(requestId)}`
      ref.statusUrl ??= `${base}/status`
      ref.resultUrl ??= base
      ref.cancelUrl ??= `${base}/cancel`
      return { state: "pending", ref }
    },

    async poll(key, ref): Promise<StudioPollResult> {
      if (!ref.statusUrl || !ref.resultUrl) throw new StudioFailure("internal", "Lost the job reference")
      const { json } = await call(key, onQueue(ref.statusUrl))
      const status = isRecord(json) ? json : {}
      if (status.status !== "COMPLETED") return { state: "running", progress: null }
      if (asString(status.error)) return { state: "failed", error: new StudioFailure("provider-error", asString(status.error)).toError() }
      try {
        const { json: result } = await call(key, onQueue(ref.resultUrl))
        if (ref.kind === "transcript") {
          const transcript = parseTranscript(result, { offsetSec: Number(ref.offsetSec) || 0, durationSec: asNumber(ref.durationSec), words: ref.words === "1" })
          if (!transcript) return { state: "failed", error: new StudioFailure("provider-error", "The provider returned no transcript").toError() }
          return { state: "done", files: [], costUsd: null, transcript }
        }
        const files: StudioOutputFile[] = collectUrls(result).map((url) => ({ kind: "url", url }))
        if (files.length === 0) return { state: "failed", error: new StudioFailure("provider-error", "The provider returned no output").toError() }
        return { state: "done", files, costUsd: null }
      } catch (error) {
        // A job that ran and failed answers its result URL with a 4xx; a 5xx or a rate limit may pass, so those are the runner's to retry.
        if (error instanceof StudioFailure && (error.code === "bad-request" || error.code === "moderation")) return { state: "failed", error: error.toError() }
        throw error
      }
    },

    async cancel(key, ref) {
      if (ref.cancelUrl) await call(key, onQueue(ref.cancelUrl), { method: "PUT" })
    },
  }
}

export function mapFalModel(raw: unknown, kind: StudioKind, category: string, specs: Map<string, InputSpec>): StudioModel | null {
  if (!isRecord(raw)) return null
  const id = asString(raw.endpoint_id)
  const meta = isRecord(raw.metadata) ? raw.metadata : {}
  if (!id || asString(meta.status) === "deprecated") return null
  if (kind === "audio" || kind === "transcript") return mapFalAudioModel(raw, id, meta, kind, category, specs)
  const imageCategory = category.startsWith("image-to-")
  const doc = isRecord(meta.openapi) ? meta.openapi : isRecord(raw.openapi) ? raw.openapi : null
  const input = doc ? inputSchemaOf(doc) : null
  let imageInput: StudioModel["imageInput"] = imageCategory ? "required" : "none"
  let described: ReturnType<typeof describeInput> | null = null
  if (doc && input) {
    described = describeInput(doc, input, kind)
    if (!described.drivable || !isRecord(input.properties) || !input.properties.prompt) return null
    imageInput = described.imageInput
  }
  // An image-to-X model whose image field we could not find cannot be driven.
  if (imageCategory && (!described || described.imageInput === "none")) return null
  specs.set(id, described?.spec ?? TEXT_ONLY_SPEC)
  return withStudioModelDefaults({
    provider: "fal", id, kind,
    label: asString(meta.display_name) ?? id,
    description: asString(meta.description),
    imageInput,
    maxInputImages: described?.maxInputImages ?? 0,
    aspectRatios: described?.aspectRatios ?? [],
    resolutions: described?.resolutions ?? [],
    durations: kind === "video" ? described?.durations ?? [] : [],
    maxCount: kind === "video" ? 1 : described?.maxCount ?? 1,
    audio: kind === "video" && (described?.audio ?? false),
    price: null,
  })
}

/** An audio or transcription endpoint. Without its schema nothing can be filled in reliably, so it is left out. */
function mapFalAudioModel(raw: Json, id: string, meta: Json, kind: "audio" | "transcript", category: string, specs: Map<string, InputSpec>): StudioModel | null {
  const title = asString(meta.display_name) ?? id
  const tags = asArray(meta.tags ?? raw.tags).filter((tag): tag is string => typeof tag === "string")
  const audioKind = kind === "audio" ? classifyFalAudio(id, category, title, tags) : null
  if (kind === "audio" && !audioKind) return null
  const doc = isRecord(meta.openapi) ? meta.openapi : isRecord(raw.openapi) ? raw.openapi : null
  const input = doc ? inputSchemaOf(doc) : null
  if (!doc || !input) return null
  const described = describeInput(doc, input, kind, audioKind)
  if (!described.drivable) return null
  specs.set(id, described.spec)
  const known = FAL_AUDIO_TABLE[tableKey(id)]
  const extra = { ...described.extra }
  // fal's own listing gives ElevenLabs' voices as a default name only.
  if (kind === "audio" && audioKind === "speech" && described.spec.voice && !extra.voices?.length && tableKey(id).startsWith("elevenlabs/")) extra.voices = ELEVEN_VOICES
  // Scribe answers with word times only (segments are built from them).
  if (kind === "transcript" && tableKey(id).startsWith("elevenlabs/speech-to-text")) extra.timestamps = ["segments", "words"]
  return withStudioModelDefaults({
    provider: "fal", id, kind,
    label: title,
    description: asString(meta.description),
    price: known?.price ?? null,
    ...extra,
  })
}
