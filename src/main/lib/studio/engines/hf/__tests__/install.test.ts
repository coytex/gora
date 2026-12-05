import { createHash } from "node:crypto"
import { access, mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SPEACHES_MODELS } from "../../catalog-data"
import { hfCacheFolder } from "../../drivers/docker-speaches"
import { createStudioEngines, type StudioEnginesLocal } from "../../service"
import { baseDeps, engineSim, fakeDocker, sparseFile, tempProfile, type EngineSim, type FakeDocker } from "../../__tests__/fakes"
import { fixture } from "./helpers"

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex")
const COMMIT = "d".repeat(40)

let profile: Awaited<ReturnType<typeof tempProfile>>
let docker: FakeDocker
let sim: EngineSim
let engines: StudioEnginesLocal
/** What speaches' own download writes for a model id: set per test. */
let pulls: Record<string, (folder: string) => Promise<void>>
let blobs: Record<string, Buffer>
let docs: Record<string, unknown>
let trees: Record<string, unknown>
let hfCalls: string[]

const json = (doc: unknown, status = 200) => new Response(JSON.stringify(doc), { status })
const hfFetch = (async (input: URL | string) => {
  const url = new URL(String(input))
  hfCalls.push(url.pathname)
  const path = decodeURIComponent(url.pathname)
  const tree = /^\/api\/models\/([^/]+\/[^/]+)\/tree\/[0-9a-f]+\/(.+)$/.exec(path)
  if (tree) return json(trees[`${tree[1]}#${tree[2]}`] ?? [])
  const info = /^\/api\/models\/([^/]+\/[^/]+)(?:\/revision\/.+)?$/.exec(path)
  if (info) return docs[info[1]!] ? json(docs[info[1]!]) : json({}, 404)
  const file = /^\/([^/]+\/[^/]+)\/resolve\/[0-9a-f]+\/(.+)$/.exec(path)
  if (file && blobs[`${file[1]}#${file[2]}`]) return new Response(blobs[`${file[1]}#${file[2]}`] as unknown as BodyInit, { status: 200 })
  return new Response("?", { status: 404 })
}) as typeof fetch

async function root(): Promise<string> { return dirname(await engines.stagingDir()) }
const until = async (check: () => Promise<boolean> | boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 10)) }
  throw new Error("condition not reached")
}
const modelState = async (engineId: string, modelId: string) => (await engines.overview()).engines.find((e) => e.id === engineId)!.models.find((m) => m.id === modelId)?.state

/** The hub cache of a model as speaches would leave it. */
async function writeHub(id: string, commit: string, files: Record<string, Buffer>, lfs: string[]): Promise<void> {
  const folder = join(await root(), "speaches", "hf", "hub", hfCacheFolder(id))
  await mkdir(join(folder, "blobs"), { recursive: true })
  await mkdir(join(folder, "snapshots", commit), { recursive: true })
  await mkdir(join(folder, "refs"), { recursive: true })
  for (const [name, data] of Object.entries(files)) {
    const blob = lfs.includes(name) ? sha(data) : `git-${name}`
    await writeFile(join(folder, "blobs", blob), data)
    await symlink(join("..", "..", "blobs", blob), join(folder, "snapshots", commit, name))
  }
  await writeFile(join(folder, "refs", "main"), commit)
}

const ctDoc = (files: Record<string, Buffer>, lfs: string[]) => ({
  id: "someone/ct2-tiny", sha: COMMIT, author: "someone", gated: false, private: false, pipeline_tag: "automatic-speech-recognition", library_name: "ctranslate2",
  tags: ["ctranslate2", "license:mit"], cardData: { license: "mit" },
  siblings: Object.entries(files).map(([rfilename, data]) => ({ rfilename, size: data.length, ...(lfs.includes(rfilename) ? { lfs: { sha256: sha(data), size: data.length } } : {}) })),
})

const CT2 = { "model.bin": Buffer.alloc(4000, 9), "config.json": Buffer.from("{}"), "tokenizer.json": Buffer.from('{"t":1}') }

