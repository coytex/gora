import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { DockerClient } from "../docker"
import { LocalModelRegistry, memoryRegistryStore } from "../registry"
import { ServerTarget } from "../server-target"
import { LocalModelsService, makeModelId, type ConnectionPort } from "../service"
import type { Probe } from "../discovery"
import { LocalModelError, type InstalledModel, type LocalModelTarget } from "../types"

const env = { DOCKER_HOST: "tcp://x:1", GORA_AGENT_DOCKER_ADDR: "172.21.0.1", GORA_AGENT_DOCKER_PORTS: "20000-20999" }
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "lm-svc-")) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

function fakeDocker(): DockerClient & { removed: string[] } {
  const removed: string[] = []
  return {
    removed,
    imageExists: async () => true, pull: async () => undefined, run: async () => "id", start: async () => undefined, stop: async () => undefined,
    rm: async (name) => { removed.push(name) }, state: async () => "running", memory: async () => new Map(), logs: async () => "",
    portLines: async () => ["172.21.0.1:20999->8080/tcp"], containersWithLabel: async () => [],
  }
}

const detail = { repo: "a/m-30B-A3B-GGUF", options: [{ quant: "Q4_K_M", split: false, sizeBytes: 1000, files: [{ path: "m-Q4_K_M.gguf", name: "m-Q4_K_M.gguf", size: 1000, sha256: null }] }], totalParamsB: 30, activeParamsB: 3, contextLength: 262144, architecture: "qwen3moe" }

function build(options: { install?: LocalModelTarget["install"]; connections?: Partial<ConnectionPort>; probe?: Probe } = {}) {
  const registry = new LocalModelRegistry(memoryRegistryStore())
  const docker = fakeDocker()
  const real = new ServerTarget({ registry, modelsDir: dir, docker, env, memory: async () => ({ total: 100e9, available: 90e9 }), freeDisk: async () => 1e12, health: async () => true })
  const target = real
  if (options.install) target.install = options.install
  const saved: string[] = []
  const removedConnections: string[] = []
  const connections: ConnectionPort = {
    save: async ({ name }) => { saved.push(name); return "openai:test" },
    remove: async (id) => { removedConnections.push(id) },
    list: async () => [],
    ...options.connections,
  }
  const service = new LocalModelsService({ registry, targets: { server: target, mac: { available: async () => ({ available: false, comingSoon: true }), list: async () => [] } as never }, connections, repoDetail: async () => detail, probe: options.probe })
  return { registry, docker, service, saved, removedConnections }
}
const ok: InstalledModel = { container: "c", alias: "a", baseUrl: "http://172.21.0.1:20999/v1", memLimitBytes: 1, toolCalls: "works" }

describe("local models service", () => {
  it("makes ids that are safe as folder and container names", () => {
    expect(makeModelId("unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF", "Q4_K_M", () => "ab12")).toBe("qwen3-coder-30b-a3b-instruct-q4-k-m-ab12")
    expect(makeModelId("x/ÄÖ-GGUF", "UD-Q4_K_XL", () => "0001")).toMatch(/^[a-z0-9][a-z0-9-]*$/)
  })

  it("installs, registers a connection and ends running", async () => {
    const { service, registry, saved } = build({ install: async (spec, onProgress) => { onProgress({ phase: "downloading", bytes: 5, total: 10, bytesPerSec: 1, etaSec: 5 }); onProgress({ phase: "verifying", bytes: 10, total: 10, bytesPerSec: 0, etaSec: null }); return { ...ok, alias: spec.id } } })
    const { id } = await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    expect(registry.get(id)?.port).toBe(20998)
    await service.idle()
    expect(registry.get(id)).toMatchObject({ status: "running", toolCalls: "works", providerId: "openai:test", port: 20998 })
    expect(saved[0]).toMatch(/\(сервер\)|\(server\)/)
  })

  it("allows one install at a time", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { service } = build({ install: async () => { await gate; return ok } })
    await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await expect(service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })).rejects.toMatchObject({ code: "busy" })
    release()
    await service.idle()
  })

  it("ends in error with the reason, resumable by retry", async () => {
    let fail = true
    const { service, registry } = build({ install: async () => { if (fail) throw new LocalModelError("verify-failed", "bad sum"); return ok } })
    const { id } = await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await service.idle()
    expect(registry.get(id)).toMatchObject({ status: "error", error: "bad sum" })
    fail = false
    await service.retry(id)
    await service.idle()
    expect(registry.get(id)?.status).toBe("running")
  })

  it("refuses unknown files and invalid repos, and a target that is not available", async () => {
    const { service } = build()
    await expect(service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "other.gguf" })).rejects.toMatchObject({ code: "invalid-file" })
    await expect(service.install({ target: "server", repo: "../x", file: "m.gguf" })).rejects.toMatchObject({ code: "invalid-repo" })
    const reject = new LocalModelRegistry(memoryRegistryStore())
    const svc = new LocalModelsService({ registry: reject, targets: { server: new ServerTarget({ registry: reject, modelsDir: dir, env: {}, docker: fakeDocker() }), mac: { available: async () => ({ available: false, comingSoon: true }) } as never }, connections: { save: async () => "", remove: async () => undefined, list: async () => [] } })
    await expect(svc.install({ target: "mac", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })).rejects.toMatchObject({ code: "unavailable" })
    await expect(svc.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })).rejects.toMatchObject({ code: "unavailable" })
  })

  it("refuses when disk or memory cannot hold the model", async () => {
    const registry = new LocalModelRegistry(memoryRegistryStore())
    const mk = (disk: number, ram: number) => new ServerTarget({ registry, modelsDir: dir, docker: fakeDocker(), env, memory: async () => ({ total: ram, available: ram }), freeDisk: async () => disk })
    const files = [{ path: "m.gguf", name: "m.gguf", size: 20e9, sha256: null }]
    await expect(mk(10e9, 200e9).preflight({ files, contextSize: 32768, totalParamsB: 30 })).rejects.toMatchObject({ code: "no-disk" })
    await expect(mk(1e12, 10e9).preflight({ files, contextSize: 32768, totalParamsB: 30 })).rejects.toMatchObject({ code: "no-ram" })
    await expect(mk(1e12, 200e9).preflight({ files, contextSize: 32768, totalParamsB: 30 })).resolves.toBeUndefined()
  })

  it("removes container, files, connection and registry entry", async () => {
    const { service, registry, docker, removedConnections } = build({ install: async (spec) => { await mkdir(join(dir, spec.id), { recursive: true }); await writeFile(join(dir, spec.id, "m-Q4_K_M.gguf"), "x"); return { ...ok, alias: spec.id } } })
    const { id } = await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await service.idle()
    const plan = await service.removalPlan(id)
    expect(plan).toMatchObject({ container: `gora-lm-${id}`, fileCount: 1, connectionName: null })
    await service.remove(id)
    expect(docker.removed).toContain(`gora-lm-${id}`)
    expect(await stat(join(dir, id)).catch(() => null)).toBeNull()
    expect(removedConnections).toEqual(["openai:test"])
    expect(registry.get(id)).toBeUndefined()
    await expect(service.remove(id)).rejects.toMatchObject({ code: "not-found" })
  })

  it("never touches a path outside the models folder", async () => {
    const registry = new LocalModelRegistry(memoryRegistryStore())
    const t = new ServerTarget({ registry, modelsDir: dir, docker: fakeDocker(), env })
    for (const id of ["..", "../x", "a/b", "A", ""]) await expect(t.remove(id)).rejects.toMatchObject({ code: "invalid-id" })
  })

  it("lists the container's real state over a stale record", async () => {
    const { service, registry, docker } = build({ install: async (spec) => ({ ...ok, alias: spec.id }) })
    const { id } = await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await service.idle()
    docker.state = async () => "stopped"
    const { models } = await service.list("server")
    expect(models[0]?.status).toBe("stopped")
    expect(registry.get(id)?.status).toBe("stopped")
  })
})

