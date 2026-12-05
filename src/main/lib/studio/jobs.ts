/**
 * Студия: the job runner. A generation is queued, runs against its provider (in its lane: see lanes.ts), is polled
 * while the provider works, and ends with its files (or, for a transcript, its text) in the store. Rules that shape everything here:
 *  - a submit is attempted once, never retried: a second try is a second charge;
 *  - outputs are downloaded the moment the job finishes (Replicate deletes them after an hour);
 *  - a restart loses nothing it can resume: a job with a provider reference is polled again, a cloud job that died while its
 *    request was in flight is marked interrupted (the provider may have charged for it);
 *  - a local job that a restart interrupted is not charged for anything: its engine is restarted (the engine may still be
 *    computing the orphan) and the job is queued once more; a second interruption fails it with interrupted-local.
 */
import { mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join, sep } from "node:path"
import {
  estimateStudioCost, isStudioFree, STUDIO_LIMITS, studioPresetOf,
  type StudioGeneration, type StudioKind, type StudioModel, type StudioOutput, type StudioTranscript,
} from "../../../shared/studio"
import { STUDIO_AUDIO_KIND, STUDIO_IMAGE_KIND, STUDIO_OWNER, STUDIO_VIDEO_KIND } from "../assets/ids"
import type { AssetStore } from "../assets/service"
import type { MediaRunner } from "../media-process/ffmpeg"
import { adapterOf, type StudioAdapters } from "./adapters"
import type { StudioAdapter, StudioExternalRef, StudioFinished, StudioInputAudio, StudioInputImage, StudioOutputFile, StudioRequest } from "./adapters/types"
import { capTranscript, mergeTranscripts, prepareTranscriptAudio } from "./audio-prep"
import type { StudioCatalogs } from "./catalog"
import { acceptsMime, AUDIO_MAX_BYTES, downloadToFile, IMAGE_MAX_BYTES, VIDEO_MAX_BYTES, type Downloaded, type DownloadOptions } from "./download"
import type { StudioEngines } from "./engines/types"
import { asFailure, cleanProviderText, StudioFailure } from "./errors"
import { createStudioLanes, laneFor, laneNeedsModel, type StudioLane, type StudioLanes } from "./lanes"
import type { StudioKeys } from "./keys"
import { AUDIO_RELABEL, EXTENSION_BY_MIME, imageSize, probeAudio, probeVideo, sniffMime, type AudioInfo, type VideoInfo } from "./media"
import { concatAudioFiles, splitSpeechText } from "./speech-chunk"
import type { StudioStore } from "./store"