beforeEach(async () => {
  profile = await tempProfile()
  docker = fakeDocker()
  pulls = {}; blobs = {}; docs = {}; trees = {}; hfCalls = []
  sim = engineSim({
    onDownload: async (id) => {
      const builtin = SPEACHES_MODELS.find((m) => m.source.type === "speaches" && m.source.id === id)
      if (builtin) {
        await sparseFile(join(await root(), "speaches", "hf", "hub", hfCacheFolder(id), "blobs", "weights"), builtin.diskBytes)
        return
      }
      const pull = pulls[id]
      if (!pull) throw new Error(`unexpected pull of ${id}`)
      await pull(join(await root(), "speaches", "hf", "hub", hfCacheFolder(id)))
    },
  })
  engines = createStudioEngines({ ...baseDeps(profile.dir, docker, sim.fetch), hfFetch, hfToken: async () => null })
  await engines.install("speaches")
  await until(async () => (await engines.overview()).engines.find((e) => e.id === "speaches")!.state === "ready")
})
afterEach(async () => { engines.dispose(); vi.useRealTimers(); await profile.cleanup() })

const install = async (url: string, fitId: string, engineId = "speaches", roles = {}) => {
  const preview = await engines.hfInspect({ url, purpose: "model" })
  return { preview, done: await engines.hfInstall({ engineId, fitId, url, revision: preview.revision, roles }) }
}

describe("add a model from Hugging Face: speaches pulls a whole repo", () => {
  it("pins the commit, lets speaches download, verifies the checksum, runs a trial and lists the model like a built-in", async () => {
    docs["someone/ct2-tiny"] = ctDoc(CT2, ["model.bin"])
    pulls["someone/ct2-tiny"] = async (folder) => { void folder; await writeHub("someone/ct2-tiny", COMMIT, CT2, ["model.bin"]) }
    const { preview, done } = await install("https://huggingface.co/someone/ct2-tiny", "speaches:whisper-ct2")
    expect(preview.fits[0]).toMatchObject({ mode: "speaches-pull", plan: { ok: true } })
    expect(done).toEqual({ engineId: "speaches", modelId: "someone/ct2-tiny" })
    await until(async () => (await modelState("speaches", "someone/ct2-tiny")) === "ready")
    expect(sim.requests.some((r) => r.method === "POST" && r.path === "/v1/models/someone/ct2-tiny")).toBe(true)
    expect(sim.requests.filter((r) => r.path === "/v1/audio/transcriptions").some((r) => r.body.includes("someone/ct2-tiny"))).toBe(true)
    const listed = await engines.models("transcript", "server")
    expect(listed.find((m) => m.id === "speaches/someone/ct2-tiny")).toMatchObject({ provider: "local-server", free: true, label: expect.stringContaining("Ct2 Tiny"), local: { engine: "speaches", license: "mit", commercialOk: true } })
    const spec = (await engines.overview()).specs.find((s) => s.id === "speaches")!.models.find((m) => m.id === "someone/ct2-tiny")!
    expect(spec.user).toMatchObject({ repo: "someone/ct2-tiny", revision: COMMIT, mode: "speaches-pull", verified: true })
    // removable: the model and its record are gone
    await engines.removeModel("speaches", "someone/ct2-tiny")
    expect((await engines.models("transcript", "server")).some((m) => m.id === "speaches/someone/ct2-tiny")).toBe(false)
    expect((await engines.overview()).specs.find((s) => s.id === "speaches")!.models.some((m) => m.id === "someone/ct2-tiny")).toBe(false)
  })

  it("a repo that moved after the preview is not installed", async () => {
    docs["someone/ct2-tiny"] = ctDoc(CT2, ["model.bin"])
    pulls["someone/ct2-tiny"] = async () => { await writeHub("someone/ct2-tiny", "e".repeat(40), CT2, ["model.bin"]) }
    await install("someone/ct2-tiny", "speaches:whisper-ct2")
    await until(async () => (await modelState("speaches", "someone/ct2-tiny")) === "error")
    const overview = await engines.overview()
    expect(overview.engines.find((e) => e.id === "speaches")!.models.find((m) => m.id === "someone/ct2-tiny")!.error).toContain("changed after the preview")
    await expect(access(join(await root(), "speaches", "hf", "hub", hfCacheFolder("someone/ct2-tiny")))).rejects.toThrow()
    expect((await engines.models("transcript", "server")).some((m) => m.id === "speaches/someone/ct2-tiny")).toBe(false)
    await engines.removeModel("speaches", "someone/ct2-tiny")
  })

  it("a file whose sha256 differs from the Hub's is deleted and the model is an error", async () => {
    docs["someone/ct2-tiny"] = ctDoc(CT2, ["model.bin"])
    pulls["someone/ct2-tiny"] = async () => {
      const folder = join(await root(), "speaches", "hf", "hub", hfCacheFolder("someone/ct2-tiny"))
      await writeHub("someone/ct2-tiny", COMMIT, CT2, ["model.bin"])
      await writeFile(join(folder, "blobs", sha(CT2["model.bin"])), Buffer.alloc(4000, 1))
    }
    await install("someone/ct2-tiny", "speaches:whisper-ct2")
    await until(async () => (await modelState("speaches", "someone/ct2-tiny")) === "error")
    const error = (await engines.overview()).engines.find((e) => e.id === "speaches")!.models.find((m) => m.id === "someone/ct2-tiny")!.error
    expect(error).toContain("sha256")
    await expect(access(join(await root(), "speaches", "hf", "hub", hfCacheFolder("someone/ct2-tiny")))).rejects.toThrow()
  })

  it("is refused before anything downloads when the plan fails (engine memory, duplicate)", async () => {
    docs["someone/ct2-tiny"] = ctDoc(CT2, ["model.bin"])
    pulls["someone/ct2-tiny"] = async () => { await writeHub("someone/ct2-tiny", COMMIT, CT2, ["model.bin"]) }
    await install("someone/ct2-tiny", "speaches:whisper-ct2")
    await until(async () => (await modelState("speaches", "someone/ct2-tiny")) === "ready")
    await expect(install("someone/ct2-tiny", "speaches:whisper-ct2")).rejects.toMatchObject({ code: "bad-request", message: expect.stringContaining("studioHf.alreadyAdded") })
    // an engine that is not installed
    docs["me/draw"] = { ...fixture("info-flux2-klein-gguf.json"), id: "me/draw" }
    const preview = await engines.hfInspect({ url: "me/draw", purpose: "model" })
    expect(preview.fits[0]).toMatchObject({ engineId: "sdcpp", engineInstalled: false })
    await expect(engines.hfInstall({ engineId: "sdcpp", fitId: "sdcpp:flux2-klein", url: "me/draw", revision: preview.revision, roles: {} })).rejects.toMatchObject({ code: "engine-not-installed" })
  })
})

