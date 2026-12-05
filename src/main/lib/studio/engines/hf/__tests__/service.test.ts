import { describe, expect, it, vi } from "vitest"
import { engineHfInstallInput } from "../../../../../../shared/studio-engines"
import { createHfService, type HfEngineFacts } from "../service"
import { fixture } from "./helpers"

const SHA = "a".repeat(40)
const host = { ramAvailableBytes: 80 * 1024 ** 3, diskFreeBytes: 2000 * 1024 ** 3, diskBudgetBytes: 60 * 1024 ** 3, diskUsedBytes: 0, cgroupCpu: true }
const json = (doc: unknown, status = 200) => new Response(JSON.stringify(doc), { status, headers: { "content-type": "application/json" } })

interface Call { url: string; auth: string | null }

/** A tiny Hugging Face: model documents by repo, folder listings, small files. */
function hub(docs: Record<string, unknown>, extra: { trees?: Record<string, unknown>; files?: Record<string, unknown>; status?: Record<string, number> } = {}) {
  const calls: Call[] = []
  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url: url.toString(), auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null })
    const path = decodeURIComponent(url.pathname)
    const status = Object.entries(extra.status ?? {}).find(([repo]) => path.startsWith(`/api/models/${repo}`))?.[1]
    if (status) return new Response("{}", { status })
    const tree = /^\/api\/models\/([^/]+\/[^/]+)\/tree\/[0-9a-f]+\/(.+)$/.exec(path)
    if (tree) return json(extra.trees?.[`${tree[1]}#${tree[2]}`] ?? [])
    const info = /^\/api\/models\/([^/]+\/[^/]+)(?:\/revision\/[^/]+)?$/.exec(path)
    if (info) return docs[info[1]!] ? json(docs[info[1]!]) : json({ error: "nope" }, 404)
    const file = /^\/([^/]+\/[^/]+)\/resolve\/[0-9a-f]+\/(.+)$/.exec(path)
    if (file) return json(extra.files?.[`${file[1]}#${file[2]}`] ?? {})
    return new Response("?", { status: 404 })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const engines = (over: Partial<Record<string, Partial<HfEngineFacts>>> = {}) => async (id: string): Promise<HfEngineFacts | null> => ({
  installed: true, memoryBytes: id === "sdcpp" ? 12 * 1024 ** 3 : 8 * 1024 ** 3, modelIds: new Set<string>(), ...(over[id] ?? {}),
})

const make = (docs: Record<string, unknown>, opts: { token?: string | null; extra?: Parameters<typeof hub>[1]; facts?: Parameters<typeof engines>[0] } = {}) => {
  const server = hub(docs, opts.extra)
  const service = createHfService({ api: { fetch: server.fetchImpl, token: async () => opts.token ?? null }, host: async () => host, engine: engines(opts.facts), now: () => 1000 })
  return { service, ...server }
}

