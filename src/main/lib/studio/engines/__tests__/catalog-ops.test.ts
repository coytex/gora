import { describe, expect, it } from "vitest"
import { SDCPP_MODELS, SDCPP_RUNS, SERVER_ENGINE_SPECS, SPEACHES_IMAGE, SPEACHES_MODELS } from "../catalog-data"
import { buildNginxConf, buildNginxKeyInclude, buildProxyRunArgs } from "../drivers/auth-proxy"
import { silentWav } from "../drivers/docker-speaches"
import { createDockerOps, parseInspect, PullTracker } from "../docker-ops"
import { imageSize, localModelId, parseLocalModelId, toStudioModel } from "../models"
import { buildEngineRun } from "../run-args"
import { resolveHfUrl } from "../../../local-models/download"

describe("engine catalogue data", () => {
  it("pins speaches by digest and every downloadable file by sha256", () => {
    expect(SPEACHES_IMAGE.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    for (const model of SDCPP_MODELS) {
      if (model.source.type !== "hf") throw new Error("expected hf")
      for (const file of model.source.files) {
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(file.revision).toMatch(/^[0-9a-f]{12}$/)
        expect(file.bytes).toBeGreaterThan(1e8)
      }
      expect(model.diskBytes).toBe(model.source.files.reduce((s, f) => s + f.bytes, 0))
      expect(Object.keys(SDCPP_RUNS[model.id]!.layout).sort()).toEqual(model.source.files.map((f) => f.path.split("/").pop()!).sort())
    }
  })

  it("marks licences as the spike read them: denis and dmitri are the commercial-safe Russian voices", () => {
    const byId = (id: string) => SPEACHES_MODELS.find((m) => m.id.endsWith(id))!
    expect(byId("ru_RU-denis-medium")).toMatchObject({ license: "CC0", commercialOk: true, tier: "default" })
    expect(byId("ru_RU-dmitri-medium")).toMatchObject({ license: "CC0", commercialOk: true })
    expect(byId("ru_RU-irina-medium").commercialOk).toBe(false)
    expect(byId("ru_RU-ruslan-medium").commercialOk).toBe(false)
    expect(byId("en_US-ryan-medium").commercialOk).toBe(false)
    expect(byId("en_US-lessac-medium").commercialOk).toBe(false)
    expect(byId("Kokoro-82M-v1.0-ONNX")).toMatchObject({ license: "Apache-2.0", commercialOk: true, languages: ["en"], tier: "experimental" })
    // No non-commercial model is ever a default.
    for (const spec of SERVER_ENGINE_SPECS) for (const m of spec.models) if (m.tier === "default") expect(m.commercialOk).not.toBe(false)
  })

  it("transcription defaults to 4 threads and the turbo model; images to the FLUX klein Q4_0 recipe", () => {
    const speaches = SERVER_ENGINE_SPECS.find((s) => s.id === "speaches")!
    expect(speaches.defaults).toMatchObject({ threads: 4, memoryBytes: 8 * 1024 ** 3, idleStopSec: 900 })
    expect(speaches.models.filter((m) => m.tier === "default" && m.kind === "transcript").map((m) => m.id)).toEqual(["deepdml/faster-whisper-large-v3-turbo-ct2"])
    const sd = SERVER_ENGINE_SPECS.find((s) => s.id === "sdcpp")!
    expect(sd).toMatchObject({ lane: "heavy", defaults: { memoryBytes: 12 * 1024 ** 3, threads: 8, idleStopSec: 600 } })
    expect(sd.models[0]!.id).toBe("flux2-klein-4b-q4_0")
  })
})

describe("model mapping", () => {
  it("maps a spec to a free local catalog entry with the engine's figures", () => {
    const speaches = SERVER_ENGINE_SPECS.find((s) => s.id === "speaches")!
    const turbo = toStudioModel(speaches, speaches.models[0]!)
    expect(turbo).toMatchObject({
      provider: "local-server", id: "speaches/deepdml/faster-whisper-large-v3-turbo-ct2", kind: "transcript", free: true, price: { unit: "free", usd: 0 },
      audioInput: "required", timestamps: ["segments", "words"], maxInputSeconds: 1800, local: { engine: "speaches", lane: "light", license: "MIT", commercialOk: true, measured: true },
    })
    expect(turbo.local!.expectedSeconds).toBeGreaterThan(5)
    const kokoro = toStudioModel(speaches, speaches.models.find((m) => m.id.includes("Kokoro"))!)
    expect(kokoro).toMatchObject({ kind: "audio", audioKind: "speech", textMax: 2000, languages: ["en"], formats: ["mp3", "wav", "ogg", "flac"] })
    const sd = SERVER_ENGINE_SPECS.find((s) => s.id === "sdcpp")!
    expect(toStudioModel(sd, sd.models[0]!)).toMatchObject({ kind: "image", resolutions: ["512", "768", "1024"], maxCount: 1, local: { lane: "heavy", expectedSeconds: 163 } })
    expect(toStudioModel(sd, sd.models[1]!).resolutions).toEqual(["512", "768"])
  })

  it("splits `<engine>/<model>` ids (the model id may contain slashes) and sizes images from a ratio", () => {
    expect(localModelId("speaches", "Systran/faster-whisper-base")).toBe("speaches/Systran/faster-whisper-base")
    expect(parseLocalModelId("speaches/Systran/faster-whisper-base")).toEqual({ engineId: "speaches", modelId: "Systran/faster-whisper-base" })
    expect(parseLocalModelId("nothing")).toBeNull()
    expect(imageSize("1:1", 512)).toEqual({ width: 512, height: 512 })
    expect(imageSize("16:9", 768)).toEqual({ width: 768, height: 448 })
    expect(imageSize("9:16", 1024)).toEqual({ width: 576, height: 1024 })
    expect(imageSize(undefined, 512)).toEqual({ width: 512, height: 512 })
  })
})

describe("pinned downloads", () => {
  it("builds huggingface.co URLs at a pinned revision for any model file, and nothing else", () => {
    expect(resolveHfUrl("Comfy-Org/flux2-klein-4B", "split_files/vae/flux2-vae.safetensors", "5b3abca5c0dc")).toBe("https://huggingface.co/Comfy-Org/flux2-klein-4B/resolve/5b3abca5c0dc/split_files/vae/flux2-vae.safetensors")
    expect(resolveHfUrl("a/b", "m.gguf")).toBe("https://huggingface.co/a/b/resolve/main/m.gguf")
    expect(() => resolveHfUrl("a/b", "../m.gguf")).toThrow()
    expect(() => resolveHfUrl("a/b", "run.sh")).toThrow()
    expect(() => resolveHfUrl("../b", "m.gguf")).toThrow()
    expect(() => resolveHfUrl("a/b", "m.gguf", "main/../x")).toThrow()
  })
})

describe("docker helpers", () => {
  it("reads the safety fields out of docker inspect", () => {
    const info = parseInspect([{ Name: "/gora-se-x", State: { Running: true, OOMKilled: true, ExitCode: 137 }, Config: { Image: "i", Labels: { a: "b" }, User: "0:0", Env: ["X=1"] }, HostConfig: { Memory: 5, MemorySwap: 5, NanoCpus: 4e9, CpuShares: 256, PidsLimit: 512, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Binds: ["/a:/b:ro"], PortBindings: { "8000/tcp": [{ HostIp: "172.21.0.1", HostPort: "20999" }] }, ReadonlyRootfs: false, RestartPolicy: { Name: "no" } } }])
    expect(info).toMatchObject({ name: "gora-se-x", running: true, oomKilled: true, exitCode: 137, memory: 5, nanoCpus: 4e9, capDrop: ["ALL"], ports: { "8000/tcp": [{ ip: "172.21.0.1", port: 20999 }] }, restartPolicy: "no" })
    expect(parseInspect(null)).toBeNull()
  })

  it("inspect returns null for a missing container and cgroupCpu reads the daemon's cpu support", async () => {
    const ops = createDockerOps(async (args) => {
      if (args[0] === "inspect") throw new Error("Error: No such object: x")
      return { stdout: JSON.stringify({ CpuCfsPeriod: true, CpuCfsQuota: false }), stderr: "" }
    }, async () => undefined)
    expect(await ops.inspect("x")).toBeNull()
    expect(await ops.cgroupCpu()).toBe(false)
    const yes = createDockerOps(async () => ({ stdout: JSON.stringify({ CpuCfsPeriod: true, CpuCfsQuota: true }), stderr: "" }), async () => undefined)
    expect(await yes.cgroupCpu()).toBe(true)
  })

  it("tracks pull progress from layer lines", () => {
    const t = new PullTracker()
    expect(t.fraction()).toBeNull()
    t.feed("aaaaaaaaaaaa: Pulling fs layer")
    t.feed("bbbbbbbbbbbb: Pulling fs layer")
    expect(t.fraction()).toBe(0)
    t.feed("aaaaaaaaaaaa: Pull complete")
    expect(t.fraction()).toBe(0.5)
    t.feed("bbbbbbbbbbbb: Downloading  1MB/2MB")
    expect(t.fraction()).toBeCloseTo(0.75, 2)
    t.feed("bbbbbbbbbbbb: Already exists")
    expect(t.fraction()).toBe(1)
  })

  it("makes a valid silent WAV for the transcription smoke test", () => {
    const wav = silentWav(2)
    expect(wav.subarray(0, 4).toString()).toBe("RIFF")
    expect(wav.length).toBe(44 + 2 * 16000 * 2)
    expect(wav.readUInt32LE(24)).toBe(16000)
  })
})

describe("auth proxy (unused in wave 1)", () => {
  it("builds a 401-unless-bearer nginx config, a key include and a locked-down proxy argv", () => {
    expect(buildNginxConf(8000)).toContain('if ($http_authorization != "Bearer $gora_key") { return 401; }')
    expect(buildNginxConf(8000)).toContain("proxy_pass http://127.0.0.1:8000;")
    expect(buildNginxKeyInclude("a".repeat(64))).toBe(`set $gora_key "${"a".repeat(64)}";\n`)
    expect(() => buildNginxKeyInclude('x"; evil')).toThrow()
    const args = buildProxyRunArgs({ name: "gora-se-p", engineContainer: "gora-se-x", root: "/p/studio-engines", confFile: "/p/studio-engines/x/nginx.conf", keyIncludeFile: "/p/studio-engines/x/secret/key.conf", envLabel: "prod", engineId: "x" })
    expect(args).toEqual(expect.arrayContaining(["--network", "container:gora-se-x", "--cap-drop", "ALL", "--read-only"]))
    expect(args).not.toContain("-p")
    expect(() => buildProxyRunArgs({ name: "n", engineContainer: "c", root: "/p/studio-engines", confFile: "/srv/models/x", keyIncludeFile: "/p/studio-engines/k", envLabel: "prod", engineId: "x" })).toThrow()
    // and the engine run helper still refuses to put a key in env
    expect(() => buildEngineRun({ engineId: "x", env: "prod", image: "i", memoryBytes: 1 << 30, threads: 1, cgroupCpu: false, bindAddress: "172.21.0.1", port: 20000, innerPort: 1, root: "/p/studio-engines", mounts: [], keyFile: "/p/studio-engines/x/secret/key", readOnlyRoot: false, envVars: { API_KEY: "k" }, command: [] })).toThrow()
  })
})
