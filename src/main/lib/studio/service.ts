/**
 * Студия: the operations behind the `studio` router, over injected parts (store, adapters, keys, catalogs, job runner, assets)
 * so tests run them without a database or a network. Validation lives here: a request reaches the job runner only when the
 * model is in the provider's catalog and the inputs fit what the model takes.
 */
import {
  isCustomStudioProvider, isStudioActive, STUDIO_AUDIO_INPUT_MIMES, STUDIO_LIMITS, STUDIO_PROVIDER_PRESETS, STUDIO_PROVIDERS, studioPresetOf,
  type StudioAudioInput, type StudioCatalog, type StudioEngineState, type StudioSource, type StudioError, type StudioGenerateInput, type StudioGeneration, type StudioKind,
  type StudioListInput, type StudioListPage, type StudioModel, type StudioProviderId, type StudioProviderStatus, type StudioSpend, type StudioTarget, studioAddInputInput,
} from "../../../shared/studio"
import { isDemoMode } from "../../../shared/demo-mode"
import type { StudioEngineLimitsInput, StudioEnginesOverview, StudioEngineStatus, StudioHfInspectInput, StudioHfInstallInput, StudioHfPlan, StudioHfPreview, StudioHfTokenStatus } from "../../../shared/studio-engines"
import type { z } from "zod"
import { open } from "node:fs/promises"
import { STUDIO_AUDIO_INPUT_KIND, STUDIO_AUDIO_KIND, STUDIO_IMAGE_KIND, STUDIO_INPUT_KIND, STUDIO_OWNER } from "../assets/ids"
import type { AssetStore } from "../assets/service"
import { createId } from "../db/utils"
import { adapterOf, type StudioAdapters } from "./adapters"
import type { CustomProviders } from "./custom-providers"
import type { StudioCatalogs } from "./catalog"
import type { StudioEngines } from "./engines/types"
import { asFailure, StudioFailure } from "./errors"
import { keyTail, type StudioKeys } from "./keys"
import type { StudioJobs } from "./jobs"
import { sniffMime } from "./media"
import { startOfDayMs, startOfMonthMs } from "./month"
import type { StudioStore } from "./store"

export interface ServiceDeps {
  store: StudioStore
  adapters: StudioAdapters
  keys: StudioKeys
  catalogs: StudioCatalogs
  jobs: StudioJobs
  assets: Pick<AssetStore, "createFromBuffer" | "get" | "remove" | "resolveFile">
  /** The engine runtime of this machine (local-server). Null where there is none: no local provider is then connected. */
  engines?: StudioEngines | null
  /** What ffprobe says about an audio or video file. Without it a transcript input cannot be added. */
  probeAudio?: (path: string) => Promise<AudioProbe>
  /** The type of a file from its first bytes (audio included). */
  sniffMime?: (head: Buffer) => string | null
  /** The owner's Hugging Face token (a Gora secret). */
  hfToken?: { get(): Promise<string | null>; set(token: string): Promise<void>; clear(): Promise<void> }
  /** Custom providers (added as data by agents or the owner). */
  custom?: CustomProviders | null
  /** Demo mode refuses every engine call and every local model. */
  demo?: () => boolean
  now?: () => number
  /** The owner's IANA time zone for «today» and «this month»; null: the server's own. */
  timeZone?: () => string | null
}

/** What the service needs from ffprobe: the length and which kinds of stream the file holds. */
export interface AudioProbe { durationSec: number | null; /** Null: the probe could not tell. */ hasAudio: boolean | null; hasVideo: boolean | null }

export type TestKeyResult = { ok: true } | { ok: false; error: StudioError }

