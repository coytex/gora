/**
 * Студия, custom providers: the adapter of one custom provider, built from its spec. It speaks the openai-compatible shape
 * (compat.ts) or runs an http-recipe (recipe.ts), lists models (static and from list endpoints), and keeps to the rules of
 * custom providers: public https only, no redirects, bounded answers, a per-provider rate limit, the key only inside
 * `keyedFetch`. It never reports a cost of its own: the declared prices decide estimates, flagged unverified until the owner confirms.
 */
import { readFile } from "node:fs/promises"
import type { StudioAudioKind, StudioCustomProviderId, StudioKind, StudioModel } from "../../../../../shared/studio"
import {
  customProviderOperations, kindOfOperation, operationOf, type StudioCustomOperation, type StudioCustomProviderSpec, type StudioCustomRecipe,
} from "../../../../../shared/studio-custom-providers"
import { firstJsonPath } from "../../../../../shared/studio-jsonpath"
import { AUDIO_MAX_BYTES, IMAGE_MAX_BYTES, VIDEO_MAX_BYTES } from "../../download"
import { asFailure, failureFromText, StudioFailure } from "../../errors"
import { providerJson, type FetchLike } from "../../http"
import type { AdapterDeps, StudioAdapter, StudioExternalRef, StudioInputAudio, StudioInputImage, StudioPollResult, StudioRequest, StudioSubmitResult } from "../types"
import { compatSubmit } from "./compat"
import { createRateLimiter, defaultAddressGuard, downloadAuthorizationFor, keyedFetch, type AddressGuard, type RateLimiter } from "./guard"
import { modelsFromList, staticModels, type ModelContext } from "./models"
import { extractFiles, extractRef, extractTranscript, failedMessage, sendRequest } from "./recipe"
import { requestPlaceholders, type FileVar, type TemplateVars } from "./template"

/** The audio of a request sent as base64 is held in memory twice over. */
const BASE64_AUDIO_MAX_BYTES = 40 * 1024 * 1024
const POLL_PER_MINUTE = 240
const JSON_ANSWER_TIMEOUT_MS = 60_000
/** Internal saved values (a spec's own start with a letter). */
const REF_MODEL = "_model"
const REF_OP = "_op"
const REF_OFFSET = "_off"

export interface CustomAdapterDeps extends AdapterDeps {
  guard?: AddressGuard
  resolve?: (host: string) => Promise<string[]>
  now?: () => number
  /** Whether the owner has confirmed the declared prices now in force (read at every catalog load). */
  pricesConfirmed?: () => boolean
}

export interface CustomAdapter extends StudioAdapter {
  readonly spec: StudioCustomProviderSpec
  /** How often to poll and how long to wait for an operation, when the spec says. */
  pollPolicy(kind: StudioKind, audioKind: StudioAudioKind | null): { intervalMs?: number; timeoutMs?: number }
}

const maxBytesFor = (kind: StudioKind): number => (kind === "video" ? VIDEO_MAX_BYTES : kind === "audio" ? AUDIO_MAX_BYTES : IMAGE_MAX_BYTES)

function sizeOf(resolution: string | undefined): { width: number; height: number } | null {
  const match = /^(\d{1,5})x(\d{1,5})$/.exec(resolution ?? "")
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null
}

