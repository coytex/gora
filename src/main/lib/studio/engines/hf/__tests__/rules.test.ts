import { describe, expect, it } from "vitest"
import { filesOfSiblings, filesOfTree, readInfo } from "../api"
import { licenseOf } from "../license"
import { buildModelSpec, checkSelection, defaultSelection, planOf, UNVERIFIED_FILE_MAX_BYTES } from "../plan"
import { quantOf } from "../quant"
import { classify, sdRolesOf, type FitDraft } from "../rules"
import { parseHfLink } from "../url"
import { classifyInput, fixture, HOST, infoFrom } from "./helpers"

const ctxFor = (info: ReturnType<typeof infoFrom>, over: Partial<Parameters<typeof planOf>[2]> = {}) => ({ info, host: HOST, engineMemoryBytes: 12 * 1024 ** 3, engineInstalled: true, tokenSet: false, existingModelIds: new Set<string>(), ...over })
const only = async (info: ReturnType<typeof infoFrom>, over = {}): Promise<FitDraft> => {
  const result = await classify(classifyInput(info, over))
  expect(result.fits).toHaveLength(1)
  return result.fits[0]!
}

describe("link parsing", () => {
  it("reads every link form", () => {
    expect(parseHfLink("Systran/faster-whisper-small")).toEqual({ repo: "Systran/faster-whisper-small", revision: null, subdir: null, file: null, kind: "repo" })
    expect(parseHfLink("https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF")).toMatchObject({ repo: "leejet/FLUX.2-klein-4B-GGUF", kind: "repo" })
    expect(parseHfLink("https://huggingface.co/rhasspy/piper-voices/tree/main/ru/ru_RU/denis/medium")).toEqual({ repo: "rhasspy/piper-voices", revision: "main", subdir: "ru/ru_RU/denis/medium", file: null, kind: "tree" })
    expect(parseHfLink("https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF/blob/main/flux-2-klein-4b-Q8_0.gguf")).toMatchObject({ revision: "main", file: "flux-2-klein-4b-Q8_0.gguf", kind: "blob" })
    expect(parseHfLink("https://huggingface.co/a/b/resolve/3b1f5a9dc3ab/dir/x.onnx?download=true")).toMatchObject({ revision: "3b1f5a9dc3ab", file: "dir/x.onnx", kind: "resolve" })
    expect(parseHfLink("https://huggingface.co/a/b/tree/refs%2Fpr%2F1")).toMatchObject({ revision: "refs/pr/1", subdir: null })
    expect(parseHfLink("https://huggingface.co/a/b/discussions")).toMatchObject({ repo: "a/b", kind: "repo" })
  })

  it("refuses other hosts, schemes, datasets, spaces and path tricks", () => {
    for (const bad of [
      "https://evil.example/a/b", "http://huggingface.co/a/b", "https://huggingface.co.evil.com/a/b", "https://user:pw@huggingface.co/a/b", "https://huggingface.co:8443/a/b",
      "https://hf.co/a/b", "ftp://huggingface.co/a/b", "https://huggingface.co/datasets/a/b", "https://huggingface.co/spaces/a/b", "https://huggingface.co/a",
      "https://huggingface.co/a/b/tree/main/../../etc", "https://huggingface.co/a/b/blob/main/x/%2e%2e/y.gguf", "https://huggingface.co/a/b/tree/%2e%2e/x", "javascript:alert(1)", "", "a", "../a", "a/b/c",
      "https://huggingface.co/a/b/blob/main/dir%5Cfile.gguf",
    ]) expect(() => parseHfLink(bad), bad).toThrowError(/./)
  })
})