const REFERENCE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"])
/** Request fields that only mean something for sound (an image or video request that sets one is a mistake, not a hint). */
const AUDIO_ONLY_FIELDS = ["voice", "language", "speed", "instructions", "lyrics", "instrumental", "format", "inputAudioAssetId", "timestamps", "diarize"] as const
/** «ru-RU» and «ru» are the same language; «auto» (or nothing) means the model decides. */
const primaryLanguage = (language: string | undefined | null): string | null => {
  const base = (language ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? ""
  return base && base !== "auto" ? base : null
}

export function createStudioService(deps: ServiceDeps) {
  const { store, adapters, keys, catalogs, jobs, assets } = deps
  const now = deps.now ?? Date.now
  const zone = () => { try { return deps.timeZone?.() ?? null } catch { return null } }

  const isDemo = () => { try { return (deps.demo ?? isDemoMode)() } catch { return false } }
  const engines = (): StudioEngines => {
    if (isDemo() || !deps.engines) throw new StudioFailure("engine-unavailable", "Local engines are not available")
    return deps.engines
  }
  const hfTokenStore = (): NonNullable<ServiceDeps["hfToken"]> => {
    if (!deps.hfToken) throw new StudioFailure("engine-unavailable", "Secrets are not available here")
    return deps.hfToken
  }
  async function hfTokenStatus(): Promise<StudioHfTokenStatus> {
    engines()
    const token = await hfTokenStore().get()
    return { set: token !== null, tail: token ? keyTail(token) : null }
  }
  /** Engine calls fail as Studio failures, so the client gets a code, not an internal error. */
  async function viaEngines<T>(run: (e: StudioEngines) => Promise<T>): Promise<T> {
    const e = engines()
    try { return await run(e) } catch (error) { throw asFailure(error) }
  }
  /** Engines change what a local provider offers: its catalogs are read again. */
  const changed = () => { for (const id of STUDIO_PROVIDERS) if (!STUDIO_PROVIDER_PRESETS[id].needsKey) catalogs.forget(id) }

  /** One state for a machine from its engines: the most useful one wins (a ready engine beats a stopped one beats an absent one). */
  const STATE_RANK: StudioEngineState[] = ["ready", "starting", "stopped", "installing", "error", "offline", "absent", "unavailable"]
  function engineOf(target: StudioTarget, overview: StudioEnginesOverview | null): NonNullable<StudioProviderStatus["engine"]> {
    const mine: StudioEngineStatus[] = overview ? overview.engines.filter((e) => e.target === target) : []
    if (mine.length === 0) return { target, state: "unavailable", online: null }
    const state = mine.map((e) => e.state).sort((a, b) => STATE_RANK.indexOf(a) - STATE_RANK.indexOf(b))[0]!
    // Only a machine that comes and goes (the Mac) has an online flag.
    return { target, state, online: target === "mac" ? state !== "offline" : null }
  }
  async function safeOverview(): Promise<StudioEnginesOverview | null> {
    if (isDemo() || !deps.engines) return null
    try { return await deps.engines.overview() } catch { return null }
  }

  const customs = (): CustomProviders => deps.custom ?? (() => { throw new StudioFailure("unsupported", "Custom providers are not available here") })()

  async function status(provider: StudioProviderId, overview: StudioEnginesOverview | null = null): Promise<StudioProviderStatus> {
    if (isCustomStudioProvider(provider)) {
      return (deps.custom ? await deps.custom.status(provider) : null) ?? { id: provider, connected: false, keySource: null, reusedFrom: null, keyTail: null, lastError: null }
    }
    const preset = STUDIO_PROVIDER_PRESETS[provider]
    if (!preset.needsKey) {
      // A local provider has no key: «connected» means an engine of its machine is installed and can be used.
      const engine = engineOf(preset.target ?? "server", overview)
      return {
        id: provider, connected: engine.state === "ready" || engine.state === "starting" || engine.state === "stopped",
        keySource: "none", reusedFrom: null, keyTail: null, lastError: catalogs.lastError(provider), engine,
      }
    }
    const resolved = await keys.resolve(provider)
    return {
      id: provider,
      connected: resolved !== null,
      keySource: resolved?.source ?? null,
      reusedFrom: resolved?.reusedFrom ?? null,
      keyTail: resolved ? keyTail(resolved.key) : null,
      lastError: catalogs.lastError(provider),
    }
  }

  /** The request against the model: what a provider would answer 400 to is refused here, before anything is queued or charged. */
  function checkAgainstModel(input: StudioGenerateInput, model: StudioModel): void {
    const refuse = (message: string) => { throw new StudioFailure("bad-request", message) }
    if (model.kind !== input.kind) refuse(`${model.label} makes ${model.kind}s, not ${input.kind}s`)
    if (input.count > model.maxCount) refuse(`${model.label} makes at most ${model.maxCount} per request`)
    const images = input.inputAssetIds.length
    if (images > 0 && model.imageInput === "none") refuse(`${model.label} does not take reference images`)
    if (images === 0 && model.imageInput === "required") refuse(`${model.label} needs a reference image`)
    if (images > Math.min(model.maxInputImages, STUDIO_LIMITS.inputImagesMax)) refuse(`${model.label} takes at most ${model.maxInputImages} reference images`)
    if (input.aspectRatio && model.aspectRatios.length && !model.aspectRatios.includes(input.aspectRatio)) refuse(`${model.label} does not offer the aspect ratio ${input.aspectRatio}`)
    if (input.resolution && model.resolutions.length && !model.resolutions.includes(input.resolution)) refuse(`${model.label} does not offer the resolution ${input.resolution}`)
    if (input.duration && model.durations.length && !model.durations.includes(input.duration)) refuse(`${model.label} does not offer a ${input.duration} s length`)
    if (input.audio && !model.audio) refuse(`${model.label} cannot generate sound`)
    if (model.kind === "audio") checkAudio(input, model, refuse)
    else if (model.kind === "transcript") checkTranscript(input, model, refuse)
    else if (AUDIO_ONLY_FIELDS.some((field) => input[field] !== undefined)) refuse(`${model.label} makes ${model.kind}s: voice, speed, lyrics and the other sound settings do not apply`)
  }

  /** A language the model does not speak is refused; «auto» and a missing language mean the model decides. */
  function checkLanguage(input: StudioGenerateInput, model: StudioModel, refuse: (message: string) => never): void {
    const wanted = primaryLanguage(input.language)
    if (wanted && model.languages.length && !model.languages.some((language) => primaryLanguage(language) === wanted)) refuse(`${model.label} does not offer the language ${input.language}`)
  }

  function checkAudio(input: StudioGenerateInput, model: StudioModel, refuse: (message: string) => never): void {
    if (!model.audioKind) refuse(`${model.label} is not a sound model`)
    if (input.inputAudioAssetId) refuse(`${model.label} does not take an audio file`)
    if (input.timestamps !== undefined || input.diarize !== undefined) refuse(`${model.label} makes sound: timestamps and speakers belong to transcripts`)
    const speech = model.audioKind === "speech"
    if (speech) {
      const total = model.textTotalMax ?? STUDIO_LIMITS.speechTextMax
      if (input.prompt.length > total) throw new StudioFailure("input-too-long", `${model.label} speaks at most ${total} characters in one request`)
    }
    if (input.voice !== undefined) {
      if (!speech) refuse(`${model.label} makes ${model.audioKind}, which has no voice`)
      if (model.voices.length && !model.voices.some((voice) => voice.id === input.voice)) refuse(`${model.label} does not offer the voice ${input.voice}`)
    }
    if (input.speed !== undefined) {
      if (!model.speed) refuse(`${model.label} does not change the speed`)
      if (input.speed < model.speed.min || input.speed > model.speed.max) refuse(`${model.label} takes a speed from ${model.speed.min} to ${model.speed.max}`)
    }
    if (input.instructions !== undefined && !model.instructions) refuse(`${model.label} does not take style instructions`)
    if (input.lyrics !== undefined) {
      if (!model.lyrics) refuse(`${model.label} does not take lyrics`)
      if (input.instrumental) refuse("Lyrics and «instrumental» cannot go together")
    }
    if (input.instrumental && !model.instrumental) refuse(`${model.label} cannot make an instrumental`)
    if (input.format !== undefined && model.formats.length && !model.formats.includes(input.format)) refuse(`${model.label} does not make ${input.format}`)
    checkLanguage(input, model, refuse)
    if (input.duration !== undefined) {
      const cap = model.durationMax ?? (model.audioKind === "sfx" ? STUDIO_LIMITS.sfxDurationMax : STUDIO_LIMITS.audioDurationMax)
      if (input.duration > cap) refuse(`${model.label} makes at most ${cap} s of ${model.audioKind}`)
    }
  }

  function checkTranscript(input: StudioGenerateInput, model: StudioModel, refuse: (message: string) => never): void {
    if (model.audioInput === "none") refuse(`${model.label} does not take an audio file`)
    if (!input.inputAudioAssetId) refuse(`${model.label} needs an audio file`)
    if (input.timestamps && input.timestamps !== "none" && !model.timestamps.includes(input.timestamps)) refuse(`${model.label} does not give ${input.timestamps} timestamps`)
    if (input.diarize && !model.diarize) refuse(`${model.label} does not tell speakers apart`)
    if (input.voice !== undefined || input.speed !== undefined || input.instructions !== undefined || input.lyrics !== undefined || input.instrumental !== undefined || input.format !== undefined) {
      refuse(`${model.label} transcribes: voice, speed, lyrics and the other sound settings do not apply`)
    }
    checkLanguage(input, model, refuse)
  }

  /** The audio or video file of a transcript: ours, owner's, readable, and of a kind a transcription takes. Nothing is changed. */
  const audioCache = new Map<string, StudioAudioInput>()
  async function inspectAudio(assetId: string, discard: boolean): Promise<StudioAudioInput> {
    const record = assets.get(assetId)
    // A transcript may also read a sound Studio made itself ("Расшифровать" on a speech result); only an upload is ever discarded.
    const ours = record && record.deletedAt === null && record.ownerType === STUDIO_OWNER && (record.kind === STUDIO_AUDIO_INPUT_KIND || (!discard && record.kind === STUDIO_AUDIO_KIND))
    if (!ours) throw new StudioFailure("bad-request", "The audio file is missing or was not added for a transcript")
    const reject = (code: "too-large" | "unsupported-media" | "input-too-long", message: string): never => {
      // A rejected upload would only sit on the disk: nobody else uses it.
      if (discard) assets.remove(assetId)
      audioCache.delete(assetId)
      throw new StudioFailure(code, message)
    }
    const file = assets.resolveFile(assetId)
    if (!file) throw new StudioFailure("bad-request", "The audio file is no longer available")
    const cached = audioCache.get(assetId)
    if (cached && cached.bytes === file.size) return cached
    if (file.size > STUDIO_LIMITS.inputMediaBytesMax) reject("too-large", `An audio or video file may be up to ${Math.round(STUDIO_LIMITS.inputMediaBytesMax / 1024 ** 3)} GB`)
    const head = Buffer.alloc(64)
    const handle = await open(file.path, "r")
    let read = 0
    try { read = (await handle.read(head, 0, head.length, 0)).bytesRead } finally { await handle.close() }
    // The declared type is the uploader's word; the bytes decide.
    const mime = (deps.sniffMime ?? sniffMime)(head.subarray(0, read))
    if (!mime || !STUDIO_AUDIO_INPUT_MIMES.includes(mime)) reject("unsupported-media", "The file is not an audio or video file Gora can transcribe")
    if (!deps.probeAudio) throw new StudioFailure("internal", "Reading audio files is not available")
    let probe: AudioProbe
    try { probe = await deps.probeAudio(file.path) } catch { return reject("unsupported-media", "The file could not be read as audio or video") }
    if (probe.hasAudio === false || !probe.durationSec || probe.durationSec <= 0) reject("unsupported-media", "The file has no sound to transcribe")
    if (probe.durationSec! > STUDIO_LIMITS.inputMediaSecondsMax) reject("input-too-long", `A transcript takes at most ${STUDIO_LIMITS.inputMediaSecondsMax / 3600} hours of audio`)
    const info: StudioAudioInput = { assetId, mime: mime!, bytes: file.size, durationSec: probe.durationSec!, hasVideo: probe.hasVideo === true }
    audioCache.set(assetId, info)
    return info
  }

  /** Whether another generation still reads this audio file (every page of transcripts is looked at). */
  function audioInputInUse(assetId: string, except: string): boolean {
    let before: number | undefined
    for (;;) {
      const page = store.list({ kind: "transcript", favorites: false, limit: 100, ...(before ? { before } : {}) })
      if (page.slice(0, 100).some((row) => row.id !== except && row.params.inputAudioAssetId === assetId)) return true
      if (page.length <= 100) return false
      before = page[99]!.createdAt
    }
  }

  function checkInputAssets(ids: string[]): void {
    if (new Set(ids).size !== ids.length) throw new StudioFailure("bad-request", "A reference image is listed twice")
    for (const id of ids) {
      const record = assets.get(id)
      const ours = record && record.deletedAt === null && record.ownerType === STUDIO_OWNER && (record.kind === STUDIO_INPUT_KIND || record.kind === STUDIO_IMAGE_KIND)
      if (!ours || !REFERENCE_MIMES.has(record.mime)) throw new StudioFailure("bad-request", "A reference image is missing or is not a PNG, JPEG or WebP picture made in Studio")
    }
  }

  const generation = (id: string): StudioGeneration | null => store.get(id)?.generation ?? null

  return {
    providers: async () => {
      const overview = await safeOverview()
      const builtin = await Promise.all(STUDIO_PROVIDERS.map((provider) => status(provider, overview)))
      return isDemo() || !deps.custom ? builtin : [...builtin, ...(await deps.custom.statuses())]
    },

    /** The key is tested against the provider first and saved only if it works. */
    async setKey(provider: StudioProviderId, key: string): Promise<StudioProviderStatus> {
      if (isCustomStudioProvider(provider)) {
        await customs().setKey(provider.slice("custom:".length), key)
        return status(provider)
      }
      if (!STUDIO_PROVIDER_PRESETS[provider].needsKey) throw new StudioFailure("bad-request", "This provider needs no key")
      const trimmed = key.trim()
      try {
        await adapterOf(adapters, provider).test(trimmed)
      } catch (error) {
        throw asFailure(error, trimmed)
      }
      await keys.save(provider, trimmed)
      catalogs.forget(provider)
      return status(provider)
    },

    async clearKey(provider: StudioProviderId): Promise<StudioProviderStatus> {
      if (isCustomStudioProvider(provider)) {
        await customs().clearKey(provider.slice("custom:".length))
        return status(provider)
      }
      if (!STUDIO_PROVIDER_PRESETS[provider].needsKey) return status(provider, await safeOverview())
      await keys.save(provider, "")
      catalogs.forget(provider)
      return status(provider)
    },

    async testKey(provider: StudioProviderId): Promise<TestKeyResult> {
      if (isCustomStudioProvider(provider)) {
        const result = await customs().test(provider.slice("custom:".length)).catch((error) => ({ ok: false as const, error: asFailure(error).toError() }))
        return result.ok ? { ok: true } : { ok: false, error: result.error ?? { code: "internal", message: null } }
      }
      if (!STUDIO_PROVIDER_PRESETS[provider].needsKey) {
        // Nothing to test but the engine: is there one that can take a job?
        const reachable = !isDemo() && (await adapterOf(adapters, provider).available?.().catch(() => ({ ok: false })))?.ok === true
        catalogs.noteError(provider, null)
        return reachable ? { ok: true } : { ok: false, error: { code: "engine-unavailable", message: null } }
      }
      const resolved = await keys.resolve(provider)
      if (!resolved) return { ok: false, error: { code: "no-key", message: null } }
      try {
        await adapterOf(adapters, provider).test(resolved.key)
        catalogs.noteError(provider, null)
        return { ok: true }
      } catch (error) {
        const failure = asFailure(error, resolved.key).toError()
        catalogs.noteError(provider, failure)
        return { ok: false, error: failure }
      }
    },

    catalog: (kind: StudioKind, refresh = false): Promise<StudioCatalog> => catalogs.get(kind, refresh),

    async addInput(input: z.infer<typeof studioAddInputInput>): Promise<{ assetId: string }> {
      const data = Buffer.from(input.base64, "base64")
      if (data.length === 0 || data.length > STUDIO_LIMITS.inputImageBytesMax) throw new StudioFailure("too-large", "A reference image may be up to 20 MB")
      // The declared type is the owner's device's word; the bytes decide.
      if (sniffMime(data.subarray(0, 32)) !== input.mime) throw new StudioFailure("bad-request", "The file is not the picture type it says")
      const record = await assets.createFromBuffer({ kind: STUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, name: input.name, mime: input.mime, data })
      return { assetId: record.id }
    },

    /**
     * An uploaded audio or video file, checked and ready for a transcript. The client sends the file through the resumable
     * `/uploads` endpoint (never through tRPC: a long recording is too big for a frame) with kind `studio-input-audio` and
     * ownerType `studio`; the committed asset's id comes here. Rejected files are deleted.
     */
    addAudioInput: (assetId: string): Promise<StudioAudioInput> => inspectAudio(assetId, true),

    /** One model of a provider's catalog (cached), or null. */
    findModel: (provider: StudioProviderId, kind: StudioKind, id: string): Promise<StudioModel | null> => catalogs.find(provider, kind, id),

    async generate(input: StudioGenerateInput, source: StudioSource = { kind: "owner" }): Promise<{ id: string }> {
      const preset = studioPresetOf(input.provider)
      if (!preset || preset.needsKey) {
        if (!(await keys.resolve(input.provider))) throw new StudioFailure("no-key", "There is no key for this provider")
      } else if (isDemo() || !deps.engines) {
        throw new StudioFailure("engine-unavailable", "Local engines are not available")
      }
      const model = await catalogs.find(input.provider, input.kind, input.model)
      if (!model) {
        // A local model is missing either because nothing is installed (the owner can fix that) or because it is not there at all.
        if (preset && !preset.needsKey && engineOf(preset.target ?? "server", await safeOverview()).state === "absent") throw new StudioFailure("engine-not-installed", "The engine for this model is not installed")
        throw new StudioFailure("unsupported", "The provider does not offer this model")
      }
      checkAgainstModel(input, model)
      checkInputAssets(input.inputAssetIds)
      const audioInput = model.kind === "transcript" && input.inputAudioAssetId ? await inspectAudio(input.inputAudioAssetId, false) : null
      const transcript = model.kind === "transcript"
      // A transcript without a timestamp request still keeps its segments when the model gives them: the viewer and the exports need them.
      const timestamps = input.timestamps ?? (transcript ? (model.timestamps.length ? "segments" : "none") : null)
      const params = {
        aspectRatio: input.aspectRatio ?? null, resolution: input.resolution ?? null, duration: input.duration ?? null,
        count: input.count, audio: input.audio ?? null, seed: input.seed ?? null,
        audioKind: model.kind === "audio" ? model.audioKind : null,
        voice: input.voice ?? null, language: input.language ?? null, speed: input.speed ?? null, instructions: input.instructions ?? null,
        lyrics: input.lyrics ?? null, instrumental: input.instrumental ?? null, format: input.format ?? null,
        inputAudioAssetId: input.inputAudioAssetId ?? null, timestamps, diarize: transcript ? (input.diarize ?? false) : (input.diarize ?? null),
        inputSeconds: audioInput ? audioInput.durationSec : null,
      }
      // The same request while it is still queued or running (a double click, two calls at once) is the same job, not a second charge.
      const twin = store.withStatus("queued", "running").map((row) => row.generation).find((g) =>
        JSON.stringify(g.source) === JSON.stringify(source) && g.provider === input.provider && g.kind === input.kind && g.model === model.id && g.prompt === input.prompt &&
        (Object.keys(params) as (keyof typeof params)[]).every((field) => g.params[field] === params[field]) &&
        JSON.stringify(g.inputAssetIds) === JSON.stringify(input.inputAssetIds))
      if (twin) return { id: twin.id }
      const id = createId()
      store.insert({
        id, source, kind: input.kind, provider: input.provider, model: model.id, modelLabel: model.label, prompt: input.prompt,
        params,
        inputAssetIds: input.inputAssetIds,
        createdAt: now(),
      })
      jobs.enqueue(id)
      return { id }
    },

    list(input: StudioListInput): StudioListPage {
      const rows = store.list(input)
      const items = rows.slice(0, input.limit)
      return {
        items,
        nextBefore: rows.length > input.limit ? items[items.length - 1]!.createdAt : null,
        active: store.withStatus("queued", "running").length > 0,
      }
    },

    get: generation,

    /** A finished job stays as it is; an active one is canceled (the provider is asked to stop when it can). */
    async cancel(id: string): Promise<StudioGeneration | null> {
      const current = generation(id)
      if (current && isStudioActive(current.status)) await jobs.cancel(id)
      return generation(id)
    },

    /** Deletes the record and the files it made; reference images stay (other generations may use them). */
    async remove(id: string): Promise<void> {
      const current = generation(id)
      if (!current) return
      if (isStudioActive(current.status)) await jobs.cancel(id)
      for (const output of current.outputs) assets.remove(output.assetId)
      store.remove(id)
      // The uploaded recording of a transcript goes with the last transcript that reads it.
      const recording = current.params.inputAudioAssetId
      if (recording && assets.get(recording)?.kind === STUDIO_AUDIO_INPUT_KIND && !audioInputInUse(recording, id)) { assets.remove(recording); audioCache.delete(recording) }
    },

    setFavorite(id: string, favorite: boolean): StudioGeneration | null {
      if (!store.get(id)) return null
      store.update(id, { favorite })
      return generation(id)
    },

    spend(): StudioSpend {
      const monthStart = startOfMonthMs(now(), zone())
      const dayStart = startOfDayMs(now(), zone())
      const rows = store.spendSince(monthStart)
      const byProvider = new Map<StudioProviderId, number>()
      let todayUsd = 0
      let monthUsd = 0
      for (const row of rows) {
        monthUsd += row.costUsd
        if (row.createdAt >= dayStart) todayUsd += row.costUsd
        byProvider.set(row.provider, (byProvider.get(row.provider) ?? 0) + row.costUsd)
      }
      return {
        todayUsd, monthUsd,
        byProvider: [...byProvider].map(([provider, usd]) => ({ provider, monthUsd: usd })),
        includesEstimates: rows.some((row) => row.costEstimated),
      }
    },

    /**
     * What agents spent through their tools this calendar month (owner's time zone, the server's when none is known): the sum of
     * the cost of agent-sourced rows, failed and partial ones included (the provider charged them).
     */
    agentSpend(): { usd: number; includesEstimates: boolean } {
      const rows = store.spendSince(startOfMonthMs(now(), zone())).filter((row) => row.source.kind === "agent")
      return { usd: rows.reduce((sum, row) => sum + row.costUsd, 0), includesEstimates: rows.some((row) => row.costEstimated) }
    },

    // The engine runtime (local models). Every call is refused in demo mode and where no runtime exists.
    engines: (): Promise<StudioEnginesOverview> => viaEngines((e) => e.overview()),
    async engineInstall(id: string): Promise<void> { await viaEngines((e) => e.install(id)); changed() },
    engineCancelInstall: (id: string): Promise<void> => viaEngines((e) => e.cancelInstall(id)),
    async engineRemove(id: string, removeImage: boolean): Promise<void> { await viaEngines((e) => e.remove(id, removeImage)); changed() },
    async engineInstallModel(id: string, modelId: string): Promise<void> { await viaEngines((e) => e.installModel(id, modelId)); changed() },
    async engineRemoveModel(id: string, modelId: string): Promise<void> { await viaEngines((e) => e.removeModel(id, modelId)); changed() },
    async engineStart(id: string): Promise<void> { await viaEngines((e) => e.start(id)); changed() },
    async engineStop(id: string): Promise<void> { await viaEngines((e) => e.stop(id)); changed() },
    async engineSetLimits(input: StudioEngineLimitsInput): Promise<void> { await viaEngines((e) => e.setLimits(input)) },

    // Add a model from a Hugging Face link. The token never leaves the server: the renderer sees only «set» and its last four characters.
    engineHfInspect: (input: StudioHfInspectInput): Promise<StudioHfPreview> => viaEngines((e) => e.hfInspect(input)),
    engineHfPlan: (input: StudioHfInstallInput): Promise<StudioHfPlan> => viaEngines((e) => e.hfPlan(input)),
    async engineHfInstall(input: StudioHfInstallInput): Promise<{ engineId: string; modelId: string }> { const done = await viaEngines((e) => e.hfInstall(input)); changed(); return done },
    async engineHfTokenStatus(): Promise<StudioHfTokenStatus> { return hfTokenStatus() },
    async engineHfTokenSet(token: string): Promise<StudioHfTokenStatus> { engines(); await hfTokenStore().set(token); return hfTokenStatus() },
    async engineHfTokenClear(): Promise<StudioHfTokenStatus> { engines(); await hfTokenStore().clear(); return hfTokenStatus() },

    start: () => jobs.start(),
    stop: () => jobs.stop(),
  }
}

export type StudioService = ReturnType<typeof createStudioService>
