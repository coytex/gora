/**
 * Студия: the adapter of the keyless local-server provider. It lists the models the installed engines offer and runs a job on
 * an engine of the engine runtime (engines/service.ts): speech and transcription through an OpenAI-shaped speaches, images
 * through sd.cpp's native async API. Every call goes through `engines.acquire` (starts a stopped engine, holds off the idle
 * stop) and the origin-checked engine request. A job finishes inside `submit` (the runner has no per-job state to resume: a
 * restart re-queues it, see the plan's restart rules); the abort signal cancels the request and, for images, the engine's job.
 *
 * Results come back as bytes, or as a staged file when larger than 10 MB. A transcript is normalised to seconds.
 */
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { basename } from "node:path"
import { Readable } from "node:stream"
import type { StudioAudioFormat, StudioModel, StudioProviderId, StudioTarget, StudioTranscript } from "../../../../shared/studio"
import { SDCPP_RUNS } from "../engines/catalog-data"
import { engineJson, ENGINE_SPILL_BYTES } from "../engines/engine-fetch"
import { imageSize, parseLocalModelId } from "../engines/models"
import type { StudioEnginesLocal } from "../engines/service"
import { asFailure, StudioFailure } from "../errors"
import type { StudioAdapter, StudioInputAudio, StudioRequest, StudioSubmitResult } from "./types"

export interface LocalAdapterDeps {
  id: StudioProviderId
  target: StudioTarget
  engines: StudioEnginesLocal
  /** Poll interval of an image job, ms. */
  pollMs?: number
}

const SPEECH_MIME: Record<StudioAudioFormat, string> = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac" }
/** The response_format speaches takes for each of Studio's formats (ogg is Opus in an Ogg container). */
const SPEECH_FORMAT: Record<StudioAudioFormat, string> = { mp3: "mp3", wav: "wav", ogg: "opus", flac: "flac" }

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return }
  const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve() }, ms)
  const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
  signal.addEventListener("abort", onAbort, { once: true })
})

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null)
const str = (value: unknown): string => (typeof value === "string" ? value : "")
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {})

/** An OpenAI `verbose_json` transcription → StudioTranscript, every time shifted by the chunk's offset. */
export function mapVerboseTranscript(json: unknown, audio: StudioInputAudio, wantWords: boolean): StudioTranscript {
  const doc = rec(json)
  const offset = audio.offsetSec
  const rawSegments = Array.isArray(doc.segments) ? doc.segments.map(rec) : []
  const segments = rawSegments.flatMap((s) => {
    const text = str(s.text).trim()
    const start = num(s.start)
    const end = num(s.end)
    return text && start !== null && end !== null ? [{ start: start + offset, end: end + offset, text, speaker: null }] : []
  })
  const fromTop = Array.isArray(doc.words) ? doc.words.map(rec) : []
  const rawWords = fromTop.length ? fromTop : rawSegments.flatMap((s) => (Array.isArray(s.words) ? s.words.map(rec) : []))
  const words = rawWords.flatMap((w) => {
    const word = str(w.word).trim()
    const start = num(w.start)
    const end = num(w.end)
    return word && start !== null && end !== null ? [{ start: start + offset, end: end + offset, word }] : []
  })
  const text = str(doc.text).trim() || segments.map((s) => s.text).join(" ")
  return {
    language: str(doc.language) || null,
    durationSec: num(doc.duration) ?? audio.durationSec,
    text,
    segments,
    words: wantWords && words.length ? words : null,
    truncated: false,
  }
}

/** A multipart body that streams the audio file from disk (a 200 MB upload never sits in memory). */
async function multipartTranscription(fields: Array<[string, string]>, audio: StudioInputAudio): Promise<{ body: Readable; contentType: string; contentLength: number }> {
  const boundary = `----gora${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`
  const text = fields.map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("")
  const filename = basename(audio.path).replace(/[^\w.-]/g, "_") || "audio"
  const head = Buffer.from(`${text}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${audio.mime}\r\n\r\n`)
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  const size = (await stat(audio.path)).size
  const body = Readable.from((async function* () {
    yield head
    for await (const chunk of createReadStream(audio.path)) yield chunk as Buffer
    yield tail
  })())
  return { body, contentType: `multipart/form-data; boundary=${boundary}`, contentLength: head.length + size + tail.length }
}