export const POLL_INTERVAL_MS: Record<StudioKind, number> = { image: 3_000, video: 10_000, audio: 3_000, transcript: 5_000 }
export const JOB_TIMEOUT_MS: Record<StudioKind, number> = { image: 10 * 60_000, video: 40 * 60_000, audio: 20 * 60_000, transcript: 60 * 60_000 }
/** How long failed polls (network, rate limit, 5xx) in a row are tolerated before the job is given up on; the wait between them grows. */
export const TRANSIENT_POLL_WINDOW_MS = 15 * 60_000
const POLL_BACKOFF_MAX_MS = 60_000
/** A download that fails for a passing reason is tried this many times in all, with a growing wait. */
const DOWNLOAD_ATTEMPTS = 4
const DOWNLOAD_BACKOFF_MS = 2_000
/** Download failures that retrying cannot fix. */
const PERMANENT_DOWNLOAD = /not a (url|plain|\w+ \()|private network|does not resolve|redirects|not a (image|video|audio)|HTTP 4(?!08|29)/i
const TRANSIENT_CODES = new Set(["rate-limited", "timeout", "unreachable", "provider-error"])
const HEAD_BYTES = 1024 * 1024
/** A job that waits for audio to be spoken or transcribed is allowed this many times the model's expected time. */
const EXPECTED_TIME_MULTIPLE = 4
/** A model's real-time factor (audio seconds per second of work) gives the time a transcript needs; allow this much slack on it. */
const REALTIME_SLACK = 3

export const MAYBE_CHARGED_MESSAGE =
  "The request may have reached the provider before it failed, so the provider may have charged for it: check its dashboard before generating again."

export const INTERRUPTED_MESSAGE =
  "Gora was restarted while the request was being sent to the provider. The provider may have started (and charged for) the job: check its dashboard before generating again."

/** Marker in `external_ref_json` of a local job between «running» and the engine's answer: no adapter reference exists yet. */
const LOCAL_PENDING = "localPending"
const LOCAL_RETRIED = "retried"
/** The message key (not a sentence) a re-queued local job shows until it finishes. */
export const LOCAL_RESTARTED_KEY = "studio.error.localRestarted"

/**
 * How long one request of this job may take: the kind's default, or longer when the model says it is slow (4 times its
 * expected time per item, or per minute of audio) or when the audio itself is long.
 */
export function jobTimeoutMs(kind: StudioKind, model: Pick<StudioModel, "local"> | null, q: { count?: number; audioSeconds?: number | null } = {}): number {
  const base = JOB_TIMEOUT_MS[kind]
  const audioSeconds = q.audioSeconds && q.audioSeconds > 0 ? q.audioSeconds : 0
  const expected = model?.local?.expectedSeconds ?? null
  const units = kind === "transcript" ? audioSeconds / 60 : Math.max(1, q.count ?? 1)
  const byExpected = expected && units > 0 ? EXPECTED_TIME_MULTIPLE * expected * units * 1000 : 0
  const factor = model?.local?.realTimeFactor ? REALTIME_SLACK / model.local.realTimeFactor : 1
  return Math.max(base, byExpected, audioSeconds * factor * 1000)
}

export interface JobDeps {
  store: StudioStore
  adapters: StudioAdapters
  keys: StudioKeys
  catalogs: Pick<StudioCatalogs, "find">
  assets: Pick<AssetStore, "createFromFile" | "resolveFile" | "remove" | "roots">
  download?: (url: string, options: DownloadOptions) => Promise<Downloaded>
  probeVideo?: (path: string) => Promise<VideoInfo>
  probeAudio?: (path: string) => Promise<AudioInfo>
  /** ffmpeg for audio preparation and joining speech pieces (tests inject a fake). */
  mediaRunner?: MediaRunner
  /** The engines of this machine: a local job starts its engine through `acquire` and a restart interrupts through `onRestartInterrupted`. */
  engines?: Pick<StudioEngines, "acquire" | "onRestartInterrupted">
  lanes?: StudioLanes
  now?: () => number
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  log?: (line: string) => void
  /** A job reached an end state (done, failed, canceled) in this process; agent jobs post their result to the chat from here. Never throws into the runner. */
  onSettled?: (id: string) => void
}

export interface StudioJobs {
  enqueue(id: string): void
  /** Queued: dropped. Running: the provider is asked to cancel when it can. Either way the row ends «canceled». */
  cancel(id: string): Promise<void>
  /** Boot: resume what has a provider reference, fail what was mid-request, queue the rest. */
  start(): void
  /** Shutdown: stop polling. Rows stay as they are, so the next boot resumes them. */
  stop(): void
}

interface Control {
  canceled: boolean
  abort: AbortController
  ref: StudioExternalRef | null
}

/** What a request came to: its result, or «ended» (canceled, stopped or finished as failed/canceled: the row already says so). */
type Outcome = { state: "done"; result: StudioFinished } | { state: "ended" }
const ENDED: Outcome = { state: "ended" }

interface LoadedInputs {
  images: StudioInputImage[]
  audio: { mime: string; path: string } | null
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })

const maxBytesFor = (kind: StudioKind): number => (kind === "video" ? VIDEO_MAX_BYTES : kind === "audio" ? AUDIO_MAX_BYTES : IMAGE_MAX_BYTES)
const isLocalProvider = (provider: StudioGeneration["provider"]): boolean => studioPresetOf(provider)?.needsKey === false

