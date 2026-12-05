/**
 * Студия engines, add from Hugging Face: which engine a repo fits, and what each file would be for. The rules are DATA plus small
 * matchers (`SD_ARCHES`, the speaches families): a new architecture is a new table row, not a new code path.
 *
 * A rule answers with a `FitDraft` (the engine, the family, the slots to fill with their candidate files and a preselection),
 * with a refusal (a reason the repo can never fit), or with nothing (not for this rule).
 */
import { basename } from "node:path"
import type { StudioAudioKind, StudioKind, StudioVoice } from "../../../../../shared/studio"
import type { StudioEngineFile, StudioHfReason, StudioHfRole } from "../../../../../shared/studio-engines"
import { ENGINE_SDCPP, ENGINE_SPEACHES, KNOWN_SPEACHES_MODELS, SDCPP_COMPANIONS } from "../catalog-data"
import type { HfFileInfo, HfRepoInfo } from "./api"
import { QUANT_PREFERENCE, quantOf } from "./quant"

export const MiB = 1024 ** 2
export const GiB = 1024 ** 3

/** Everything a rule may look at. `readJson` reads a small file of the repo at the pinned commit. */
export interface ClassifyInput {
  info: HfRepoInfo
  requestedRevision: string | null
  subdir: string | null
  focusFile: string | null
  readJson(path: string): Promise<unknown>
}

export interface SlotDraft {
  role: StudioHfRole
  required: boolean
  multi: boolean
  /** Files of this repo that can fill the slot. */
  candidates: HfFileInfo[]
  /** The preselected ones (a subset of candidates). */
  selected: HfFileInfo[]
  /** Known-good files of other repos. */
  prefill: StudioEngineFile[]
}

export interface SdArch {
  id: string
  family: string
  /** Tested against the repo id and the main weights file name, lower case (never against the tags or the other files of the repo). */
  match: RegExp
  /** Optional: an explicit tag that names the architecture on its own (the diffusers pipeline class), tried when the names matched no row. */
  tagMatch?: RegExp
  /** The role of the main weights file: a checkpoint is loaded with `-m`, a diffusion model with `--diffusion-model` and companions. */
  mainRole: "checkpoint" | "diffusion-model"
  /** Companion slots, in the order their flags go on the command line. */
  companions: Array<{ role: StudioHfRole; required: boolean }>
  extraFlags: string[]
  sample: { steps: number; method: string; cfg: number; distilled?: number }
  maxSide: number
  sides: number[]
  /** Tested on the Gora server (the recipe matches a catalogue model). */
  verified: boolean
  warnings: string[]
}

export interface FitDraft {
  fitId: string
  engineId: string
  kind: StudioKind
  audioKind: StudioAudioKind | null
  family: string
  label: string
  languages: string[]
  voices: StudioVoice[]
  mode: "speaches-pull" | "files"
  verified: boolean
  warnings: StudioHfReason[]
  slots: SlotDraft[]
  /** speaches: the id the model has inside the engine. */
  speachesId: string | null
  /** sd.cpp: the architecture row. */
  arch: SdArch | null
  /** speaches "files": file path → name in the model folder. */
  dest: Record<string, string>
  /** speaches "speaches-pull": the files of the whole repo. */
  pullFiles: HfFileInfo[]
}

export type RuleResult = { fit: FitDraft } | { refuse: StudioHfReason } | null

const reason = (key: string, params: Record<string, string> = {}): StudioHfReason => ({ key, params })

// ---- sd.cpp -------------------------------------------------------------------------------------------------------------------

/** Flags and folders per role. The folder is the model folder's subdirectory the file goes into. */
export const SD_ROLE: Record<string, { flag: string; folder: string }> = {
  checkpoint: { flag: "-m", folder: "checkpoints" },
  "diffusion-model": { flag: "--diffusion-model", folder: "diffusion_models" },
  llm: { flag: "--llm", folder: "text_encoders" },
  "clip-l": { flag: "--clip_l", folder: "text_encoders" },
  "clip-g": { flag: "--clip_g", folder: "text_encoders" },
  t5xxl: { flag: "--t5xxl", folder: "text_encoders" },
  vae: { flag: "--vae", folder: "vae" },
}

