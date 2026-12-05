/**
 * The local model manager: installs, starts, stops and removes models on a
 * target, keeps the registry and the OpenAI-compatible connection of each
 * model in step, and holds the progress of the one install that may run at a
 * time. The router (trpc/routers/local-models.ts) is a thin layer over it.
 */
import { randomBytes } from "node:crypto"
import { getRuntime } from "../../runtime"
import { tm } from "../i18n"
import { getProviderCredentialService } from "../provider-credentials"
import { displayNameFor, getRepoDetail, isValidModelPath, assertRepo, pickDefaultQuant, type QuantOption, type RepoDetail } from "./catalog"
import { containerNameFor, LLAMA_CPP_IMAGE } from "./docker-args"
import { estimateRamBytes, estimateTokensPerSecond, memoryLimitBytes } from "./estimates"
import { MacTarget } from "./mac-target"
import { addressOf, discoverLocalModels, managedAddresses, ProbeCache, type DiscoveredModel, type Probe } from "./discovery"
import { isLocalBaseUrl, manualConnections, type ConnectionSummary } from "./manual"
import { kvRegistryStore, LocalModelRegistry, canTransition } from "./registry"
import { ServerTarget } from "./server-target"
import {
  LocalModelError,
  type InstallProgress,
  type InstallSpec,
  type LocalModelRecord,
  type LocalModelStatus,
  type LocalModelTarget,
  type LocalModelTargetId,
  type RuntimeState,
  type TargetAvailability,
  type TargetResources,
} from "./types"

export const DEFAULT_CONTEXT = 32768
const MIN_CONTEXT = 512
const MAX_CONTEXT = 1_048_576

/** The OpenAI-compatible connections the manager creates and removes (provider-credentials). */
export interface ConnectionPort {
  save(input: { name: string; baseUrl: string; model: string }): Promise<string>
  remove(id: string): Promise<void>
  list(): Promise<ConnectionSummary[]>
}

export function credentialsConnectionPort(): ConnectionPort {
  return {
    async save({ name, baseUrl, model }) {
      const saved = await getProviderCredentialService().saveOpenAICompatibleProvider({ name, baseUrl, models: [model], defaultModel: model, enabled: true, presetId: "llamacpp" })
      return saved.id
    },
    remove: (id) => getProviderCredentialService().removeOpenAICompatibleProvider(id),
    async list() {
      const secrets = await getProviderCredentialService().getSecrets()
      return (secrets.openaiCompatible ?? []).map((c) => ({ id: c.id, name: c.name, baseUrl: c.baseUrl, models: c.models, enabled: c.enabled }))
    },
  }
}

export interface ModelView extends LocalModelRecord {
  /** Installed and run by Gora (the registry). */
  origin: "gora"
  controllable: true
  progress: InstallProgress | null
  runtime: RuntimeState | null
  /** The memory the estimate expects at this context, bytes. */
  ramEstimateBytes: number
  tokensPerSecond: number | null
}

export interface RemovalPlan {
  id: string
  name: string
  container: string
  fileCount: number
  diskBytes: number
  connectionName: string | null
}

export interface RepoOptionView {
  quant: string
  split: boolean
  sizeBytes: number
  /** Path of the first file; what `install` takes. */
  file: string
  parts: number
  ramBytes: number
  tokensPerSecond: number | null
  fitsRam: boolean | null
  fitsDisk: boolean | null
}

export interface RepoView {
  repo: string
  name: string
  totalParamsB: number | null
  activeParamsB: number | null
  contextLength: number | null
  architecture: string | null
  contextSize: number
  defaultFile: string | null
  options: RepoOptionView[]
}

export interface InstallRequest {
  target: LocalModelTargetId
  repo: string
  /** Path of the first file of the chosen quant (as the repo's file list shows it). */
  file: string
  contextSize?: number
  threads?: number
  /** Optional hints from the curated list. */
  activeParamsB?: number | null
  totalParamsB?: number | null
}

export interface ServiceDeps {
  registry: LocalModelRegistry
  targets: Record<LocalModelTargetId, LocalModelTarget>
  connections: ConnectionPort
  repoDetail?: typeof getRepoDetail
  /** Asks a local server for its /models (tests inject one). */
  probe?: Probe
}

/** One row of «Установленные»: a model Gora runs, or a local server found through a connection. */
export type InstalledEntry = ModelView | DiscoveredModel

