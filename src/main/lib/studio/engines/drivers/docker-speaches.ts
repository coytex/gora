/**
 * Студия engines: the Gora-managed speaches (faster-whisper, Piper, Kokoro behind an OpenAI-shaped API). Same image digest as
 * the gora-speech sidecar. speaches downloads its own models (POST /v1/models/{id}), so Gora starts the container first and
 * checks sizes afterwards; it cannot verify a sha256 for these (the UI says so).
 *
 * The API key: speaches only reads API_KEY from the environment, which `docker inspect` would show. The entrypoint reads it
 * from the read-only key file instead (verified in the spike), so the key never appears in env or argv.
 */
import { rm } from "node:fs/promises"
import { join } from "node:path"
import type { StudioEngineModelSpec, StudioEngineProgress } from "../../../../../shared/studio-engines"
import { StudioFailure } from "../../errors"
import { PullTracker } from "../docker-ops"
import { engineJson } from "../engine-fetch"
import { placeInHubCache, speachesModelCard, verifyHubSnapshot } from "../hf/download"
import type { EngineRecord } from "../registry"
import type { EngineMount } from "../run-args"
import { SPEACHES_IMAGE } from "../catalog-data"
import { DockerEngineDriver } from "./docker-base"

export const SPEACHES_IMAGE_BYTES = 3_040_000_000
const HF_CONTAINER_PATH = "/home/ubuntu/.cache/huggingface"
export const SPEACHES_ENTRYPOINT = ["sh", "-c", "API_KEY=$(cat /run/key) exec uvicorn --factory speaches.main:create_app"]

/** «org/name» → the folder huggingface_hub uses in its cache. */
export const hfCacheFolder = (id: string): string => `models--${id.replace(/\//g, "--")}`
/** A request path for a model id that has slashes in it. */
const modelPath = (id: string): string => id.split("/").map(encodeURIComponent).join("/")

/** A 16 kHz mono silent WAV, for the transcription smoke test. */
export function silentWav(seconds: number, rate = 16000): Buffer {
  const samples = Math.round(seconds * rate)
  const data = Buffer.alloc(samples * 2)
  const header = Buffer.alloc(44)
  header.write("RIFF", 0); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8); header.write("fmt ", 12)
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

export class SpeachesDriver extends DockerEngineDriver {
  protected readonly modelsBeforeStart = false
  protected readonly healthPath = "/health"

  protected imageRef(): string { return `${SPEACHES_IMAGE.ref}@${SPEACHES_IMAGE.digest}` }
  protected hfRoot(): string { return this.dir("hf") }
  protected dataDirs(): string[] { return [this.hfRoot()] }
  protected modelDir(model: StudioEngineModelSpec): string {
    const id = model.user?.speachesId ?? (model.source.type === "speaches" ? model.source.id : null)
    return id ? join(this.hfRoot(), "hub", hfCacheFolder(id)) : this.dir("models", "none")
  }

  protected mounts(): EngineMount[] {
    return [{ host: this.hfRoot(), container: HF_CONTAINER_PATH, readOnly: false }]
  }

  protected envVars(record: EngineRecord): Record<string, string> {
    return {
      WHISPER__INFERENCE_DEVICE: "cpu", WHISPER__COMPUTE_TYPE: "int8", WHISPER__CPU_THREADS: String(record.limits.threads), WHISPER__TTL: "900",
      UVICORN_HOST: "0.0.0.0", UVICORN_PORT: String(this.spec.innerPort), ENABLE_UI: "false",
      HF_HUB_ENABLE_HF_TRANSFER: "0", HF_HUB_DISABLE_XET: "1", HF_HUB_DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1",
    }
  }

  protected command(): string[] { return [...SPEACHES_ENTRYPOINT] }

  protected async ensureImage(report: (progress: Partial<StudioEngineProgress> & { force?: boolean }) => void, signal: AbortSignal): Promise<void> {
    const ref = this.imageRef()
    if (await this.d.docker.imageExists(ref)) return
    const tracker = new PullTracker()
    await this.d.docker.pull(ref, (line) => {
      tracker.feed(line)
      const fraction = tracker.fraction()
      if (fraction !== null) report({ phase: "pulling-image", bytes: Math.round(fraction * SPEACHES_IMAGE_BYTES), total: SPEACHES_IMAGE_BYTES })
    }, signal)
    report({ phase: "pulling-image", bytes: SPEACHES_IMAGE_BYTES, total: SPEACHES_IMAGE_BYTES, force: true })
  }

