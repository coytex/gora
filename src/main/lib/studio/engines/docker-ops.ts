/**
 * Студия engines: the docker calls the engine runtime needs beyond the local-LLM client (inspect with the safety fields, pull
 * and build with progress, image removal, stats with CPU, the cpu-controller probe). Same CLI, same rootless daemon, one
 * injectable exec so every driver is testable without Docker.
 */
import { spawn } from "node:child_process"
import { createDockerClient, execDocker, type DockerClient, type DockerExec, parseMemUsage } from "../../local-models/docker"

export interface ContainerInfo {
  name: string
  running: boolean
  oomKilled: boolean
  exitCode: number | null
  image: string
  labels: Record<string, string>
  user: string
  memory: number
  memorySwap: number
  nanoCpus: number
  cpuShares: number
  pidsLimit: number
  capDrop: string[]
  securityOpt: string[]
  binds: string[]
  /** «8000/tcp» → host bindings. */
  ports: Record<string, Array<{ ip: string; port: number }>>
  readonlyRootfs: boolean
  restartPolicy: string
  env: string[]
}

export type LineSink = (line: string) => void
export type DockerStream = (args: string[], onLine: LineSink, signal?: AbortSignal) => Promise<void>

/** Runs docker and feeds every output line to `onLine` (pull and build progress). Rejects on a non-zero exit or an abort. */
export const spawnDocker: DockerStream = (args, onLine, signal) => new Promise((resolve, reject) => {
  const child = spawn("docker", args, { env: process.env, stdio: ["ignore", "pipe", "pipe"] })
  let tail = ""
  const feed = (chunk: Buffer) => {
    const parts = (tail + chunk.toString("utf8")).split(/\r|\n/)
    tail = parts.pop() ?? ""
    for (const line of parts) if (line.trim()) onLine(line.trim())
  }
  child.stdout.on("data", feed)
  child.stderr.on("data", feed)
  const onAbort = () => { child.kill("SIGTERM"); reject(signal?.reason ?? new Error("aborted")) }
  if (signal?.aborted) { onAbort(); return }
  signal?.addEventListener("abort", onAbort, { once: true })
  child.once("error", reject)
  child.once("close", (code) => {
    signal?.removeEventListener("abort", onAbort)
    if (tail.trim()) onLine(tail.trim())
    if (code === 0) resolve()
    else reject(new Error(`docker ${args[0]} exited with ${code}`))
  })
})

export interface DockerOps {
  basic: DockerClient
  inspect(name: string): Promise<ContainerInfo | null>
  pull(ref: string, onLine: LineSink, signal?: AbortSignal): Promise<void>
  build(tag: string, contextDir: string, onLine: LineSink, signal?: AbortSignal): Promise<void>
  removeImage(ref: string): Promise<void>
  /** Names of containers (any state) created from the image. */
  imageUsedBy(ref: string): Promise<string[]>
  imageExists(ref: string): Promise<boolean>
  stats(names: string[]): Promise<Map<string, { memoryBytes: number | null; cpuPercent: number | null }>>
  /** Whether the daemon can enforce `--cpus` (the rootless cpu controller is delegated). */
  cgroupCpu(): Promise<boolean>
  /** Host ports bound by any container (any state) that carries the label key. */
  labelledPorts(labelKey: string): Promise<Set<number>>
  /** Containers (any state) with label `key=value`. */
  withLabel(key: string, value: string): Promise<string[]>
}

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0)
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [])

