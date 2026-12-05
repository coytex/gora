/**
 * Test doubles for the engine runtime: an in-memory Docker (it parses the argv it is given into the container it would make, so
 * reconcile sees a faithful container), a fake engine HTTP surface, a roomy host and a temporary profile.
 */
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { DockerClient } from "../../../local-models/docker"
import type { ContainerInfo, DockerOps } from "../docker-ops"
import type { EngineFetch, EngineRequest, EngineResponse } from "../engine-fetch"
import { OriginRegistry } from "../engine-fetch"
import type { HostProbe } from "../drivers/types"
import { memoryEnginesStore } from "../registry"
import type { StudioEnginesDeps } from "../service"

export const ADDR = "172.21.0.1"
export const GiB = 1024 ** 3

export interface FakeContainer { info: ContainerInfo; argv: string[] }

export function parseRunArgs(args: string[]): ContainerInfo {
  const labels: Record<string, string> = {}
  const binds: string[] = []
  const env: string[] = []
  const capDrop: string[] = []
  const securityOpt: string[] = []
  const ports: ContainerInfo["ports"] = {}
  const info: ContainerInfo = { name: "", running: true, oomKilled: false, exitCode: null, image: "", labels, user: "", memory: 0, memorySwap: 0, nanoCpus: 0, cpuShares: 0, pidsLimit: 0, capDrop, securityOpt, binds, ports, readonlyRootfs: false, restartPolicy: "", env }
  let i = 2
  for (; i < args.length; i++) {
    const a = args[i]!
    const next = () => args[++i]!
    if (a === "--name") info.name = next()
    else if (a === "--label") { const [k, ...v] = next().split("="); labels[k!] = v.join("=") }
    else if (a === "--memory") info.memory = Number(next())
    else if (a === "--memory-swap") info.memorySwap = Number(next())
    else if (a === "--cpus") info.nanoCpus = Number(next()) * 1e9
    else if (a === "--cpu-shares") info.cpuShares = Number(next())
    else if (a === "--pids-limit") info.pidsLimit = Number(next())
    else if (a === "--cap-drop") capDrop.push(next())
    else if (a === "--cap-add") next()
    else if (a === "--security-opt") securityOpt.push(next())
    else if (a === "--user") info.user = next()
    else if (a === "--read-only") info.readonlyRootfs = true
    else if (a === "--tmpfs") next()
    else if (a === "-e") env.push(next())
    else if (a === "--restart") info.restartPolicy = next()
    else if (a === "-p") { const [ip, host, inner] = next().split(":"); ports[`${inner}/tcp`] = [{ ip: ip!, port: Number(host) }] }
    else if (a === "-v") binds.push(next())
    else { info.image = a; break }
  }
  return info
}

export interface FakeDocker extends DockerOps {
  containers: Map<string, FakeContainer>
  calls: string[]
  images: Set<string>
  pulled: string[]
  built: string[]
  /** Makes the next `run` fail the container right away (a crash at start). */
  crashOnRun: { oom: boolean } | null
  cgroup: boolean
}

export function fakeDocker(): FakeDocker {
  const containers = new Map<string, FakeContainer>()
  const calls: string[] = []
  const images = new Set<string>()
  const fake: FakeDocker = {
    containers, calls, images, pulled: [], built: [], crashOnRun: null, cgroup: true,
    basic: {
      imageExists: async (ref) => images.has(ref),
      pull: async () => undefined,
      async run(args) {
        calls.push("run")
        const info = parseRunArgs(args)
        if (containers.has(info.name)) throw new Error("name in use")
        if (fake.crashOnRun) { info.running = false; info.oomKilled = fake.crashOnRun.oom; info.exitCode = 137; fake.crashOnRun = null }
        containers.set(info.name, { info, argv: args })
        return "id"
      },
      async start(name) { calls.push(`start:${name}`); const c = containers.get(name); if (!c) throw new Error("No such container"); c.info.running = true },
      async stop(name) { calls.push(`stop:${name}`); const c = containers.get(name); if (c) c.info.running = false },
      async rm(name) { calls.push(`rm:${name}`); containers.delete(name) },
      async state(name) { const c = containers.get(name); return c ? (c.info.running ? "running" : "stopped") : "missing" },
      async memory() { return new Map() },
      async logs() { return "boom" },
      async portLines() { return [...containers.values()].flatMap((c) => Object.values(c.info.ports).flat().map((b) => `${b.ip}:${b.port}->x/tcp`)) },
      async containersWithLabel(label) { return [...containers.values()].filter((c) => label in c.info.labels).map((c) => ({ name: c.info.name, id: "id" })) },
    } satisfies DockerClient,
    async inspect(name) { const c = containers.get(name); return c ? structuredClone(c.info) : null },
    async pull(ref, onLine) { fake.pulled.push(ref); onLine("abc123def456: Pulling fs layer"); onLine("abc123def456: Pull complete"); images.add(ref) },
    async build(tag) { fake.built.push(tag); images.add(tag) },
    async removeImage(ref) { calls.push(`rmi:${ref}`); images.delete(ref) },
    async imageUsedBy(ref) { return [...containers.values()].filter((c) => c.info.image === ref).map((c) => c.info.name) },
    imageExists: async (ref) => images.has(ref),
    async stats(names) { return new Map(names.map((n) => [n, { memoryBytes: 123, cpuPercent: 4 }])) },
    cgroupCpu: async () => fake.cgroup,
    async labelledPorts(key) { return new Set([...containers.values()].filter((c) => key in c.info.labels).flatMap((c) => Object.values(c.info.ports).flat().map((b) => b.port))) },
    async withLabel(key, value) { return [...containers.values()].filter((c) => c.info.labels[key] === value).map((c) => c.info.name) },
  }
  return fake
}