  /** speaches' own download has no byte callback: progress is the size of the model's cache folder. */
  protected async downloadModel(model: StudioEngineModelSpec, report: (progress: Partial<StudioEngineProgress>) => void, signal: AbortSignal): Promise<void> {
    if (model.source.type === "hf") return this.#downloadUserFiles(model, report, signal)
    if (model.source.type !== "speaches") throw new StudioFailure("internal", "Not a speaches model")
    const id = model.source.id
    const { baseUrl, apiKey } = await this.endpoint()
    const folder = this.modelDir(model)
    const started = Date.now()
    const poll = setInterval(() => {
      void this.d.host.dirBytes(folder).then((bytes) => {
        const seconds = Math.max(1, (Date.now() - started) / 1000)
        report({ phase: "downloading", bytes: Math.min(bytes, model.diskBytes), total: model.diskBytes, bytesPerSec: Math.round(bytes / seconds), etaSec: bytes > 0 ? Math.ceil(Math.max(0, model.diskBytes - bytes) / (bytes / seconds)) : null })
      })
    }, 1500)
    try {
      await engineJson(this.d.fetch, { url: `${baseUrl}/v1/models/${modelPath(id)}`, method: "POST", apiKey, signal, headersTimeoutMs: 30 * 60_000, bodyTimeoutMs: 60_000 })
    } finally { clearInterval(poll) }
    signal.throwIfAborted()
    report({ phase: "verifying", bytes: model.diskBytes, total: model.diskBytes, force: true } as Partial<StudioEngineProgress>)
    await this.#dropXet()
    // speaches verified nothing for us: check that the files are really there and about the size the catalogue says.
    const size = await this.d.host.dirBytes(folder)
    if (size < model.diskBytes * 0.6) {
      await rm(folder, { recursive: true, force: true })
      throw new StudioFailure("download-failed", `The model is incomplete: ${size} of about ${model.diskBytes} bytes arrived`)
    }
    const listed = await engineJson(this.d.fetch, { url: `${baseUrl}/v1/models/${modelPath(id)}`, apiKey, signal, headersTimeoutMs: 15_000, bodyTimeoutMs: 15_000 }).catch(() => null)
    if (!listed || listed.status !== 200) throw new StudioFailure("download-failed", "The engine does not list the model after the download")
    if (model.user) await this.#checkUserModel(model, folder, report, signal)
  }