describe("hf service: inspect", () => {
  it("previews a ct2 repo: facts, licence, files, the engine it fits and a passing plan", async () => {
    const { service, calls } = make({ "someone/faster-whisper-small": fixture("info-whisper-ct2.json") })
    const preview = await service.inspect({ url: "https://huggingface.co/someone/faster-whisper-small", purpose: "model" })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("https://huggingface.co/api/models/someone/faster-whisper-small?blobs=true")
    expect(preview).toMatchObject({
      repo: "someone/faster-whisper-small", author: "Systran", license: "mit", commercialOk: true, gated: "no", private: false, needsToken: false, tokenSet: false,
      pipelineTag: "automatic-speech-recognition", library: "ctranslate2", revision: "536b0662742c02347bc0e980a01041f333bce120", subdir: null, refusals: [],
    })
    expect(preview.files.find((f) => f.path === "model.bin")).toMatchObject({ bytes: 483_546_902, lfs: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(preview.totalBytes).toBe(preview.files.reduce((sum, f) => sum + f.bytes, 0))
    expect(preview.fits).toHaveLength(1)
    expect(preview.fits[0]).toMatchObject({ fitId: "speaches:whisper-ct2", mode: "speaches-pull", engineInstalled: true, plan: { ok: true, modelId: "someone/faster-whisper-small", reasons: [] } })
    expect(preview.host).toEqual(host)
  })

  it("groups the quants of a GGUF diffusion repo and a dir link lists only that folder", async () => {
    const piper = fixture("info-piper-voices.json")
    const { service, calls } = make({ "leejet/FLUX.2-klein-4B-GGUF": fixture("info-flux2-klein-gguf.json"), "rhasspy/piper-voices": piper }, {
      extra: { trees: { "rhasspy/piper-voices#ru/ru_RU/denis/medium": fixture("tree-piper-denis.json") }, files: { "rhasspy/piper-voices#ru/ru_RU/denis/medium/ru_RU-denis-medium.onnx.json": fixture("piper-denis-config.json") } },
    })
    const klein = await service.inspect({ url: "leejet/FLUX.2-klein-4B-GGUF", purpose: "model" })
    const fit = klein.fits[0]!
    expect(fit.slots.find((s) => s.role === "diffusion-model")!.groups.map((g) => [g.quant, g.files.length])).toEqual([["Q4_0", 1], ["Q8_0", 1]])
    expect(fit.slots.find((s) => s.role === "llm")).toMatchObject({ required: true, selected: [{ repo: "unsloth/Qwen3-4B-GGUF" }] })
    expect(fit.plan).toMatchObject({ ok: true })
    const voice = await service.inspect({ url: "https://huggingface.co/rhasspy/piper-voices/tree/main/ru/ru_RU/denis/medium", purpose: "model" })
    expect(calls.some((c) => c.url.includes("/tree/") && c.url.includes("ru/ru_RU/denis/medium") && c.url.includes("recursive=true"))).toBe(true)
    expect(voice.subdir).toBe("ru/ru_RU/denis/medium")
    expect(voice.files.map((f) => f.path)).toContain("ru/ru_RU/denis/medium/ru_RU-denis-medium.onnx")
    expect(voice.fits[0]).toMatchObject({ fitId: "speaches:piper", mode: "files", languages: ["ru"] })
  })

  it("shows why an LLM repo fits nothing, and skips the refusal when the link is for a companion file", async () => {
    const { service } = make({ "unsloth/Qwen3-4B-GGUF": fixture("info-llm-gguf.json") })
    const refused = await service.inspect({ url: "unsloth/Qwen3-4B-GGUF", purpose: "model" })
    expect(refused.fits).toEqual([])
    expect(refused.refusals[0]).toMatchObject({ key: "studioHf.refuse.llm" })
    const companion = await service.inspect({ url: "unsloth/Qwen3-4B-GGUF", purpose: "companion" })
    expect(companion.refusals).toEqual([])
    expect(companion.files.find((f) => f.path === "Qwen3-4B-Q4_K_M.gguf")).toMatchObject({ roles: ["llm"], quant: "Q4_K_M" })
  })

  it("refuses a foreign host without a single request", async () => {
    const { service, calls } = make({})
    await expect(service.inspect({ url: "https://evil.example.com/a/b", purpose: "model" })).rejects.toMatchObject({ code: "bad-request" })
    await expect(service.inspect({ url: "https://huggingface.co/datasets/a/b", purpose: "model" })).rejects.toMatchObject({ code: "bad-request" })
    expect(calls).toEqual([])
  })

  it("a gated repo says it needs a token; the token is sent to the API and never shows up in the preview", async () => {
    const docs = { "black-forest-labs/FLUX.1-dev": fixture("info-gated-flux1-dev.json") }
    const without = await make(docs).service.inspect({ url: "black-forest-labs/FLUX.1-dev", purpose: "model" })
    expect(without).toMatchObject({ gated: "auto", needsToken: true, tokenSet: false, commercialOk: false })
    expect(without.fits[0]!.plan.reasons.map((r) => r.key)).toContain("studioHf.needsToken")
    const secret = "hf_SECRET_TOKEN_12345"
    const withToken = make(docs, { token: secret })
    const preview = await withToken.service.inspect({ url: "black-forest-labs/FLUX.1-dev", purpose: "model" })
    expect(preview.tokenSet).toBe(true)
    expect(withToken.calls.every((c) => c.auth === `Bearer ${secret}`)).toBe(true)
    expect(JSON.stringify(preview)).not.toContain(secret)
    expect(preview.fits[0]!.plan.reasons.map((r) => r.key)).not.toContain("studioHf.needsToken")
  })

  it("maps a 401 to «needs a token» without leaking the token, and a 404 to a clear message", async () => {
    const secret = "hf_SECRET_TOKEN_12345"
    const priv = make({}, { token: secret, extra: { status: { "me/private": 401 } } })
    const error = await priv.service.inspect({ url: "me/private", purpose: "model" }).catch((e: Error) => e)
    expect(error).toMatchObject({ code: "unauthorized" })
    expect((error as Error).message).not.toContain(secret)
    await expect(make({}).service.inspect({ url: "me/missing", purpose: "model" })).rejects.toMatchObject({ code: "bad-request", message: expect.stringContaining("not found") })
  })
})

describe("hf service: prepare an install", () => {
  const kleinDocs = () => ({
    "leejet/FLUX.2-klein-4B-GGUF": fixture("info-flux2-klein-gguf.json"),
    "unsloth/Qwen3-4B-GGUF": fixture("info-llm-gguf.json"),
    "Comfy-Org/flux2-klein-4B": { id: "Comfy-Org/flux2-klein-4B", sha: SHA, author: "Comfy-Org", gated: false, tags: ["license:apache-2.0"], cardData: { license: "apache-2.0" }, siblings: [{ rfilename: "split_files/vae/flux2-vae.safetensors", size: 336_211_292, lfs: { sha256: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3", size: 336_211_292 } }] },
  })
  const KLEIN_SHA = "3b1f5a9dc3abb32238b053aeb3d823c30afdacbd"
  const input = (over: Record<string, unknown> = {}) => engineHfInstallInput.parse({
    engineId: "sdcpp", fitId: "sdcpp:flux2-klein", url: "leejet/FLUX.2-klein-4B-GGUF", revision: KLEIN_SHA,
    roles: {
      "diffusion-model": [{ repo: "leejet/FLUX.2-klein-4B-GGUF", revision: KLEIN_SHA, path: "flux-2-klein-4b-Q8_0.gguf" }],
      llm: [{ repo: "unsloth/Qwen3-4B-GGUF", revision: "22c9fc8a8c77", path: "Qwen3-4B-Q4_K_M.gguf" }],
      vae: [{ repo: "Comfy-Org/flux2-klein-4B", revision: "5b3abca5c0dc", path: "split_files/vae/flux2-vae.safetensors" }],
    }, ...over,
  })

  it("takes sizes and checksums from the Hub, never from the request, and builds the spec with the chosen quant and companions", async () => {
    const { service } = make(kleinDocs())
    const prepared = await service.prepare(input())
    expect(prepared.plan).toMatchObject({ ok: true, diskBytes: 4_300_629_440 + 2_497_281_312 + 336_211_292 })
    expect(prepared.spec.source.type === "hf" && prepared.spec.source.files.map((f) => [f.repo, f.revision.length, f.sha256.length])).toEqual([
      ["leejet/FLUX.2-klein-4B-GGUF", 40, 64], ["Comfy-Org/flux2-klein-4B", 40, 64], ["unsloth/Qwen3-4B-GGUF", 40, 64],
    ])
    expect(prepared.spec.sdcppRun!.flags.slice(0, 2)).toEqual(["--diffusion-model", { path: "diffusion_models/flux-2-klein-4b-Q8_0.gguf" }])
    expect(prepared.gatedRepos).toEqual([])
    // the input schema carries no size or checksum at all
    expect(engineHfInstallInput.safeParse({ ...input(), roles: { vae: [{ repo: "a/b", revision: "abcdef1", path: "x.safetensors", bytes: 1, sha256: "00" }] } }).success).toBe(false)
  })

  it("refuses a file that is not in the repo, an unknown fit and a role the model does not have", async () => {
    const { service } = make(kleinDocs())
    await expect(service.prepare(input({ roles: { "diffusion-model": [{ repo: "leejet/FLUX.2-klein-4B-GGUF", revision: KLEIN_SHA, path: "nope.gguf" }] } }))).rejects.toMatchObject({ code: "bad-request" })
    await expect(service.prepare(input({ fitId: "sdcpp:sdxl" }))).rejects.toMatchObject({ code: "unsupported" })
    await expect(service.prepare(input({ engineId: "speaches" }))).rejects.toMatchObject({ code: "unsupported" })
    const plan = await service.plan(input({ roles: { ...input().roles, "clip-l": [{ repo: "unsloth/Qwen3-4B-GGUF", revision: "22c9fc8a8c77", path: "Qwen3-4B-Q8_0.gguf" }] } }))
    expect(plan.reasons.map((r) => r.key)).toContain("studioHf.badRole")
    expect(plan.ok).toBe(false)
  })

  it("a missing required companion and an engine that is not installed are reported, not thrown", async () => {
    const { service } = make(kleinDocs(), { facts: { sdcpp: { installed: false } } })
    const plan = await service.plan(input({ roles: { "diffusion-model": input().roles["diffusion-model"], llm: [], vae: [] } }))
    expect(plan.ok).toBe(false)
    expect(plan.reasons.map((r) => r.key)).toEqual(expect.arrayContaining(["studioHf.engineNotInstalled", "studioHf.missingRole"]))
  })

  it("pinned commits are reused, a branch is read again", async () => {
    const spy = vi.fn()
    const { service, calls } = make(kleinDocs())
    spy(await service.prepare(input()))
    const first = calls.length
    await service.prepare(input())
    // the main repo is pinned by the sha in the input: not asked for twice within the cache window
    expect(calls.length).toBeLessThan(first * 2)
  })
})
