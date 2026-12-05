/**
 * Студия engines: what every driver is built from, and the few things the service asks of a driver beyond the frozen
 * `EngineDriver` interface (engines/types.ts, which stays as WP-0 froze it).
 */
import type { StudioErrorCode } from "../../../../../shared/studio"
import type { StudioEngineModelSpec } from "../../../../../shared/studio-engines"
import type { EngineDriver } from "../types"
import type { DockerOps } from "../docker-ops"
import type { EngineFetch, OriginRegistry } from "../engine-fetch"
import type { EngineRegistry } from "../registry"
import type { EnvLabel } from "../run-args"

export interface HostProbe {
  ramAvailableBytes(): Promise<number>
  diskFreeBytes(path: string): Promise<number>
  /** Bytes under a directory. */
  dirBytes(path: string): Promise<number>
  cgroupCpu(): Promise<boolean>
}

export interface DriverDeps {
  /** The guarded real path of `<profile>/studio-engines`. */
  root: string
  env: NodeJS.ProcessEnv
  envLabel: EnvLabel
  registry: EngineRegistry
  docker: DockerOps
  host: HostProbe
  origins: OriginRegistry
  fetch: EngineFetch
  /** A free port of the agent Docker range (the allocator shared with the local LLMs). */
  allocatePort(): Promise<number>
  /** Called when the set of installed models changed (the catalog cache must forget). */
  onChange(): void
  now(): number
  /** Overridable for tests. */
  hfFetch?: typeof fetch
  healthTimeoutMs?: number
  healthPollMs?: number
  /** Where a build context is made (sd.cpp image). */
  tmpDir?: string
  /** Downloads the pinned sd.cpp release zip into `dest` (verified); tests replace it. */
  fetchRelease?: (dest: string, signal: AbortSignal) => Promise<void>
  diskBudgetBytes(): number
  /** Bytes other model installs in flight still have to write (their reservations, minus `exceptKey`, the caller's own). */
  reservedBytes?(exceptKey?: string): number
  /** The owner's Hugging Face token (for gated downloads); null when none is set. Read at use, never kept. */
  hfToken?: () => Promise<string | null>
}

/** The service-facing surface of every driver. */
export interface EngineDriverExt extends EngineDriver {
  /** The models this engine offers right now; for an attached engine this is discovered, otherwise the spec's table. */
  discover(): Promise<StudioEngineModelSpec[]>
  /** Starts the engine (if needed) and makes `modelId` the resident model when the engine holds one at a time. */
  ensureRunning(modelId?: string | null): Promise<void>
  /** Gora restarted during a call: stop and start so the orphaned computation is gone. */
  restartForOrphan(): Promise<void>
  /** The failure code the engine's death maps to (out of memory), or null. */
  diagnose(): Promise<StudioErrorCode | null>
  /** Recreates the container with the registry's current limits (a running one is restarted). */
  applyLimits(): Promise<void>
  /** Startup: adopt what is there, recreate a tampered container, mark interrupted installs. Returns what it did. */
  reconcile(): Promise<string[]>
  /** The model the engine serves a request for `modelId` with (the speaches id, or the sd.cpp model id). */
  hasModelReady(modelId: string): boolean
  /** Built-in models plus the ones the owner added. */
  allModels(): StudioEngineModelSpec[]
}