export function createLocalAdapter({ id, target, engines, pollMs = 2000 }: LocalAdapterDeps): StudioAdapter {
  const available = async () => {
    const overview = await engines.overview()
    const usable = overview.engines.some((e) => e.target === target && (e.state === "ready" || e.state === "stopped" || e.state === "starting"))
    return usable ? { ok: true, reasonKey: null } : { ok: false, reasonKey: "studio.engines.noneReady" }
  }

  /** A transport failure while an engine was busy may be its death: say what killed it. */
  async function explain(engineId: string, error: unknown): Promise<StudioFailure> {
    const failure = asFailure(error)
    if (failure.code !== "unreachable" && failure.code !== "internal") return failure
    const code = await engines.diagnose(engineId).catch(() => null)
    if (code === "engine-out-of-memory") return new StudioFailure(code, "The engine ran out of memory: raise its limit or pick a lighter model")
    if (code === "engine-offline") return new StudioFailure(code, "The engine stopped during the job")
    return failure
  }

  async function speech(base: string, apiKey: string | null, engineModelId: string, model: StudioModel, request: StudioRequest, signal: AbortSignal): Promise<StudioSubmitResult> {
    const format = request.format ?? "mp3"
    const voice = request.voice ?? model.voices[0]?.id
    const staging = await engines.stagingDir()
    const reply = await engines.request({
      url: `${base}/v1/audio/speech`, method: "POST", signal, key: apiKey,
      headers: { ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), "Content-Type": "application/json" },
      body: JSON.stringify({ model: engineModelId, input: request.prompt, ...(voice ? { voice } : {}), response_format: SPEECH_FORMAT[format], ...(request.speed ? { speed: request.speed } : {}) }),
      headersTimeoutMs: request.timeoutMs, bodyTimeoutMs: request.timeoutMs, spill: { dir: staging, thresholdBytes: ENGINE_SPILL_BYTES },
    })
    if (reply.file) return { state: "done", files: [{ kind: "file", path: reply.file, mime: SPEECH_MIME[format] }] }
    if (!reply.body || !reply.body.length) throw new StudioFailure("provider-error", "The speech engine returned no audio")
    return { state: "done", files: [{ kind: "bytes", bytes: reply.body }] }
  }

  async function transcribe(base: string, apiKey: string | null, engineModelId: string, request: StudioRequest, audio: StudioInputAudio, signal: AbortSignal): Promise<StudioSubmitResult> {
    const fields: Array<[string, string]> = [["model", engineModelId], ["response_format", "verbose_json"], ["timestamp_granularities[]", "segment"]]
    if (request.timestamps === "words") fields.push(["timestamp_granularities[]", "word"])
    if (request.language) fields.push(["language", request.language])
    if (request.prompt.trim()) fields.push(["prompt", request.prompt.trim().slice(0, 1000)])
    const multipart = await multipartTranscription(fields, audio)
    const reply = await engines.request({
      url: `${base}/v1/audio/transcriptions`, method: "POST", signal, key: apiKey,
      headers: { ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), "Content-Type": multipart.contentType },
      body: multipart.body, contentLength: multipart.contentLength,
      headersTimeoutMs: request.timeoutMs, bodyTimeoutMs: 60_000, maxBytes: 64 * 1024 * 1024,
    })
    let json: unknown
    try { json = JSON.parse(reply.body?.toString("utf8") ?? "null") } catch { throw new StudioFailure("provider-error", "The transcription engine sent an unreadable answer") }
    return { state: "done", files: [], transcript: mapVerboseTranscript(json, audio, request.timestamps === "words") }
  }

  async function image(base: string, apiKey: string | null, engineId: string, engineModelId: string, request: StudioRequest, signal: AbortSignal): Promise<StudioSubmitResult> {
    const run = engines.sdcppRun(engineModelId) ?? SDCPP_RUNS[engineModelId]
    if (!run) throw new StudioFailure("unsupported", "This image model has no run recipe")
    const side = Number(request.resolution) || run.sides[0]!
    const { width, height } = imageSize(request.aspectRatio, Math.min(side, run.maxSide))
    const call = (path: string, init: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal } = {}) => engineJson(engines.request, { url: `${base}${path}`, apiKey, signal: init.signal ?? signal, headersTimeoutMs: 30_000, bodyTimeoutMs: 120_000, maxBytes: 200 * 1024 * 1024, ...init })
    let submit: Awaited<ReturnType<typeof call>>
    try {
      submit = await call("/sdcpp/v1/img_gen", {
        method: "POST",
        body: {
          prompt: request.prompt, width, height, ...(request.seed !== undefined ? { seed: request.seed } : {}), batch_count: request.count,
          sample_params: { sample_steps: run.sample.steps, sample_method: run.sample.method, guidance: { txt_cfg: run.sample.cfg, ...(run.sample.distilled ? { distilled_guidance: run.sample.distilled } : {}) } },
        },
      })
    } catch (error) {
      // Aborted while sending: the engine may have accepted the job and its id never reached us. Restart it so no orphan keeps computing.
      if (signal.aborted) await engines.onRestartInterrupted(engineId).catch(() => undefined)
      throw error
    }
    const jobId = str(rec(submit.json).id)
    if (!jobId) throw new StudioFailure("provider-error", "The image engine did not accept the job")
    const deadline = Date.now() + request.timeoutMs
    let completed = false
    try {
      for (;;) {
        await sleep(pollMs, signal)
        if (Date.now() > deadline) throw new StudioFailure("timeout", "The image took too long")
        const job = rec((await call(`/sdcpp/v1/jobs/${encodeURIComponent(jobId)}`)).json)
        const status = str(job.status)
        if (status === "completed") {
          const images = Array.isArray(rec(job.result).images) ? (rec(job.result).images as unknown[]).map(rec) : []
          const files = images.flatMap((entry) => (str(entry.b64_json) ? [{ kind: "bytes" as const, bytes: Buffer.from(str(entry.b64_json), "base64") }] : []))
          if (!files.length) throw new StudioFailure("provider-error", "The image engine finished without an image")
          completed = true
          return { state: "done", files }
        }
        if (status === "failed") throw new StudioFailure("provider-error", str(rec(job.error).message) || "The image engine failed")
        if (status === "cancelled") throw new StudioFailure("canceled", null)
      }
    } catch (error) {
      // Stop the engine's work too: a cancelled request must not leave a 5-minute computation behind.
      if (!completed) await engineJson(engines.request, { url: `${base}/sdcpp/v1/jobs/${encodeURIComponent(jobId)}/cancel`, method: "POST", apiKey, headersTimeoutMs: 5000, bodyTimeoutMs: 5000 }).catch(() => undefined)
      throw error
    }
  }

  return {
    id,

    async listModels(_key, kind) { return engines.models(kind, target) },

    async test() {
      const status = await available()
      if (!status.ok) throw new StudioFailure("engine-unavailable", status.reasonKey)
    },

    available,

    async submit(_key, model, request, inputs, signal) {
      const parsed = parseLocalModelId(model.id)
      if (!parsed) throw new StudioFailure("bad-request", "Not a local model id")
      const lease = await engines.acquire(parsed.engineId, { modelId: parsed.modelId })
      try {
        if (model.kind === "audio") return await speech(lease.baseUrl, lease.apiKey, parsed.modelId, model, request, signal)
        if (model.kind === "transcript") {
          if (!inputs.audio) throw new StudioFailure("bad-request", "A transcript needs an audio file")
          return await transcribe(lease.baseUrl, lease.apiKey, parsed.modelId, request, inputs.audio, signal)
        }
        if (model.kind === "image") return await image(lease.baseUrl, lease.apiKey, parsed.engineId, parsed.modelId, request, signal)
        throw new StudioFailure("unsupported", "This engine does not make that kind of output")
      } catch (error) {
        if (signal.aborted) throw error
        throw await explain(parsed.engineId, error)
      } finally {
        lease.release()
      }
    },

    async poll() { throw new StudioFailure("internal", "Local jobs finish inside submit") },
  }
}
