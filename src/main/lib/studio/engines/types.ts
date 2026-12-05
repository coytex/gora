/**
 * Студия: the engine runtime's interface (implemented in this directory by WP-D; the Mac side in wave 2). Types only: the
 * job pipeline and the router depend on this file, never on a driver.
 */
import type { StudioEngineLimitsInput, StudioEngineProgress, StudioEngineSpec, StudioEngineStatus, StudioEnginesOverview, StudioHfInspectInput, StudioHfInstallInput, StudioHfPlan, StudioHfPreview } from "../../../../shared/studio-engines"
import type { StudioKind, StudioModel, StudioTarget } from "../../../../shared/studio"

export type EngineProgressSink = (progress: StudioEngineProgress) => void

/** One engine kind (speaches, sd.cpp, the attached gora-speech, …). A driver owns its container and its files and nothing else. */
export interface EngineDriver {
  spec: StudioEngineSpec
  state(): Promise<StudioEngineStatus>
  install(onProgress: EngineProgressSink, signal: AbortSignal): Promise<void>
  installModel(modelId: string, onProgress: EngineProgressSink, signal: AbortSignal): Promise<void>
  removeModel(modelId: string): Promise<void>
  start(): Promise<void>
  stop(): Promise<void>
  remove(opts: { removeImage: boolean }): Promise<void>
  /** Where to talk to the running engine. The key is read from the engine's own key file; it never reaches a client. */
  endpoint(): Promise<{ baseUrl: string; apiKey: string | null }>
  health(): Promise<boolean>
}

/** All engines of this machine, as the service and the job pipeline use them. */
export interface StudioEngines {
  overview(): Promise<StudioEnginesOverview>
  install(id: string): Promise<void>
  cancelInstall(id: string): Promise<void>
  remove(id: string, removeImage: boolean): Promise<void>
  installModel(id: string, modelId: string): Promise<void>
  removeModel(id: string, modelId: string): Promise<void>
  start(id: string): Promise<void>
  stop(id: string): Promise<void>
  setLimits(input: StudioEngineLimitsInput): Promise<void>
  /** The models the installed engines offer for `kind` on `target`, as catalog entries (provider "local-server" or "local-mac"). */
  models(kind: StudioKind, target: StudioTarget): Promise<StudioModel[]>
  /** Starts the engine when it is stopped and returns where to reach it; `release` must be called when the job ends (the idle timer). */
  acquire(engineId: string): Promise<{ baseUrl: string; apiKey: string | null; release(): void }>
  /** At startup: adopts engines by label and recreates any that were tampered with or left in a wrong state. */
  reconcile(): Promise<void>
  /** Add a model from a Hugging Face link: look at it (nothing downloads), check what the chosen files add up to, install. */
  hfInspect(input: StudioHfInspectInput): Promise<StudioHfPreview>
  hfPlan(input: StudioHfInstallInput): Promise<StudioHfPlan>
  hfInstall(input: StudioHfInstallInput): Promise<{ engineId: string; modelId: string }>
  /** Gora restarted during a local call: the engine may still be computing the orphan, so restart it before the job re-queues. */
  onRestartInterrupted(engineId: string): Promise<void>
}
