import { createHash } from "node:crypto"
import { access, readFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { StudioEngineModelSpec, StudioEngineSpec } from "../../../../../../shared/studio-engines"
import { SDCPP_SPEC } from "../../catalog-data"
import { SdcppDriver } from "../../drivers/docker-sdcpp"
import type { DriverDeps } from "../../drivers/types"
import { OriginRegistry } from "../../engine-fetch"
import { guardEnginesRoot } from "../../paths"
import { EngineRegistry, memoryEnginesStore } from "../../registry"
import { DOCKER_ENV, engineSim, fakeDocker, roomyHost, tempProfile, type FakeDocker } from "../../__tests__/fakes"

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex")
const FILES: Record<string, Buffer> = {
  "flux-2-klein-4b-Q4_0.gguf": Buffer.alloc(3000, 1), "Qwen3-4B-Q4_K_M.gguf": Buffer.alloc(2000, 2), "flux2-vae.safetensors": Buffer.alloc(1000, 3),
  "my-sdxl.safetensors": Buffer.alloc(4000, 4), "sdxl-vae.safetensors": Buffer.alloc(800, 5),
}
const COMMIT = "f".repeat(40)

function tinyBase(): StudioEngineSpec {
  const real = SDCPP_SPEC.models[0]!
  const model: StudioEngineModelSpec = { ...real, diskBytes: 6000, source: { type: "hf", files: real.source.type === "hf" ? real.source.files.map((f) => { const name = f.path.split("/").pop()!; return { ...f, bytes: FILES[name]!.length, sha256: sha(FILES[name]!) } }) : [] } }
  return { ...SDCPP_SPEC, models: [model] }
}

/** A user-added checkpoint with its own recipe, as `buildModelSpec` would make it. */
function userSpec(): StudioEngineModelSpec {
  const file = (path: string) => ({ repo: "me/my-sdxl", revision: COMMIT, path, bytes: FILES[path]!.length, sha256: sha(FILES[path]!) })
  return {
    id: "hf-me--my-sdxl-abcdef12", kind: "image", audioKind: null, label: "My SDXL", descriptionKey: "studio.engines.model.user", languages: [], voices: [],
    source: { type: "hf", files: [file("my-sdxl.safetensors"), file("sdxl-vae.safetensors")] }, diskBytes: 4800, ramBytes: 1, license: "openrail++", commercialOk: true, tier: "experimental",
    speed: { realTimeFactor: null, secondsPerItem: null, measured: false },
    user: { repo: "me/my-sdxl", revision: COMMIT, url: "https://huggingface.co/me/my-sdxl", addedAt: 1, fitId: "sdcpp:sdxl", mode: "files", speachesId: null, verified: false, warnings: [], files: [] },
    sdcppRun: {
      layout: { "my-sdxl.safetensors": "checkpoints", "sdxl-vae.safetensors": "vae" },
      flags: ["-m", { path: "checkpoints/my-sdxl.safetensors" }, "--vae", { path: "vae/sdxl-vae.safetensors" }],
      sample: { steps: 25, method: "euler_a", cfg: 7 }, maxSide: 1024, sides: [512, 1024],
    },
  }
}

let profile: Awaited<ReturnType<typeof tempProfile>>
let docker: FakeDocker
let registry: EngineRegistry
let deps: DriverDeps
let hfUrls: string[]
let onFetch: () => void

const hfFetch = (async (input: URL | string) => {
  const url = new URL(String(input))
  hfUrls.push(url.toString())
  onFetch()
  return new Response(Buffer.from(FILES[decodeURIComponent(url.pathname.split("/").pop()!)]!), { status: 200 })
}) as typeof fetch

beforeEach(async () => {
  profile = await tempProfile()
  docker = fakeDocker()
  hfUrls = []
  onFetch = () => undefined
  registry = new EngineRegistry(memoryEnginesStore())
  deps = {
    root: await guardEnginesRoot(profile.dir), env: DOCKER_ENV, envLabel: "prod", registry, docker, host: roomyHost(), origins: new OriginRegistry(), fetch: engineSim().fetch,
    allocatePort: async () => 20999, onChange: () => undefined, now: Date.now, hfFetch, healthPollMs: 1, healthTimeoutMs: 1000, diskBudgetBytes: () => 60 * 1024 ** 3,
    fetchRelease: async (dest) => { const { writeFile } = await import("node:fs/promises"); await writeFile(dest, "zip") },
  }
})
afterEach(async () => { await profile.cleanup() })

const noop = () => undefined
const modelFile = (...parts: string[]) => join(deps.root, "sdcpp", "models", ...parts)

describe("a user-added sd.cpp model", () => {
  it("downloads into the role folders, becomes the resident model on demand and starts sd-server with its own flags", async () => {
    const driver = new SdcppDriver(tinyBase(), deps)
    await driver.install(noop, new AbortController().signal)
    const spec = userSpec()
    registry.setUserModel("sdcpp", spec)
    expect(driver.allModels().map((m) => m.id)).toEqual(["flux2-klein-4b-q4_0", spec.id])
    await driver.installModel(spec.id, noop, new AbortController().signal)
    expect(hfUrls.at(-1)).toBe(`https://huggingface.co/me/my-sdxl/resolve/${COMMIT}/sdxl-vae.safetensors`)
    expect((await readFile(modelFile(spec.id, "checkpoints", "my-sdxl.safetensors"))).equals(FILES["my-sdxl.safetensors"]!)).toBe(true)
    expect((await readFile(modelFile(spec.id, "vae", "sdxl-vae.safetensors"))).equals(FILES["sdxl-vae.safetensors"]!)).toBe(true)
    expect(registry.get("sdcpp")!.models[spec.id]).toMatchObject({ state: "ready" })
    // the new model was loaded once to prove it works, so it is the resident one now
    expect(registry.get("sdcpp")!.activeModelId).toBe(spec.id)
    await driver.ensureRunning(spec.id)
    const args = docker.containers.get("gora-se-sdcpp")!.argv
    const tail = args.slice(args.indexOf("--max-pending-jobs"))
    expect(tail).toEqual(["--max-pending-jobs", "4", "-m", `/models/${spec.id}/checkpoints/my-sdxl.safetensors`, "--vae", `/models/${spec.id}/vae/sdxl-vae.safetensors`])
    expect(registry.get("sdcpp")!.activeModelId).toBe(spec.id)
    expect((await driver.state()).models.map((m) => [m.id, m.state])).toEqual([["flux2-klein-4b-q4_0", "ready"], [spec.id, "ready"]])
  })

  it("removing the resident user model falls back to the next one, and the record and files go", async () => {
    const driver = new SdcppDriver(tinyBase(), deps)
    await driver.install(noop, new AbortController().signal)
    const spec = userSpec()
    registry.setUserModel("sdcpp", spec)
    await driver.installModel(spec.id, noop, new AbortController().signal)
    await driver.ensureRunning(spec.id)
    await driver.removeModel(spec.id)
    expect(registry.get("sdcpp")!.userModels ?? {}).toEqual({})
    expect(registry.get("sdcpp")!.activeModelId).toBe("flux2-klein-4b-q4_0")
    await expect(access(modelFile(spec.id))).rejects.toThrow()
    expect(driver.allModels().map((m) => m.id)).toEqual(["flux2-klein-4b-q4_0"])
  })

  it("a cancelled add leaves neither the record nor the files", async () => {
    const driver = new SdcppDriver(tinyBase(), deps)
    await driver.install(noop, new AbortController().signal)
    const spec = userSpec()
    registry.setUserModel("sdcpp", spec)
    const abort = new AbortController()
    onFetch = () => abort.abort(new Error("canceled"))
    await expect(driver.installModel(spec.id, noop, abort.signal)).rejects.toBeTruthy()
    expect(registry.get("sdcpp")!.userModels ?? {}).toEqual({})
    expect(registry.get("sdcpp")!.models[spec.id]).toBeUndefined()
    await expect(access(modelFile(spec.id))).rejects.toThrow()
  })

  it("a corrupt download is an error that keeps the record so the owner can retry or remove it", async () => {
    const driver = new SdcppDriver(tinyBase(), deps)
    await driver.install(noop, new AbortController().signal)
    const spec = userSpec()
    if (spec.source.type === "hf") spec.source.files[0]!.sha256 = "0".repeat(64)
    registry.setUserModel("sdcpp", spec)
    await expect(driver.installModel(spec.id, noop, new AbortController().signal)).rejects.toMatchObject({ code: "download-failed" })
    expect(registry.get("sdcpp")!.models[spec.id]).toMatchObject({ state: "error" })
    expect(registry.get("sdcpp")!.userModels![spec.id]).toBeDefined()
    await expect(access(modelFile(spec.id, "checkpoints", "my-sdxl.safetensors"))).rejects.toThrow()
    await driver.removeModel(spec.id)
    expect(registry.get("sdcpp")!.userModels ?? {}).toEqual({})
  })

  it("is load-tested before it is offered: a model sd-server cannot run becomes an error and the previous model is resident again", async () => {
    deps.fetch = engineSim({ jobStatuses: ["completed", "failed"] }).fetch
    const driver = new SdcppDriver(tinyBase(), deps)
    await driver.install(noop, new AbortController().signal)
    const spec = userSpec()
    registry.setUserModel("sdcpp", spec)
    await expect(driver.installModel(spec.id, noop, new AbortController().signal)).rejects.toMatchObject({ code: "engine-unavailable", message: expect.stringContaining("could not load this model") })
    expect(registry.get("sdcpp")!.models[spec.id]).toMatchObject({ state: "error" })
    expect(registry.get("sdcpp")!.activeModelId).toBe("flux2-klein-4b-q4_0")
    expect(driver.hasModelReady(spec.id)).toBe(false)
    expect(await driver.state().then((st) => st.models.find((m) => m.id === spec.id)!.state)).toBe("error")
    // the engine is running the built-in model again
    expect(docker.containers.get("gora-se-sdcpp")!.argv.join(" ")).not.toContain("my-sdxl")
    expect(docker.containers.get("gora-se-sdcpp")!.argv.join(" ")).toContain("flux2-klein-4b-q4_0")
    await expect(driver.ensureRunning(spec.id)).rejects.toMatchObject({ code: "engine-not-installed" })
  })

  it("a failed model switch gives the resident model back instead of leaving the broken one active", async () => {
    const sim = engineSim()
    deps.fetch = sim.fetch
    const driver = new SdcppDriver(tinyBase(), deps)
    await driver.install(noop, new AbortController().signal)
    const spec = userSpec()
    registry.setUserModel("sdcpp", spec)
    await driver.installModel(spec.id, noop, new AbortController().signal)
    expect(registry.get("sdcpp")!.activeModelId).toBe(spec.id)
    docker.crashOnRun = { oom: false }
    sim.healthy = false
    await expect(driver.ensureRunning("flux2-klein-4b-q4_0")).rejects.toBeTruthy()
    expect(registry.get("sdcpp")!.activeModelId).toBe(spec.id)
    // the next start comes up with the model that was resident, not the one that failed
    sim.healthy = true
    await driver.ensureRunning(null)
    expect(docker.containers.get("gora-se-sdcpp")!.argv.join(" ")).toContain("my-sdxl")
  })
})
