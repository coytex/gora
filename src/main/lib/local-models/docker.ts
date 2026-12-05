/**
 * A thin wrapper over the docker CLI of the agent Docker (DOCKER_HOST points
 * at the rootless daemon; the CLI is used as the agents use it). Everything
 * goes through one injectable `exec` so the target is testable without Docker.
 */
import { execFile } from "node:child_process"

export type DockerExec = (args: string[], options?: { timeoutMs?: number }) => Promise<{ stdout: string; stderr: string }>

export const execDocker: DockerExec = (args, options) => new Promise((resolve, reject) => {
  execFile("docker", args, { timeout: options?.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024, env: process.env }, (error, stdout, stderr) => {
    if (error) reject(Object.assign(new Error((stderr || error.message).trim().slice(0, 600)), { stderr }))
    else resolve({ stdout, stderr })
  })
})

export type ContainerState = "running" | "stopped" | "missing"

export interface DockerClient {
  imageExists(image: string): Promise<boolean>
  pull(image: string): Promise<void>
  run(args: string[]): Promise<string>
  start(name: string): Promise<void>
  stop(name: string): Promise<void>
  /** Removes the container (forced); a missing one is not an error. */
  rm(name: string): Promise<void>
  state(name: string): Promise<ContainerState>
  /** Memory in use per container name, from `docker stats`. */
  memory(names: string[]): Promise<Map<string, number>>
  /** The last lines a container wrote. */
  logs(name: string, tail: number): Promise<string>
  /** `docker ps -a` port columns, for port allocation. */
  portLines(): Promise<string[]>
  /** Names of all containers (running or not) carrying a label key. */
  containersWithLabel(label: string): Promise<Array<{ name: string; id: string }>>
}

const UNITS: Record<string, number> = { B: 1, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, TIB: 1024 ** 4, KB: 1e3, MB: 1e6, GB: 1e9 }

/** «1.5GiB / 20GiB» → bytes of the first figure. */
export function parseMemUsage(text: string): number | null {
  const match = /^\s*([\d.]+)\s*([KMGT]?i?B)\b/i.exec(text)
  if (!match) return null
  const unit = UNITS[match[2]!.toUpperCase()]
  return unit ? Math.round(Number(match[1]) * unit) : null
}

export function createDockerClient(exec: DockerExec = execDocker): DockerClient {
  const notFound = (error: unknown) => /No such (container|object|image)/i.test(String((error as Error)?.message))
  return {
    async imageExists(image) {
      try { await exec(["image", "inspect", image]); return true } catch { return false }
    },
    async pull(image) { await exec(["pull", image], { timeoutMs: 30 * 60_000 }) },
    async run(args) { return (await exec(args, { timeoutMs: 180_000 })).stdout.trim() },
    async start(name) { await exec(["start", name]) },
    async stop(name) {
      try { await exec(["stop", "-t", "20", name], { timeoutMs: 60_000 }) } catch (error) { if (!notFound(error)) throw error }
    },
    async rm(name) {
      try { await exec(["rm", "-f", name], { timeoutMs: 60_000 }) } catch (error) { if (!notFound(error)) throw error }
    },
    async state(name) {
      try {
        const { stdout } = await exec(["inspect", "--format", "{{.State.Running}}", name])
        return stdout.trim() === "true" ? "running" : "stopped"
      } catch { return "missing" }
    },
    async memory(names) {
      const result = new Map<string, number>()
      if (!names.length) return result
      try {
        const { stdout } = await exec(["stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}", ...names], { timeoutMs: 30_000 })
        for (const line of stdout.split("\n")) {
          const [name, usage] = line.split("\t")
          const bytes = usage ? parseMemUsage(usage) : null
          if (name && bytes !== null) result.set(name.trim(), bytes)
        }
      } catch { /* stats is best effort */ }
      return result
    },
    async logs(name, tail) {
      try {
        const { stdout, stderr } = await exec(["logs", "--tail", String(tail), name], { timeoutMs: 15_000 })
        return `${stdout}${stderr}`.trim().slice(-1500)
      } catch { return "" }
    },
    async portLines() {
      const { stdout } = await exec(["ps", "-a", "--format", "{{.Ports}}"], { timeoutMs: 30_000 })
      return stdout.split("\n").filter(Boolean)
    },
    async containersWithLabel(label) {
      const { stdout } = await exec(["ps", "-a", "--filter", `label=${label}`, "--format", "{{.Names}}\t{{.ID}}"], { timeoutMs: 30_000 })
      return stdout.split("\n").filter(Boolean).map((line) => { const [name = "", id = ""] = line.split("\t"); return { name, id } })
    },
  }
}