export const SD_ARCHES: SdArch[] = [
  {
    id: "flux2-klein", family: "flux2-klein", match: /flux[-_.]?2[^/]*klein|klein[^/]*flux[-_.]?2/, mainRole: "diffusion-model",
    companions: [{ role: "vae", required: true }, { role: "llm", required: true }], extraFlags: ["--cfg-scale", "1.0", "--sampling-method", "euler"],
    sample: { steps: 4, method: "euler", cfg: 1 }, maxSide: 1024, sides: [512, 768, 1024], verified: true, warnings: [],
  },
  {
    // FLUX.2 [dev] and the other FLUX.2 checkpoints: the Klein layout (VAE + an LLM text encoder), but not tested on the server.
    id: "flux2", family: "flux2", match: /flux[-_.]?2/, mainRole: "diffusion-model",
    companions: [{ role: "vae", required: true }, { role: "llm", required: true }], extraFlags: ["--cfg-scale", "1.0", "--sampling-method", "euler"],
    sample: { steps: 20, method: "euler", cfg: 1 }, maxSide: 1024, sides: [512, 768, 1024], verified: false, warnings: ["studioHf.warn.recipeUntested"],
  },
  {
    // Only the explicit FLUX.1 names: a bare «flux» tag or word also sits on FLUX.2, Chroma and other repos that are not FLUX.1.
    id: "flux1", family: "flux1", match: /flux[-_.]?1(?![0-9])|flux[-_.](dev|schnell)(?![a-z])/, mainRole: "diffusion-model",
    companions: [{ role: "vae", required: true }, { role: "clip-l", required: true }, { role: "t5xxl", required: true }], extraFlags: ["--cfg-scale", "1.0", "--sampling-method", "euler"],
    sample: { steps: 20, method: "euler", cfg: 1, distilled: 3.5 }, maxSide: 1024, sides: [512, 768, 1024], verified: false, warnings: ["studioHf.warn.recipeUntested"],
  },
  {
    id: "z-image", family: "z-image", match: /z[-_]?image/, mainRole: "diffusion-model",
    companions: [{ role: "vae", required: true }, { role: "llm", required: true }], extraFlags: ["--cfg-scale", "1.0", "--sampling-method", "euler"],
    sample: { steps: 8, method: "euler", cfg: 1 }, maxSide: 1024, sides: [512, 768, 1024], verified: false, warnings: ["studioHf.warn.recipeUntested"],
  },
  {
    id: "sdxl", family: "sdxl", match: /sdxl|sd[-_]?xl|stable[-_]diffusion[-_]xl/, tagMatch: /^(stable-diffusion-xl|diffusers:stablediffusionxl\w*)$/, mainRole: "checkpoint",
    companions: [{ role: "vae", required: false }], extraFlags: [],
    sample: { steps: 25, method: "euler_a", cfg: 7 }, maxSide: 1024, sides: [512, 768, 1024], verified: false, warnings: ["studioHf.warn.recipeUntested"],
  },
  {
    id: "sd15", family: "sd15", match: /stable[-_]diffusion[-_]v?1[-_.]?[45]|sd[-_]?1[-_.]?[45]|sd15|v1-5/, mainRole: "checkpoint",
    companions: [{ role: "vae", required: false }], extraFlags: [],
    sample: { steps: 20, method: "euler_a", cfg: 7 }, maxSide: 768, sides: [512, 768], verified: true, warnings: [],
  },
]

export const SD_GENERIC: SdArch = {
  id: "checkpoint", family: "checkpoint", match: /$^/, mainRole: "checkpoint", companions: [{ role: "vae", required: false }], extraFlags: [],
  sample: { steps: 20, method: "euler_a", cfg: 7 }, maxSide: 768, sides: [512, 768], verified: false, warnings: ["studioHf.warn.unknownArch"],
}

export const SD_EXT = /\.(gguf|safetensors|ckpt)$/i
/** A weights file smaller than this is not a diffusion model (a LoRA, an embedding, a config-sized stub). */
const SD_MAIN_MIN_BYTES = 200 * MiB
const SD_NEVER = /lora|controlnet|control[-_]net|embedding|ip[-_]?adapter|upscal|esrgan|taesd|textual[-_]inversion|inpaint[-_]?lora/i