export function createStudioJobs(deps: JobDeps): StudioJobs {
  const { store, adapters, keys, assets } = deps
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? abortableSleep
  const download = deps.download ?? downloadToFile
  const probe = deps.probeVideo ?? probeVideo
  const probeSound = deps.probeAudio ?? probeAudio
  const log = deps.log ?? ((line: string) => console.log(line))
  const lanes = deps.lanes ?? createStudioLanes()
  const running = new Map<string, Control>()
  const queue: string[] = []
  /** Local rows waiting for their engine to restart before they join the queue again. */
  const holding = new Set<string>()
  /** The lane of a queued job once known (a local job's lane comes from its model, which the catalog answers). */
  const laneOfQueued = new Map<string, StudioLane>()
  const resolvingLane = new Set<string>()
  let stopped = false

  const isEnded = (id: string): boolean => {
    const status = store.get(id)?.generation.status
    return status === "done" || status === "failed" || status === "canceled"
  }
  const settled = (id: string): void => {
    try {
      if (isEnded(id)) deps.onSettled?.(id)
    } catch (error) {
      log(`[studio] settle hook for ${id} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const requestOf = (g: StudioGeneration, timeoutMs: number, prompt: string = g.prompt): StudioRequest => ({
    prompt,
    count: g.params.count,
    ...(g.params.aspectRatio ? { aspectRatio: g.params.aspectRatio } : {}),
    ...(g.params.resolution ? { resolution: g.params.resolution } : {}),
    ...(g.params.duration ? { duration: g.params.duration } : {}),
    ...(g.params.audio !== null ? { audio: g.params.audio } : {}),
    ...(g.params.seed !== null ? { seed: g.params.seed } : {}),
    kind: g.kind,
    audioKind: g.params.audioKind,
    voice: g.params.voice,
    language: g.params.language,
    speed: g.params.speed,
    instructions: g.params.instructions,
    lyrics: g.params.lyrics,
    instrumental: g.params.instrumental,
    format: g.params.format,
    timestamps: g.params.timestamps ?? "none",
    diarize: g.params.diarize ?? false,
    timeoutMs,
  })

  async function loadInputs(g: StudioGeneration): Promise<LoadedInputs> {
    const images: StudioInputImage[] = []
    for (const id of g.inputAssetIds) {
      const file = assets.resolveFile(id)
      if (!file) throw new StudioFailure("bad-request", "A reference image is no longer available")
      images.push({ mime: file.record.mime, bytes: await readFile(file.path) })
    }
    let audio: LoadedInputs["audio"] = null
    if (g.params.inputAudioAssetId) {
      const file = assets.resolveFile(g.params.inputAudioAssetId)
      if (!file) throw new StudioFailure("bad-request", "The audio file is no longer available")
      audio = { mime: file.record.mime, path: file.path }
    }
    return { images, audio }
  }

  const stagingDir = async (): Promise<string> => {
    const staging = assets.roots().staging
    await mkdir(staging, { recursive: true })
    return staging
  }
  const insideStaging = (path: string, staging: string): boolean => path.startsWith(staging.endsWith(sep) ? staging : staging + sep)

  /** One finished file → the asset store. The temp file (and a local engine's staged file) is always removed. */
  async function storeOutput(g: StudioGeneration, control: Control, index: number, file: StudioOutputFile, key: string): Promise<StudioOutput & { created: string }> {
    const staging = await stagingDir()
    const tmp = join(staging, `studio-${g.id}-${index}.part`)
    const limit = maxBytesFor(g.kind)
    let sourcePath = tmp
    try {
      let mime: string
      let bytes: number
      if (file.kind === "bytes") {
        if (file.bytes.length > limit) throw new StudioFailure("too-large", "The output is larger than Studio stores")
        const sniffed = sniffMime(file.bytes.subarray(0, 32))
        if (!acceptsMime(g.kind, sniffed)) throw new StudioFailure("download-failed", `The provider's output is not a ${g.kind}`)
        await writeFile(tmp, file.bytes)
        mime = sniffed!
        bytes = file.bytes.length
      } else if (file.kind === "file") {
        // A local engine's staged file: copied into the asset store below, then removed from staging.
        sourcePath = file.path
        const info = await stat(file.path).catch(() => null)
        if (!info?.isFile()) throw new StudioFailure("download-failed", "The engine's output file is missing")
        if (info.size > limit) throw new StudioFailure("too-large", "The output is larger than Studio stores")
        const handle = await open(file.path, "r")
        const head = Buffer.alloc(32)
        try {
          await handle.read(head, 0, 32, 0)
        } finally {
          await handle.close()
        }
        const sniffed = sniffMime(head)
        if (!acceptsMime(g.kind, sniffed)) throw new StudioFailure("download-failed", `The engine's output is not a ${g.kind}`)
        mime = sniffed!
        bytes = info.size
      } else {
        const adapter = adapterOf(adapters, g.provider)
        for (let attempt = 1; ; attempt += 1) {
          try {
            ;({ mime, bytes } = await download(file.url, { kind: g.kind, destPath: tmp, authorization: (url) => adapter.downloadAuthorization?.(key, url) ?? null }))
            break
          } catch (error) {
            const failure = asFailure(error, key)
            const passing = failure.code === "timeout" || (failure.code === "download-failed" && !PERMANENT_DOWNLOAD.test(failure.message))
            if (!passing || attempt >= DOWNLOAD_ATTEMPTS || control.canceled) throw failure
            await sleep(DOWNLOAD_BACKOFF_MS * 2 ** (attempt - 1), control.abort.signal)
            if (control.canceled) throw failure
          }
        }
      }
      let width: number | null = null
      let height: number | null = null
      let durationSec: number | null = null
      if (g.kind === "image") {
        const handle = await open(sourcePath, "r")
        try {
          const head = Buffer.alloc(HEAD_BYTES)
          const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0)
          const size = imageSize(head.subarray(0, bytesRead), mime)
          width = size?.width ?? null
          height = size?.height ?? null
        } finally {
          await handle.close()
        }
      } else if (g.kind === "audio") {
        const info = await probeSound(sourcePath)
        // A webm or mp4 sniffs as a video container: it is audio when the probe finds no picture in it.
        if (info.hasAudio === false || (AUDIO_RELABEL[mime] && info.hasVideo === true)) throw new StudioFailure("download-failed", "The output is not audio")
        if (AUDIO_RELABEL[mime]) mime = AUDIO_RELABEL[mime]!
        durationSec = info.durationSec
      } else {
        ;({ width, height, durationSec } = await probe(sourcePath))
      }
      const record = await assets.createFromFile({
        kind: g.kind === "image" ? STUDIO_IMAGE_KIND : g.kind === "audio" ? STUDIO_AUDIO_KIND : STUDIO_VIDEO_KIND,
        ownerType: STUDIO_OWNER,
        ownerId: g.id,
        sourcePath,
        name: `studio-${g.id.slice(0, 8)}-${index + 1}.${EXTENSION_BY_MIME[mime] ?? "bin"}`,
        mime,
      })
      return { assetId: record.id, mime, bytes, width, height, durationSec, created: record.id }
    } finally {
      await rm(tmp, { force: true })
      if (file.kind === "file" && insideStaging(file.path, staging)) await rm(file.path, { force: true })
    }
  }

  /** What a finished job cost: the provider's figure, else Gora's estimate; nothing at all for a free (local) model. */
  function costOf(g: StudioGeneration, model: StudioModel | null, result: StudioFinished, count: number, audioSeconds: number | null): { costUsd: number | null; costEstimated: boolean } {
    if (model && isStudioFree(model)) return { costUsd: null, costEstimated: false }
    const provided = typeof result.costUsd === "number" ? result.costUsd : null
    const estimated = provided === null && model
      ? estimateStudioCost(model, {
        count, duration: g.params.duration,
        chars: g.kind === "audio" && g.params.audioKind === "speech" ? g.prompt.length : null,
        audioSeconds, allowUnverified: true,
      })
      : null
    return { costUsd: provided ?? estimated, costEstimated: provided === null && estimated !== null }
  }

  async function finishTranscript(g: StudioGeneration, control: Control, result: StudioFinished, model: StudioModel | null): Promise<void> {
    if (control.canceled) return
    if (!result.transcript) throw new StudioFailure("provider-error", "The provider returned no transcript")
    const transcript: StudioTranscript = capTranscript(result.transcript)
    const cost = costOf(g, model, result, 1, g.params.inputSeconds ?? transcript.durationSec)
    store.update(g.id, { status: "done", error: null, outputs: [], transcript, progress: 1, ref: null, finishedAt: now(), ...cost })
  }

  async function finish(g: StudioGeneration, control: Control, result: StudioFinished, key: string, model: StudioModel | null): Promise<void> {
    if (g.kind === "transcript") return finishTranscript(g, control, result, model)
    const created: string[] = []
    const outputs: StudioOutput[] = []
    // A model's output list is the provider's word: never store more than was asked for (a video, a piece of music is one file).
    const wanted = g.kind === "video" || (g.kind === "audio" && g.params.audioKind === "music") ? 1 : Math.max(1, g.params.count)
    let firstFailure: StudioFailure | null = null
    // A shutdown does not interrupt this loop: a synchronous result exists only in memory, and its row has no reference to resume from.
    for (const [index, file] of result.files.slice(0, wanted).entries()) {
      if (control.canceled) break
      try {
        const { created: assetId, ...output } = await storeOutput(g, control, index, file, key)
        created.push(assetId)
        outputs.push(output)
      } catch (error) {
        firstFailure ??= asFailure(error, key)
      }
    }
    if (control.canceled) {
      for (const id of created) assets.remove(id)
      return
    }
    // Nothing stored: the job failed. Something stored: it is done, with a note about the rest.
    if (outputs.length === 0) {
      const permanent = firstFailure && !(firstFailure.code === "timeout" || firstFailure.code === "unreachable" || (firstFailure.code === "download-failed" && !PERMANENT_DOWNLOAD.test(firstFailure.message)))
      if (!stopped || permanent) {
        // The provider finished the job, so it charged for it even though Gora could not fetch the files: the money is spent.
        const cost = costOf(g, model, result, Math.min(result.files.length, wanted) || 1, g.params.inputSeconds)
        if (cost.costUsd !== null) store.update(g.id, cost)
        throw firstFailure ?? new StudioFailure("download-failed", "The provider returned no output")
      }
      return
    }
    // Partial success: the provider charged for every file it made, not only for the ones that could be stored.
    const cost = costOf(g, model, result, Math.max(outputs.length, Math.min(result.files.length, wanted)), g.params.inputSeconds)
    store.update(g.id, { status: "done", error: firstFailure ? firstFailure.toError() : null, outputs, progress: 1, ref: null, finishedAt: now(), ...cost })
  }

  async function execute(id: string, control: Control): Promise<void> {
    const stored = store.get(id)
    if (!stored || stored.generation.status === "canceled") return
    const g = stored.generation
    const keyless = isLocalProvider(g.provider)
    let key = ""
    /** True while a request to a paid provider is in flight: a failure then may still have been charged. */
    let submitting = false
    let lease: { release(): void } | null = null
    const fail = (error: unknown) => {
      if (control.canceled || stopped) return
      let failure = asFailure(error, key)
      // A request that was sent and then failed in an unclear way may still have been accepted (and charged) by the provider.
      if (submitting && (failure.code === "timeout" || failure.code === "unreachable" || failure.code === "provider-error")) {
        failure = new StudioFailure(failure.code, failure.message === failure.code ? MAYBE_CHARGED_MESSAGE : `${failure.message} (${MAYBE_CHARGED_MESSAGE})`)
      }
      log(`[studio] ${g.provider} ${g.kind} job ${id} failed: ${failure.code}`)
      store.update(id, { status: "failed", error: failure.toError(), ref: null, finishedAt: now() })
    }

    /** The poll loop of a job with a provider reference. Resolves with the finished result, or ENDED when the row already says how it ended. */
    async function awaitRef(adapter: StudioAdapter, ref: StudioExternalRef, deadline: number, onProgress: (progress: number | null) => void): Promise<Outcome> {
      // A custom provider may say how often its jobs are polled.
      const pollEvery = adapter.pollPolicy?.(g.kind, g.params.audioKind)?.intervalMs ?? POLL_INTERVAL_MS[g.kind]
      let delay = pollEvery
      let transientSince: number | null = null
      let transientDelay = pollEvery
      let lastProgress: number | null = null
      for (;;) {
        await sleep(delay, control.abort.signal)
        if (control.canceled || stopped) return ENDED
        if (now() > deadline) {
          await adapter.cancel?.(key, ref).catch(() => {})
          throw new StudioFailure("timeout", "The provider did not finish in time")
        }
        let polled
        try {
          polled = await adapter.poll(key, ref)
          transientSince = null
          transientDelay = pollEvery
          delay = pollEvery
        } catch (error) {
          const failure = asFailure(error, key)
          transientSince ??= now()
          if (!TRANSIENT_CODES.has(failure.code) || now() - transientSince > TRANSIENT_POLL_WINDOW_MS) throw failure
          transientDelay = Math.min(transientDelay * 2, POLL_BACKOFF_MAX_MS)
          delay = Math.max(transientDelay, failure.retryAfterMs ?? 0)
          continue
        }
        if (polled.state === "running") {
          const progress = polled.progress ?? null
          if (progress !== lastProgress) onProgress(progress)
          lastProgress = progress
          continue
        }
        if (polled.state === "failed") {
          if (control.canceled) return ENDED
          // The provider's own «canceled» is a cancel, not an error.
          if (polled.error.code === "canceled") store.update(id, { status: "canceled", error: null, ref: null, finishedAt: now() })
          else store.update(id, { status: "failed", error: polled.error, ref: null, finishedAt: now() })
          return ENDED
        }
        return { state: "done", result: polled }
      }
    }

    /** One request, once: submit, and when the provider keeps the job, wait for it. `persistRef` keeps the reference on the row so a restart can resume. */
    async function requestOnce(adapter: StudioAdapter, model: StudioModel, request: StudioRequest, inputs: { images: StudioInputImage[]; audio: StudioInputAudio | null }, persistRef: boolean, onProgress: (progress: number | null) => void): Promise<Outcome> {
      submitting = !keyless
      // Once only: no retry on any outcome. A failure here leaves the job failed, and the owner decides about running it again.
      const submitted = await adapter.submit(key, model, request, inputs, control.abort.signal)
      submitting = false
      if (submitted.state === "done") return control.canceled ? ENDED : { state: "done", result: submitted }
      control.ref = submitted.ref
      if (control.canceled) {
        await adapter.cancel?.(key, submitted.ref).catch(() => {})
        return ENDED
      }
      if (persistRef) store.update(id, { ref: submitted.ref })
      // Per request: the pieces of a chunked job run one after another, each with its own full timeout.
      const outcome = await awaitRef(adapter, submitted.ref, now() + (adapter.pollPolicy?.(request.kind, request.audioKind)?.timeoutMs ?? request.timeoutMs), onProgress)
      control.ref = null
      return outcome
    }

    const progressTo = (index: number, total: number) => (progress: number | null) =>
      store.update(id, { progress: total > 1 ? (index + (progress ?? 0)) / total : progress })

    /** A transcript: the input is normalised and split to the model's limits; the pieces' transcripts are merged. */
    async function runTranscript(adapter: StudioAdapter, model: StudioModel, inputs: LoadedInputs): Promise<Outcome> {
      if (!inputs.audio) throw new StudioFailure("bad-request", "There is no audio to transcribe")
      const workDir = join(await stagingDir(), `studio-${id}-prep`)
      const prepared = await prepareTranscriptAudio({ inputPath: inputs.audio.path, workDir, model, runner: deps.mediaRunner, probe: probeSound, signal: control.abort.signal })
      try {
        // The adapter shifts each piece's times by `chunk.offsetSec` itself: the parts are already on the whole file's clock.
        const parts: StudioTranscript[] = []
        const total = prepared.chunks.length
        for (const [index, chunk] of prepared.chunks.entries()) {
          if (control.canceled || stopped) return ENDED
          if (total > 1) store.update(id, { progress: index / total })
          const request = requestOf(g, jobTimeoutMs("transcript", model, { audioSeconds: chunk.durationSec }))
          const outcome = await requestOnce(adapter, model, request, { images: [], audio: chunk }, total === 1, progressTo(index, total))
          if (outcome.state === "ended") return ENDED
          if (!outcome.result.transcript) throw new StudioFailure("provider-error", "The provider returned no transcript")
          parts.push(outcome.result.transcript)
        }
        const transcript = total === 1 ? parts[0]! : mergeTranscripts(parts, prepared.totalSec)
        return { state: "done", result: { files: [], transcript } }
      } finally {
        await prepared.cleanup().catch(() => {})
      }
    }

    /** A text longer than the model takes per request: spoken in pieces, joined into one file. */
    async function runSpeechPieces(adapter: StudioAdapter, model: StudioModel, pieces: string[], inputs: LoadedInputs): Promise<Outcome> {
      const staging = await stagingDir()
      const workDir = join(staging, `studio-${id}-speech`)
      await mkdir(workDir, { recursive: true })
      try {
        const files: string[] = []
        for (const [index, piece] of pieces.entries()) {
          if (control.canceled || stopped) return ENDED
          store.update(id, { progress: index / pieces.length })
          const request = requestOf(g, jobTimeoutMs("audio", model, { count: 1 }), piece)
          const outcome = await requestOnce(adapter, model, { ...request, count: 1 }, { images: inputs.images, audio: null }, false, progressTo(index, pieces.length))
          if (outcome.state === "ended") return ENDED
          const first = outcome.result.files[0]
          if (!first) throw new StudioFailure("provider-error", "The provider returned no audio for a piece of the text")
          const path = join(workDir, `piece-${String(index).padStart(4, "0")}`)
          if (first.kind === "bytes") await writeFile(path, first.bytes)
          else if (first.kind === "file") files.push(first.path)
          else {
            await download(first.url, { kind: "audio", destPath: path, authorization: (url) => adapter.downloadAuthorization?.(key, url) ?? null })
          }
          if (first.kind !== "file") files.push(path)
        }
        const ext = g.params.format ?? "mp3"
        // Outside the work directory, which is removed below: `storeOutput` removes the joined file once it is stored.
        const out = join(staging, `studio-${id}-joined.${ext}`)
        await concatAudioFiles(files, out, { runner: deps.mediaRunner, signal: control.abort.signal })
        for (const path of files) if (insideStaging(path, staging)) await rm(path, { force: true })
        return { state: "done", result: { files: [{ kind: "file", path: out, mime: null }] } }
      } finally {
        await rm(workDir, { recursive: true, force: true })
      }
    }

    try {
      const resolved = await keys.resolve(g.provider)
      if (!resolved) throw keyless ? new StudioFailure("engine-unavailable", "Local engines are not available here") : new StudioFailure("no-key", "There is no key for this provider any more")
      key = resolved.key
      const adapter = adapterOf(adapters, g.provider)
      if (keyless) {
        const available = await adapter.available?.()
        if (available && !available.ok) throw new StudioFailure("engine-unavailable", available.reasonKey)
      }
      let model: StudioModel | null = null
      if (!control.ref) {
        // The row stays «queued» until the request is about to be sent: a cancel or a restart before that point costs nothing.
        model = await deps.catalogs.find(g.provider, g.kind, g.model)
        if (!model) throw new StudioFailure("unsupported", "The provider no longer offers this model")
        const inputs = await loadInputs(g)
        if (control.canceled || stopped || store.get(id)?.generation.status !== "queued") return
        const retried = stored.ref?.[LOCAL_RETRIED] === "1" ? "1" : "0"
        store.update(id, {
          status: "running", startedAt: now(), progress: null, error: null,
          // A local job has no provider reference yet: this marker tells a restart that nothing was in flight at a provider.
          ...(keyless ? { ref: { [LOCAL_PENDING]: "1", engine: model.local?.engine ?? "", [LOCAL_RETRIED]: retried } } : {}),
        })
        if (keyless && model.local?.target === "server" && deps.engines) {
          try {
            lease = await deps.engines.acquire(model.local.engine)
          } catch (error) {
            throw error instanceof StudioFailure ? error : new StudioFailure("engine-unavailable", cleanProviderText(error instanceof Error ? error.message : String(error)))
          }
          if (control.canceled || stopped) return
        }
        let outcome: Outcome
        const textMax = model.textMax
        if (g.kind === "transcript") {
          outcome = await runTranscript(adapter, model, inputs)
        } else if (g.kind === "audio" && g.params.audioKind === "speech" && textMax && g.prompt.length > textMax) {
          outcome = await runSpeechPieces(adapter, model, splitSpeechText(g.prompt, textMax), inputs)
        } else {
          const request = requestOf(g, jobTimeoutMs(g.kind, model, { count: g.params.count, audioSeconds: g.params.inputSeconds }))
          outcome = await requestOnce(adapter, model, request, { images: inputs.images, audio: null }, true, (progress) => store.update(id, { progress }))
        }
        if (outcome.state === "ended") return
        await finish(g, control, outcome.result, key, model)
        return
      }
      const ref = control.ref
      const deadline = (g.startedAt ?? now()) + (adapter.pollPolicy?.(g.kind, g.params.audioKind)?.timeoutMs ?? jobTimeoutMs(g.kind, null, { count: g.params.count, audioSeconds: g.params.inputSeconds }))
      const outcome = await awaitRef(adapter, ref, deadline, (progress) => store.update(id, { progress }))
      if (outcome.state === "ended") return
      model = await deps.catalogs.find(g.provider, g.kind, g.model).catch(() => null)
      await finish(g, control, outcome.result, key, model)
    } catch (error) {
      fail(error)
    } finally {
      try {
        lease?.release()
      } catch { /* the engine's idle timer is not the job's concern */ }
    }
  }

  function launch(id: string, ref: StudioExternalRef | null, release: (() => void) | null): void {
    const control: Control = { canceled: false, abort: new AbortController(), ref }
    running.set(id, control)
    void execute(id, control)
      .catch((error) => {
        log(`[studio] job ${id} crashed: ${error instanceof Error ? error.message : String(error)}`)
        try {
          if (!stopped && store.get(id)?.generation.status === "running") store.update(id, { status: "failed", error: { code: "internal", message: null }, finishedAt: now() })
        } catch { /* the store itself is down: the next boot sorts the row out */ }
      })
      .finally(() => {
        release?.()
        running.delete(id)
        // A canceled job is settled by cancel() once its row says so.
        if (!control.canceled && !stopped) settled(id)
        pump()
      })
  }

  /** The lane of a queued job, or null while a local job's model is still being looked up (it joins the queue's turn afterwards). */
  function laneOf(id: string): StudioLane | null {
    const known = laneOfQueued.get(id)
    if (known) return known
    const row = store.get(id)?.generation
    // A row that is gone (removed while queued) runs as a no-op in the cloud lane and ends at once.
    if (!row || !laneNeedsModel(row.provider)) {
      const lane = row ? laneFor(row.provider, null) : "cloud"
      laneOfQueued.set(id, lane)
      return lane
    }
    if (!resolvingLane.has(id)) {
      resolvingLane.add(id)
      void deps.catalogs.find(row.provider, row.kind, row.model).catch(() => null).then((model) => {
        resolvingLane.delete(id)
        laneOfQueued.set(id, laneFor(row.provider, model))
        pump()
      })
    }
    return null
  }

  function pump(): void {
    if (stopped) return
    for (let at = 0; at < queue.length;) {
      const id = queue[at]!
      const lane = laneOf(id)
      const release = lane ? lanes.tryEnter(lane) : null
      if (!release) { at += 1; continue }
      queue.splice(at, 1)
      laneOfQueued.delete(id)
      launch(id, null, release)
    }
  }

  return {
    enqueue(id) {
      queue.push(id)
      pump()
    },

    async cancel(id) {
      holding.delete(id)
      laneOfQueued.delete(id)
      const queued = queue.indexOf(id)
      if (queued >= 0) queue.splice(queued, 1)
      const control = running.get(id)
      if (control) {
        control.canceled = true
        control.abort.abort()
      }
      const stored = store.get(id)
      if (!stored) return
      const ref = control?.ref ?? stored.ref
      // A local job's marker is not a provider reference: there is nothing to cancel at a provider (the abort above stops the request).
      if (ref && !ref[LOCAL_PENDING] && stored.generation.status === "running") {
        const resolved = await keys.resolve(stored.generation.provider).catch(() => null)
        if (resolved) await adapterOf(adapters, stored.generation.provider).cancel?.(resolved.key, ref).catch(() => {})
      }
      store.update(id, { status: "canceled", error: null, ref: null, finishedAt: now() })
      settled(id)
    },

    start() {
      stopped = false
      for (const { generation, ref } of store.withStatus("running")) {
        if (running.has(generation.id)) continue
        const local = isLocalProvider(generation.provider)
        if (local && (!ref || ref[LOCAL_PENDING])) {
          // A local request was in flight when Gora stopped. Nothing was charged; the engine may still be computing the orphan.
          if (ref?.[LOCAL_RETRIED] === "1") {
            store.update(generation.id, { status: "failed", error: { code: "interrupted-local", message: null }, ref: null, finishedAt: now() })
            settled(generation.id)
            continue
          }
          const engine = ref?.engine ?? ""
          store.update(generation.id, {
            status: "queued", progress: null, startedAt: null,
            error: { code: "interrupted-local", message: LOCAL_RESTARTED_KEY },
            ref: { [LOCAL_PENDING]: "1", engine, [LOCAL_RETRIED]: "1" },
          })
          holding.add(generation.id)
          const restart = engine && generation.provider === "local-server" && deps.engines ? deps.engines.onRestartInterrupted(engine) : Promise.resolve()
          void restart.catch((error) => log(`[studio] restarting engine ${engine} failed: ${error instanceof Error ? error.message : String(error)}`)).finally(() => {
            // A cancel or a stop while the engine restarted has dropped the hold: then the job stays as it is.
            if (!holding.delete(generation.id) || stopped) return
            queue.push(generation.id)
            pump()
          })
          continue
        }
        if (ref) {
          const lane = laneFor(generation.provider, null)
          launch(generation.id, ref, lanes.tryEnter(lane))
        } else {
          store.update(generation.id, { status: "failed", error: { code: "interrupted", message: INTERRUPTED_MESSAGE }, finishedAt: now() })
          settled(generation.id)
        }
      }
      for (const { generation } of store.withStatus("queued")) {
        if (!queue.includes(generation.id) && !running.has(generation.id) && !holding.has(generation.id)) queue.push(generation.id)
      }
      pump()
    },

    stop() {
      stopped = true
      queue.length = 0
      holding.clear()
      laneOfQueued.clear()
      for (const control of running.values()) control.abort.abort()
    },
  }
}
