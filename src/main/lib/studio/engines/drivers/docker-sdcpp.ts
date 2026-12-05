/**
 * Студия engines: stable-diffusion.cpp (sd-server) as the local image engine. There is no official CPU image, so Gora builds
 * one from the pinned release zip (sha256-checked) on `ubuntu:26.04` (deploy/studio-engines/sdcpp/Dockerfile, which this file's
 * `SDCPP_DOCKERFILE` is the source of). The server loads ONE model at start; switching the resident model recreates the
 * container. The key goes in with `--api-key-file`, so no proxy is needed.
 */
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import type { StudioEngineModelSpec, StudioEngineProgress, StudioSdcppRun } from "../../../../../shared/studio-engines"
import { StudioFailure } from "../../errors"
import { SDCPP_IMAGE_REF, SDCPP_RELEASE, SDCPP_RUNS } from "../catalog-data"
import { engineJson } from "../engine-fetch"
import { downloadHfFiles } from "../hf/download"
import { modelFolder } from "../paths"
import type { EngineRecord } from "../registry"
import { CONTAINER_MODELS_PATH, type EngineMount } from "../run-args"
import { DockerEngineDriver } from "./docker-base"

/** The Dockerfile, byte for byte what deploy/studio-engines/sdcpp/Dockerfile holds (a test keeps them equal). */
export const SDCPP_DOCKERFILE = `FROM ${SDCPP_RELEASE.baseImage}
RUN apt-get update && apt-get install -y --no-install-recommends unzip libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY sd.zip /tmp/sd.zip
RUN echo "${SDCPP_RELEASE.zipSha256}  /tmp/sd.zip" | sha256sum -c - && mkdir -p /sd && unzip -q /tmp/sd.zip -d /sd && chmod +x /sd/sd-server /sd/sd-cli && rm /tmp/sd.zip && apt-get purge -y unzip
WORKDIR /sd
ENTRYPOINT ["/sd/sd-server"]
`

const RELEASE_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "github-releases.githubusercontent.com"]
const RELEASE_MAX_BYTES = 100 * 1024 * 1024