/** Roles a weights file could play for sd.cpp, best guess first; [] when it is not a model file or not one sd.cpp can use. */
export function sdRolesOf(file: Pick<HfFileInfo, "path" | "bytes">): StudioHfRole[] {
  const name = basename(file.path).toLowerCase()
  if (!SD_EXT.test(name) || SD_NEVER.test(name)) return []
  if (/(^|[^a-z0-9])ae([^a-z0-9]|$)/.test(name) || (/vae/.test(name) && file.bytes < 1 * GiB)) return ["vae"]
  if (/clip[_-]?l(?![a-z])/.test(name)) return ["clip-l"]
  if (/clip[_-]?g(?![a-z])/.test(name)) return ["clip-g"]
  if (/t5|umt5/.test(name)) return ["t5xxl"]
  if (/qwen|(^|[^a-z])llm([^a-z]|$)|gemma|mistral|llama|text[_-]?encoder/.test(name)) return ["llm"]
  return file.bytes >= SD_MAIN_MIN_BYTES ? ["diffusion-model", "checkpoint"] : []
}

const DIFFUSION_PIPELINES = new Set(["text-to-image", "image-to-image", "unconditional-image-generation"])
const DIFFUSION_TAGS = /^(diffusers|stable-diffusion|stable-diffusion\.cpp|stable-diffusion-xl|flux|text-to-image|image-generation)$|^diffusers:/
const UNSUPPORTED_PIPELINES: Record<string, string> = {
  "text-to-video": "video", "image-to-video": "video", "video-to-video": "video", "text-to-3d": "3d", "image-to-3d": "3d", "text-to-audio": "music",
  "audio-to-audio": "audio-to-audio", "voice-activity-detection": "vad", "audio-classification": "audio-classification",
}
const LLM_PIPELINES = new Set(["text-generation", "text2text-generation", "image-text-to-text", "feature-extraction", "fill-mask", "text-classification", "summarization", "conversational"])

/**
 * Names are compared on the repo id and the main weights file the owner would get (the focus file, else the preselected one), lower
 * case. The tags are not searched: a repo tagged «flux» can be FLUX.2, Chroma or Qwen-Image. A row may name one explicit tag of its own.
 */
function archOf(input: ClassifyInput, mains: HfFileInfo[]): SdArch | null {
  const main = preselect(mains, input.focusFile)
  const haystack = [input.info.repo, main ? basename(main.path) : ""].join(" ").toLowerCase()
  const byName = SD_ARCHES.find((arch) => arch.match.test(haystack))
  if (byName) return byName
  const tags = input.info.tags.map((tag) => tag.toLowerCase())
  return SD_ARCHES.find((arch) => arch.tagMatch && tags.some((tag) => arch.tagMatch!.test(tag))) ?? null
}

/** Plain code-unit order: the same on every machine. */
const byPath = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/** The one file to preselect: the file the link named, else the first preferred quant, else the smallest. */
export function preselect(files: HfFileInfo[], focusFile: string | null): HfFileInfo | null {
  if (!files.length) return null
  if (focusFile) { const hit = files.find((f) => f.path === focusFile); if (hit) return hit }
  for (const quant of QUANT_PREFERENCE) {
    const hit = files.filter((f) => quantOf(f.path) === quant).sort((a, b) => a.bytes - b.bytes || byPath(a, b))[0]
    if (hit) return hit
  }
  return [...files].sort((a, b) => a.bytes - b.bytes || byPath(a, b))[0]!
}