export function createCustomAdapter(providerId: StudioCustomProviderId, spec: StudioCustomProviderSpec, deps: CustomAdapterDeps = {}): CustomAdapter {
  const now = deps.now ?? Date.now
  const guard = deps.guard ?? defaultAddressGuard(deps.resolve)
  const limiter: RateLimiter = createRateLimiter(spec.rateLimitPerMinute, now)
  const pollLimiter: RateLimiter = createRateLimiter(POLL_PER_MINUTE, now)

  const net = (key: string, limit: RateLimiter = limiter): FetchLike => keyedFetch({ ...(deps.fetch ? { fetch: deps.fetch } : {}), guard, auth: spec.auth, key, limiter: limit })
  const modelContext = (): ModelContext => ({ providerId, spec, pricesConfirmed: deps.pricesConfirmed?.() ?? false })

  async function getJson(key: string, path: string): Promise<unknown> {
    const reply = await providerJson({ fetch: net(key), url: `${spec.baseUrl}${path}`, headers: {}, key, timeoutMs: JSON_ANSWER_TIMEOUT_MS })
    return reply.json
  }

  async function prepareVars(model: StudioModel, request: StudioRequest, inputs: { images: StudioInputImage[]; audio: StudioInputAudio | null }, wants: Set<string>): Promise<{ vars: TemplateVars; firstImage: FileVar | undefined }> {
    const size = sizeOf(request.resolution)
    const images: FileVar[] = inputs.images.map((image) => ({ mime: image.mime, bytes: image.bytes }))
    let audioFile: FileVar | undefined
    if (inputs.audio && wants.has("input_audio")) {
      const bytes = await readFile(inputs.audio.path)
      if (bytes.length > BASE64_AUDIO_MAX_BYTES) throw new StudioFailure("input-too-long", "The audio is too large for one request")
      audioFile = { mime: inputs.audio.mime, bytes }
    }
    const vars: TemplateVars = {
      prompt: request.prompt, model: model.id, count: request.count,
      ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
      ...(request.resolution ? { resolution: request.resolution } : {}),
      ...(size ? { width: size.width, height: size.height } : {}),
      ...(request.duration !== undefined ? { duration: request.duration } : {}),
      ...(request.seed !== undefined ? { seed: request.seed } : {}),
      ...(request.audio !== undefined ? { audio: request.audio } : {}),
      ...(request.voice ? { voice: request.voice } : {}),
      ...(request.language ? { language: request.language } : {}),
      ...(request.speed !== null ? { speed: request.speed } : {}),
      ...(request.instructions ? { instructions: request.instructions } : {}),
      ...(request.lyrics ? { lyrics: request.lyrics } : {}),
      ...(request.instrumental !== null ? { instrumental: request.instrumental } : {}),
      ...(request.format ? { format: request.format } : {}),
      ...(request.timestamps !== "none" ? { timestamps: request.timestamps } : {}),
      ...(request.kind === "transcript" ? { diarize: request.diarize } : {}),
      ...(images[0] ? { input_image: images[0] } : {}),
      ...(images.length ? { input_images: images } : {}),
      ...(audioFile ? { input_audio: audioFile } : {}),
    }
    return { vars, firstImage: images[0] }
  }

  function finished(recipe: StudioCustomRecipe, kind: StudioKind, json: unknown, bytes: Buffer | null, offsetSec: number): Extract<StudioSubmitResult, { state: "done" }> {
    if (kind === "transcript") {
      if (!recipe.result.transcript) throw new StudioFailure("internal", "The recipe has no transcript reader")
      return { state: "done", files: [], costUsd: null, transcript: extractTranscript(json, recipe.result.transcript, offsetSec) }
    }
    if (bytes) return { state: "done", files: [{ kind: "bytes", bytes }], costUsd: null }
    const files = extractFiles(json, recipe.result, maxBytesFor(kind))
    if (files.length === 0) throw new StudioFailure("provider-error", failedMessage(json, recipe.result.errorPath, "") ?? "The provider returned no output")
    return { state: "done", files, costUsd: null }
  }

  const savedVars = (ref: StudioExternalRef): TemplateVars => {
    const vars: TemplateVars = { model: ref[REF_MODEL] ?? "" }
    for (const [name, value] of Object.entries(ref)) if (!name.startsWith("_")) vars[`ref.${name}`] = value
    return vars
  }

  return {
    id: providerId,
    spec,

    pollPolicy(kind, audioKind) {
      const op = spec.operations[operationOf(kind, audioKind)]
      const poll = op?.shape === "http-recipe" ? op.recipe.poll : undefined
      return { ...(poll?.intervalMs ? { intervalMs: poll.intervalMs } : {}), ...(poll?.timeoutMs ? { timeoutMs: poll.timeoutMs } : {}) }
    },

    async listModels(key, kind) {
      const context = modelContext()
      const models = staticModels(context, kind)
      const seen = new Set(models.map((model) => `${model.audioKind ?? model.kind}:${model.id}`))
      const answers = new Map<string, unknown>()
      for (const list of spec.modelLists) {
        if (kindOfOperation(list.operation) !== kind) continue
        if (!answers.has(list.path)) answers.set(list.path, await getJson(key, list.path).catch((error) => { throw asFailure(error, key) }))
        for (const model of modelsFromList(context, list, answers.get(list.path))) {
          const id = `${model.audioKind ?? model.kind}:${model.id}`
          if (seen.has(id)) continue
          seen.add(id)
          models.push(model)
        }
      }
      return models
    },

    async test(key) {
      const compat = customProviderOperations(spec).some((operation) => spec.operations[operation]?.shape === "openai-compatible")
      const path = spec.test?.path ?? (compat ? "/models" : spec.modelLists[0]?.path)
      if (!path) return
      try {
        await getJson(key, path)
      } catch (error) {
        throw asFailure(error, key)
      }
    },

    async submit(key, model, request, inputs, signal) {
      try {
        const operation = operationOf(model.kind, model.audioKind)
        const op = spec.operations[operation]
        if (!op) throw new StudioFailure("unsupported", "This provider does not offer that operation")
        if (op.shape === "openai-compatible") return await compatSubmit({ baseUrl: spec.baseUrl, fetch: net(key), key }, op, model, request, inputs.audio, signal)
        const { recipe } = op
        const { vars, firstImage } = await prepareVars(model, request, inputs, requestPlaceholders(recipe.submit))
        const answer = await sendRequest(recipe.submit, vars, {
          fetch: net(key), baseUrl: spec.baseUrl, key, signal, timeoutMs: Math.max(request.timeoutMs, JSON_ANSWER_TIMEOUT_MS),
          expect: recipe.result.responseType === "bytes" ? "bytes" : "json", maxBytes: maxBytesFor(model.kind), errorPath: recipe.result.errorPath,
          files: { input_audio: inputs.audio ?? undefined, input_image: firstImage },
        })
        if (recipe.poll) {
          const saved = extractRef(answer.json, recipe.ref ?? {})
          return { state: "pending", ref: { ...saved, [REF_MODEL]: model.id, [REF_OP]: operation, [REF_OFFSET]: String(inputs.audio?.offsetSec ?? 0) } }
        }
        return finished(recipe, model.kind, answer.json, answer.bytes, inputs.audio?.offsetSec ?? 0)
      } catch (error) {
        throw asFailure(error, key)
      }
    },

    async poll(key, ref): Promise<StudioPollResult> {
      try {
        const operation = ref[REF_OP] as StudioCustomOperation | undefined
        const op = operation ? spec.operations[operation] : undefined
        if (!operation || !op || op.shape !== "http-recipe" || !op.recipe.poll) throw new StudioFailure("unsupported", "This provider no longer offers that operation")
        const { recipe } = op
        const poll = recipe.poll!
        const kind = kindOfOperation(operation)
        const answer = await sendRequest(poll.request, savedVars(ref), {
          fetch: net(key, pollLimiter), baseUrl: spec.baseUrl, key, timeoutMs: JSON_ANSWER_TIMEOUT_MS, expect: "json", maxBytes: maxBytesFor(kind), errorPath: recipe.result.errorPath,
        })
        const raw = firstJsonPath(answer.json, poll.statusPath)
        const status = typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean" ? String(raw) : null
        if (status !== null && poll.failedValues.includes(status)) {
          const message = failedMessage(answer.json, recipe.result.errorPath, key)
          return { state: "failed", error: failureFromText(message ?? `The provider reported the job as ${status}`, key).toError() }
        }
        if (status !== null && poll.doneValues.includes(status)) return finished(recipe, kind, answer.json, null, Number(ref[REF_OFFSET] ?? 0) || 0)
        let progress: number | null = null
        if (poll.progressPath) {
          const value = Number(firstJsonPath(answer.json, poll.progressPath))
          if (Number.isFinite(value)) progress = Math.min(1, Math.max(0, value / poll.progressMax))
        }
        return { state: "running", progress }
      } catch (error) {
        throw asFailure(error, key)
      }
    },

    async cancel(key, ref) {
      const operation = ref[REF_OP] as StudioCustomOperation | undefined
      const op = operation ? spec.operations[operation] : undefined
      if (!op || op.shape !== "http-recipe" || !op.recipe.cancel) return
      await sendRequest(op.recipe.cancel, savedVars(ref), { fetch: net(key, pollLimiter), baseUrl: spec.baseUrl, key, timeoutMs: JSON_ANSWER_TIMEOUT_MS, expect: "json", maxBytes: 1024 * 1024 }).catch(() => {})
    },

    downloadAuthorization: (key, url) => downloadAuthorizationFor(spec.auth, key, spec.baseUrl, url),
  }
}
