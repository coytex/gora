/**
 * Local model manager: the shapes shared by the targets (where a model runs),
 * the persisted registry, the catalog and the tRPC router. A "target" is a
 * machine that downloads GGUF files and runs a llama.cpp server for them: the
 * Gora server today (rootless agent Docker), the desktop Mac later.
 */

export type LocalModelTargetId = "server" | "mac"

/** downloading → verifying → starting → running ⇄ stopped, and error from any of them. */
export type LocalModelStatus = "downloading" | "verifying" | "starting" | "running" | "stopped" | "error"

/** Whether the model writes tool calls in the structured form agents need. */
export type ToolCallsState = "works" | "fails" | "unknown"

/** One .gguf file of a repo; split models have several. */
export interface ModelFileSpec {
  /** Path inside the repo (may sit in a folder, e.g. «Q4_K_M/model-00001-of-00002.gguf»). */
  path: string
  /** Base name on disk. */
  name: string
  size: number
  /** LFS sha256, or null when the repo does not publish one. */
  sha256: string | null
}

export interface InstallSpec {
  /** Registry id, assigned by the service («a-z0-9-», also the folder and container name suffix). */
  id: string
  repo: string
  quant: string
  /** All parts, in order: the first one is passed to llama.cpp. */
  files: ModelFileSpec[]
  displayName: string
  contextSize: number
  threads: number
  port: number
  totalParamsB: number | null
  activeParamsB: number | null
}

export type InstallPhase = "downloading" | "verifying" | "pulling-image" | "starting" | "smoke-test"

export interface InstallProgress {
  phase: InstallPhase
  bytes: number
  total: number
  bytesPerSec: number
  etaSec: number | null
  /** The file being worked on (verification and download phases). */
  file?: string
}

export interface InstalledModel {
  container: string
  /** Model id the server answers to (--alias). */
  alias: string
  baseUrl: string
  memLimitBytes: number
  toolCalls: ToolCallsState
}

export interface LocalModelRecord {
  id: string
  target: LocalModelTargetId
  name: string
  repo: string
  quant: string
  files: ModelFileSpec[]
  sizeBytes: number
  contextSize: number
  threads: number
  port: number
  container: string
  image: string
  alias: string
  baseUrl: string
  memLimitBytes: number
  status: LocalModelStatus
  /** Why it is in `error` (already in the interface language). */
  error: string | null
  toolCalls: ToolCallsState
  /** The OpenAI-compatible connection created for it. */
  providerId: string | null
  totalParamsB: number | null
  activeParamsB: number | null
  createdAt: number
  updatedAt: number
}

export interface RegistryFile {
  version: 1
  models: LocalModelRecord[]
}

/** What a target can see of a model right now. */
export interface RuntimeState {
  id: string
  /** Docker's view of the container. */
  container: "running" | "stopped" | "missing"
  memUsedBytes: number | null
  diskBytes: number
}

export interface TargetAvailability {
  available: boolean
  /** Interface-language reason when unavailable. */
  reason?: string
  /** True when the target is announced but not built yet. */
  comingSoon?: boolean
}

export interface TargetResources {
  ramTotalBytes: number
  ramAvailableBytes: number
  diskFreeBytes: number
  /** Bytes the managed models take on disk. */
  modelsDiskBytes: number
  cpuCount: number
  defaultThreads: number
  /** Memory bandwidth the speed estimate assumes, GB/s. */
  bandwidthGBps: number
  modelsDir: string
}

export interface LocalModelTarget {
  readonly id: LocalModelTargetId
  available(): Promise<TargetAvailability>
  /** Refuses (throws a LocalModelError) when RAM or disk cannot hold the model. */
  preflight(spec: Pick<InstallSpec, "files" | "contextSize" | "totalParamsB"> & { id?: string }): Promise<void>
  allocatePort(): Promise<number>
  /** The OpenAI-compatible base URL other Gora processes reach a model on this target at. */
  baseUrlFor(port: number): string
  /** Download, verify, run, health-check and smoke-test. */
  install(spec: InstallSpec, onProgress: (progress: InstallProgress) => void, signal?: AbortSignal): Promise<InstalledModel>
  start(id: string): Promise<void>
  stop(id: string): Promise<void>
  /** Re-creates the container after the record's context or threads changed. */
  recreate(id: string): Promise<{ toolCalls: ToolCallsState }>
  /** Removes the container and the files. */
  remove(id: string): Promise<void>
  list(): Promise<RuntimeState[]>
  resources(): Promise<TargetResources>
  /** Runs the tool-call smoke test again on a running model. */
  checkTools(id: string): Promise<ToolCallsState>
}

/** An error with a code the UI can switch on and a message in the interface language. */
export class LocalModelError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = "LocalModelError"
    this.code = code
  }
}