function sdRule(input: ClassifyInput): RuleResult {
  const { info } = input
  const unsupported = info.pipelineTag ? UNSUPPORTED_PIPELINES[info.pipelineTag] : undefined
  if (unsupported) return { refuse: reason("studioHf.refuse.unsupportedKind", { kind: unsupported }) }
  const diffusers = info.files.some((f) => f.path === "model_index.json")
  // A diffusers repo keeps its weights in unet/, vae/, text_encoder/ …: only files at the top (or the folder asked for) are single-file checkpoints.
  const inScope = info.files.filter((f) => (diffusers && !input.subdir ? !f.path.includes("/") : true) && SD_EXT.test(f.path))
  if (!inScope.length) return diffusers ? { refuse: reason("studioHf.refuse.diffusers") } : null
  const rolesOf = new Map(inScope.map((f) => [f.path, sdRolesOf(f)] as const))
  const mains = inScope.filter((f) => rolesOf.get(f.path)!.includes("diffusion-model"))
  const diffusionHint = DIFFUSION_PIPELINES.has(info.pipelineTag ?? "") || info.tags.some((tag) => DIFFUSION_TAGS.test(tag))
  const arch = archOf(input, mains)
  const llmLike = LLM_PIPELINES.has(info.pipelineTag ?? "") || info.library === "llama-cpp" || info.tags.includes("text-generation")
  if (!diffusionHint && !arch) {
    if (llmLike) return { refuse: reason("studioHf.refuse.llm", { pipeline: info.pipelineTag ?? info.library ?? "gguf" }) }
    return null
  }
  if (!mains.length) return diffusers ? { refuse: reason("studioHf.refuse.diffusers") } : { refuse: reason("studioHf.refuse.noMainWeights") }
  const chosen = arch ?? SD_GENERIC
  const main = preselect(mains, input.focusFile)
  const slots: SlotDraft[] = []
  const known = SDCPP_COMPANIONS[chosen.id] ?? {}
  slots.push({ role: chosen.mainRole, required: true, multi: false, candidates: mains, selected: main ? [main] : [], prefill: [] })
  for (const companion of chosen.companions) {
    const candidates = inScope.filter((f) => rolesOf.get(f.path)!.includes(companion.role))
    const pick = candidates.length ? preselect(candidates, null) : null
    slots.push({ role: companion.role, required: companion.required, multi: false, candidates, selected: pick ? [pick] : [], prefill: candidates.length ? [] : known[companion.role] ?? [] })
  }
  const warnings = chosen.warnings.map((key) => reason(key))
  return {
    fit: {
      fitId: `${ENGINE_SDCPP}:${chosen.id}`, engineId: ENGINE_SDCPP, kind: "image", audioKind: null, family: chosen.family, label: info.repo.split("/")[1]!,
      languages: [], voices: [], mode: "files", verified: chosen.verified, warnings, slots, speachesId: null, arch: chosen, dest: {}, pullFiles: [],
    },
  }
}

// ---- speaches -----------------------------------------------------------------------------------------------------------------

const DOC_FILE = /(^|\/)(README\.md|LICENSE(\.[a-z]+)?|\.gitattributes|NOTICE|MODEL_CARD)$|\.md$|\.(png|jpe?g|gif|mp3|wav|webp)$/i

const hasFile = (files: HfFileInfo[], path: string) => files.some((f) => f.path === path)

/**
 * speaches downloads a whole repo itself only for the default branch of a public repo that has no folder in the link, and it
 * always takes the tip of `main`: a link pinned to a commit (or any other revision) is downloaded by Gora itself. A truncated file
 * listing is never pulled: the files that were cut would escape the size, budget and sha256 checks.
 */
function canPull(input: ClassifyInput): boolean {
  const { info } = input
  const rev = input.requestedRevision
  return !input.subdir && !info.truncated && info.gated === "no" && !info.private && (rev === null || rev === "main")
}

const tagged = (info: HfRepoInfo, ...tags: string[]): boolean => tags.every((tag) => info.tags.includes(tag))

/**
 * What speaches reads off a repo's model card to list and classify it (as far as known: not checked against a running speaches).
 * A repo whose card lacks them is not pulled as it is: Gora lays the files out itself and writes the card.
 */
const whisperCard = (info: HfRepoInfo): boolean => (info.library === "ctranslate2" || tagged(info, "ctranslate2")) && (info.pipelineTag === "automatic-speech-recognition" || tagged(info, "automatic-speech-recognition"))
const piperCard = (info: HfRepoInfo): boolean => tagged(info, "piper", "speaches")
const kokoroCard = (info: HfRepoInfo): boolean => tagged(info, "kokoro") || tagged(info, "speaches")

const titleCase = (text: string): string => text.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim()

const cleanRepoName = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 100)

function weightsSlot(files: HfFileInfo[]): SlotDraft {
  return { role: "weights", required: true, multi: true, candidates: files, selected: files, prefill: [] }
}