describe("quantisation and licence", () => {
  it("reads quant tags", () => {
    expect(quantOf("flux-2-klein-4b-Q4_0.gguf")).toBe("Q4_0")
    expect(quantOf("Qwen3-4B-UD-Q4_K_XL.gguf")).toBe("UD-Q4_K_XL")
    expect(quantOf("Qwen3-4B-IQ4_XS.gguf")).toBe("IQ4_XS")
    expect(quantOf("model.fp16.safetensors")).toBe("FP16")
    expect(quantOf("Qwen3-4B-BF16.gguf")).toBe("BF16")
    expect(quantOf("sd_xl_base_1.0.safetensors")).toBeNull()
    expect(quantOf("ae.safetensors")).toBeNull()
  })

  it("is conservative about commercial use", () => {
    expect(licenseOf({ license: "apache-2.0", licenseName: null }).commercialOk).toBe(true)
    expect(licenseOf({ license: "openrail++", licenseName: null }).commercialOk).toBe(true)
    expect(licenseOf({ license: "cc-by-nc-sa-4.0", licenseName: null }).commercialOk).toBe(false)
    expect(licenseOf({ license: "other", licenseName: "flux-1-dev-non-commercial-license" }).commercialOk).toBe(false)
    expect(licenseOf({ license: "other", licenseName: null }).commercialOk).toBeNull()
    expect(licenseOf({ license: null, licenseName: null }).commercialOk).toBeNull()
    expect(licenseOf({ license: "llama3", licenseName: null }).commercialOk).toBeNull()
  })
})