/** Downloads the pinned release zip over https from GitHub's release hosts only and checks its size and sha256. */
export async function downloadSdcppRelease(dest: string, signal: AbortSignal, doFetch: typeof fetch = fetch): Promise<void> {
  let url = new URL(SDCPP_RELEASE.zipUrl)
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== "https:" || !RELEASE_HOSTS.includes(url.hostname)) throw new StudioFailure("download-failed", "The release is not on a GitHub host")
    const response = await doFetch(url, { redirect: "manual", signal })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location) throw new StudioFailure("download-failed", "Redirect without a location")
      url = new URL(location, url)
      continue
    }
    if (!response.ok) throw new StudioFailure("download-failed", `GitHub answered ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > RELEASE_MAX_BYTES || bytes.length !== SDCPP_RELEASE.zipBytes) throw new StudioFailure("download-failed", "The release file has the wrong size")
    if (createHash("sha256").update(bytes).digest("hex") !== SDCPP_RELEASE.zipSha256) throw new StudioFailure("download-failed", "The release file failed its sha256 check")
    await writeFile(dest, bytes, { mode: 0o600 })
    return
  }
  throw new StudioFailure("download-failed", "Too many redirects")
}

const containerPath = (modelId: string, relative: string) => `${CONTAINER_MODELS_PATH}/${modelFolder(modelId)}/${relative}`

export class SdcppDriver extends DockerEngineDriver {
  protected readonly modelsBeforeStart = true
  protected readonly healthPath = "/sdcpp/v1/capabilities"

  protected imageRef(): string { return SDCPP_IMAGE_REF }
  protected dataDirs(): string[] { return [] }
  protected modelDir(model: StudioEngineModelSpec): string { return this.dir("models", modelFolder(model.id)) }

  protected mounts(): EngineMount[] {
    return [{ host: this.dir("models"), container: CONTAINER_MODELS_PATH, readOnly: true }]
  }
  protected envVars(): Record<string, string> { return {} }

  protected command(record: EngineRecord): string[] {
    const active = record.activeModelId
    const run = active ? this.runOfId(active) : undefined
    if (!active || !run || record.models[active]?.state !== "ready") throw new StudioFailure("engine-not-installed", "No image model is installed")
    return [
      "--listen-ip", "0.0.0.0", "--listen-port", String(this.spec.innerPort), "-t", String(record.limits.threads),
      "--api-key-file", "/run/key", "--max-pending-jobs", "4",
      ...run.flags.map((flag) => (typeof flag === "string" ? flag : containerPath(active, flag.path))),
    ]
  }

  protected async ensureImage(report: (progress: Partial<StudioEngineProgress> & { force?: boolean }) => void, signal: AbortSignal): Promise<void> {
    if (await this.d.docker.imageExists(SDCPP_IMAGE_REF)) return
    const parent = this.d.tmpDir ?? tmpdir()
    await mkdir(parent, { recursive: true })
    const context = await mkdtemp(join(parent, "gora-sdcpp-build-"))
    try {
      report({ phase: "pulling-image", bytes: 0, total: SDCPP_RELEASE.zipBytes, force: true })
      await (this.d.fetchRelease ?? ((dest, sig) => downloadSdcppRelease(dest, sig, this.d.hfFetch)))(join(context, "sd.zip"), signal)
      await writeFile(join(context, "Dockerfile"), SDCPP_DOCKERFILE)
      report({ phase: "pulling-image", bytes: SDCPP_RELEASE.zipBytes, total: null, force: true })
      await this.d.docker.build(SDCPP_IMAGE_REF, context, () => undefined, signal)
    } finally {
      await rm(context, { recursive: true, force: true })
    }
  }

  protected runOfId(modelId: string): StudioSdcppRun | undefined {
    const model = this.allModels().find((m) => m.id === modelId)
    return model ? this.runOf(model) : undefined
  }

  /** The recipe of a model: a user-added one carries its own, a built-in one is in the catalogue table. */
  protected runOf(model: StudioEngineModelSpec): StudioSdcppRun | undefined {
    return model.sdcppRun ?? SDCPP_RUNS[model.id]
  }

  protected async downloadModel(model: StudioEngineModelSpec, report: (progress: Partial<StudioEngineProgress>) => void, signal: AbortSignal): Promise<void> {
    if (model.source.type !== "hf") throw new StudioFailure("internal", "Not a downloadable model")
    const run = this.runOf(model)
    if (!run) throw new StudioFailure("internal", "No run recipe for this model")
    const jobs = model.source.files.map((ref) => {
      const name = ref.dest ?? basename(ref.path)
      const sub = run.layout[name]
      if (!sub) throw new StudioFailure("internal", "A model file has no place in the layout")
      return { ref, name, dir: join(this.modelDir(model), sub) }
    })
    await downloadHfFiles({ jobs, token: (await this.d.hfToken?.().catch(() => null)) ?? null, fetch: this.d.hfFetch, signal, report })
  }

  protected async deleteModel(model: StudioEngineModelSpec): Promise<void> {
    const record = this.needRecord()
    await rm(this.modelDir(model), { recursive: true, force: true })
    if (record.activeModelId !== model.id) return
    const next = this.allModels().find((m) => m.id !== model.id && record.models[m.id]?.state === "ready")
    this.d.registry.update(this.id, (r) => { r.activeModelId = next?.id ?? null; delete r.models[model.id] })
    await this.lock(async () => {
      if (next) await this.recreate()
      else await this.d.docker.basic.rm(this.containerName)
    })
  }

  /** One resident model: asking for another recreates the container with it (the lane keeps one heavy job at a time). */
  override async ensureRunning(modelId?: string | null): Promise<void> {
    const record = this.needRecord()
    if (modelId && modelId !== record.activeModelId) {
      if (record.models[modelId]?.state !== "ready") throw new StudioFailure("engine-not-installed", "That image model is not installed")
      const previous = record.activeModelId
      this.d.registry.update(this.id, (r) => { r.activeModelId = modelId })
      try {
        await this.lock(async () => {
          await this.d.docker.basic.rm(this.containerName)
          await this.#recreateFresh()
        })
      } catch (error) {
        // A model that does not load must not stay the resident one: engine start and the idle restart would keep trying it.
        this.d.registry.update(this.id, (r) => { r.activeModelId = previous })
        await this.d.docker.basic.rm(this.containerName).catch(() => undefined)
        throw error
      }
      return
    }
    await super.ensureRunning(modelId)
  }

  /**
   * A model the owner added is started with its own recipe and asked for one tiny image before it is offered. On failure the
   * previous model is the resident one again and the container is recreated with it (or removed when there was none).
   */
  protected override async verifyUserModel(model: StudioEngineModelSpec, signal: AbortSignal): Promise<void> {
    const previous = this.needRecord().activeModelId
    await this.lock(async () => {
      this.d.registry.update(this.id, (r) => { r.activeModelId = model.id })
      try {
        await this.d.docker.basic.rm(this.containerName)
        await this.#recreateFresh()
        await this.smoke(signal)
      } catch (error) {
        this.d.registry.update(this.id, (r) => { r.activeModelId = previous })
        await this.d.docker.basic.rm(this.containerName).catch(() => undefined)
        if (previous && !signal.aborted) await this.#recreateFresh().catch(() => undefined)
        if (signal.aborted) throw error
        const cause = error instanceof Error ? error.message.slice(0, 200) : "load test failed"
        throw new StudioFailure("engine-unavailable", `sd-server could not load this model (${cause}): the recipe may not fit its architecture`)
      }
    })
  }

  async #recreateFresh(): Promise<void> {
    const record = this.needRecord()
    const { args } = this.runSpec(record, await this.d.host.cgroupCpu())
    await this.d.docker.basic.run(args)
    this.d.origins.add(this.baseUrlOf(record))
    await this.waitHealthy()
  }

  protected async smoke(signal: AbortSignal): Promise<void> {
    const record = this.needRecord()
    const active = record.activeModelId
    const run = active ? this.runOfId(active) : undefined
    if (!run) throw new StudioFailure("engine-not-installed", "No image model is installed")
    const { baseUrl, apiKey } = await this.endpoint()
    const submit = await engineJson(this.d.fetch, {
      url: `${baseUrl}/sdcpp/v1/img_gen`, method: "POST", apiKey, signal, headersTimeoutMs: 30_000, bodyTimeoutMs: 30_000,
      body: { prompt: "a dot", width: 64, height: 64, seed: 1, sample_params: { sample_steps: 1, sample_method: run.sample.method, guidance: { txt_cfg: run.sample.cfg } } },
    })
    const id = (submit.json as { id?: unknown } | null)?.id
    if (typeof id !== "string") throw new StudioFailure("engine-unavailable", "The image smoke test was not accepted")
    const deadline = Date.now() + 5 * 60_000
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      const job = await engineJson(this.d.fetch, { url: `${baseUrl}/sdcpp/v1/jobs/${encodeURIComponent(id)}`, apiKey, signal, headersTimeoutMs: 15_000, bodyTimeoutMs: 15_000 })
      const doc = job.json as { status?: string; result?: { images?: Array<{ b64_json?: string }> } } | null
      if (doc?.status === "completed") {
        if (!doc.result?.images?.[0]?.b64_json) throw new StudioFailure("engine-unavailable", "The image smoke test returned no image")
        return
      }
      if (doc?.status === "failed" || doc?.status === "cancelled") throw new StudioFailure("engine-unavailable", "The image smoke test failed")
      await new Promise((resolve) => setTimeout(resolve, this.d.healthPollMs ?? 1500))
    }
    throw new StudioFailure("timeout", "The image smoke test took too long")
  }
}