  /**
   * A model the owner added: speaches pulled the repo's default branch itself, so the cache must hold exactly the commit that was
   * previewed with every checksummed file matching; then one real call proves the engine can load it.
   */
  async #checkUserModel(model: StudioEngineModelSpec, folder: string, report: (progress: Partial<StudioEngineProgress>) => void, signal: AbortSignal): Promise<void> {
    const user = model.user!
    try {
      if (user.mode === "speaches-pull") await verifyHubSnapshot({ folder, commit: user.revision, files: user.files, signal, onBytes: (read) => report({ phase: "verifying", bytes: read, total: model.diskBytes }) })
      await this.#trial(model, signal)
    } catch (error) {
      if (!signal.aborted) await rm(folder, { recursive: true, force: true })
      throw error
    }
  }

  /** Files of a model that is not a whole repo (a Piper voice out of a multi-voice repo): downloaded and checked by Gora into speaches' cache layout. */
  async #downloadUserFiles(model: StudioEngineModelSpec, report: (progress: Partial<StudioEngineProgress>) => void, signal: AbortSignal): Promise<void> {
    if (model.source.type !== "hf" || !model.user?.speachesId) throw new StudioFailure("internal", "Not a downloadable model")
    const folder = this.modelDir(model)
    await placeInHubCache({
      folder, commit: model.user.revision, card: speachesModelCard(model.user.fitId), token: (await this.d.hfToken?.().catch(() => null)) ?? null, fetch: this.d.hfFetch, signal, report,
      jobs: model.source.files.map((ref) => ({ ref, dest: ref.dest ?? ref.path.split("/").pop()! })),
    })
    await this.#checkUserModel(model, folder, report, signal)
  }

  /** One real request: speech for a voice model, a transcription of two seconds of silence for a transcript model. */
  async #trial(model: StudioEngineModelSpec, signal: AbortSignal): Promise<void> {
    const id = model.user?.speachesId ?? (model.source.type === "speaches" ? model.source.id : null)
    if (!id) return
    const { baseUrl, apiKey } = await this.endpoint()
    try {
      if (model.kind === "audio") {
        const reply = await this.d.fetch({
          url: `${baseUrl}/v1/audio/speech`, method: "POST", signal, key: apiKey,
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: id, input: "Hello.", voice: model.voices[0]?.id, response_format: "wav" }),
          headersTimeoutMs: 180_000, bodyTimeoutMs: 180_000, maxBytes: 20 * 1024 * 1024,
        })
        if (reply.status >= 400 || !reply.body || reply.body.length < 1000) throw new Error(`status ${reply.status}`)
      } else if (model.kind === "transcript") {
        const boundary = `----gora${Date.now().toString(16)}`
        const part = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
        const body = Buffer.concat([
          Buffer.from(part("model", id) + part("response_format", "json") + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="trial.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
          silentWav(2), Buffer.from(`\r\n--${boundary}--\r\n`),
        ])
        const reply = await this.d.fetch({ url: `${baseUrl}/v1/audio/transcriptions`, method: "POST", signal, key: apiKey, headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": `multipart/form-data; boundary=${boundary}` }, body, headersTimeoutMs: 300_000, bodyTimeoutMs: 60_000, maxBytes: 4 * 1024 * 1024 })
        if (reply.status >= 400) throw new Error(`status ${reply.status}`)
      }
    } catch (error) {
      if (signal.aborted) throw error
      throw new StudioFailure("engine-unavailable", `The engine could not load this model (${error instanceof Error ? error.message.slice(0, 120) : "trial failed"}): it may not be a model speaches supports`)
    }
  }

  /** The HF download writes a second copy in `xet`; the hub folder has the real files. */
  async #dropXet(): Promise<void> { await rm(join(this.hfRoot(), "xet"), { recursive: true, force: true }) }

  protected async deleteModel(model: StudioEngineModelSpec): Promise<void> {
    if (model.user?.mode === "files") { await rm(this.modelDir(model), { recursive: true, force: true }); return }
    if (model.source.type !== "speaches") return
    let viaApi = false
    try {
      await this.ensureRunning()
      const { baseUrl, apiKey } = await this.endpoint()
      const reply = await engineJson(this.d.fetch, { url: `${baseUrl}/v1/models/${modelPath(model.source.id)}`, method: "DELETE", apiKey, headersTimeoutMs: 60_000, bodyTimeoutMs: 60_000 })
      viaApi = reply.status >= 200 && reply.status < 300
    } catch { /* the engine could not start: delete the cache folder directly */ }
    if (!viaApi) await rm(this.modelDir(model), { recursive: true, force: true })
    await this.#dropXet()
  }

  protected async smoke(signal: AbortSignal): Promise<void> {
    const record = this.needRecord()
    const { baseUrl, apiKey } = await this.endpoint()
    const ready = (kind: "audio" | "transcript") => this.spec.models.find((m) => m.kind === kind && record.models[m.id]?.state === "ready")
    const tts = ready("audio")
    const asr = ready("transcript")
    if (tts && tts.source.type === "speaches") {
      const reply = await this.d.fetch({
        url: `${baseUrl}/v1/audio/speech`, method: "POST", signal, key: apiKey,
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: tts.source.id, input: "Hello.", voice: tts.voices[0]?.id, response_format: "wav" }),
        headersTimeoutMs: 120_000, bodyTimeoutMs: 120_000, maxBytes: 20 * 1024 * 1024,
      })
      if (!reply.body || reply.body.length < 1000) throw new StudioFailure("engine-unavailable", "The speech smoke test returned no audio")
    }
    if (asr && asr.source.type === "speaches") {
      const wav = silentWav(2)
      const boundary = `----gora${Date.now().toString(16)}`
      const part = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      const body = Buffer.concat([
        Buffer.from(part("model", asr.source.id) + part("response_format", "json") + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="smoke.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
        wav, Buffer.from(`\r\n--${boundary}--\r\n`),
      ])
      await this.d.fetch({ url: `${baseUrl}/v1/audio/transcriptions`, method: "POST", signal, key: apiKey, headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": `multipart/form-data; boundary=${boundary}` }, body, headersTimeoutMs: 180_000, bodyTimeoutMs: 60_000, maxBytes: 4 * 1024 * 1024 })
    }
  }
}