function whisperRule(input: ClassifyInput): RuleResult {
  const { info } = input
  // With a folder in the link `info.files` already holds only that folder's files (paths stay full).
  const rel = (f: HfFileInfo) => (input.subdir ? f.path.slice(input.subdir.length + 1) : f.path)
  const root = info.files.filter((f) => !rel(f).includes("/"))
  if (!root.some((f) => rel(f) === "model.bin") || !root.some((f) => rel(f) === "config.json")) return null
  if (!root.some((f) => /^(tokenizer\.json|vocabulary\.(json|txt))$/.test(rel(f)))) return null
  const name = info.repo.split("/")[1]!
  const english = /(^|[-_.])en($|[-_.])/i.test(name) && !/multi/i.test(name)
  const wanted = root.filter((f) => !DOC_FILE.test(rel(f)))
  const pullable = canPull(input)
  if (pullable && KNOWN_SPEACHES_MODELS.has(info.repo)) return { refuse: reason("studioHf.refuse.alreadyBuiltIn", { model: info.repo }) }
  const pull = pullable && whisperCard(info)
  const dest: Record<string, string> = Object.fromEntries(wanted.map((f) => [f.path, rel(f)]))
  const id = pull ? info.repo : `gora-user/${cleanRepoName(`whisper-${name}`)}`
  return {
    fit: {
      fitId: `${ENGINE_SPEACHES}:whisper-ct2`, engineId: ENGINE_SPEACHES, kind: "transcript", audioKind: null, family: "whisper-ct2", label: titleCase(name),
      languages: english ? ["en"] : [], voices: [], mode: pull ? "speaches-pull" : "files", verified: pull, warnings: pull ? [] : [reason("studioHf.warn.speachesFiles"), ...(pullable ? [reason("studioHf.warn.speachesCard")] : [])],
      slots: pull ? [] : [weightsSlot(wanted)], speachesId: id, arch: null, dest, pullFiles: pull ? info.files.filter((f) => !DOC_FILE.test(f.path) || f.lfs) : [],
    },
  }
}

interface PiperPair { onnx: HfFileInfo; json: HfFileInfo; stem: string; rootLayout: boolean }

function piperPairs(input: ClassifyInput): PiperPair[] {
  const { info } = input
  const pairs: PiperPair[] = []
  const rootOnnx = info.files.find((f) => f.path === "model.onnx")
  const rootJson = info.files.find((f) => f.path === "config.json")
  if (rootOnnx && rootJson && !hasFile(info.files, "voices.bin")) pairs.push({ onnx: rootOnnx, json: rootJson, stem: info.repo.split("/")[1]!.replace(/^piper-/i, ""), rootLayout: true })
  for (const f of info.files) {
    if (!/\.onnx$/i.test(f.path)) continue
    const json = info.files.find((j) => j.path === `${f.path}.json`)
    if (json) pairs.push({ onnx: f, json, stem: basename(f.path).replace(/\.onnx$/i, ""), rootLayout: false })
  }
  const focus = input.focusFile
  if (focus && pairs.length > 1) {
    const narrowed = pairs.filter((p) => p.onnx.path === focus || p.json.path === focus)
    if (narrowed.length) return narrowed
  }
  return pairs
}

async function piperRule(input: ClassifyInput): Promise<RuleResult> {
  const { info } = input
  const pairs = piperPairs(input)
  if (!pairs.length) return null
  if (pairs.length > 1) return { refuse: reason("studioHf.refuse.manyVoices", { count: String(pairs.length) }) }
  const pair = pairs[0]!
  let config: Record<string, unknown> | null = null
  try { const raw = await input.readJson(pair.json.path); config = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null } catch { config = null }
  const language = (config?.language ?? {}) as Record<string, unknown>
  const code = typeof language.code === "string" ? language.code : pair.stem.split("-")[0] ?? ""
  const family = typeof language.family === "string" ? language.family : code.split("_")[0]!.toLowerCase()
  const parts = pair.stem.split("-")
  const dataset = typeof config?.dataset === "string" && config.dataset ? config.dataset : parts[1] ?? pair.stem
  const speakers = config?.speaker_id_map && typeof config.speaker_id_map === "object" ? Object.keys(config.speaker_id_map as object) : []
  const voices: StudioVoice[] = speakers.length > 1 ? speakers.slice(0, 200).map((id) => ({ id, label: titleCase(id), language: family || null })) : [{ id: dataset, label: titleCase(dataset), language: family || null }]
  const pullable = pair.rootLayout && canPull(input)
  if (pullable && KNOWN_SPEACHES_MODELS.has(info.repo)) return { refuse: reason("studioHf.refuse.alreadyBuiltIn", { model: info.repo }) }
  const pull = pullable && piperCard(info)
  const id = pull ? info.repo : `gora-user/${cleanRepoName(`piper-${pair.stem}`)}`
  const warnings = [...(config ? [] : [reason("studioHf.warn.voiceConfigUnreadable")]), ...(pull ? [] : [reason("studioHf.warn.speachesFiles")]), ...(pullable && !pull ? [reason("studioHf.warn.speachesCard")] : [])]
  const slots: SlotDraft[] = pull ? [] : [
    { role: "voice", required: true, multi: false, candidates: [pair.onnx], selected: [pair.onnx], prefill: [] },
    { role: "voice-config", required: true, multi: false, candidates: [pair.json], selected: [pair.json], prefill: [] },
  ]
  return {
    fit: {
      fitId: `${ENGINE_SPEACHES}:piper`, engineId: ENGINE_SPEACHES, kind: "audio", audioKind: "speech", family: "piper", label: `${titleCase(dataset)}${family ? ` (${family})` : ""}`,
      languages: family ? [family] : [], voices, mode: pull ? "speaches-pull" : "files", verified: pull, warnings, slots, speachesId: id, arch: null,
      dest: { [pair.onnx.path]: "model.onnx", [pair.json.path]: "config.json" }, pullFiles: pull ? info.files.filter((f) => !DOC_FILE.test(f.path) || f.lfs) : [],
    },
  }
}

