/**
 * Студия: what every provider adapter offers the job runner. An adapter knows one provider's URLs and field names and nothing
 * else (no storage, no queue, no retries). It throws `StudioFailure` for anything that went wrong with a request.
 */
import type { StudioAudioFormat, StudioAudioKind, StudioError, StudioKind, StudioModel, StudioProviderId, StudioTimestamps, StudioTranscript } from "../../../../shared/studio"
import type { FetchLike } from "../http"
import type { MediaRunner } from "../../media-process/ffmpeg"

export interface StudioInputImage {
  mime: string
  bytes: Buffer
}

/** An audio (or video) file for a transcription, already on disk. `offsetSec` is set by audio-prep for a chunk of a longer file. */
export interface StudioInputAudio {
  mime: string
  path: string
  durationSec: number | null
  offsetSec: number
}

/** The owner's request after the service validated it against the model. */
export interface StudioRequest {
  prompt: string
  aspectRatio?: string
  resolution?: string
  duration?: number
  count: number
  audio?: boolean
  seed?: number
  kind: StudioKind
  audioKind: StudioAudioKind | null
  voice: string | null
  language: string | null
  speed: number | null
  instructions: string | null
  lyrics: string | null
  instrumental: boolean | null
  format: StudioAudioFormat | null
  timestamps: StudioTimestamps
  diarize: boolean
  /** How long this one request may take before it is given up on (a local engine can take minutes). */
  timeoutMs: number
}

/**
 * A finished output: bytes the provider sent inline, or a URL to download (with the provider's own auth rules, see
 * `downloadAuthorization`). The type is never taken from the provider: Studio reads it from the bytes.
 */
export type StudioOutputFile =
  | { kind: "bytes"; bytes: Buffer }
  | { kind: "url"; url: string }
  /** A file a local engine left on disk, staged for Gora to move into the asset store. */
  | { kind: "file"; path: string; mime: string | null }

export interface StudioFinished {
  files: StudioOutputFile[]
  /** The provider's own figure for what this cost, when it gives one. */
  costUsd?: number | null
  /** A transcription's result (files is then empty). */
  transcript?: StudioTranscript
}

/** What lets us ask a provider about a job again after a restart. JSON only, and never a key. */
export type StudioExternalRef = Record<string, string>

export type StudioSubmitResult = ({ state: "done" } & StudioFinished) | { state: "pending"; ref: StudioExternalRef }

export type StudioPollResult =
  | { state: "running"; progress?: number | null }
  | ({ state: "done" } & StudioFinished)
  | { state: "failed"; error: StudioError }

export interface StudioAdapter {
  readonly id: StudioProviderId
  /** The models this provider offers for `kind` that Studio can drive. */
  listModels(key: string, kind: StudioKind): Promise<StudioModel[]>
  /** Resolves when the key works; throws a StudioFailure (usually "unauthorized") when it does not. */
  test(key: string): Promise<void>
  /** One attempt, never repeated: a second submit would be a second charge. */
  submit(key: string, model: StudioModel, request: StudioRequest, inputs: { images: StudioInputImage[]; audio: StudioInputAudio | null }, signal: AbortSignal): Promise<StudioSubmitResult>
  poll(key: string, ref: StudioExternalRef): Promise<StudioPollResult>
  cancel?(key: string, ref: StudioExternalRef): Promise<void>
  /**
   * The Authorization header value to send when downloading `url`, or null. Only the provider's own origins get it; the
   * downloader asks again after every redirect, so a hop to another host loses it.
   */
  downloadAuthorization?(key: string, url: URL): string | null
  /** How often a job of this kind is polled and how long it may take, when the provider says (custom providers do). */
  pollPolicy?(kind: StudioKind, audioKind: StudioAudioKind | null): { intervalMs?: number; timeoutMs?: number }
  /** A keyless (local) adapter: whether its engine can take work now; `reasonKey` is an i18n key of why not. */
  available?(): Promise<{ ok: boolean; reasonKey: string | null }>
}

export interface AdapterDeps {
  fetch?: FetchLike
  /** The server's small key-value store (what an adapter learned about a model); absent in tests that need none. */
  kv?: { get(key: string): string | null; set(key: string, value: string | null): void }
  /** ffmpeg for converting a provider's audio (tests inject a fake). */
  mediaRunner?: MediaRunner
}

export const dataUrl = (image: StudioInputImage): string => `data:${image.mime};base64,${image.bytes.toString("base64")}`

/** Whether the URL's host is `host` or a subdomain of it, over https. */
export function isOwnHost(url: URL, host: string): boolean {
  return url.protocol === "https:" && (url.hostname === host || url.hostname.endsWith(`.${host}`))
}
