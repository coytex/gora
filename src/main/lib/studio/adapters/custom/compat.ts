/**
 * Студия, custom providers: the "openai-compatible" shape. The wire work is the same code the OpenAI, OpenRouter and local-engine
 * adapters use (openai-audio.ts: speech bytes, multipart or base64 transcription); images are POST /images/generations. Only the
 * base URL, the auth and the guarded fetch differ.
 */
import type { StudioAudioFormat, StudioModel } from "../../../../../shared/studio"
import type { StudioCustomOperationSpec } from "../../../../../shared/studio-custom-providers"
import { IMAGE_MAX_BYTES } from "../../download"
import { StudioFailure } from "../../errors"
import { asArray, asString, isRecord, providerJson, SYNC_IMAGE_TIMEOUT_MS, type FetchLike } from "../../http"
import { speech, transcribe, type AudioEndpoint } from "../openai-audio"
import type { StudioInputAudio, StudioOutputFile, StudioRequest, StudioSubmitResult } from "../types"

/** The sizes the picker's ratios mean for an OpenAI-shaped image server. */
const SIZES: Record<string, string> = { "1:1": "1024x1024", "3:2": "1536x1024", "2:3": "1024x1536", "16:9": "1792x1024", "9:16": "1024x1792" }
const SPEECH_FORMAT: Record<StudioAudioFormat, string> = { mp3: "mp3", wav: "wav", ogg: "opus", flac: "flac" }

export interface CompatEnv { baseUrl: string; fetch: FetchLike; key: string }

const endpointOf = (env: CompatEnv): AudioEndpoint => ({ baseUrl: env.baseUrl, fetch: env.fetch, headers: {}, key: env.key })

export async function compatSubmit(
  env: CompatEnv, op: Extract<StudioCustomOperationSpec, { shape: "openai-compatible" }>, model: StudioModel, request: StudioRequest,
  audio: StudioInputAudio | null, signal: AbortSignal,
): Promise<StudioSubmitResult> {
  if (model.kind === "image") {
    const size = /^\d{2,5}x\d{2,5}$/.test(request.resolution ?? "") ? request.resolution : request.aspectRatio ? SIZES[request.aspectRatio] : undefined
    const reply = await providerJson({
      fetch: env.fetch, url: `${env.baseUrl}/images/generations`, headers: {}, key: env.key, timeoutMs: Math.max(SYNC_IMAGE_TIMEOUT_MS, request.timeoutMs),
      body: {
        model: model.id, prompt: request.prompt,
        ...(request.count > 1 ? { n: request.count } : {}),
        ...(size ? { size } : {}),
        ...(op.imageResponse !== "auto" ? { response_format: op.imageResponse } : {}),
      },
    })
    const files = asArray(isRecord(reply.json) ? reply.json.data : null).flatMap((entry): StudioOutputFile[] => {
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
  }
  if (model.kind === "audio") {
    if (!request.prompt.trim()) throw new StudioFailure("bad-request", "There is no text to speak")
    const { bytes } = await speech(endpointOf(env), {
      timeoutMs: request.timeoutMs, signal,
      body: {
        model: model.id, input: request.prompt, voice: request.voice ?? model.voices[0]?.id ?? "alloy",
        response_format: SPEECH_FORMAT[request.format ?? "mp3"],
        ...(request.speed !== null && model.speed ? { speed: request.speed } : {}),
        ...(request.instructions && model.instructions ? { instructions: request.instructions } : {}),
      },
    })
    return { state: "done", files: [{ kind: "bytes", bytes }], costUsd: null }
  }
  if (!audio) throw new StudioFailure("bad-request", "There is no audio to transcribe")
  const times = model.timestamps.length > 0
  const { transcript } = await transcribe(endpointOf(env), {
    model: model.id, audio, body: op.transcriptionBody, timeoutMs: request.timeoutMs, signal,
    responseFormat: times ? "verbose_json" : "json",
    granularities: times ? (request.timestamps === "words" && model.timestamps.includes("words") ? ["segment", "word"] : ["segment"]) : [],
    language: request.language, prompt: request.prompt.trim() ? request.prompt : null, diarize: false,
  })
  return { state: "done", files: [], costUsd: null, transcript }
}