const KOKORO_VOICES: StudioVoice[] = [
  { id: "af_heart", label: "Heart", language: "en", gender: "f" }, { id: "af_bella", label: "Bella", language: "en", gender: "f" }, { id: "af_nicole", label: "Nicole", language: "en", gender: "f" },
  { id: "am_adam", label: "Adam", language: "en", gender: "m" }, { id: "am_michael", label: "Michael", language: "en", gender: "m" },
  { id: "bf_emma", label: "Emma", language: "en", gender: "f" }, { id: "bm_george", label: "George", language: "en", gender: "m" },
]

function kokoroRule(input: ClassifyInput): RuleResult {
  const { info } = input
  if (!hasFile(info.files, "model.onnx") || !hasFile(info.files, "voices.bin")) return null
  if (!/kokoro/i.test(`${info.repo} ${info.tags.join(" ")}`)) return null
  const pullable = canPull(input)
  if (pullable && KNOWN_SPEACHES_MODELS.has(info.repo)) return { refuse: reason("studioHf.refuse.alreadyBuiltIn", { model: info.repo }) }
  const pull = pullable && kokoroCard(info)
  const name = info.repo.split("/")[1]!
  const id = pull ? info.repo : `gora-user/${cleanRepoName(`kokoro-${name}`)}`
  const model = info.files.find((f) => f.path === "model.onnx")!
  const voicesFile = info.files.find((f) => f.path === "voices.bin")!
  return {
    fit: {
      fitId: `${ENGINE_SPEACHES}:kokoro`, engineId: ENGINE_SPEACHES, kind: "audio", audioKind: "speech", family: "kokoro", label: titleCase(name), languages: ["en"], voices: KOKORO_VOICES,
      mode: pull ? "speaches-pull" : "files", verified: pull, warnings: [reason("studioHf.warn.voicesAssumed"), ...(pull ? [] : [reason("studioHf.warn.speachesFiles")]), ...(pullable && !pull ? [reason("studioHf.warn.speachesCard")] : [])],
      slots: pull ? [] : [weightsSlot([model, voicesFile])], speachesId: id, arch: null, dest: { "model.onnx": "model.onnx", "voices.bin": "voices.bin" },
      pullFiles: pull ? info.files.filter((f) => !DOC_FILE.test(f.path) || f.lfs) : [],
    },
  }
}

// ---- classification ------------------------------------------------------------------------------------------------------------

export interface Classification { fits: FitDraft[]; refusals: StudioHfReason[] }

/** Runs every rule. `refusals` is only meaningful when `fits` is empty. */
export async function classify(input: ClassifyInput): Promise<Classification> {
  const fits: FitDraft[] = []
  const refusals: StudioHfReason[] = []
  const rules: Array<(i: ClassifyInput) => RuleResult | Promise<RuleResult>> = [whisperRule, piperRule, kokoroRule, sdRule]
  for (const rule of rules) {
    const result = await rule(input)
    if (!result) continue
    if ("fit" in result) fits.push(result.fit)
    else refusals.push(result.refuse)
  }
  if (!fits.length && !refusals.length) {
    const hasWeights = input.info.files.some((f) => /\.(gguf|safetensors|onnx|bin|ckpt)$/i.test(f.path))
    refusals.push(hasWeights ? reason("studioHf.refuse.noEngine", { pipeline: input.info.pipelineTag ?? "-", library: input.info.library ?? "-" }) : reason("studioHf.refuse.noWeights"))
  }
  return { fits, refusals }
}

/** Every listed file with its role guesses (for the file table and for picking a companion from another repo). */
export function rolesOfFile(file: HfFileInfo): StudioHfRole[] {
  return sdRolesOf(file)
}