describe("classification of recorded Hub answers", () => {
  it("a faster-whisper ct2 repo is a transcript model speaches pulls whole", async () => {
    const info = infoFrom("info-whisper-ct2.json", "someone/faster-whisper-small")
    expect(info.license).toBe("mit")
    const fit = await only(info)
    expect(fit).toMatchObject({ fitId: "speaches:whisper-ct2", engineId: "speaches", kind: "transcript", mode: "speaches-pull", speachesId: "someone/faster-whisper-small" })
    expect(fit.pullFiles.map((f) => f.path).sort()).toEqual(["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"])
  })

  it("a ct2 repo of another name pulls whole; a pinned non-main revision downloads the files itself", async () => {
    const info = infoFrom("info-whisper-ct2.json", "someone/faster-whisper-mine")
    expect((await only(info)).mode).toBe("speaches-pull")
    const files = await only(info, { requestedRevision: "refs/pr/7" })
    expect(files.mode).toBe("files")
    expect(files.speachesId).toBe("gora-user/whisper-faster-whisper-mine")
    expect(files.slots[0]).toMatchObject({ role: "weights", multi: true })
    expect(files.slots[0]!.selected.map((f) => f.path).sort()).toEqual(["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"])
    expect(files.dest["model.bin"]).toBe("model.bin")
  })

  it("a built-in whisper repo is refused as already in the catalogue", async () => {
    const info = infoFrom("info-whisper-ct2.json", "Systran/faster-whisper-small")
    const result = await classify(classifyInput(info, { requestedRevision: "main" }))
    expect(result.fits.map((f) => f.fitId)).toEqual([])
    expect(result.refusals[0]).toMatchObject({ key: "studioHf.refuse.alreadyBuiltIn" })
  })

  it("a Piper voice folder reads its json for language and voice, and lands as model.onnx + config.json", async () => {
    const doc = fixture("info-piper-voices.json")
    const tree = (await import("node:fs")).readFileSync(new URL("./fixtures/tree-piper-denis.json", `file://${__dirname}/`), "utf8")
    const info = { ...readInfo("rhasspy/piper-voices", doc), files: filesOfTree(JSON.parse(tree)), truncated: false }
    const config = fixture("piper-denis-config.json")
    const reads: string[] = []
    const fit = await only(info, { subdir: "ru/ru_RU/denis/medium", requestedRevision: "main", readJson: async (path: string) => { reads.push(path); return config } })
    expect(reads).toEqual(["ru/ru_RU/denis/medium/ru_RU-denis-medium.onnx.json"])
    expect(fit).toMatchObject({ fitId: "speaches:piper", kind: "audio", audioKind: "speech", mode: "files", languages: ["ru"], speachesId: "gora-user/piper-ru_RU-denis-medium" })
    expect(fit.voices[0]).toMatchObject({ id: "denis", language: "ru" })
    expect(Object.values(fit.dest).sort()).toEqual(["config.json", "model.onnx"])
    expect(fit.slots.map((s) => s.role)).toEqual(["voice", "voice-config"])
    const selection = defaultSelection(fit, info)
    expect(selection.voice![0]).toMatchObject({ dest: "model.onnx", sha256: "879bc365cb14d1380e3f5ed6044162ccf54c99f6161871569b7f830aec3ce841" })
    expect(selection["voice-config"]![0]).toMatchObject({ dest: "config.json", sha256: "" })
    const plan = planOf(fit, selection, ctxFor(info))
    expect(plan).toMatchObject({ ok: true, modelId: "gora-user/piper-ru_RU-denis-medium", diskBytes: 63_221_984 + 6196 })
  })

  it("a multi-voice repo root is refused with the number of voices", async () => {
    const doc = fixture("info-piper-voices.json")
    const base = filesOfSiblings(doc.siblings)
    const more = ["en/en_US/ryan/medium/en_US-ryan-medium.onnx", "en/en_US/ryan/medium/en_US-ryan-medium.onnx.json"].map((path) => ({ path, bytes: 10, sha256: null, lfs: false }))
    const info = { ...readInfo("rhasspy/piper-voices", doc), files: [...base, ...more], truncated: false }
    const result = await classify(classifyInput(info))
    expect(result.fits).toEqual([])
    expect(result.refusals[0]).toMatchObject({ key: "studioHf.refuse.manyVoices", params: { count: "2" } })
  })

  it("Kokoro ONNX: the built-in repo is refused, a copy fits as a pull", async () => {
    const builtin = await classify(classifyInput(infoFrom("info-kokoro-onnx.json", "speaches-ai/Kokoro-82M-v1.0-ONNX")))
    expect(builtin.fits).toEqual([])
    expect(builtin.refusals[0]).toMatchObject({ key: "studioHf.refuse.alreadyBuiltIn" })
    const fit = await only(infoFrom("info-kokoro-onnx.json", "someone/Kokoro-82M-custom"))
    expect(fit).toMatchObject({ fitId: "speaches:kokoro", family: "kokoro", mode: "speaches-pull", kind: "audio" })
    expect(fit.warnings.map((w) => w.key)).toContain("studioHf.warn.voicesAssumed")
  })

  it("a GGUF diffusion repo with several quants groups them and prefills the known companions", async () => {
    const info = infoFrom("info-flux2-klein-gguf.json", "leejet/FLUX.2-klein-4B-GGUF")
    const fit = await only(info)
    expect(fit).toMatchObject({ fitId: "sdcpp:flux2-klein", engineId: "sdcpp", kind: "image", verified: true })
    const main = fit.slots.find((s) => s.role === "diffusion-model")!
    expect(main.candidates.map((f) => quantOf(f.path))).toEqual(["Q4_0", "Q8_0"])
    expect(main.selected.map((f) => f.path)).toEqual(["flux-2-klein-4b-Q4_0.gguf"])
    expect(fit.slots.find((s) => s.role === "llm")!.prefill[0]).toMatchObject({ repo: "unsloth/Qwen3-4B-GGUF", path: "Qwen3-4B-Q4_K_M.gguf" })
    const selection = defaultSelection(fit, info)
    expect(selection.llm![0]!.repo).toBe("unsloth/Qwen3-4B-GGUF")
    expect(selection.vae![0]!.path).toBe("split_files/vae/flux2-vae.safetensors")
    const plan = planOf(fit, selection, ctxFor(info))
    expect(plan.reasons).toEqual([])
    expect(plan.diskBytes).toBe(2_460_378_560 + 2_497_281_312 + 336_211_292)
    const spec = buildModelSpec({ draft: fit, info, selection, url: "https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF", now: 5 })
    expect(spec.sdcppRun!.flags).toEqual([
      "--diffusion-model", { path: "diffusion_models/flux-2-klein-4b-Q4_0.gguf" }, "--vae", { path: "vae/flux2-vae.safetensors" }, "--llm", { path: "text_encoders/Qwen3-4B-Q4_K_M.gguf" },
      "--cfg-scale", "1.0", "--sampling-method", "euler",
    ])
    expect(spec.sdcppRun!.layout).toEqual({ "flux-2-klein-4b-Q4_0.gguf": "diffusion_models", "flux2-vae.safetensors": "vae", "Qwen3-4B-Q4_K_M.gguf": "text_encoders" })
    expect(spec).toMatchObject({ kind: "image", license: "apache-2.0", commercialOk: true, user: { repo: "leejet/FLUX.2-klein-4B-GGUF", revision: info.sha, mode: "files", verified: true } })
    expect(spec.id).toMatch(/^hf-leejet--FLUX\.2-klein-4B-GGUF-[0-9a-f]{8}$/)
  })

  it("picking Q8_0 instead changes the id and the disk figure", async () => {
    const info = infoFrom("info-flux2-klein-gguf.json", "leejet/FLUX.2-klein-4B-GGUF")
    const fit = await only(info, { focusFile: "flux-2-klein-4b-Q8_0.gguf" })
    expect(fit.slots[0]!.selected[0]!.path).toBe("flux-2-klein-4b-Q8_0.gguf")
    const q4 = await only(info)
    expect(planOf(fit, defaultSelection(fit, info), ctxFor(info)).modelId).not.toBe(planOf(q4, defaultSelection(q4, info), ctxFor(info)).modelId)
  })

  it("an SDXL repo: single-file checkpoints only, LoRA and diffusers folders ignored", async () => {
    const info = infoFrom("info-sdxl.json", "stabilityai/stable-diffusion-xl-base-1.0")
    expect(info.license).toBe("openrail++")
    const fit = await only(info)
    expect(fit).toMatchObject({ fitId: "sdcpp:sdxl", family: "sdxl", verified: false })
    const main = fit.slots[0]!
    expect(main.role).toBe("checkpoint")
    expect(main.candidates.map((f) => f.path).sort()).toEqual(["sd_xl_base_1.0.safetensors", "sd_xl_base_1.0_0.9vae.safetensors"])
    expect(main.selected[0]!.path).toBe("sd_xl_base_1.0.safetensors")
    expect(fit.warnings.map((w) => w.key)).toContain("studioHf.warn.recipeUntested")
    const selection = defaultSelection(fit, info)
    const spec = buildModelSpec({ draft: fit, info, selection, url: "u", now: 1 })
    expect(spec.sdcppRun!.flags).toEqual(["-m", { path: "checkpoints/sd_xl_base_1.0.safetensors" }])
    expect(sdRolesOf({ path: "sd_xl_offset_example-lora_1.0.safetensors", bytes: 49_553_604 })).toEqual([])
    expect(planOf(fit, selection, ctxFor(info)).reasons).toEqual([])
  })

  it("an LLM GGUF repo is refused with a reason, but its files can still serve as a companion", async () => {
    const info = infoFrom("info-llm-gguf.json", "unsloth/Qwen3-4B-GGUF")
    const result = await classify(classifyInput(info))
    expect(result.fits).toEqual([])
    expect(result.refusals[0]).toMatchObject({ key: "studioHf.refuse.llm", params: { pipeline: "text-generation" } })
    expect(sdRolesOf({ path: "Qwen3-4B-Q4_K_M.gguf", bytes: 2_497_281_312 })).toEqual(["llm"])
  })

  it("a gated FLUX.1 repo needs a token, its missing companions and more memory than the engine has", async () => {
    const info = infoFrom("info-gated-flux1-dev.json", "black-forest-labs/FLUX.1-dev")
    expect(info.gated).toBe("auto")
    expect(licenseOf(info)).toMatchObject({ license: "other", commercialOk: false })
    const fit = await only(info)
    expect(fit).toMatchObject({ fitId: "sdcpp:flux1", verified: false })
    const selection = defaultSelection(fit, info)
    expect(selection.vae![0]!.path).toBe("ae.safetensors")
    const plan = planOf(fit, selection, ctxFor(info))
    expect(plan.ok).toBe(false)
    expect(plan.reasons.map((r) => r.key)).toEqual(expect.arrayContaining(["studioHf.needsToken", "studioHf.missingRole", "studioHf.needsMoreRam"]))
    expect(plan.reasons.filter((r) => r.key === "studioHf.missingRole").map((r) => r.params.role).sort()).toEqual(["clip-l", "t5xxl"])
    const withToken = planOf(fit, selection, ctxFor(info, { tokenSet: true }))
    expect(withToken.reasons.map((r) => r.key)).not.toContain("studioHf.needsToken")
  })
})