export function roomyHost(overrides: Partial<{ ram: number; free: number }> = {}): HostProbe {
  return {
    ramAvailableBytes: async () => overrides.ram ?? 80 * GiB,
    diskFreeBytes: async () => overrides.free ?? 2000 * GiB,
    dirBytes: async (path) => (await import("../preflight")).dirBytes(path),
    cgroupCpu: async () => true,
  }
}

export const DOCKER_ENV = { GORA_AGENT_DOCKER_ADDR: ADDR, GORA_AGENT_DOCKER_PORTS: "20000-20999", DOCKER_HOST: "tcp://127.0.0.1:2375" } as NodeJS.ProcessEnv

export async function tempProfile(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "studio-engines-"))
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

/** A sparse file of `bytes` (counts in dirBytes, costs no disk). */
export async function sparseFile(path: string, bytes: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, "")
  await truncate(path, bytes)
}

export interface EngineSim {
  fetch: EngineFetch
  requests: Array<{ method: string; path: string; body: string }>
  /** false: health checks fail like a dead engine. */
  healthy: boolean
  /** Handlers by «METHOD path-prefix»; the first match wins. */
  routes: Array<{ match: (method: string, path: string) => boolean; reply: (request: EngineRequest, body: string) => Partial<EngineResponse> & { json?: unknown } | Promise<Partial<EngineResponse> & { json?: unknown }> }>
}

const json = (value: unknown, status = 200): Partial<EngineResponse> => ({ status, body: Buffer.from(JSON.stringify(value)) })

/** A fake engine surface: health, speaches registry, sd.cpp jobs. `onDownload` fakes what speaches would write to disk. */
export function engineSim(options: { onDownload?: (modelId: string) => Promise<void>; jobStatuses?: string[] } = {}): EngineSim {
  const sim: EngineSim = {
    requests: [], routes: [], healthy: true,
    fetch: async (request) => {
      const url = new URL(request.url)
      let body = ""
      if (typeof request.body === "string") body = request.body
      else if (Buffer.isBuffer(request.body)) body = request.body.toString("utf8")
      else if (request.body) { const parts: Buffer[] = []; for await (const chunk of request.body) parts.push(Buffer.from(chunk as Buffer)); body = Buffer.concat(parts).toString("utf8") }
      const method = request.method ?? "GET"
      sim.requests.push({ method, path: url.pathname, body })
      if (!sim.healthy && (url.pathname === "/health" || url.pathname === "/sdcpp/v1/capabilities")) throw new Error("ECONNREFUSED")
      for (const route of sim.routes) {
        if (route.match(method, url.pathname)) {
          const reply = await route.reply(request, body)
          return { status: 200, headers: {}, body: Buffer.alloc(0), file: null, bytes: 0, ...reply, ...("json" in reply ? json(reply.json) : {}) } as EngineResponse
        }
      }
      if (url.pathname === "/health" || url.pathname === "/sdcpp/v1/capabilities") return { ...json({ ok: true }), headers: {}, file: null, bytes: 2 } as EngineResponse
      if (method === "POST" && url.pathname.startsWith("/v1/models/")) {
        await options.onDownload?.(decodeURIComponent(url.pathname.slice("/v1/models/".length)))
        return { ...json({}), headers: {}, file: null, bytes: 2 } as EngineResponse
      }
      if (method === "GET" && url.pathname.startsWith("/v1/models/")) return { ...json({ id: "x" }), headers: {}, file: null, bytes: 2 } as EngineResponse
      if (method === "DELETE" && url.pathname.startsWith("/v1/models/")) return { ...json({}), headers: {}, file: null, bytes: 2 } as EngineResponse
      if (url.pathname === "/v1/audio/speech") return { status: 200, headers: {}, body: Buffer.alloc(5000, 1), file: null, bytes: 5000 }
      if (url.pathname === "/v1/audio/transcriptions") return { ...json({ text: "ok" }), headers: {}, file: null, bytes: 2 } as EngineResponse
      if (url.pathname === "/sdcpp/v1/img_gen") return { ...json({ id: "job1", status: "queued" }, 202), headers: {}, file: null, bytes: 2 } as EngineResponse
      if (url.pathname.startsWith("/sdcpp/v1/jobs/")) {
        const status = options.jobStatuses?.shift() ?? "completed"
        return { ...json({ status, result: { images: [{ b64_json: Buffer.from("png").toString("base64") }] }, error: { message: "bad" } }), headers: {}, file: null, bytes: 2 } as EngineResponse
      }
      return { ...json({ detail: "nope" }, 404), headers: {}, file: null, bytes: 2 } as EngineResponse
    },
  }
  return sim
}

export function baseDeps(profileDir: string, docker: DockerOps, fetch: EngineFetch, extra: Partial<StudioEnginesDeps> = {}): StudioEnginesDeps {
  return {
    profileDir, env: DOCKER_ENV, docker, fetch, store: memoryEnginesStore(), host: roomyHost(), isPortFree: async () => true, lmPorts: () => new Set(),
    healthPollMs: 1, healthTimeoutMs: 2000, ...extra,
  }
}

export { OriginRegistry }
