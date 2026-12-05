/**
 * Студия: Replicate. A model is `owner/name`; the catalog is two or three of Replicate's curated collections, with each model's
 * input schema (`latest_version.openapi_schema`) telling us which fields it takes. A job is a prediction: create, poll, read
 * `output` (a URL, a list of URLs or an object). Replicate deletes outputs an hour after the job ends, and serves them from
 * *.replicate.delivery, which wants the same token.
 */
import { readFile } from "node:fs/promises"
import { withStudioModelDefaults, type StudioAudioKind, type StudioKind, type StudioModel } from "../../../../shared/studio"
import { StudioFailure, failureFromText } from "../errors"
import { asArray, asNumber, asString, isRecord, providerJson } from "../http"
import { buildInput, collectUrls, describeInput, parseTranscript, TEXT_ONLY_SPEC, type InputSpec } from "./schema"
import { dataUrl, isOwnHost, type AdapterDeps, type StudioAdapter, type StudioInputAudio, type StudioOutputFile, type StudioPollResult } from "./types"

const BASE = "https://api.replicate.com/v1"
/** Collection slugs per kind. A slug Replicate does not have is skipped, so a wrong guess costs one request. */
const COLLECTIONS: Record<StudioKind, string[]> = {
  image: ["text-to-image", "image-editing"],
  video: ["text-to-video", "image-to-video"],
  // Replicate has no sound-effects collection: those come from the music one (classifyReplicateAudio) when a model says so.
  audio: ["text-to-speech", "ai-music-generation"],
  transcript: ["speech-to-text"],
}
/** Replicate's own advice: a data URL for a file up to about 1 MB, the files API above that. */
const INLINE_AUDIO_BYTES = 1024 * 1024
/** A prediction the provider keeps running longer than this is cut off on their side too (jobs are cheaper to stop than to forget). */
const CANCEL_AFTER: Record<StudioKind, string> = { image: "10m", video: "40m", audio: "20m", transcript: "60m" }

interface ReplicateSpec { spec: InputSpec; version: string | null }

/** speech, music or sfx for a model of the audio collections. */
export function classifyReplicateAudio(collection: string, id: string, description: string | null): StudioAudioKind {
  if (collection === "text-to-speech") return "speech"
  return /sound.?effect|sfx|foley|audiogen/i.test(`${id} ${description ?? ""}`) ? "sfx" : "music"
}

function inputSchemaOf(raw: Record<string, unknown>): { doc: Record<string, unknown>; input: Record<string, unknown> } | null {
  const version = isRecord(raw.latest_version) ? raw.latest_version : null
  const doc = version && isRecord(version.openapi_schema) ? version.openapi_schema : null
  const components = doc && isRecord(doc.components) ? doc.components : null
  const schemas = components && isRecord(components.schemas) ? components.schemas : null
  return doc && schemas && isRecord(schemas.Input) ? { doc, input: schemas.Input } : null
}

export function mapReplicateModel(raw: unknown, kind: StudioKind, collection: string, specs: Map<string, ReplicateSpec>): StudioModel | null {
  if (!isRecord(raw)) return null
  const owner = asString(raw.owner)
  const name = asString(raw.name)
  if (!owner || !name) return null
  const id = `${owner}/${name}`
  const schema = inputSchemaOf(raw)
  if (kind === "audio" || kind === "transcript") return mapReplicateAudioModel(raw, id, kind, collection, schema, specs)
  const described = schema ? describeInput(schema.doc, schema.input, kind) : null
  if (described && !described.drivable) return null
  // Without a schema only a plain text-to-X model can be driven: its one field is `prompt`.
  const imageCollection = collection === "image-editing" || collection === "image-to-video"
  if (imageCollection && (!described || described.imageInput === "none")) return null
  const version = isRecord(raw.latest_version) ? asString(raw.latest_version.id) : null
  // Official models are called by name; the rest by their version.
  specs.set(id, { spec: described?.spec ?? TEXT_ONLY_SPEC, version: raw.is_official === true ? null : version })
  return withStudioModelDefaults({
    provider: "replicate", id, kind,
    label: id,
    description: asString(raw.description),
    imageInput: described?.imageInput ?? "none",
    maxInputImages: described?.maxInputImages ?? 0,
    aspectRatios: described?.aspectRatios ?? [],
    resolutions: described?.resolutions ?? [],
    durations: kind === "video" ? described?.durations ?? [] : [],
    maxCount: kind === "video" ? 1 : described?.maxCount ?? 1,
    audio: kind === "video" && (described?.audio ?? false),
    // Replicate publishes prices on model pages only, not through the API.
    price: null,
  })
}

/** Without the input schema the field names are unknown, and guessing them would spend money on failures: such a model is left out. */
function mapReplicateAudioModel(raw: Record<string, unknown>, id: string, kind: "audio" | "transcript", collection: string, schema: ReturnType<typeof inputSchemaOf>, specs: Map<string, ReplicateSpec>): StudioModel | null {
  if (!schema) return null
  const description = asString(raw.description)
  const audioKind = kind === "audio" ? classifyReplicateAudio(collection, id, description) : null
  const described = describeInput(schema.doc, schema.input, kind, audioKind)
  if (!described.drivable) return null
  const version = isRecord(raw.latest_version) ? asString(raw.latest_version.id) : null
  specs.set(id, { spec: described.spec, version: raw.is_official === true ? null : version })
  return withStudioModelDefaults({ provider: "replicate", id, kind, label: id, description, price: null, ...described.extra })
}