export function parseInspect(raw: unknown): ContainerInfo | null {
  const doc = Array.isArray(raw) ? raw[0] : raw
  if (!doc || typeof doc !== "object") return null
  const d = doc as Record<string, any>
  const host = (d.HostConfig ?? {}) as Record<string, any>
  const config = (d.Config ?? {}) as Record<string, any>
  const state = (d.State ?? {}) as Record<string, any>
  const ports: ContainerInfo["ports"] = {}
  for (const [key, list] of Object.entries((host.PortBindings ?? {}) as Record<string, Array<{ HostIp?: string; HostPort?: string }> | null>)) {
    ports[key] = (list ?? []).map((b) => ({ ip: b.HostIp ?? "", port: Number(b.HostPort) || 0 }))
  }
  return {
    name: String(d.Name ?? "").replace(/^\//, ""),
    running: state.Running === true,
    oomKilled: state.OOMKilled === true,
    exitCode: typeof state.ExitCode === "number" ? state.ExitCode : null,
    image: String(config.Image ?? ""),
    labels: (config.Labels ?? {}) as Record<string, string>,
    user: String(config.User ?? ""),
    memory: num(host.Memory),
    memorySwap: num(host.MemorySwap),
    nanoCpus: num(host.NanoCpus),
    cpuShares: num(host.CpuShares),
    pidsLimit: num(host.PidsLimit),
    capDrop: strings(host.CapDrop),
    securityOpt: strings(host.SecurityOpt),
    binds: strings(host.Binds),
    ports,
    readonlyRootfs: host.ReadonlyRootfs === true,
    restartPolicy: String(host.RestartPolicy?.Name ?? ""),
    env: strings(config.Env),
  }
}

export function createDockerOps(exec: DockerExec = execDocker, stream: DockerStream = spawnDocker, basic: DockerClient = createDockerClient(exec)): DockerOps {
  const notFound = (error: unknown) => /No such (container|object|image)/i.test(String((error as Error)?.message))
  const ops: DockerOps = {
    basic,
    async inspect(name) {
      try {
        const { stdout } = await exec(["inspect", "--format", "{{json .}}", name], { timeoutMs: 30_000 })
        return parseInspect(JSON.parse(stdout))
      } catch (error) {
        if (notFound(error) || /Error response|no such/i.test(String((error as Error)?.message))) return null
        // A daemon that is down is not "missing": let the caller see it.
        if (/Cannot connect|connection refused|permission denied/i.test(String((error as Error)?.message))) throw error
        return null
      }
    },
    pull: (ref, onLine, signal) => stream(["pull", ref], onLine, signal),
    build: (tag, contextDir, onLine, signal) => stream(["build", "--pull=false", "--progress=plain", "-t", tag, contextDir], onLine, signal),
    async removeImage(ref) {
      try { await exec(["rmi", ref], { timeoutMs: 60_000 }) } catch (error) { if (!notFound(error)) throw error }
    },
    async imageUsedBy(ref) {
      const { stdout } = await exec(["ps", "-a", "--filter", `ancestor=${ref}`, "--format", "{{.Names}}"], { timeoutMs: 30_000 })
      return stdout.split("\n").map((s) => s.trim()).filter(Boolean)
    },
    imageExists: (ref) => basic.imageExists(ref),
    async stats(names) {
      const result = new Map<string, { memoryBytes: number | null; cpuPercent: number | null }>()
      if (!names.length) return result
      try {
        const { stdout } = await exec(["stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}", ...names], { timeoutMs: 30_000 })
        for (const line of stdout.split("\n")) {
          const [name, usage, cpu] = line.split("\t")
          if (!name) continue
          const percent = cpu ? Number.parseFloat(cpu) : Number.NaN
          result.set(name.trim(), { memoryBytes: usage ? parseMemUsage(usage) : null, cpuPercent: Number.isFinite(percent) ? percent : null })
        }
      } catch { /* stats is best effort */ }
      return result
    },
    async cgroupCpu() {
      try {
        const { stdout } = await exec(["info", "--format", "{{json .}}"], { timeoutMs: 30_000 })
        const info = JSON.parse(stdout) as Record<string, unknown>
        return info.CpuCfsPeriod === true && info.CpuCfsQuota === true
      } catch { return false }
    },
    async labelledPorts(labelKey) {
      const ports = new Set<number>()
      const { stdout } = await exec(["ps", "-a", "--filter", `label=${labelKey}`, "--format", "{{.Names}}"], { timeoutMs: 30_000 })
      for (const name of stdout.split("\n").map((s) => s.trim()).filter(Boolean)) {
        const info = await ops.inspect(name)
        for (const bindings of Object.values(info?.ports ?? {})) for (const b of bindings) if (b.port > 0) ports.add(b.port)
      }
      return ports
    },
    async withLabel(key, value) {
      const { stdout } = await exec(["ps", "-a", "--filter", `label=${key}=${value}`, "--format", "{{.Names}}"], { timeoutMs: 30_000 })
      return stdout.split("\n").map((s) => s.trim()).filter(Boolean)
    },
  }
  return ops
}

/**
 * Layer-count progress of `docker pull` (non-tty output has no byte counts: «<id>: Pulling fs layer», «Download complete»,
 * «Pull complete», «Already exists»). A tty-style «Downloading 12MB/45MB» line, when present, sharpens the figure.
 */
export class PullTracker {
  readonly #layers = new Map<string, "pending" | "done">()
  readonly #bytes = new Map<string, { current: number; total: number }>()

  feed(line: string): void {
    const match = /^([0-9a-f]{6,64}):\s*(.+)$/i.exec(line)
    if (!match) return
    const id = match[1]!
    const status = match[2]!
    if (/Pull complete|Already exists/i.test(status)) { this.#layers.set(id, "done"); return }
    if (!this.#layers.has(id)) this.#layers.set(id, "pending")
    const sizes = /([\d.]+\s*[KMGT]?i?B)\s*\/\s*([\d.]+\s*[KMGT]?i?B)/i.exec(status)
    if (sizes) {
      const current = parseMemUsage(sizes[1]!)
      const total = parseMemUsage(sizes[2]!)
      if (current !== null && total) this.#bytes.set(id, { current, total })
    }
  }

  /** 0..1 of the pull, or null before any layer was seen. */
  fraction(): number | null {
    if (!this.#layers.size) return null
    let done = 0
    for (const [id, state] of this.#layers) {
      if (state === "done") done += 1
      else {
        const b = this.#bytes.get(id)
        if (b && b.total > 0) done += Math.min(0.95, b.current / b.total)
      }
    }
    return done / this.#layers.size
  }
}
