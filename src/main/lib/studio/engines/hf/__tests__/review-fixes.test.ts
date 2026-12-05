import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SPEACHES_MODELS } from "../../catalog-data"
import { hfCacheFolder } from "../../drivers/docker-speaches"
import { createStudioEngines, type StudioEnginesLocal } from "../../service"
import { baseDeps, engineSim, fakeDocker, GiB, roomyHost, sparseFile, tempProfile, type FakeDocker } from "../../__tests__/fakes"
import type { HfFileInfo, HfRepoInfo } from "../api"
import { placeInHubCache, speachesModelCard } from "../download"
import { classify } from "../rules"
import { classifyInput, infoFrom } from "./helpers"

const MiB = 1024 ** 2
const COMMIT = "c".repeat(40)
const file = (path: string, bytes: number): HfFileInfo => ({ path, bytes, sha256: "a".repeat(64), lfs: true })
const repoInfo = (over: Partial<HfRepoInfo>): HfRepoInfo => ({
  repo: "x/y", sha: COMMIT, author: "x", private: false, gated: "no", license: "mit", licenseName: null, pipelineTag: null, library: null, tags: [], files: [], truncated: false, ...over,
})
const fits = async (info: HfRepoInfo, over = {}) => (await classify(classifyInput(info, over))).fits

