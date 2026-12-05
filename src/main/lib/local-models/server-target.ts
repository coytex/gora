/**
 * The server target: downloads GGUF files into the profile's models folder
 * and runs a llama.cpp server container for each model in the agent Docker
 * (rootless daemon; ports of GORA_AGENT_DOCKER_PORTS at
 * GORA_AGENT_DOCKER_ADDR). Container and files are owned by the same user as
 * the server, so nothing here needs more rights than an agent has.
 */
import { mkdir, readdir, rm, stat, statfs } from "node:fs/promises"
import { cpus, freemem, totalmem } from "node:os"
import { join, resolve, sep } from "node:path"
import { readFile } from "node:fs/promises"
import { tm } from "../i18n"
import { isAgentDockerEnabled } from "../server-runtime/docker-guide"
import { buildRunArgs, containerNameFor } from "./docker-args"
import { createDockerClient, type DockerClient } from "./docker"
import { downloadFile, SpeedMeter, verifyFile } from "./download"
import { DEFAULT_BANDWIDTH_GBPS, estimateRamBytes } from "./estimates"
import { allocatePort, canBind, parsePortRange, portsInDockerPs } from "./ports"
import type { LocalModelRegistry } from "./registry"
import { smokeTestTools, waitForHealthy } from "./smoke"
import {
  LocalModelError,
  type InstallProgress,
  type InstallSpec,
  type InstalledModel,
  type LocalModelTarget,
  type RuntimeState,
  type TargetAvailability,
  type TargetResources,
  type ToolCallsState,
} from "./types"

const GiB = 1024 ** 3
const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const gb = (bytes: number) => (bytes / GiB).toFixed(1)

export interface ServerTargetDeps {
  registry: LocalModelRegistry
  /** Where models live; created on demand. */
  modelsDir: string
  docker?: DockerClient
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  /** Overridable in tests. */
  health?: typeof waitForHealthy
  smoke?: typeof smokeTestTools
  memory?: () => Promise<{ total: number; available: number }>
  freeDisk?: (path: string) => Promise<number>
}

/** MemAvailable from /proc/meminfo (reclaimable cache counts as available); os.* elsewhere. */
async function readMemory(): Promise<{ total: number; available: number }> {
  try {
    const text = await readFile("/proc/meminfo", "utf8")
    const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(text)?.[1])
    const total = kb("MemTotal")
    const available = kb("MemAvailable")
    if (total > 0 && available > 0) return { total: total * 1024, available: available * 1024 }
  } catch { /* not Linux */ }
  return { total: totalmem(), available: freemem() }
}

async function freeDiskOf(path: string): Promise<number> {
  const stats = await statfs(path)
  return stats.bavail * stats.bsize
}

async function dirBytes(dir: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) total += await dirBytes(path)
    else total += (await stat(path).catch(() => null))?.size ?? 0
  }
  return total
}

export class ServerTarget implements LocalModelTarget {
  readonly id = "server" as const
  readonly #registry: LocalModelRegistry
  readonly #docker: DockerClient
  readonly #env: NodeJS.ProcessEnv
  readonly #deps: ServerTargetDeps

  constructor(deps: ServerTargetDeps) {
    this.#deps = deps
    this.#registry = deps.registry
    this.#docker = deps.docker ?? createDockerClient()
    this.#env = deps.env ?? process.env
  }

