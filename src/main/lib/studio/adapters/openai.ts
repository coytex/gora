/**
 * Студия: OpenAI. Images are one synchronous call that answers with base64: /images/generations for a prompt, /images/edits
 * (multipart) when the owner attached reference images. Speech (/audio/speech, bytes) and transcription (/audio/transcriptions,
 * multipart) are synchronous too. OpenAI has no video API any more, and `/models` says nothing about what a model can do, so
 * the capabilities of each family sit here.
 */
import { withStudioModelDefaults, type StudioAudioFormat, type StudioKind, type StudioModel, type StudioVoice } from "../../../../shared/studio"
import { IMAGE_MAX_BYTES } from "../download"
import { StudioFailure } from "../errors"
import { asArray, asString, isRecord, providerJson, SYNC_IMAGE_TIMEOUT_MS } from "../http"
import { openAiAudioPrice } from "./audio-prices"
import { bearer, speech, transcribe, type AudioEndpoint } from "./openai-audio"
import type { AdapterDeps, StudioAdapter, StudioInputAudio, StudioOutputFile, StudioRequest, StudioSubmitResult } from "./types"

export const OPENAI_BASE = "https://api.openai.com/v1"

/** The sizes OpenAI takes for each ratio the picker offers; the model decides every other detail. */
const SIZES: Record<string, string> = { "1:1": "1024x1024", "3:2": "1536x1024", "2:3": "1024x1536", "7:4": "1792x1024", "4:7": "1024x1792" }
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }

export function mapOpenAiModel(id: string): StudioModel | null {
  const gpt = /^(gpt-image|chatgpt-image)/.test(id)
  if (!gpt && id !== "dall-e-3") return null
  return withStudioModelDefaults({
    provider: "openai", id, kind: "image", label: id, description: null,
    // gpt-image models edit up to 16 images; dall-e-3 only generates and makes one image per request.
    imageInput: gpt ? "optional" : "none",
    maxInputImages: gpt ? 16 : 0,
    aspectRatios: gpt ? ["1:1", "3:2", "2:3"] : ["1:1", "7:4", "4:7"],
    resolutions: [], durations: [],
    maxCount: gpt ? 4 : 1,
    audio: false,
    // Billed per token, and the figure depends on quality and size: no honest per-image price to show.
    price: null,
  })
}

/** What OpenAI's audio endpoints accept per model family (its `/models` lists ids only). */
const SPEECH_ID = /^(tts-1(-hd)?|gpt-4o-mini-tts)(-\d{4}-\d{2}-\d{2}|-\d{4})?$/
const TRANSCRIBE_ID = /^(whisper-1|gpt-4o-transcribe|gpt-4o-mini-transcribe)(-\d{4}-\d{2}-\d{2})?$/
const OPENAI_SPEECH_TEXT_MAX = 4096
const OPENAI_TRANSCRIBE_BYTES_MAX = 24 * 1024 * 1024
const BASE_VOICES = ["alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"]
/** Only gpt-4o-mini-tts has these. */
const EXTRA_VOICES = ["ballad", "verse", "marin", "cedar"]
const voiceList = (ids: string[]): StudioVoice[] => ids.map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1), language: null }))
/** The container OpenAI calls "opus" is an Ogg file. */
const SPEECH_FORMAT: Record<StudioAudioFormat, string> = { mp3: "mp3", wav: "wav", ogg: "opus", flac: "flac" }

export function mapOpenAiAudioModel(id: string, kind: StudioKind): StudioModel | null {
  if (kind === "audio" && SPEECH_ID.test(id)) {
    const mini = id.startsWith("gpt-4o-mini-tts")
    return withStudioModelDefaults({
      provider: "openai", id, kind: "audio", audioKind: "speech", label: id, description: null,
      price: openAiAudioPrice(id),
      voices: voiceList(mini ? [...BASE_VOICES, ...EXTRA_VOICES] : BASE_VOICES),
      textMax: OPENAI_SPEECH_TEXT_MAX,
      instructions: mini,
      // gpt-4o-mini-tts takes no speed.
      speed: mini ? null : { min: 0.25, max: 4 },
      formats: ["mp3", "wav", "ogg", "flac"],
    })
  }
  if (kind === "transcript" && TRANSCRIBE_ID.test(id)) {
    const whisper = id.startsWith("whisper-1")
    return withStudioModelDefaults({
      provider: "openai", id, kind: "transcript", label: id, description: null,
      price: openAiAudioPrice(id),
      audioInput: "required",
      maxInputBytes: OPENAI_TRANSCRIBE_BYTES_MAX,
      // Only whisper-1 answers verbose_json with times; the gpt-4o models give text.
      timestamps: whisper ? ["segments", "words"] : [],
    })
  }
  return null
}

