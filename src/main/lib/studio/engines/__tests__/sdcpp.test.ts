import { createHash } from "node:crypto"
import { access, readFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { StudioEngineModelSpec, StudioEngineSpec } from "../../../../../shared/studio-engines"
import { SDCPP_RELEASE, SDCPP_SPEC } from "../catalog-data"
import { SDCPP_DOCKERFILE, SdcppDriver, downloadSdcppRelease } from "../drivers/docker-sdcpp"
import type { DriverDeps } from "../drivers/types"
import { OriginRegistry } from "../engine-fetch"
import { guardEnginesRoot } from "../paths"
import { EngineRegistry, memoryEnginesStore } from "../registry"
import { DOCKER_ENV, engineSim, fakeDocker, roomyHost, tempProfile, type EngineSim, type FakeDocker } from "./fakes"

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex")
const FILES = { "flux-2-klein-4b-Q4_0.gguf": Buffer.alloc(3000, 1), "Qwen3-4B-Q4_K_M.gguf": Buffer.alloc(2000, 2), "flux2-vae.safetensors": Buffer.alloc(1000, 3) }

/** The real FLUX recipe, with tiny files so the sha256 can be computed here. */
function tinySpec(): StudioEngineSpec {
  const real = SDCPP_SPEC.models[0]!
  const model: StudioEngineModelSpec = {
    ...real, diskBytes: 6000,
    source: { type: "hf", files: real.source.type === "hf" ? real.source.files.map((f) => {
      const name = f.path.split("/").pop()! as keyof typeof FILES
      return { ...f, bytes: FILES[name].length, sha256: sha(FILES[name]) }
    }) : [] },
  }
  return { ...SDCPP_SPEC, models: [model] }
}

let profile: Awaited<ReturnType<typeof tempProfile>>
let docker: FakeDocker
let sim: EngineSim
let registry: EngineRegistry
let deps: DriverDeps
let hfUrls: string[]
let corrupt = false

const hfFetch = (async (input: URL | string) => {
  const url = new URL(String(input))
  hfUrls.push(url.toString())
  const name = decodeURIComponent(url.pathname.split("/").pop()!) as keyof typeof FILES
  const data = Buffer.from(FILES[name])
  if (corrupt) data[0] = 99
  return new Response(data, { status: 200 })
}) as typeof fetch

beforeEach(async () => {
  profile = await tempProfile()
  docker = fakeDocker()
  sim = engineSim()
  hfUrls = []
  corrupt = false
  registry = new EngineRegistry(memoryEnginesStore())
  deps = {
    root: await guardEnginesRoot(profile.dir), env: DOCKER_ENV, envLabel: "prod", registry, docker, host: roomyHost(), origins: new OriginRegistry(), fetch: sim.fetch,
    allocatePort: async () => 20999, onChange: () => undefined, now: Date.now, hfFetch, healthPollMs: 1, healthTimeoutMs: 1000,
    fetchRelease: async (dest) => { const { writeFile } = await import("node:fs/promises"); await writeFile(dest, "zip") }, diskBudgetBytes: () => 60 * 1024 ** 3,
  }
})
afterEach(async () => { await profile.cleanup() })

const install = (driver: SdcppDriver, signal = new AbortController().signal) => driver.install(() => undefined, signal)

describe("sd.cpp engine", () => {
  it("builds the image from the pinned zip, downloads and verifies the model files, and starts sd-server with the key file", async () => {
    const driver = new SdcppDriver(tinySpec(), deps)
    await install(driver)
    expect(docker.built).toEqual([`gora-studio-sdcpp:${SDCPP_RELEASE.tag}`])
    expect(hfUrls[0]).toBe("https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF/resolve/3b1f5a9dc3ab/flux-2-klein-4b-Q4_0.gguf")
    expect(hfUrls[2]).toContain("/Comfy-Org/flux2-klein-4B/resolve/5b3abca5c0dc/split_files/vae/flux2-vae.safetensors")
    const args = docker.containers.get("gora-se-sdcpp")!.argv
    const tail = args.slice(args.indexOf(`gora-studio-sdcpp:${SDCPP_RELEASE.tag}`) + 1)
    expect(tail).toEqual([
      "--listen-ip", "0.0.0.0", "--listen-port", "1234", "-t", "8", "--api-key-file", "/run/key", "--max-pending-jobs", "4",
      "--diffusion-model", "/models/flux2-klein-4b-q4_0/diffusion_models/flux-2-klein-4b-Q4_0.gguf",
      "--vae", "/models/flux2-klein-4b-q4_0/vae/flux2-vae.safetensors",
      "--llm", "/models/flux2-klein-4b-q4_0/text_encoders/Qwen3-4B-Q4_K_M.gguf",
      "--cfg-scale", "1.0", "--sampling-method", "euler",
    ])
    expect(args).toEqual(expect.arrayContaining(["--memory", String(12 * 1024 ** 3), "--cpus", "8"]))
    expect(args.join(" ")).not.toContain("/srv/models")
    expect(registry.get("sdcpp")).toMatchObject({ status: "installed", port: 20999, activeModelId: "flux2-klein-4b-q4_0" })
    expect(sim.requests.some((r) => r.path === "/sdcpp/v1/img_gen" && JSON.parse(r.body).sample_params.sample_steps === 1)).toBe(true)
    expect((await driver.state()).state).toBe("ready")
  })

  it("a file whose sha256 differs is deleted and the model is an error", async () => {
    const driver = new SdcppDriver(tinySpec(), deps)
    corrupt = true
    await expect(install(driver)).rejects.toMatchObject({ code: "download-failed" })
    const file = join(deps.root, "sdcpp", "models", "flux2-klein-4b-q4_0", "diffusion_models", "flux-2-klein-4b-Q4_0.gguf")
    await expect(access(file)).rejects.toThrow()
    expect(registry.get("sdcpp")).toMatchObject({ status: "error", models: { "flux2-klein-4b-q4_0": { state: "error" } } })
    expect(docker.containers.size).toBe(0)
    // a retry downloads again and succeeds
    corrupt = false
    await install(driver)
    expect(registry.get("sdcpp")!.status).toBe("installed")
    expect((await readFile(join(deps.root, "sdcpp", "models", "flux2-klein-4b-q4_0", "vae", "flux2-vae.safetensors"))).equals(FILES["flux2-vae.safetensors"])).toBe(true)
  })

  it("cancel stops the download, deletes the partial file and removes a never-finished engine", async () => {
    const abort = new AbortController()
    let first = true
    const slow = (async (input: URL | string) => {
      if (first) { first = false; abort.abort(new Error("canceled")) }
      return hfFetch(input)
    }) as typeof fetch
    const driver = new SdcppDriver(tinySpec(), { ...deps, hfFetch: slow })
    await expect(install(driver, abort.signal)).rejects.toThrow()
    expect(registry.get("sdcpp")).toBeUndefined()
    await expect(access(join(deps.root, "sdcpp"))).rejects.toThrow()
    expect(docker.containers.size).toBe(0)
  })

  it("switching the resident model recreates the container with the other model", async () => {
    const spec = tinySpec()
    const driver = new SdcppDriver(spec, deps)
    await install(driver)
    registry.setModel("sdcpp", "sd15-q8_0", { state: "ready", installedAt: 1 })
    const specWithTwo: StudioEngineSpec = { ...spec, models: [...spec.models, { ...SDCPP_SPEC.models[1]! }] }
    const switching = new SdcppDriver(specWithTwo, deps)
    await switching.ensureRunning("sd15-q8_0")
    expect(registry.get("sdcpp")!.activeModelId).toBe("sd15-q8_0")
    const args = docker.containers.get("gora-se-sdcpp")!.argv
    expect(args).toEqual(expect.arrayContaining(["-m", "/models/sd15-q8_0/checkpoints/stable-diffusion-v1-5-pruned-emaonly-Q8_0.gguf"]))
    await expect(switching.ensureRunning("not-installed")).rejects.toMatchObject({ code: "engine-not-installed" })
  })

  it("removing the active model with another installed switches to it; removing the last stops serving", async () => {
    const spec = tinySpec()
    const driver = new SdcppDriver({ ...spec, models: [...spec.models, { ...SDCPP_SPEC.models[1]! }] }, deps)
    await install(driver)
    registry.setModel("sdcpp", "sd15-q8_0", { state: "ready", installedAt: 1 })
    await driver.removeModel("flux2-klein-4b-q4_0")
    expect(registry.get("sdcpp")).toMatchObject({ activeModelId: "sd15-q8_0" })
    expect(docker.containers.get("gora-se-sdcpp")!.argv).toContain("-m")
    await driver.removeModel("sd15-q8_0")
    expect(registry.get("sdcpp")!.activeModelId).toBeNull()
    expect(docker.containers.size).toBe(0)
  })
})

describe("the pinned release and the Dockerfile", () => {
  it("deploy/studio-engines/sdcpp/Dockerfile is the one the driver builds with", async () => {
    const file = await readFile(join(process.cwd(), "deploy/studio-engines/sdcpp/Dockerfile"), "utf8")
    expect(file).toBe(SDCPP_DOCKERFILE)
    expect(SDCPP_DOCKERFILE).toContain(`ubuntu:26.04@sha256:`)
    expect(SDCPP_DOCKERFILE).toContain(SDCPP_RELEASE.zipSha256)
  })

  it("accepts only GitHub hosts, the right size and the right sha256", async () => {
    const abort = new AbortController()
    const dest = join(profile.dir, "sd.zip")
    const off = (async () => new Response(null, { status: 302, headers: { location: "https://evil.example/sd.zip" } })) as unknown as typeof fetch
    await expect(downloadSdcppRelease(dest, abort.signal, off)).rejects.toMatchObject({ code: "download-failed" })
    const wrong = (async () => new Response(Buffer.alloc(SDCPP_RELEASE.zipBytes, 1))) as unknown as typeof fetch
    await expect(downloadSdcppRelease(dest, abort.signal, wrong)).rejects.toMatchObject({ code: "download-failed" })
    const small = (async () => new Response(Buffer.alloc(10))) as unknown as typeof fetch
    await expect(downloadSdcppRelease(dest, abort.signal, small)).rejects.toMatchObject({ code: "download-failed" })
  })
})