describe("speaches pull is only chosen when speaches can really do it", () => {
  it("never pulls a truncated listing: the cut files would escape every check", async () => {
    const info = infoFrom("info-whisper-ct2.json", "someone/faster-whisper-small", { truncated: true })
    const [fit] = await fits(info)
    expect(fit).toMatchObject({ mode: "files", verified: false, speachesId: "gora-user/whisper-faster-whisper-small" })
    expect(fit!.pullFiles).toEqual([])
  })

  it("pulls only for a link without a revision or on main; a commit-pinned link is downloaded by Gora at that commit", async () => {
    const info = infoFrom("info-whisper-ct2.json", "someone/faster-whisper-small")
    expect((await fits(info))[0]!.mode).toBe("speaches-pull")
    expect((await fits(info, { requestedRevision: "main" }))[0]!.mode).toBe("speaches-pull")
    for (const rev of [info.sha, "3b1f5a9dc3ab", "refs/pr/3"]) expect((await fits(info, { requestedRevision: rev }))[0]!.mode, rev).toBe("files")
    const kokoro = infoFrom("info-kokoro-onnx.json", "someone/Kokoro-82M-v1.0-ONNX")
    expect((await fits(kokoro))[0]!.mode).toBe("speaches-pull")
    expect((await fits(kokoro, { requestedRevision: kokoro.sha }))[0]!.mode).toBe("files")
  })

  it("a repo without the library and task tags speaches reads is laid out by Gora (with a card), never marked as pulled and verified", async () => {
    const bare = infoFrom("info-whisper-ct2.json", "someone/faster-whisper-small", { tags: ["license:mit"], library: null, pipelineTag: null })
    const [whisper] = await fits(bare)
    expect(whisper).toMatchObject({ mode: "files", verified: false })
    expect(whisper!.warnings.map((w) => w.key)).toContain("studioHf.warn.speachesCard")
    const noLibrary = infoFrom("info-whisper-ct2.json", "someone/faster-whisper-small", { library: null, tags: ["automatic-speech-recognition"] })
    expect((await fits(noLibrary))[0]!.mode).toBe("files")

    const kokoroBare = infoFrom("info-kokoro-onnx.json", "someone/kokoro-mine", { tags: ["onnx"] })
    const [kokoro] = await fits(kokoroBare)
    expect(kokoro).toMatchObject({ mode: "files", verified: false })
    expect(kokoro!.warnings.map((w) => w.key)).toContain("studioHf.warn.speachesCard")

    const piper = repoInfo({ repo: "me/piper-mine", files: [file("model.onnx", 5 * MiB), { path: "config.json", bytes: 400, sha256: null, lfs: false }], tags: ["onnx"] })
    const [voice] = await fits(piper)
    expect(voice).toMatchObject({ fitId: "speaches:piper", mode: "files", verified: false })
    const tagged = await fits({ ...piper, tags: ["onnx", "piper", "speaches"] })
    expect(tagged[0]).toMatchObject({ mode: "speaches-pull", verified: true })
  })

  it("a built-in repo is still refused as built in when its card is incomplete", async () => {
    const info = infoFrom("info-whisper-ct2.json", "Systran/faster-whisper-small", { tags: [], library: null, pipelineTag: null })
    const result = await classify(classifyInput(info))
    expect(result.fits).toEqual([])
    expect(result.refusals[0]).toMatchObject({ key: "studioHf.refuse.alreadyBuiltIn" })
  })

  it("writes a model card with the expected tags next to the files it lays out", async () => {
    expect(speachesModelCard("speaches:whisper-ct2")).toMatch(/^---\nlibrary_name: ctranslate2\npipeline_tag: automatic-speech-recognition\ntags:\n {2}- ctranslate2\n {2}- automatic-speech-recognition\n---\n$/)
    expect(speachesModelCard("speaches:piper")).toContain("  - piper\n  - speaches\n")
    expect(speachesModelCard("speaches:kokoro")).toContain("  - kokoro\n")
    expect(speachesModelCard("sdcpp:sdxl")).toBeNull()
    const data = Buffer.alloc(3000, 7)
    const dir = join(tmpdir(), `hf-card-${process.pid}-${Date.now()}`)
    const folder = join(dir, "hub", "models--gora-user--w")
    const server = (async () => new Response(data as unknown as BodyInit, { status: 200 })) as typeof fetch
    const card = speachesModelCard("speaches:whisper-ct2")!
    try {
      await placeInHubCache({
        folder, commit: COMMIT, token: null, fetch: server, signal: new AbortController().signal, report: () => undefined, card,
        jobs: [{ ref: { repo: "a/b", revision: COMMIT, path: "model.bin", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") }, dest: "model.bin" }],
      })
      expect(await readFile(join(folder, "snapshots", COMMIT, "README.md"), "utf8")).toBe(card)
    } finally { await (await import("node:fs/promises")).rm(dir, { recursive: true, force: true }) }
  })
})

describe("the sd.cpp architecture matcher", () => {
  const sdFit = async (repo: string, tags: string[], files: HfFileInfo[], pipelineTag: string | null = "text-to-image") => {
    const [fit] = (await fits(repoInfo({ repo, tags, pipelineTag, files }))).filter((f) => f.engineId === "sdcpp")
    return fit
  }
  const big = (name: string) => file(name, 6 * GiB)

  it("FLUX.1 names get the FLUX.1 recipe", async () => {
    for (const [repo, name] of [["city96/FLUX.1-dev-gguf", "flux1-dev-Q4_0.gguf"], ["x/flux-dev-gguf", "flux-dev-Q4_0.gguf"], ["x/models", "flux1-schnell-Q4_0.gguf"], ["x/FLUX.1-Krea-dev-GGUF", "flux1-krea-dev-Q4_K_S.gguf"]] as const) {
      expect((await sdFit(repo, ["gguf", "flux"], [big(name), file("ae.safetensors", 300 * MiB)]))!.arch!.id, repo).toBe("flux1")
    }
  })

  it("FLUX.2 [dev] is its own row, Klein stays verified, and a bare flux tag is not enough for FLUX.1", async () => {
    const dev = await sdFit("someone/FLUX.2-dev-GGUF", ["gguf", "flux", "text-to-image"], [big("flux2-dev-Q4_K_M.gguf"), file("flux2-vae.safetensors", 300 * MiB)])
    expect(dev!.arch!.id).toBe("flux2")
    expect(dev!.verified).toBe(false)
    expect(dev!.slots.map((s) => s.role)).toEqual(["diffusion-model", "vae", "llm"])
    const klein = await sdFit("x/FLUX.2-klein-4B-GGUF", ["gguf", "flux"], [big("flux-2-klein-4b-Q8_0.gguf")])
    expect(klein!.arch!.id).toBe("flux2-klein")
  })

  it("Chroma and other flux-tagged repos fall back to the generic checkpoint with the unknown-architecture warning", async () => {
    for (const [repo, name] of [["silveroxides/Chroma1-HD-GGUF", "chroma1-hd-Q8_0.gguf"], ["x/bar", "bar-Q4_0.gguf"]] as const) {
      const fit = await sdFit(repo, ["gguf", "flux", "text-to-image", "image-generation"], [big(name)])
      expect(fit!.arch!.id, repo).toBe("checkpoint")
      expect(fit!.warnings.map((w) => w.key)).toContain("studioHf.warn.unknownArch")
    }
  })

  it("the other files and tags of a repo do not decide: a model in a repo that also ships a flux file is read by its own name", async () => {
    const fit = await sdFit("x/my-sdxl-pack", ["gguf", "flux"], [big("my-sdxl-Q4_0.gguf"), file("clip_l_flux.safetensors", 300 * MiB)])
    expect(fit!.arch!.id).toBe("sdxl")
  })

  it("the SDXL diffusers pipeline tag still names SDXL when the repo name does not", async () => {
    const fit = await sdFit("x/anime-model", ["diffusers", "diffusers:StableDiffusionXLPipeline"], [file("anime.safetensors", 6 * GiB)])
    expect(fit!.arch!.id).toBe("sdxl")
  })
})

describe("parallel installs share one disk budget", () => {
  let profile: Awaited<ReturnType<typeof tempProfile>>
  let docker: FakeDocker
  let engines: StudioEnginesLocal
  let release: () => void
  let gate: Promise<void>
  const docs: Record<string, unknown> = {}

  const doc = (repo: string) => ({
    id: repo, sha: COMMIT, author: "me", gated: false, private: false, pipeline_tag: "automatic-speech-recognition", library_name: "ctranslate2", tags: ["ctranslate2", "license:mit"],
    siblings: [
      { rfilename: "model.bin", size: 3 * GiB, lfs: { sha256: "b".repeat(64), size: 3 * GiB } }, { rfilename: "config.json", size: 2 }, { rfilename: "tokenizer.json", size: 2 },
    ],
  })
  const hfFetch = (async (input: URL | string) => {
    const url = new URL(String(input))
    const path = decodeURIComponent(url.pathname)
    const info = /^\/api\/models\/([^/]+\/[^/]+)(?:\/revision\/.+)?$/.exec(path)
    if (info) return docs[info[1]!] ? new Response(JSON.stringify(docs[info[1]!]), { status: 200 }) : new Response("{}", { status: 404 })
    await gate
    return new Response("?", { status: 404 })
  }) as typeof fetch
  const until = async (check: () => Promise<boolean> | boolean, ms = 4000) => {
    const end = Date.now() + ms
    while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 10)) }
    throw new Error("condition not reached")
  }

  beforeEach(async () => {
    profile = await tempProfile()
    docker = fakeDocker()
    gate = new Promise<void>((resolve) => { release = resolve })
    docs["me/ct2-one"] = doc("me/ct2-one")
    docs["me/ct2-two"] = doc("me/ct2-two")
    // 54 GiB free: one 3 GiB model leaves 51 (margin 50), two would leave 48.
    const sim = engineSim({
      onDownload: async (id) => {
        const spec = SPEACHES_MODELS.find((m) => m.source.type === "speaches" && m.source.id === id)!
        await sparseFile(join(dirname(await engines.stagingDir()), "speaches", "hf", "hub", hfCacheFolder(id), "blobs", "weights"), spec.diskBytes)
      },
    })
    engines = createStudioEngines({ ...baseDeps(profile.dir, docker, sim.fetch, { host: roomyHost({ free: 54 * GiB }) }), hfFetch, hfToken: async () => null })
    await engines.install("speaches")
    await until(async () => (await engines.overview()).engines.find((e) => e.id === "speaches")!.state === "ready")
  })
  afterEach(async () => { release(); engines.dispose(); vi.useRealTimers(); await profile.cleanup() })

  // A commit-pinned link is downloaded by Gora itself (files mode), so the first install stays in flight on the gate.
  const start = async (repo: string) => {
    const url = `https://huggingface.co/${repo}/tree/${COMMIT}`
    const preview = await engines.hfInspect({ url, purpose: "model" })
    expect(preview.fits[0]).toMatchObject({ mode: "files" })
    return { preview, run: () => engines.hfInstall({ engineId: "speaches", fitId: "speaches:whisper-ct2", url, revision: preview.revision, roles: {} }) }
  }

  it("the second install is refused while the first has not written its bytes, and fits again once the first is over", async () => {
    const one = await start("me/ct2-one")
    const two = await start("me/ct2-two")
    expect(one.preview.fits[0]!.plan.ok).toBe(true)
    expect(two.preview.fits[0]!.plan.ok).toBe(true)
    await one.run()
    // the plan of the second model now counts the first one's reservation
    expect((await engines.hfPlan({ engineId: "speaches", fitId: "speaches:whisper-ct2", url: `https://huggingface.co/me/ct2-two/tree/${COMMIT}`, revision: COMMIT, roles: {} })).reasons.map((r) => r.key)).toContain("studio.engines.preflight.noDisk")
    await expect(two.run()).rejects.toMatchObject({ code: "engine-unavailable" })
    // the host figures of the overview stay the plain ones
    expect((await engines.overview()).host.diskFreeBytes).toBe(54 * GiB)
    // the first install ends (cancelled): its reservation goes with it
    const cancelling = engines.cancelInstall("speaches")
    release()
    await cancelling
    await two.run()
    await until(async () => (await engines.overview()).engines.find((e) => e.id === "speaches")!.models.some((m) => m.id === "gora-user/whisper-ct2-two"))
  })

  it("two installs started at the same moment cannot both take the last free bytes", async () => {
    const one = await start("me/ct2-one")
    const two = await start("me/ct2-two")
    const results = await Promise.allSettled([one.run(), two.run()])
    expect(results.filter((r) => r.status === "fulfilled").length).toBeLessThanOrEqual(1)
    release()
    void dirname
  })
})