export function createReplicateAdapter(deps: AdapterDeps = {}): StudioAdapter {
  const doFetch = deps.fetch ?? fetch
  const call = (key: string, path: string, init: { method?: "GET" | "POST"; body?: unknown; headers?: Record<string, string> } = {}) =>
    providerJson({ fetch: doFetch, url: `${BASE}${path}`, key, method: init.method, body: init.body, headers: { Authorization: `Bearer ${key}`, ...init.headers } })
  const specs = new Map<string, ReplicateSpec>()

  /** The URL a model reads the input audio from: a data URL for a small file, else Replicate's files API. */
  async function audioUrl(key: string, audio: StudioInputAudio): Promise<string> {
    const bytes = await readFile(audio.path)
    if (bytes.length <= INLINE_AUDIO_BYTES) return `data:${audio.mime};base64,${bytes.toString("base64")}`
    const form = new FormData()
    form.append("content", new Blob([new Uint8Array(bytes)], { type: audio.mime }), `audio.${audio.mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin"}`)
    const { json } = await call(key, "/files", { body: form })
    const urls = isRecord(json) && isRecord(json.urls) ? json.urls : {}
    const get = asString(urls.get)
    let parsed: URL | null = null
    try { parsed = get ? new URL(get) : null } catch { parsed = null }
    // The URL is handed to a model that fetches it with the same token, so it has to be Replicate's.
    if (!parsed || !isOwnHost(parsed, "api.replicate.com")) throw new StudioFailure("provider-error", "The provider did not accept the audio upload")
    return parsed.toString()
  }

  return {
    id: "replicate",

    async listModels(key, kind) {
      const results = await Promise.allSettled(COLLECTIONS[kind].map(async (collection) => {
        try {
          const { json } = await call(key, `/collections/${collection}`)
          return asArray(isRecord(json) ? json.models : null).map((raw) => mapReplicateModel(raw, kind, collection, specs))
        } catch (error) {
          if (error instanceof StudioFailure && error.code === "bad-request") return []
          throw error
        }
      }))
      const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
      // One collection down is fine; all of them down is the provider's answer to show.
      if (failed && results.every((result) => result.status === "rejected")) throw failed.reason
      const seen = new Set<string>()
      return results.flatMap((result) => (result.status === "fulfilled" ? result.value : []))
        .filter((model): model is StudioModel => model !== null && (seen.has(model.id) ? false : (seen.add(model.id), true)))
    },

    async test(key) {
      await call(key, "/account")
    },

    async submit(key, model, request, { images, audio }) {
      const known = specs.get(model.id) ?? { spec: TEXT_ONLY_SPEC, version: null }
      if (model.kind === "transcript" && !audio) throw new StudioFailure("bad-request", "This model needs an audio file")
      const url = model.kind === "transcript" && audio ? await audioUrl(key, audio) : null
      const input = buildInput(known.spec, request, images.map(dataUrl), url)
      const headers = { "Cancel-After": CANCEL_AFTER[model.kind] }
      const { json } = known.version
        ? await call(key, "/predictions", { body: { version: known.version, input }, headers })
        : await call(key, `/models/${model.id}/predictions`, { body: { input }, headers })
      const id = isRecord(json) ? asString(json.id) : null
      if (!id) throw new StudioFailure("provider-error", "The provider did not return a prediction id")
      const ref: Record<string, string> = { id }
      // What `poll` needs to read a transcription: the model's own answer has no idea where in the recording a chunk sits.
      if (model.kind === "transcript") {
        ref.kind = "transcript"
        ref.offsetSec = String(audio?.offsetSec ?? 0)
        if (audio?.durationSec) ref.durationSec = String(audio.durationSec)
        if (request.timestamps === "words") ref.words = "1"
      }
      return { state: "pending", ref }
    },

    async poll(key, ref): Promise<StudioPollResult> {
      if (!ref.id) throw new StudioFailure("internal", "Lost the job reference")
      const { json } = await call(key, `/predictions/${encodeURIComponent(ref.id)}`)
      const body = isRecord(json) ? json : {}
      switch (body.status) {
        case "succeeded": {
          if (ref.kind === "transcript") {
            const transcript = parseTranscript(body.output, { offsetSec: Number(ref.offsetSec) || 0, durationSec: asNumber(ref.durationSec), words: ref.words === "1" })
            if (!transcript) return { state: "failed", error: new StudioFailure("provider-error", body.data_removed === true ? "The provider already deleted the output" : "The provider returned no transcript").toError() }
            return { state: "done", files: [], costUsd: null, transcript }
          }
          const files: StudioOutputFile[] = collectUrls(body.output).map((url) => ({ kind: "url", url }))
          if (files.length === 0) {
            const gone = body.data_removed === true
            return { state: "failed", error: new StudioFailure("provider-error", gone ? "The provider already deleted the output" : "The provider returned no output").toError() }
          }
          return { state: "done", files, costUsd: null }
        }
        case "failed":
          return { state: "failed", error: failureFromText(asString(body.error) ?? "The prediction failed", key).toError() }
        case "canceled":
        case "aborted":
          return { state: "failed", error: { code: "canceled", message: null } }
        default:
          return { state: "running", progress: null }
      }
    },

    async cancel(key, ref) {
      if (ref.id) await call(key, `/predictions/${encodeURIComponent(ref.id)}/cancel`, { method: "POST" })
    },

    downloadAuthorization: (key, url) => (isOwnHost(url, "replicate.delivery") || isOwnHost(url, "api.replicate.com") ? `Bearer ${key}` : null),
  }
}