export function createOpenAiAdapter(deps: AdapterDeps = {}): StudioAdapter {
  const doFetch = deps.fetch ?? fetch
  const call = (key: string, path: string, init: { body?: unknown; timeoutMs?: number } = {}) =>
    providerJson({ fetch: doFetch, url: `${OPENAI_BASE}${path}`, headers: { Authorization: `Bearer ${key}` }, key, ...init })

  const endpointOf = (key: string): AudioEndpoint => ({ baseUrl: OPENAI_BASE, fetch: doFetch, headers: bearer(key), key })

  async function submitAudio(key: string, model: StudioModel, request: StudioRequest, audio: StudioInputAudio | null, signal: AbortSignal): Promise<StudioSubmitResult> {
    const endpoint = endpointOf(key)
    if (model.kind === "audio") {
      if (!request.prompt.trim()) throw new StudioFailure("bad-request", "There is no text to speak")
      const { bytes } = await speech(endpoint, {
        timeoutMs: request.timeoutMs, signal,
        body: {
          model: model.id, input: request.prompt, voice: request.voice ?? "alloy",
          response_format: SPEECH_FORMAT[request.format ?? "mp3"],
          ...(request.speed !== null && model.speed ? { speed: request.speed } : {}),
          ...(request.instructions && model.instructions ? { instructions: request.instructions } : {}),
        },
      })
      return { state: "done", files: [{ kind: "bytes", bytes }], costUsd: null }
    }
    if (!audio) throw new StudioFailure("bad-request", "There is no audio to transcribe")
    const times = model.timestamps.length > 0
    const { transcript } = await transcribe(endpoint, {
      model: model.id, audio, body: "multipart", timeoutMs: request.timeoutMs, signal,
      responseFormat: times ? "verbose_json" : "json",
      granularities: times ? (request.timestamps === "words" && model.timestamps.includes("words") ? ["segment", "word"] : ["segment"]) : [],
      language: request.language, prompt: request.prompt.trim() ? request.prompt : null, diarize: false,
    })
    return { state: "done", files: [], costUsd: null, transcript }
  }

  return {
    id: "openai",

    async listModels(key, kind) {
      if (kind !== "image" && kind !== "audio" && kind !== "transcript") return []
      const { json } = await call(key, "/models")
      const ids = asArray(isRecord(json) ? json.data : null).map((entry) => (isRecord(entry) ? asString(entry.id) : null))
      return ids.flatMap((id) => {
        const model = id ? (kind === "image" ? mapOpenAiModel(id) : mapOpenAiAudioModel(id, kind)) : null
        return model ? [model] : []
      })
    },

    async test(key) {
      await call(key, "/models")
    },

    async submit(key, model, request, { images, audio }, signal) {
      if (model.kind === "audio" || model.kind === "transcript") return submitAudio(key, model, request, audio, signal)
      const size = request.aspectRatio ? SIZES[request.aspectRatio] : undefined
      let reply
      if (images.length) {
        const form = new FormData()
        form.set("model", model.id)
        form.set("prompt", request.prompt)
        if (request.count > 1) form.set("n", String(request.count))
        if (size) form.set("size", size)
        images.forEach((image, index) => form.append("image[]", new Blob([new Uint8Array(image.bytes)], { type: image.mime }), `image-${index + 1}.${EXTENSIONS[image.mime] ?? "png"}`))
        reply = await call(key, "/images/edits", { body: form, timeoutMs: SYNC_IMAGE_TIMEOUT_MS })
      } else {
        reply = await call(key, "/images/generations", {
          timeoutMs: SYNC_IMAGE_TIMEOUT_MS,
          body: {
            model: model.id, prompt: request.prompt,
            ...(request.count > 1 ? { n: request.count } : {}),
            ...(size ? { size } : {}),
            // gpt-image models always answer base64 and reject the field; dall-e-3 defaults to a URL.
            ...(model.id === "dall-e-3" ? { response_format: "b64_json" } : {}),
          },
        })
      }
      const body = isRecord(reply.json) ? reply.json : {}
      const files = asArray(body.data).flatMap((entry): StudioOutputFile[] => {
        if (!isRecord(entry)) return []
        const b64 = asString(entry.b64_json)
        if (b64) {
          if ((b64.length * 3) / 4 > IMAGE_MAX_BYTES + 3) throw new StudioFailure("too-large", "The output is larger than Studio stores")
          return [{ kind: "bytes", bytes: Buffer.from(b64, "base64") }]
        }
        const url = asString(entry.url)
        return url ? [{ kind: "url", url }] : []
      })
      if (files.length === 0) throw new StudioFailure("provider-error", "The provider returned no image")
      return { state: "done", files, costUsd: null }
    },

    async poll() {
      throw new StudioFailure("internal", "OpenAI images are synchronous: there is no job to poll")
    },
  }
}