interface Job {
  progress: InstallProgress | null
  abort: AbortController
  done: Promise<void>
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)))
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

export function makeModelId(repo: string, quant: string, random: () => string = () => randomBytes(2).toString("hex")): string {
  const base = slug(`${(repo.split("/")[1] ?? repo).replace(/-?gguf$/i, "")}-${quant}`).slice(0, 44).replace(/-+$/g, "")
  return `${base || "model"}-${random()}`
}

export class LocalModelsService {
  readonly #deps: ServiceDeps
  readonly #jobs = new Map<string, Job>()
  readonly #busy = new Set<string>()

  constructor(deps: ServiceDeps) {
    this.#deps = deps
    deps.registry.recoverInterrupted(tm("localModels.errors.interrupted"))
  }

  get registry(): LocalModelRegistry { return this.#deps.registry }
  #target(id: LocalModelTargetId): LocalModelTarget { return this.#deps.targets[id] }

  async targets(): Promise<Array<{ id: LocalModelTargetId } & TargetAvailability>> {
    return Promise.all((Object.keys(this.#deps.targets) as LocalModelTargetId[]).map(async (id) => ({ id, ...(await this.#target(id).available()) })))
  }

  resources(target: LocalModelTargetId): Promise<TargetResources> { return this.#target(target).resources() }

  /** True while an install runs (the status bar chip and the install cap). */
  installing(): Array<{ id: string; name: string; progress: InstallProgress | null }> {
    return [...this.#jobs].map(([id, job]) => ({ id, name: this.#deps.registry.get(id)?.name ?? id, progress: job.progress }))
  }

  readonly #probeCache = new ProbeCache()

  async list(target: LocalModelTargetId): Promise<{ installed: InstalledEntry[]; models: ModelView[]; manual: ConnectionSummary[] }> {
    const impl = this.#target(target)
    const records = this.#deps.registry.list().filter((m) => m.target === target)
    const runtime = new Map((await impl.list().catch(() => [] as RuntimeState[])).map((r) => [r.id, r]))
    const models = records.map((record) => {
      const state = runtime.get(record.id) ?? null
      const live = this.#reconcile(record, state)
      return this.#view(live, state)
    })
    const all = await this.#deps.connections.list().catch(() => [] as ConnectionSummary[])
    const all_ = this.#deps.registry.list()
    const managed = new Set(all_.map((m) => m.providerId).filter((id): id is string => !!id))
    const skipAddresses = managedAddresses(all_.map((m) => m.baseUrl))
    // Servers the manager did not install are only seen from the server target (its rootless Docker is all Gora can see).
    const discovered = target === "server" ? await discoverLocalModels(all, managed, { probe: this.#deps.probe, skipAddresses, cache: this.#probeCache }) : []
    // `models` and `manual` stay for clients that predate the merged list.
    return { installed: [...models, ...discovered], models, manual: manualConnections(all, managed) }
  }

  /**
   * Removes a discovered server's connection (and any twin pointing at the same host:port).
   * Only the provider connection: containers and files are never touched, and a
   * connection a managed model owns is refused (remove the model instead).
   */
  async removeConnection(id: string): Promise<{ removed: string[] }> {
    const all = await this.#deps.connections.list()
    const managed = new Set(this.#deps.registry.list().map((m) => m.providerId).filter((x): x is string => !!x))
    const target = all.find((c) => c.id === id)
    if (!target || !isLocalBaseUrl(target.baseUrl)) throw new LocalModelError("connection-not-found", tm("localModels.errors.connectionNotFound"))
    const address = addressOf(target.baseUrl)
    const owned = managedAddresses(this.#deps.registry.list().map((m) => m.baseUrl))
    if (managed.has(id) || (address !== null && owned.has(address))) throw new LocalModelError("connection-managed", tm("localModels.errors.connectionManaged"))
    const ids = all.filter((c) => !managed.has(c.id) && isLocalBaseUrl(c.baseUrl) && (c.id === id || (address !== null && addressOf(c.baseUrl) === address))).map((c) => c.id)
    for (const connectionId of ids) await this.#deps.connections.remove(connectionId)
    return { removed: ids }
  }

  /** What the container actually does wins over a stale record (docker restarted it, or someone stopped it). */
  #reconcile(record: LocalModelRecord, state: RuntimeState | null): LocalModelRecord {
    if (!state || this.#jobs.has(record.id) || this.#busy.has(record.id)) return record
    const registry = this.#deps.registry
    if (record.status === "running" && state.container !== "running") {
      return state.container === "stopped"
        ? registry.transition(record.id, "stopped")
        : registry.transition(record.id, "error", { error: tm("localModels.errors.containerMissing") })
    }
    if (record.status === "stopped" && state.container === "running") return registry.transition(record.id, "starting") && registry.transition(record.id, "running")
    return record
  }

  #view(record: LocalModelRecord, runtime: RuntimeState | null): ModelView {
    const bandwidth = Number(process.env.GORA_LOCAL_MODELS_BANDWIDTH_GBPS) || undefined
    return {
      ...record,
      origin: "gora",
      controllable: true,
      progress: this.#jobs.get(record.id)?.progress ?? null,
      runtime,
      ramEstimateBytes: estimateRamBytes(record.sizeBytes, record.contextSize, record.totalParamsB),
      tokensPerSecond: estimateTokensPerSecond({ fileBytes: record.sizeBytes, totalB: record.totalParamsB, activeB: record.activeParamsB, bandwidthGBps: bandwidth ?? 30 }),
    }
  }

  /** A repo's quant files with the size, memory and speed estimates on a target. */
  async describeRepo(input: { target: LocalModelTargetId; repo: string; contextSize?: number; activeParamsB?: number | null; totalParamsB?: number | null }): Promise<RepoView> {
    assertRepo(input.repo)
    const detail = await (this.#deps.repoDetail ?? getRepoDetail)(input.repo, {}, { activeParamsB: input.activeParamsB ?? null, totalParamsB: input.totalParamsB ?? null })
    const resources = await this.#target(input.target).resources().catch(() => null)
    const contextSize = clamp(input.contextSize ?? DEFAULT_CONTEXT, MIN_CONTEXT, detail.contextLength ? Math.max(MIN_CONTEXT, Math.min(detail.contextLength, MAX_CONTEXT)) : MAX_CONTEXT)
    const options = detail.options.map((o): RepoOptionView => {
      const ramBytes = estimateRamBytes(o.sizeBytes, contextSize, detail.totalParamsB)
      return {
        quant: o.quant, split: o.split, sizeBytes: o.sizeBytes, file: o.files[0]!.path, parts: o.files.length, ramBytes,
        tokensPerSecond: resources ? estimateTokensPerSecond({ fileBytes: o.sizeBytes, totalB: detail.totalParamsB, activeB: detail.activeParamsB, bandwidthGBps: resources.bandwidthGBps }) : null,
        fitsRam: resources ? ramBytes <= resources.ramAvailableBytes : null,
        fitsDisk: resources ? o.sizeBytes * 1.02 + 2 * 1024 ** 3 <= resources.diskFreeBytes : null,
      }
    })
    return {
      repo: detail.repo, name: displayNameFor(detail.repo), totalParamsB: detail.totalParamsB, activeParamsB: detail.activeParamsB,
      contextLength: detail.contextLength, architecture: detail.architecture, contextSize, defaultFile: pickDefaultQuant(detail.options)?.files[0]?.path ?? null, options,
    }
  }

  async removalPlan(id: string): Promise<RemovalPlan> {
    const record = this.#need(id)
    const runtime = (await this.#target(record.target).list().catch(() => [])).find((r) => r.id === id)
    const connection = record.providerId ? (await this.#deps.connections.list().catch(() => [])).find((c) => c.id === record.providerId) : undefined
    return { id, name: record.name, container: record.container, fileCount: record.files.length, diskBytes: runtime?.diskBytes ?? record.sizeBytes, connectionName: connection?.name ?? null }
  }

  #need(id: string): LocalModelRecord {
    const record = this.#deps.registry.get(id)
    if (!record) throw new LocalModelError("not-found", tm("localModels.errors.notFound"))
    return record
  }

  async install(request: InstallRequest): Promise<{ id: string }> {
    assertRepo(request.repo)
    if (!isValidModelPath(request.file)) throw new LocalModelError("invalid-file", tm("localModels.errors.invalidFile"))
    const target = this.#target(request.target)
    const availability = await target.available()
    if (!availability.available) throw new LocalModelError("unavailable", availability.reason ?? tm("localModels.comingSoon"))
    if (this.#jobs.size > 0) throw new LocalModelError("busy", tm("localModels.errors.busy"))

    const detail: RepoDetail = await (this.#deps.repoDetail ?? getRepoDetail)(request.repo, {}, { activeParamsB: request.activeParamsB ?? null, totalParamsB: request.totalParamsB ?? null })
    const option: QuantOption | undefined = detail.options.find((o) => o.files[0]?.path === request.file)
    if (!option) throw new LocalModelError("invalid-file", tm("localModels.errors.invalidFile"))
    const resources = await target.resources()
    const maxContext = detail.contextLength ? Math.min(detail.contextLength, MAX_CONTEXT) : MAX_CONTEXT
    const contextSize = clamp(request.contextSize ?? DEFAULT_CONTEXT, MIN_CONTEXT, Math.max(MIN_CONTEXT, maxContext))
    const threads = clamp(request.threads ?? resources.defaultThreads, 1, 128)

    await target.preflight({ files: option.files, contextSize, totalParamsB: detail.totalParamsB })
    if (this.#jobs.size > 0) throw new LocalModelError("busy", tm("localModels.errors.busy"))

    const id = makeModelId(request.repo, option.quant)
    const port = await target.allocatePort()
    const now = Date.now()
    const record: LocalModelRecord = {
      id, target: request.target, name: displayNameFor(request.repo), repo: request.repo, quant: option.quant, files: option.files, sizeBytes: option.sizeBytes,
      contextSize, threads, port, container: containerNameFor(id), image: LLAMA_CPP_IMAGE, alias: id, baseUrl: target.baseUrlFor(port),
      memLimitBytes: memoryLimitBytes(option.sizeBytes, contextSize, detail.totalParamsB),
      status: "downloading", error: null, toolCalls: "unknown", providerId: null,
      totalParamsB: detail.totalParamsB, activeParamsB: detail.activeParamsB, createdAt: now, updatedAt: now,
    }
    this.#deps.registry.add(record)
    this.#startJob(record)
    return { id }
  }

  /** Resumes a failed or interrupted install (the download continues where it stopped). */
  async retry(id: string): Promise<void> {
    const record = this.#need(id)
    if (record.status !== "error") throw new LocalModelError("bad-state", tm("localModels.errors.badState"))
    if (this.#jobs.size > 0) throw new LocalModelError("busy", tm("localModels.errors.busy"))
    await this.#target(record.target).preflight({ id, files: record.files, contextSize: record.contextSize, totalParamsB: record.totalParamsB })
    this.#startJob(this.#deps.registry.transition(id, "downloading"))
  }

  cancel(id: string): void {
    this.#jobs.get(id)?.abort.abort()
  }

  #startJob(record: LocalModelRecord): void {
    const { registry, connections } = this.#deps
    const target = this.#target(record.target)
    const abort = new AbortController()
    const job: Job = { progress: null, abort, done: Promise.resolve() }
    const spec: InstallSpec = {
      id: record.id, repo: record.repo, quant: record.quant, files: record.files, displayName: record.name, contextSize: record.contextSize,
      threads: record.threads, port: record.port, totalParamsB: record.totalParamsB, activeParamsB: record.activeParamsB,
    }
    const advance = (to: LocalModelStatus) => {
      const current = registry.get(record.id)?.status
      if (current && current !== to && canTransition(current, to)) registry.transition(record.id, to)
    }
    job.done = (async () => {
      try {
        const installed = await target.install(spec, (progress) => {
          job.progress = progress
          advance(progress.phase === "downloading" ? "downloading" : progress.phase === "verifying" ? "verifying" : "starting")
        }, abort.signal)
        advance("verifying")
        advance("starting")
        let providerId: string | null = null
        try {
          providerId = await connections.save({ name: tm("localModels.connectionName", { name: record.name, target: tm(`localModels.targets.${record.target}`) }), baseUrl: installed.baseUrl, model: installed.alias })
        } catch (error) {
          console.error("[local-models] could not register the connection:", error)
        }
        registry.transition(record.id, "running", { toolCalls: installed.toolCalls, providerId })
      } catch (error) {
        const message = abort.signal.aborted ? tm("localModels.errors.cancelled") : error instanceof Error ? error.message : String(error)
        if (registry.get(record.id)) registry.transition(record.id, "error", { error: message })
      } finally {
        this.#jobs.delete(record.id)
      }
    })()
    this.#jobs.set(record.id, job)
  }

  /** Waits for the running install (tests and shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.#jobs.values()].map((job) => job.done))
  }

  async start(id: string): Promise<void> {
    const record = this.#need(id)
    if (record.status === "running" || this.#busy.has(id)) return
    if (!canTransition(record.status, "starting") || this.#jobs.has(id)) throw new LocalModelError("bad-state", tm("localModels.errors.badState"))
    this.#deps.registry.transition(id, "starting")
    this.#background(id, async () => {
      await this.#target(record.target).start(id)
      this.#deps.registry.transition(id, "running")
    })
  }

  async stop(id: string): Promise<void> {
    const record = this.#need(id)
    if (this.#jobs.has(id) || this.#busy.has(id)) throw new LocalModelError("bad-state", tm("localModels.errors.badState"))
    await this.#target(record.target).stop(id)
    if (record.status !== "stopped") this.#deps.registry.transition(id, canTransition(record.status, "stopped") ? "stopped" : "error", { error: null })
  }

  /** Context size and threads; the container is re-created with them. */
  async updateSettings(id: string, input: { contextSize?: number; threads?: number }): Promise<void> {
    const record = this.#need(id)
    if (this.#jobs.has(id) || this.#busy.has(id) || !canTransition(record.status, "starting")) throw new LocalModelError("bad-state", tm("localModels.errors.badState"))
    const contextSize = clamp(input.contextSize ?? record.contextSize, MIN_CONTEXT, MAX_CONTEXT)
    const threads = clamp(input.threads ?? record.threads, 1, 128)
    if (contextSize === record.contextSize && threads === record.threads) return
    const target = this.#target(record.target)
    await target.preflight({ id, files: record.files, contextSize, totalParamsB: record.totalParamsB })
    const wasStopped = record.status === "stopped"
    this.#deps.registry.update(id, { contextSize, threads, memLimitBytes: memoryLimitBytes(record.sizeBytes, contextSize, record.totalParamsB) })
    this.#deps.registry.transition(id, "starting")
    this.#background(id, async () => {
      const { toolCalls } = await target.recreate(id)
      if (wasStopped) {
        await target.stop(id)
        this.#deps.registry.transition(id, "stopped", { toolCalls })
      } else this.#deps.registry.transition(id, "running", { toolCalls })
    })
  }

  async checkTools(id: string): Promise<void> {
    const record = this.#need(id)
    if (record.status !== "running" || this.#busy.has(id)) throw new LocalModelError("bad-state", tm("localModels.errors.badState"))
    this.#background(id, async () => {
      this.#deps.registry.update(id, { toolCalls: await this.#target(record.target).checkTools(id) })
    }, false)
  }

  /** Runs a slow container operation without holding the request; a failure lands in the record. */
  #background(id: string, work: () => Promise<void>, failToError = true): void {
    this.#busy.add(id)
    void work()
      .catch((error: unknown) => {
        if (!failToError || !this.#deps.registry.get(id)) return
        this.#deps.registry.transition(id, "error", { error: error instanceof Error ? error.message : String(error) })
      })
      .finally(() => this.#busy.delete(id))
  }

  /** Container, files, connection and registry entry; nothing is left behind. */
  async remove(id: string): Promise<RemovalPlan> {
    const plan = await this.removalPlan(id)
    const record = this.#need(id)
    const job = this.#jobs.get(id)
    if (job) { job.abort.abort(); await job.done }
    await this.#target(record.target).remove(id)
    if (record.providerId) await this.#deps.connections.remove(record.providerId).catch((error) => console.error("[local-models] could not remove the connection:", error))
    this.#deps.registry.remove(id)
    return plan
  }
}

let service: LocalModelsService | null = null

/** Where models live: GORA_LOCAL_MODELS_DIR, else `local-models` in the profile (a path the agent Docker can mount). */
export function defaultModelsDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.GORA_LOCAL_MODELS_DIR?.trim()
  if (explicit) return explicit
  const profile = env.GORA_PROFILE?.trim()
  return `${profile || getRuntime().host.paths.data}/local-models`
}

export function getLocalModelsService(): LocalModelsService {
  if (!service) {
    const registry = new LocalModelRegistry(kvRegistryStore())
    service = new LocalModelsService({
      registry,
      targets: { server: new ServerTarget({ registry, modelsDir: defaultModelsDir() }), mac: new MacTarget() },
      connections: credentialsConnectionPort(),
    })
  }
  return service
}
