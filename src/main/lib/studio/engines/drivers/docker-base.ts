/**
 * Студия engines: what every Gora-managed container engine shares: the install pipeline with its phases, the container
 * lifecycle under one lock, the key file, health, OOM diagnosis, removal, and reconcile. A concrete engine supplies its
 * image, its command line, how a model gets onto the disk and how to smoke-test it.
 */
import { randomBytes } from "node:crypto"
import { access, chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { StudioErrorCode } from "../../../../../shared/studio"
import type { StudioEngineModelSpec, StudioEngineProgress, StudioEngineSpec, StudioEngineStatus } from "../../../../../shared/studio-engines"
import { asFailure, StudioFailure } from "../../errors"
import type { EngineProgressSink } from "../types"
import { engineJson } from "../engine-fetch"
import { engineSubpath } from "../paths"
import { checkDockerGate, checkPreflight, checkRamMargin, PreflightFailure } from "../preflight"
import type { EngineRecord } from "../registry"
import { buildEngineRun, containerNameFor, LABEL_ENGINE, LABEL_ENV, tamperedFields, type EngineMount } from "../run-args"
import type { DriverDeps, EngineDriverExt } from "./types"

const GiB = 1024 ** 3

export const emptyProgress = (phase: StudioEngineProgress["phase"], modelId: string | null = null): StudioEngineProgress => ({ phase, bytes: 0, total: null, bytesPerSec: null, etaSec: null, modelId })

export abstract class DockerEngineDriver implements EngineDriverExt {
  readonly spec: StudioEngineSpec
  protected readonly d: DriverDeps
  #progress: StudioEngineProgress | null = null
  #installing = false
  #starting = false
  /** Why the last start failed (container log tail): shown on the card instead of an older, unrelated error, and a reason to create the container anew on retry. */
  #startError: { code: StudioErrorCode; message: string } | null = null
  #chain: Promise<unknown> = Promise.resolve()
  #modelsBusy = new Set<string>()
  #statsAt = 0
  #stats: { memoryBytes: number | null; cpuPercent: number | null } = { memoryBytes: null, cpuPercent: null }

  /** sd.cpp needs its model on disk before the server starts; speaches downloads its models itself, so it starts first. */
  protected abstract readonly modelsBeforeStart: boolean
  protected abstract readonly healthPath: string
  protected abstract imageRef(): string
  protected abstract ensureImage(report: (progress: Partial<StudioEngineProgress>) => void, signal: AbortSignal): Promise<void>
  protected abstract mounts(record: EngineRecord): EngineMount[]
  protected abstract envVars(record: EngineRecord): Record<string, string>
  protected abstract command(record: EngineRecord): string[]
  protected abstract downloadModel(model: StudioEngineModelSpec, report: (progress: Partial<StudioEngineProgress>) => void, signal: AbortSignal): Promise<void>
  protected abstract deleteModel(model: StudioEngineModelSpec): Promise<void>
  protected abstract smoke(signal: AbortSignal): Promise<void>
  /** A model the owner added is loaded once before it is offered (throw to refuse it); the default does nothing. */
  protected async verifyUserModel(_model: StudioEngineModelSpec, _signal: AbortSignal): Promise<void> { /* no load test for this engine */ }
  protected abstract modelDir(model: StudioEngineModelSpec): string
  /** Extra directories to create at install (besides the models folder and the secret folder). */
  protected abstract dataDirs(): string[]

  constructor(spec: StudioEngineSpec, deps: DriverDeps) {
    this.spec = spec
    this.d = deps
  }

  // ---- paths and records -------------------------------------------------------------------------------------------

  protected get id(): string { return this.spec.id }
  protected dir(...segments: string[]): string { return engineSubpath(this.d.root, this.id, ...segments) }
  protected get keyFile(): string { return this.dir("secret", "key") }
  protected get containerName(): string { return containerNameFor(this.d.envLabel, this.id) }
  protected record(): EngineRecord | undefined { return this.d.registry.get(this.id) }
  protected needRecord(): EngineRecord {
    const record = this.record()
    if (!record || record.status === "installing" && !this.#installing) throw new StudioFailure("engine-not-installed", "The engine is not installed")
    return record
  }
  protected bindAddress(): string { return (this.d.env.GORA_AGENT_DOCKER_ADDR ?? "").trim() }
  protected baseUrlOf(record: EngineRecord): string {
    if (!record.port) throw new StudioFailure("engine-not-installed", "The engine has no port yet")
    return `http://${this.bindAddress()}:${record.port}`
  }
  allModels(): StudioEngineModelSpec[] {
    const added = Object.values(this.record()?.userModels ?? {}).filter((m) => !this.spec.models.some((b) => b.id === m.id))
    return added.length ? [...this.spec.models, ...added] : this.spec.models
  }
  protected modelSpec(modelId: string): StudioEngineModelSpec {
    const model = this.allModels().find((m) => m.id === modelId)
    if (!model) throw new StudioFailure("bad-request", "Unknown model")
    return model
  }

  protected lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(fn, fn)
    this.#chain = run.catch(() => undefined)
    return run
  }

  protected async readKey(): Promise<string> {
    return (await readFile(this.keyFile, "utf8")).trim()
  }

  async endpoint(): Promise<{ baseUrl: string; apiKey: string | null }> {
    const record = this.needRecord()
    const baseUrl = this.baseUrlOf(record)
    this.d.origins.add(baseUrl)
    return { baseUrl, apiKey: await this.readKey().catch(() => { throw new StudioFailure("engine-not-installed", "The engine key is missing") }) }
  }

  hasModelReady(modelId: string): boolean { return this.record()?.models[modelId]?.state === "ready" }
  async discover(): Promise<StudioEngineModelSpec[]> { return this.allModels() }

  // ---- health, state -----------------------------------------------------------------------------------------------

  async health(): Promise<boolean> {
    try {
      const { baseUrl, apiKey } = await this.endpoint()
      const { status } = await engineJson(this.d.fetch, { url: `${baseUrl}${this.healthPath}`, apiKey, headersTimeoutMs: 4000, bodyTimeoutMs: 4000, maxBytes: 1024 * 1024 })
      return status >= 200 && status < 300
    } catch { return false }
  }

  protected async waitHealthy(signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + (this.d.healthTimeoutMs ?? 10 * 60_000)
    while (Date.now() < deadline) {
      signal?.throwIfAborted()
      if (await this.health()) return
      const info = await this.d.docker.inspect(this.containerName)
      if (!info || !info.running) {
        const oom = info?.oomKilled
        const logs = await this.d.docker.basic.logs(this.containerName, 12)
        throw new StudioFailure(oom ? "engine-out-of-memory" : "engine-start-failed", oom ? "The engine ran out of memory: raise its limit or pick a lighter model" : `The engine stopped while starting${logs ? `: ${logs.slice(-300)}` : ""}`)
      }
      await new Promise((resolve) => setTimeout(resolve, this.d.healthPollMs ?? 2000))
    }
    throw new StudioFailure("engine-start-failed", "The engine did not become healthy in time")
  }

  async diagnose(): Promise<StudioErrorCode | null> {
    const info = await this.d.docker.inspect(this.containerName).catch(() => null)
    if (info?.oomKilled) return "engine-out-of-memory"
    if (info && !info.running) return "engine-offline"
    return null
  }

  async state(): Promise<StudioEngineStatus> {
    const record = this.record()
    const limits = record?.limits ?? { ...this.spec.defaults }
    const models = await Promise.all(this.allModels().map(async (m) => {
      const entry = record?.models[m.id]
      const busy = this.#modelsBusy.has(m.id)
      const state: StudioEngineStatus["models"][number]["state"] = busy ? "installing" : entry ? (entry.state === "installing" ? "error" : entry.state) : "absent"
      return { id: m.id, state, diskBytes: entry ? await this.d.host.dirBytes(this.modelDir(m)) : 0, error: entry?.error ?? null }
    }))
    const diskBytes = record ? await this.d.host.dirBytes(this.dir()) : 0
    const base = { id: this.id, target: this.spec.target, runtime: this.spec.runtime, progress: this.#progress, models, limits }
    const usage = { diskBytes, memoryBytes: null as number | null, cpuPercent: null as number | null, lastUsedAt: record?.lastUsedAt ?? null }
    const preflight = async (): Promise<StudioEngineStatus["preflight"]> => {
      try { await this.#preflight(this.spec.models.filter((m) => m.tier === "default").reduce((sum, m) => sum + m.diskBytes, 0)); return { ok: true, reasonKey: null } } catch (error) { return { ok: false, reasonKey: error instanceof PreflightFailure ? error.reasonKey : "studio.engines.preflight.noDocker" } }
    }
    let gateOk = true
    try { checkDockerGate(this.d.env) } catch { gateOk = false }
    if (!record) return { ...base, state: gateOk ? "absent" : "unavailable", usage, preflight: await preflight(), error: null }
    if (record.status === "installing") {
      return { ...base, state: this.#installing ? "installing" : "error", usage, preflight: { ok: true, reasonKey: null }, error: this.#installing ? null : (record.error ?? { code: "interrupted", message: "The install was interrupted" }) }
    }
    if (record.status === "error") return { ...base, state: "error", usage, preflight: await preflight(), error: record.error ?? { code: "internal", message: "The install failed" } }
    const containerState = await this.d.docker.basic.state(this.containerName).catch(() => "missing" as const)
    if (containerState !== "running") return { ...base, state: this.#starting ? "starting" : "stopped", usage, preflight: { ok: true, reasonKey: null }, error: this.#starting ? null : this.#startError }
    const now = this.d.now()
    if (now - this.#statsAt > 10_000) {
      this.#statsAt = now
      this.#stats = (await this.d.docker.stats([this.containerName])).get(this.containerName) ?? this.#stats
    }
    usage.memoryBytes = this.#stats.memoryBytes
    usage.cpuPercent = this.#stats.cpuPercent
    const healthy = await this.health()
    return { ...base, state: healthy ? "ready" : this.#starting ? "starting" : "offline", usage, preflight: { ok: true, reasonKey: null }, error: healthy || this.#starting ? null : this.#startError }
  }

  // ---- install -----------------------------------------------------------------------------------------------------

  /** `ownKey`: the reservation of this very install, which is not counted against itself. */
  async #preflight(extraBytes: number, withMemory = true, ownKey?: string): Promise<void> {
    checkDockerGate(this.d.env)
    const [ram, free] = await Promise.all([this.d.host.ramAvailableBytes(), this.d.host.diskFreeBytes(this.d.root)])
    const used = await this.d.host.dirBytes(this.d.root)
    // Installs already running have not written all their bytes yet: they are spoken for.
    const reserved = this.d.reservedBytes?.(ownKey) ?? 0
    checkPreflight({ host: { ramAvailableBytes: ram, diskFreeBytes: Math.max(0, free - reserved), diskUsedBytes: used + reserved, diskBudgetBytes: this.d.diskBudgetBytes() }, memoryBytes: withMemory ? (this.record()?.limits.memoryBytes ?? this.spec.defaults.memoryBytes) : 0, addBytes: extraBytes })
  }

  protected report(sink: EngineProgressSink) {
    let last = 0
    return (patch: Partial<StudioEngineProgress> & { force?: boolean }) => {
      const { force, ...fields } = patch
      const next: StudioEngineProgress = { ...(this.#progress ?? emptyProgress("preflight")), ...fields }
      const now = Date.now()
      const phaseChanged = this.#progress?.phase !== next.phase
      this.#progress = next
      if (phaseChanged || force || now - last >= 400) { last = now; sink({ ...next }) }
    }
  }

  async install(onProgress: EngineProgressSink, signal: AbortSignal): Promise<void> {
    if (this.#installing) throw new StudioFailure("engine-starting", "An install is already running")
    const before = this.record()
    const fresh = !before || before.status !== "installed"
    this.#installing = true
    this.#progress = emptyProgress("preflight")
    const defaults = this.spec.models.filter((m) => m.tier === "default")
    try {
      const report = this.report(onProgress)
      report({ phase: "preflight", force: true })
      const missingBytes = defaults.filter((m) => this.record()?.models[m.id]?.state !== "ready").reduce((sum, m) => sum + m.diskBytes, 0)
      await this.#preflight(missingBytes)
      this.d.registry.ensure(this.id, { ...this.spec.defaults })
      this.d.registry.update(this.id, (r) => { r.status = "installing"; r.error = null })
      signal.throwIfAborted()

      report({ phase: "pulling-image", bytes: 0, total: null, force: true })
      await this.ensureImage(report, signal)
      signal.throwIfAborted()

      report({ phase: "configuring", force: true })
      await this.prepareFiles()
      if (!this.record()?.port) {
        const port = await this.d.allocatePort()
        this.d.registry.update(this.id, (r) => { r.port = port })
      }
      if (this.modelsBeforeStart) for (const model of defaults) await this.#installModel(model, onProgress, signal)
      report({ phase: "starting", bytes: 0, total: null, modelId: null, force: true })
      await this.lock(() => this.#createAndStart(signal))
      if (!this.modelsBeforeStart) for (const model of defaults) await this.#installModel(model, onProgress, signal)
      report({ phase: "smoke-test", bytes: 0, total: null, modelId: null, force: true })
      await this.smoke(signal)
      this.d.registry.update(this.id, (r) => { r.status = "installed"; r.error = null })
      this.d.onChange()
    } catch (error) {
      if (signal.aborted) await this.#afterCancel(fresh)
      else {
        const failure = asFailure(error)
        if (this.record()) this.d.registry.update(this.id, (r) => { r.status = "error"; r.error = { code: failure.code, message: failure.message } })
        throw failure
      }
      throw error
    } finally {
      this.#installing = false
      this.#progress = null
    }
  }

  protected async prepareFiles(): Promise<void> {
    await mkdir(this.dir(), { recursive: true, mode: 0o750 })
    await mkdir(this.dir("models"), { recursive: true, mode: 0o750 })
    for (const dir of this.dataDirs()) await mkdir(dir, { recursive: true, mode: 0o750 })
    await mkdir(this.dir("secret"), { recursive: true, mode: 0o700 })
    try { await access(this.keyFile) } catch {
      await writeFile(this.keyFile, `${randomBytes(32).toString("hex")}\n`, { mode: 0o400 })
      await chmod(this.keyFile, 0o400)
    }
  }

  /** Cancel: partial downloads go; an engine that never finished installing goes entirely. */
  async #afterCancel(fresh: boolean): Promise<void> {
    await this.#removeParts(this.dir()).catch(() => undefined)
    if (fresh) await this.#teardown(false).catch(() => undefined)
  }

  async #removeParts(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await this.#removeParts(path)
      else if (entry.name.endsWith(".part")) await rm(path, { force: true })
    }
  }

  async #installModel(model: StudioEngineModelSpec, onProgress: EngineProgressSink, signal: AbortSignal): Promise<void> {
    if (this.record()?.models[model.id]?.state === "ready") return
    this.#modelsBusy.add(model.id)
    this.d.registry.setModel(this.id, model.id, { state: "installing", error: null })
    try {
      const report = this.report(onProgress)
      report({ phase: "downloading", modelId: model.id, bytes: 0, total: model.diskBytes, force: true })
      await this.downloadModel(model, (p) => report({ modelId: model.id, ...p }), signal)
      signal.throwIfAborted()
      this.d.registry.setModel(this.id, model.id, { state: "ready", error: null, installedAt: this.d.now() })
      if (model.user) {
        report({ phase: "smoke-test", modelId: model.id, bytes: 0, total: null, force: true })
        await this.verifyUserModel(model, signal)
        signal.throwIfAborted()
      }
      this.d.registry.update(this.id, (r) => { if (!r.activeModelId && this.spec.api === "sdcpp") r.activeModelId = model.id })
      this.d.onChange()
    } catch (error) {
      if (signal.aborted) {
        this.d.registry.removeModel(this.id, model.id)
        // A cancelled add-from-Hugging-Face leaves nothing behind: the spec and the files go.
        if (model.user) { this.d.registry.dropUserModel(this.id, model.id); await rm(this.modelDir(model), { recursive: true, force: true }).catch(() => undefined) }
      } else this.d.registry.setModel(this.id, model.id, { state: "error", error: asFailure(error).message })
      throw error
    } finally {
      this.#modelsBusy.delete(model.id)
    }
  }

  async installModel(modelId: string, onProgress: EngineProgressSink, signal: AbortSignal): Promise<void> {
    const model = this.modelSpec(modelId)
    const record = this.needRecord()
    if (record.status !== "installed") throw new StudioFailure("engine-not-installed", "Install the engine first")
    if (record.models[modelId]?.state === "ready") return
    if (this.#modelsBusy.has(modelId)) throw new StudioFailure("engine-starting", "This model is already installing")
    this.#installing = true
    this.#progress = emptyProgress("preflight", modelId)
    try {
      await this.#preflight(model.diskBytes, false, `${this.id}:${modelId}`)
      if (!this.modelsBeforeStart) await this.ensureRunning()
      await this.#installModel(model, onProgress, signal)
      if (signal.aborted) throw signal.reason
    } catch (error) {
      if (signal.aborted) await this.#removeParts(this.dir()).catch(() => undefined)
      throw error
    } finally {
      this.#installing = false
      this.#progress = null
    }
  }

  async removeModel(modelId: string): Promise<void> {
    const model = this.modelSpec(modelId)
    this.needRecord()
    await this.deleteModel(model)
    this.d.registry.removeModel(this.id, modelId)
    this.d.registry.dropUserModel(this.id, modelId)
    this.d.onChange()
  }

  // ---- lifecycle ---------------------------------------------------------------------------------------------------

  protected runSpec(record: EngineRecord, cgroupCpu: boolean) {
    return buildEngineRun({
      engineId: this.id, env: this.d.envLabel, image: this.imageRef(), memoryBytes: record.limits.memoryBytes, threads: record.limits.threads, cgroupCpu,
      bindAddress: this.bindAddress(), port: record.port ?? 0, innerPort: this.spec.innerPort, root: this.d.root,
      mounts: this.mounts(record), keyFile: this.keyFile, readOnlyRoot: false, envVars: this.envVars(record), command: this.command(record),
    })
  }

  async #createAndStart(signal?: AbortSignal): Promise<void> {
    const record = this.needRecord()
    const { args } = this.runSpec(record, await this.d.host.cgroupCpu())
    this.#starting = true
    try {
      await this.d.docker.basic.rm(this.containerName)
      await this.d.docker.basic.run(args)
      this.d.origins.add(this.baseUrlOf(record))
      await this.waitHealthy(signal)
    } finally { this.#starting = false }
  }

  /** Brings the container to "running and healthy", creating it if it was removed (or if its last start failed: a retry builds it anew). */
  async ensureRunning(_modelId?: string | null): Promise<void> {
    await this.lock(async () => {
      this.needRecord()
      const state = await this.d.docker.basic.state(this.containerName)
      // A stopped or missing engine is about to take its memory cap: the RAM margin holds at every start, not only at install.
      if (state !== "running") checkRamMargin(await this.d.host.ramAvailableBytes(), this.record()?.limits.memoryBytes ?? this.spec.defaults.memoryBytes)
      this.#starting = true
      try {
        if (state === "missing" || (state === "stopped" && this.#startError)) await this.#createAndStart()
        else {
          if (state === "stopped") await this.d.docker.basic.start(this.containerName)
          this.d.origins.add(this.baseUrlOf(this.needRecord()))
          await this.waitHealthy()
        }
        this.#startError = null
      } catch (error) {
        if (!(error instanceof StudioFailure && error.code === "canceled")) {
          const failure = asFailure(error)
          this.#startError = { code: failure.code, message: failure.message }
        }
        throw error
      } finally { this.#starting = false }
    })
  }

  start(): Promise<void> { return this.ensureRunning() }

  stop(): Promise<void> {
    return this.lock(async () => { await this.d.docker.basic.stop(this.containerName) })
  }

  restartForOrphan(): Promise<void> {
    return this.lock(async () => {
      if ((await this.d.docker.basic.state(this.containerName)) !== "running") return
      await this.d.docker.basic.stop(this.containerName)
      await this.d.docker.basic.start(this.containerName)
      this.#starting = true
      try { await this.waitHealthy() } finally { this.#starting = false }
    })
  }

  /** Recreates the container with the registry's current settings; a stopped one stays stopped. */
  protected async recreate(): Promise<void> {
    const record = this.needRecord()
    const state = await this.d.docker.basic.state(this.containerName)
    if (state === "missing") return
    const { args } = this.runSpec(record, await this.d.host.cgroupCpu())
    await this.d.docker.basic.rm(this.containerName)
    await this.d.docker.basic.run(args)
    this.d.origins.add(this.baseUrlOf(record))
    if (state === "stopped") await this.d.docker.basic.stop(this.containerName)
    else {
      this.#starting = true
      try { await this.waitHealthy() } finally { this.#starting = false }
    }
  }

  applyLimits(): Promise<void> { return this.lock(() => this.recreate()) }

  async reconcile(): Promise<string[]> {
    const actions: string[] = []
    const record = this.record()
    if (!record || record.status !== "installed" || !record.port) return actions
    const info = await this.d.docker.inspect(this.containerName)
    if (!info) return actions
    this.d.origins.add(this.baseUrlOf(record))
    const { expect } = this.runSpec(record, await this.d.host.cgroupCpu())
    const bad = tamperedFields(info, expect)
    if (bad.length) {
      actions.push(`recreate:${bad.join(",")}`)
      await this.lock(async () => {
        await this.d.docker.basic.rm(this.containerName)
        await this.d.docker.basic.run(this.runSpec(this.needRecord(), await this.d.host.cgroupCpu()).args)
        // An idle-stopped engine stays stopped; the next job starts it.
        if (!info.running) await this.d.docker.basic.stop(this.containerName)
      })
    }
    return actions
  }

  // ---- removal -----------------------------------------------------------------------------------------------------

  async remove(opts: { removeImage: boolean }): Promise<void> {
    await this.lock(() => this.#teardown(opts.removeImage))
  }

  async #teardown(removeImage: boolean): Promise<void> {
    const names = await this.d.docker.withLabel(LABEL_ENGINE, this.id)
    for (const name of names) {
      const info = await this.d.docker.inspect(name)
      if (info && info.labels[LABEL_ENV] === this.d.envLabel) await this.d.docker.basic.rm(name)
    }
    const record = this.record()
    if (record?.port) this.d.origins.remove(this.baseUrlOf(record))
    await rm(this.dir(), { recursive: true, force: true })
    this.d.registry.remove(this.id)
    if (removeImage) {
      const users = await this.d.docker.imageUsedBy(this.imageRef())
      if (!users.length) await this.d.docker.removeImage(this.imageRef())
    }
    // Verify: nothing of this engine is left.
    const left = []
    for (const name of await this.d.docker.withLabel(LABEL_ENGINE, this.id)) {
      const info = await this.d.docker.inspect(name)
      if (info && info.labels[LABEL_ENV] === this.d.envLabel) left.push(name)
    }
    const dirLeft = await access(this.dir()).then(() => true, () => false)
    if (left.length || dirLeft) throw new StudioFailure("internal", "The engine could not be removed completely")
  }
}