describe("plan checks", () => {
  it("refuses an engine that is not installed, a duplicate, too little disk and an over-budget model", async () => {
    const info = infoFrom("info-flux2-klein-gguf.json", "leejet/FLUX.2-klein-4B-GGUF")
    const fit = await only(info)
    const selection = defaultSelection(fit, info)
    expect(planOf(fit, selection, ctxFor(info, { engineInstalled: false })).reasons.map((r) => r.key)).toContain("studioHf.engineNotInstalled")
    const id = planOf(fit, selection, ctxFor(info)).modelId
    expect(planOf(fit, selection, ctxFor(info, { existingModelIds: new Set([id]) })).reasons.map((r) => r.key)).toContain("studioHf.alreadyAdded")
    expect(planOf(fit, selection, ctxFor(info, { host: { ...HOST, diskFreeBytes: 54 * 1024 ** 3 } })).reasons.map((r) => r.key)).toContain("studio.engines.preflight.noDisk")
    expect(planOf(fit, selection, ctxFor(info, { host: { ...HOST, diskUsedBytes: 59 * 1024 ** 3 } })).reasons.map((r) => r.key)).toContain("studio.engines.preflight.overBudget")
    expect(planOf(fit, selection, ctxFor(info, { engineMemoryBytes: 4 * 1024 ** 3 })).reasons.map((r) => r.key)).toContain("studioHf.needsMoreRam")
  })

  it("rejects path traversal and odd names in a selection, two files of one name, and big files without a checksum", async () => {
    const info = infoFrom("info-flux2-klein-gguf.json", "leejet/FLUX.2-klein-4B-GGUF")
    const fit = await only(info)
    const base = defaultSelection(fit, info)
    const file = (over: Record<string, unknown>) => ({ ...base["diffusion-model"]![0]!, ...over })
    expect(checkSelection(fit, { ...base, "diffusion-model": [file({ dest: "../evil.gguf" })] }).map((r) => r.key)).toContain("studioHf.badFileName")
    expect(checkSelection(fit, { ...base, "diffusion-model": [file({ dest: "a/b.gguf" })] }).map((r) => r.key)).toContain("studioHf.badFileName")
    expect(checkSelection(fit, { ...base, "diffusion-model": [file({ path: "../../etc/passwd" })] }).map((r) => r.key)).toContain("studioHf.badFileType")
    expect(checkSelection(fit, { ...base, vae: [file({ path: "x/vae.safetensors", sha256: "", bytes: 5 }), file({ path: "y/vae.safetensors", sha256: "", bytes: 5 })] }).map((r) => r.key)).toEqual(expect.arrayContaining(["studioHf.tooManyFiles"]))
    expect(checkSelection(fit, { ...base, vae: [file({ path: "vae.safetensors", dest: "flux-2-klein-4b-Q4_0.gguf" })] }).map((r) => r.key)).toContain("studioHf.duplicateName")
    expect(checkSelection(fit, { ...base, vae: [file({ path: "vae.safetensors", sha256: "", bytes: UNVERIFIED_FILE_MAX_BYTES + 1 })] }).map((r) => r.key)).toContain("studioHf.noChecksum")
    expect(checkSelection(fit, { ...base, "clip-l": [file({ path: "c.safetensors" })] }).map((r) => r.key)).toContain("studioHf.badRole")
  })

  it("drops unsafe names from the Hub's listing", () => {
    const files = filesOfSiblings([{ rfilename: "../x.gguf", size: 1 }, { rfilename: "a/../b.gguf", size: 1 }, { rfilename: "/abs.gguf", size: 1 }, { rfilename: "ok/b.gguf", size: 1 }, { rfilename: "back\\slash.gguf", size: 1 }])
    expect(files.map((f) => f.path)).toEqual(["ok/b.gguf"])
    expect(filesOfTree([{ type: "file", path: "../y", size: 1 }, { type: "directory", path: "d" }, { type: "file", path: "d/z", size: 3, lfs: { oid: "a".repeat(64), size: 99 } }]).map((f) => [f.path, f.bytes, f.sha256 === "a".repeat(64)])).toEqual([["d/z", 99, true]])
    expect(() => readInfo("a/b", { sha: "nothex" })).toThrowError(/commit/)
  })
})