  get modelsDir(): string { return this.#deps.modelsDir }
  #addr(): string { return (this.#env.GORA_AGENT_DOCKER_ADDR ?? "").trim() }
  #dirOf(id: string): string {
    if (!ID_RE.test(id)) throw new LocalModelError("invalid-id", tm("localModels.errors.invalidId"))
    const dir = resolve(this.modelsDir, id)
    if (!dir.startsWith(resolve(this.modelsDir) + sep)) throw new LocalModelError("invalid-id", tm("localModels.errors.invalidId"))
    return dir
  }
  #record(id: string) {
    const record = this.#registry.get(id)
    if (!record) throw new LocalModelError("not-found", tm("localModels.errors.notFound"))
    return record
  }

  async available(): Promise<TargetAvailability> {
    if (!isAgentDockerEnabled(this.#env) || !this.#addr() || !parsePortRange(this.#env.GORA_AGENT_DOCKER_PORTS)) {
      return { available: false, reason: tm("localModels.errors.noDocker") }
    }
    try {
      await this.#docker.portLines()
    } catch {
      return { available: false, reason: tm("localModels.errors.dockerDown") }
    }
    return { available: true }
  }

  async resources(): Promise<TargetResources> {
    const memory = await (this.#deps.memory ?? readMemory)()
    await mkdir(this.modelsDir, { recursive: true, mode: 0o750 }).catch(() => undefined)
    const diskFree = await (this.#deps.freeDisk ?? freeDiskOf)(this.modelsDir).catch(() => 0)
    let modelsDisk = 0
    for (const record of this.#registry.list()) if (record.target === "server") modelsDisk += await dirBytes(this.#dirOf(record.id))
    const cpuCount = cpus().length || 1
    const bandwidth = Number(this.#env.GORA_LOCAL_MODELS_BANDWIDTH_GBPS)
    return {
      ramTotalBytes: memory.total,
      ramAvailableBytes: memory.available,
      diskFreeBytes: diskFree,
      modelsDiskBytes: modelsDisk,
      cpuCount,
      // Decoding is memory-bound: physical cores (half the logical ones on SMT machines) are enough.
      defaultThreads: Math.max(1, Math.min(32, Math.floor(cpuCount / 2))),
      bandwidthGBps: bandwidth > 0 ? bandwidth : DEFAULT_BANDWIDTH_GBPS,
      modelsDir: this.modelsDir,
    }
  }

  async preflight(spec: Pick<InstallSpec, "files" | "contextSize" | "totalParamsB"> & { id?: string }): Promise<void> {
    const total = spec.files.reduce((sum, f) => sum + f.size, 0)
    const have = spec.id ? await dirBytes(this.#dirOf(spec.id)) : 0
    const resources = await this.resources()
    const needDisk = Math.max(0, total - have) + total * 0.02 + 2 * GiB
    if (resources.diskFreeBytes < needDisk) {
      throw new LocalModelError("no-disk", tm("localModels.errors.noDisk", { need: gb(needDisk), free: gb(resources.diskFreeBytes) }))
    }
    const needRam = estimateRamBytes(total, spec.contextSize, spec.totalParamsB)
    if (resources.ramAvailableBytes < needRam) {
      throw new LocalModelError("no-ram", tm("localModels.errors.noRam", { need: gb(needRam), free: gb(resources.ramAvailableBytes) }))
    }
  }

  baseUrlFor(port: number): string {
    return `http://${this.#addr()}:${port}/v1`
  }

  async allocatePort(): Promise<number> {
    const range = parsePortRange(this.#env.GORA_AGENT_DOCKER_PORTS)
    if (!range) throw new LocalModelError("no-docker", tm("localModels.errors.noDocker"))
    const taken = new Set([...this.#registry.usedPorts(), ...portsInDockerPs(await this.#docker.portLines().catch(() => []))])
    const port = await allocatePort(range, taken, (candidate) => canBind(candidate))
    if (port === null) throw new LocalModelError("no-port", tm("localModels.errors.noPort"))
    return port
  }

  async install(spec: InstallSpec, onProgress: (progress: InstallProgress) => void, signal?: AbortSignal): Promise<InstalledModel> {
    const dir = this.#dirOf(spec.id)
    await mkdir(dir, { recursive: true, mode: 0o750 })
    const total = spec.files.reduce((sum, f) => sum + f.size, 0)
    const meter = new SpeedMeter()
    let lastEmit = 0
    const emit = (phase: InstallProgress["phase"], bytes: number, file?: string, force = false) => {
      const now = Date.now()
      meter.push(bytes, now)
      if (!force && now - lastEmit < 400) return
      lastEmit = now
      onProgress({ phase, bytes, total, bytesPerSec: Math.round(meter.bytesPerSec()), etaSec: meter.etaSec(total - bytes), ...(file ? { file } : {}) })
    }

    let before = 0
    for (const file of spec.files) {
      await downloadFile({ repo: spec.repo, file, dir, signal, fetch: this.#deps.fetch, onBytes: (done) => emit("downloading", before + done, file.name) })
      before += file.size
    }
    emit("downloading", total, undefined, true)

    before = 0
    for (const file of spec.files) {
      await verifyFile(dir, file, (read) => { emit("verifying", before + read, file.name) }, signal)
      before += file.size
    }
    emit("verifying", total, undefined, true)

    const record = this.#record(spec.id)
    if (!(await this.#docker.imageExists(record.image))) {
      onProgress({ phase: "pulling-image", bytes: 0, total: 0, bytesPerSec: 0, etaSec: null })
      await this.#docker.pull(record.image)
    }
    signal?.throwIfAborted()
    onProgress({ phase: "starting", bytes: total, total, bytesPerSec: 0, etaSec: null })
    await this.#createAndWait(spec.id, signal)
    onProgress({ phase: "smoke-test", bytes: total, total, bytesPerSec: 0, etaSec: null })
    const toolCalls = await (this.#deps.smoke ?? smokeTestTools)(record.baseUrl, record.alias, { fetch: this.#deps.fetch })
    return { container: record.container, alias: record.alias, baseUrl: record.baseUrl, memLimitBytes: record.memLimitBytes, toolCalls }
  }

  /** (Re)creates the container from the record and waits until the server answers. */
  async #createAndWait(id: string, signal?: AbortSignal): Promise<void> {
    const record = this.#record(id)
    await this.#docker.rm(record.container)
    await this.#docker.run(buildRunArgs({ record, modelDir: this.#dirOf(id), bindAddress: this.#addr() }))
    await this.#waitHealthy(id, signal)
  }

  async #waitHealthy(id: string, signal?: AbortSignal): Promise<void> {
    const record = this.#record(id)
    const ok = await (this.#deps.health ?? waitForHealthy)(record.baseUrl, { signal, fetch: this.#deps.fetch, alive: async () => (await this.#docker.state(record.container)) === "running" })
    if (ok) return
    const logs = await this.#docker.logs(record.container, 12)
    throw new LocalModelError("not-healthy", tm("localModels.errors.notHealthy", { logs: logs || "-" }))
  }

  async start(id: string): Promise<void> {
    const record = this.#record(id)
    const state = await this.#docker.state(record.container)
    if (state === "missing") await this.#createAndWait(id)
    else {
      if (state === "stopped") await this.#docker.start(record.container)
      await this.#waitHealthy(id)
    }
  }

  async stop(id: string): Promise<void> {
    await this.#docker.stop(this.#record(id).container)
  }

  async recreate(id: string): Promise<{ toolCalls: ToolCallsState }> {
    const record = this.#record(id)
    await this.#createAndWait(id)
    return { toolCalls: await (this.#deps.smoke ?? smokeTestTools)(record.baseUrl, record.alias, { fetch: this.#deps.fetch }) }
  }

  async checkTools(id: string): Promise<ToolCallsState> {
    const record = this.#record(id)
    return (this.#deps.smoke ?? smokeTestTools)(record.baseUrl, record.alias, { fetch: this.#deps.fetch })
  }

  async remove(id: string): Promise<void> {
    const dir = this.#dirOf(id)
    await this.#docker.rm(containerNameFor(id))
    await rm(dir, { recursive: true, force: true })
  }

  async list(): Promise<RuntimeState[]> {
    const records = this.#registry.list().filter((m) => m.target === "server")
    const states = await Promise.all(records.map(async (m) => ({ m, state: await this.#docker.state(m.container).catch(() => "missing" as const), disk: await dirBytes(this.#dirOf(m.id)) })))
    const running = states.filter((s) => s.state === "running").map((s) => s.m.container)
    const mem = await this.#docker.memory(running)
    return states.map(({ m, state, disk }) => ({ id: m.id, container: state, memUsedBytes: mem.get(m.container) ?? null, diskBytes: disk }))
  }
}