describe("add a model from Hugging Face: Gora downloads a voice out of a multi-voice repo", () => {
  it("lays the verified files out as speaches reads them, under a gora-user id, and checks it with a real call", async () => {
    const onnx = Buffer.alloc(3000, 5)
    const cfg = Buffer.from(JSON.stringify({ language: { code: "ru_RU", family: "ru" }, dataset: "tiny", num_speakers: 1 }))
    const dir = "ru/ru_RU/tiny/medium"
    docs["rhasspy/piper-voices"] = { ...fixture("info-piper-voices.json"), siblings: [] }
    trees[`rhasspy/piper-voices#${dir}`] = [
      { type: "file", path: `${dir}/ru_RU-tiny-medium.onnx`, size: onnx.length, lfs: { oid: sha(onnx), size: onnx.length } },
      { type: "file", path: `${dir}/ru_RU-tiny-medium.onnx.json`, size: cfg.length },
    ]
    blobs[`rhasspy/piper-voices#${dir}/ru_RU-tiny-medium.onnx`] = onnx
    blobs[`rhasspy/piper-voices#${dir}/ru_RU-tiny-medium.onnx.json`] = cfg
    const url = `https://huggingface.co/rhasspy/piper-voices/tree/main/${dir}`
    const { preview } = await install(url, "speaches:piper")
    expect(preview.fits[0]).toMatchObject({ mode: "files", languages: ["ru"], plan: { ok: true, modelId: "gora-user/piper-ru_RU-tiny-medium" } })
    const id = "gora-user/piper-ru_RU-tiny-medium"
    await until(async () => (await modelState("speaches", id)) === "ready")
    const folder = join(await root(), "speaches", "hf", "hub", hfCacheFolder(id))
    expect((await readFile(join(folder, "snapshots", preview.revision, "model.onnx"))).equals(onnx)).toBe(true)
    expect(await readFile(join(folder, "snapshots", preview.revision, "config.json"), "utf8")).toBe(cfg.toString())
    expect(await readFile(join(folder, "refs", "main"), "utf8")).toBe(preview.revision)
    // no speaches pull: the engine only got the trial call
    expect(sim.requests.some((r) => r.method === "POST" && r.path.startsWith("/v1/models/gora-user"))).toBe(false)
    expect(sim.requests.some((r) => r.path === "/v1/audio/speech" && JSON.parse(r.body).model === id && JSON.parse(r.body).voice === "tiny")).toBe(true)
    const listed = await engines.models("audio", "server")
    expect(listed.find((m) => m.id === `speaches/${id}`)).toMatchObject({ audioKind: "speech", languages: ["ru"], voices: [{ id: "tiny" }] })
    await engines.removeModel("speaches", id)
    await expect(access(folder)).rejects.toThrow()
    expect((await engines.overview()).specs.find((s) => s.id === "speaches")!.models.some((m) => m.id === id)).toBe(false)
  })

  it("a trial that fails removes the files and says the engine could not load the model", async () => {
    const onnx = Buffer.alloc(3000, 5)
    docs["me/piper-bad"] = { id: "me/piper-bad", sha: COMMIT, author: "me", gated: false, tags: ["onnx", "license:mit"], cardData: { license: "mit" }, siblings: [
      { rfilename: "model.onnx", size: onnx.length, lfs: { sha256: sha(onnx), size: onnx.length } }, { rfilename: "config.json", size: 2 } ] }
    blobs["me/piper-bad#model.onnx"] = onnx
    blobs["me/piper-bad#config.json"] = Buffer.from("{}")
    sim.routes.push({ match: (_m, path) => path === "/v1/audio/speech", reply: () => ({ status: 500, body: Buffer.from("boom") }) })
    // a revision other than main is downloaded by Gora itself
    const preview = await engines.hfInspect({ url: "https://huggingface.co/me/piper-bad/tree/refs%2Fpr%2F1", purpose: "model" })
    expect(preview.fits[0]).toMatchObject({ mode: "files" })
    await engines.hfInstall({ engineId: "speaches", fitId: "speaches:piper", url: "https://huggingface.co/me/piper-bad/tree/refs%2Fpr%2F1", revision: preview.revision, roles: {} })
    const id = "gora-user/piper-bad"
    await until(async () => (await modelState("speaches", id)) === "error")
    expect((await engines.overview()).engines.find((e) => e.id === "speaches")!.models.find((m) => m.id === id)!.error).toContain("could not load this model")
    await expect(access(join(await root(), "speaches", "hf", "hub", hfCacheFolder(id)))).rejects.toThrow()
  })

  it("sends the token to the Hub for a gated repo and keeps it out of everything the owner sees", async () => {
    const secret = "hf_SECRET_TOKEN_98765"
    engines.dispose()
    const seen: Array<string | null> = []
    const spyFetch = (async (input: URL | string, init?: RequestInit) => { seen.push((init?.headers as Record<string, string> | undefined)?.Authorization ?? null); return hfFetch(input, init) }) as typeof fetch
    engines = createStudioEngines({ ...baseDeps(profile.dir, docker, sim.fetch), hfFetch: spyFetch, hfToken: async () => secret })
    docs["gate/model"] = { ...fixture("info-gated-flux1-dev.json"), id: "gate/model" }
    const preview = await engines.hfInspect({ url: "gate/model", purpose: "model" })
    expect(preview).toMatchObject({ gated: "auto", needsToken: true, tokenSet: true })
    expect(seen.every((a) => a === `Bearer ${secret}`)).toBe(true)
    expect(JSON.stringify(preview) + JSON.stringify(await engines.overview())).not.toContain(secret)
  })
})