describe("local models service: installed list", () => {
  const conn = (id: string, baseUrl: string, models: string[] = []) => ({ id, name: id, baseUrl, models, enabled: true })
  const probe: Probe = async (url) => (url.includes("alive") ? { ok: true, modelIds: ["qwen"] } : { ok: false, reason: "down" })
  const setup = () => build({
    install: async (spec) => ({ ...ok, alias: spec.id }),
    probe,
    connections: { list: async () => [conn("openai:alive", "http://alive:8080/v1"), conn("openai:dead", "http://dead:8080/v1", ["lfm"]), conn("openai:test", "http://172.21.0.1:20998/v1"), conn("openai:cloud", "https://api.openai.com/v1")] },
  })

  it("merges managed models and discovered servers into one array and keeps the old fields", async () => {
    const { service } = setup()
    const { id } = await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await service.idle()
    const list = await service.list("server")
    expect(list.installed.map((e) => `${e.origin}:${e.id}`)).toEqual([`gora:${id}`, "connection:openai:alive", "connection:openai:dead"])
    expect(list.installed.map((e) => e.controllable)).toEqual([true, false, false])
    expect(list.models.map((m) => m.id)).toEqual([id])
    expect(list.manual.map((c) => c.id)).toEqual(["openai:alive", "openai:dead"])
    const [, alive, dead] = list.installed
    expect(alive).toMatchObject({ status: "running", modelIds: ["qwen"] })
    expect(dead).toMatchObject({ status: "unreachable", reason: "down", modelIds: ["lfm"] })
  })

  it("does not discover anything for the Mac target", async () => {
    const { service } = setup()
    expect((await service.list("mac")).installed).toEqual([])
  })

  it("removes only the connection of a discovered server", async () => {
    const { service, removedConnections, docker } = setup()
    const { id } = await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await service.idle()
    expect(await service.removeConnection("openai:dead")).toEqual({ removed: ["openai:dead"] })
    expect(removedConnections).toEqual(["openai:dead"])
    expect(docker.removed).toEqual([])
    expect(service.registry.get(id)).toBeTruthy()
  })

  it("refuses a managed, a cloud and an unknown connection", async () => {
    const { service, removedConnections } = setup()
    await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await service.idle()
    for (const id of ["openai:test", "openai:cloud", "openai:nope"]) await expect(service.removeConnection(id)).rejects.toBeInstanceOf(LocalModelError)
    expect(removedConnections).toEqual([])
  })

  it("a connection to a managed model's port under another name is neither listed nor removable", async () => {
    let port = "0"
    const { service, removedConnections } = build({
      install: async (spec) => ({ ...ok, alias: spec.id }),
      probe,
      connections: { list: async () => [conn("openai:alias", `http://localhost:${port}/v1`), conn("openai:alive", "http://alive:8080/v1")] },
    })
    const { id } = await service.install({ target: "server", repo: "a/m-30B-A3B-GGUF", file: "m-Q4_K_M.gguf" })
    await service.idle()
    port = new URL(service.registry.get(id)!.baseUrl).port
    const list = await service.list("server")
    expect(list.installed.filter((e) => e.origin === "connection").map((e) => e.id)).toEqual(["openai:alive"])
    await expect(service.removeConnection("openai:alias")).rejects.toBeInstanceOf(LocalModelError)
    expect(removedConnections).toEqual([])
  })
})
