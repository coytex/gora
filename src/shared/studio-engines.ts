/**
 * Студия: local engines. The contract between the server's engine runtime (main/lib/studio/engines, wave 1: the Gora server;
 * wave 2: the owner's Mac) and the renderer's «Движки» panel. An engine is a container (or an attached service) that runs
 * models; a spec is DATA: catalogues, voices, sizes, licences and speed figures live in tables, not in code paths.
 */
import { z } from "zod"
import type { StudioAudioKind, StudioEngineState, StudioErrorCode, StudioKind, StudioTarget, StudioVoice } from "./studio"

/** "attach": an existing service (gora-speech). "docker": a container Gora runs in the rootless agent Docker. "mac": the desktop worker. */
export type StudioEngineRuntime = "attach" | "docker" | "mac"
export type StudioEngineApi = "openai-audio" | "sdcpp"

/** `sha256` is "" for a small non-LFS file the repo publishes no checksum for (size-checked only). `dest`: the name the file gets in the model's folder (default: its own name). */
export interface StudioEngineFile { repo: string; revision: string; path: string; bytes: number; sha256: string; dest?: string }

/** How the files of an sd.cpp model sit in the model folder and which flags load them. Data, keyed by the model id (built-in) or carried by a user-added model spec. */
export interface StudioSdcppRun {
  /** file name on disk → subfolder of the model's folder */
  layout: Record<string, string>
  /** flags that load the model; paths are relative to the model's folder in the container. */
  flags: Array<string | { path: string }>
  /** defaults of one request */
  sample: { steps: number; method: string; cfg: number; distilled?: number }
  /** largest side the model does well at, px */
  maxSide: number
  sides: number[]
}

/** Where a user-added model came from (a Hugging Face link the owner pasted). */
export interface StudioUserModelOrigin {
  repo: string
  /** The commit sha the files were pinned to at preview time. */
  revision: string
  url: string
  addedAt: number
  fitId: string
  mode: "speaches-pull" | "files"
  /** The model id inside speaches (equal to the model id; for "files" a synthetic `gora-user/...` id). null for sd.cpp. */
  speachesId: string | null
  /** Whether Gora's recipe for this family was tested on the server (false: it may fail to load; the install ends with a trial run). */
  verified: boolean
  warnings: string[]
  /** "speaches-pull": every file of the repo (the checksummed ones are re-checked after speaches' own download). */
  files: StudioEngineFile[]
}

export interface StudioEngineModelSpec {
  id: string
  kind: StudioKind
  audioKind: StudioAudioKind | null
  label: string
  /** i18n key of the one-line description. */
  descriptionKey: string
  languages: string[]
  voices: StudioVoice[]
  source: { type: "speaches"; id: string } | { type: "hf"; files: StudioEngineFile[] } | { type: "attached" }
  diskBytes: number
  ramBytes: number
  license: string
  commercialOk: boolean | null
  tier: "default" | "light" | "experimental"
  speed: { realTimeFactor: number | null; secondsPerItem: number | null; measured: boolean }
  /** Set on a model the owner added from Hugging Face (removable); built-in models never have it. */
  user?: StudioUserModelOrigin
  /** sd.cpp: how a user-added model is loaded (built-in models use SDCPP_RUNS). */
  sdcppRun?: StudioSdcppRun
}

export interface StudioEngineSpec {
  id: string
  target: StudioTarget
  runtime: StudioEngineRuntime
  api: StudioEngineApi
  kinds: StudioKind[]
  /** Pinned by digest; null for an attached or Mac engine. */
  image: { ref: string; digest: string } | null
  innerPort: number
  defaults: { memoryBytes: number; threads: number; idleStopSec: number }
  lane: "heavy" | "light" | "attach"
  models: StudioEngineModelSpec[]
}

export interface StudioEngineProgress {
  phase: "preflight" | "pulling-image" | "downloading" | "verifying" | "configuring" | "starting" | "smoke-test" | "removing"
  bytes: number
  total: number | null
  bytesPerSec: number | null
  etaSec: number | null
  modelId: string | null
}

export interface StudioEngineStatus {
  id: string
  target: StudioTarget
  runtime: StudioEngineRuntime
  state: StudioEngineState
  progress: StudioEngineProgress | null
  models: { id: string; state: "absent" | "installing" | "ready" | "error"; diskBytes: number; error: string | null }[]
  limits: { memoryBytes: number; threads: number; idleStopSec: number }
  usage: { diskBytes: number; memoryBytes: number | null; cpuPercent: number | null; lastUsedAt: number | null }
  /** Whether the machine can take an install now; `reasonKey` is an i18n key of why not. */
  preflight: { ok: boolean; reasonKey: string | null }
  error: { code: StudioErrorCode; message: string } | null
}

export interface StudioEnginesOverview {
  specs: StudioEngineSpec[]
  engines: StudioEngineStatus[]
  host: { ramAvailableBytes: number; diskFreeBytes: number; diskBudgetBytes: number; diskUsedBytes: number; cgroupCpu: boolean }
}

export const engineIdInput = z.object({ engineId: z.string().min(1).max(100) }).strict()
export const engineModelInput = z.object({ engineId: z.string().min(1).max(100), modelId: z.string().min(1).max(200) }).strict()
export const engineLimitsInput = z.object({
  engineId: z.string().min(1).max(100),
  memoryBytes: z.number().int().min(1 << 30).max(48 * 2 ** 30).optional(),
  threads: z.number().int().min(1).max(16).optional(),
  idleStopSec: z.number().int().min(0).max(86400).optional(),
}).strict()
export type StudioEngineLimitsInput = z.infer<typeof engineLimitsInput>
export const engineRemoveInput = z.object({ engineId: z.string().min(1).max(100), removeImage: z.boolean().default(false) }).strict()

/**
 * Wave 2 Mac bridge (types frozen now; the router `studioMac` is registered in wave 2, owner device tokens only):
 *   studioMac.announce { engineVersion, models: StudioModel[], resources } → { accepted }
 *   studioMac.claim {}                                                      → { job: { generationId, claimToken, modelId, kind, audioKind, request, inputs: { assetId, mime, role }[] } | null }
 *   studioMac.progress { generationId, claimToken, progress }               → { cancel: boolean }
 *   studioMac.complete { generationId, claimToken, outputs: { assetId, mime }[], transcript?: StudioTranscript }
 *   studioMac.fail { generationId, claimToken, code: StudioErrorCode, message }
 */

// ---- Add a model from a Hugging Face link ----------------------------------------------------------------------------------
//
// Procedures (all owner-only, refused in demo mode), on the `studio` router:
//   engineHfInspect  query     { url, purpose? }                      → StudioHfPreview   (nothing is downloaded; may call huggingface.co)
//   engineHfPlan     query     StudioHfInstallInput                   → StudioHfPlan      (what the chosen files add up to; same checks as the install)
//   engineHfInstall  mutation  StudioHfInstallInput                   → { engineId, modelId }   (returns once the checks passed; progress is `overview().engines[].progress` with `modelId`; cancel = `engineCancelInstall({engineId})`)
//   engineRemoveModel          { engineId, modelId }                  (existing; removes a user model and its record too)
//   engineHfTokenStatus query  {}                                     → { set, tail }
//   engineHfTokenSet  mutation { token }                              → { set, tail }
//   engineHfTokenClear mutation {}                                    → { set: false, tail: null }

/** What a file is for. sd.cpp: checkpoint (one file with everything, `-m`), diffusion-model (+ companions), llm / clip-l / clip-g / t5xxl (text encoders), vae. speaches: weights (every file of a repo-shaped model), voice + voice-config (Piper). */
export const STUDIO_HF_ROLES = ["checkpoint", "diffusion-model", "llm", "clip-l", "clip-g", "t5xxl", "vae", "weights", "voice", "voice-config"] as const
export type StudioHfRole = (typeof STUDIO_HF_ROLES)[number]

/** A reason or warning as data: `key` is an i18n key (namespace `studioHf`), `params` fill its {placeholders}. */
export interface StudioHfReason { key: string; params: Record<string, string> }

export interface StudioHfFile {
  /** Path inside the repo. */
  path: string
  bytes: number
  /** LFS sha256; null for a small file the repo publishes no checksum for. */
  sha256: string | null
  lfs: boolean
  /** Quantisation tag read from the name (Q4_0, Q4_K_M, Q8_0, FP16 …), upper case. */
  quant: string | null
  /** Roles the file could play for an engine, best guess first. [] for configs, readmes, samples. */
  roles: StudioHfRole[]
}

export interface StudioHfSlot {
  role: StudioHfRole
  required: boolean
  /** More than one file may fill it (the files of a whole-repo model). */
  multi: boolean
  /** Files of this repo that can fill the slot, grouped by quantisation (quant null: no tag in the name). Group order: preselected first. */
  groups: { quant: string | null; files: StudioEngineFile[] }[]
  /** The preselection: one quant, required companions. Empty: the slot is not filled yet. */
  selected: StudioEngineFile[]
  /** Known-good files from other repos (the built-in catalogue) for a slot this repo cannot fill: one click fills it. */
  prefill: StudioEngineFile[]
}

export interface StudioHfFit {
  /** Stable id of the rule, e.g. "speaches:whisper-ct2", "sdcpp:flux2-klein". */
  fitId: string
  engineId: string
  kind: StudioKind
  audioKind: StudioAudioKind | null
  /** "whisper-ct2" | "piper" | "kokoro" | "flux2-klein" | "flux1" | "z-image" | "sd15" | "sdxl" | "checkpoint" … (informational; shown as a badge). */
  family: string
  /** The model name Gora will show (the owner may edit it before the install). */
  label: string
  languages: string[]
  voices: StudioVoice[]
  /** "speaches-pull": speaches downloads the whole repo itself; "files": Gora downloads the chosen files. */
  mode: "speaches-pull" | "files"
  slots: StudioHfSlot[]
  /** Whether Gora's recipe for this family was tested on the server. */
  verified: boolean
  /** i18n keys (namespace `studioHf`) of things to know: unknown architecture, flags not tested, voices guessed… */
  warnings: StudioHfReason[]
  /** Whether the engine is installed (a model can only be added to an installed engine). */
  engineInstalled: boolean
  /** The same checks as the install, for the preselected files. */
  plan: StudioHfPlan
}

export interface StudioHfPlan {
  ok: boolean
  /** The id the model will have (inside the engine). */
  modelId: string
  label: string
  /** Bytes to download (the sum of the chosen files; the whole repo for "speaches-pull"). */
  diskBytes: number
  /** Memory the model needs while it runs (an estimate). */
  ramBytes: number
  /** Why it cannot be installed now; i18n keys in `studioHf` or `studioEngines.preflight`. */
  reasons: StudioHfReason[]
}

export interface StudioHfPreview {
  repo: string
  author: string
  name: string
  /** Canonical page link. */
  url: string
  /** The revision in the link (a branch, tag or sha), null when the link has none. */
  requestedRevision: string | null
  /** The commit sha everything is pinned to; the install downloads exactly this. */
  revision: string
  /** Set when the link pointed into a folder (/tree/<rev>/<dir>): only its files are listed. */
  subdir: string | null
  /** Set when the link pointed at one file (/blob/ or /resolve/): it is preselected. */
  focusFile: string | null
  license: string | null
  licenseName: string | null
  /** true only for a recognised permissive licence, false for a recognised non-commercial one, null when unknown (show a badge). */
  commercialOk: boolean | null
  gated: "no" | "auto" | "manual"
  private: boolean
  /** The repo needs a Hugging Face token (gated or private). */
  needsToken: boolean
  tokenSet: boolean
  pipelineTag: string | null
  library: string | null
  totalBytes: number
  fileCount: number
  /** More files than are listed (a huge repo). */
  truncated: boolean
  files: StudioHfFile[]
  /** The engines this repo fits, with a preselection each. */
  fits: StudioHfFit[]
  /** Why nothing fits (empty when `fits` is not); keys in `studioHf.refuse.*`. */
  refusals: StudioHfReason[]
  host: StudioEnginesOverview["host"]
}

const hfRef = z.object({ repo: z.string().min(3).max(200), revision: z.string().regex(/^[0-9a-f]{7,40}$/), path: z.string().min(1).max(512) }).strict()

/** `purpose: "companion"`: the owner opened this link to take a text encoder or VAE from it for another model: no «does not fit» refusals, only the files. */
export const engineHfInspectInput = z.object({ url: z.string().trim().min(3).max(2048), purpose: z.enum(["model", "companion"]).default("model") }).strict()
export type StudioHfInspectInput = z.infer<typeof engineHfInspectInput>

export const engineHfInstallInput = z.object({
  engineId: z.string().min(1).max(100),
  fitId: z.string().min(1).max(100),
  /** The link the owner pasted (as in the preview): the server parses it again, so the folder and file it named narrow the classification the same way. */
  url: z.string().trim().min(3).max(2048),
  /** The commit sha everything is pinned to (`StudioHfPreview.revision`). */
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  /** The files per role: from the main repo or, for a companion, from another inspected repo. Sizes and checksums are re-read from Hugging Face, never taken from here. A role left out gets the preselection of the preview (an explicit empty list means no file); "speaches-pull" ignores it. */
  roles: z.record(z.enum(STUDIO_HF_ROLES), z.array(hfRef).max(64)).default({}),
  label: z.string().trim().min(1).max(80).optional(),
}).strict()
export type StudioHfInstallInput = z.infer<typeof engineHfInstallInput>

export const engineHfTokenInput = z.object({ token: z.string().trim().min(8).max(300) }).strict()
export interface StudioHfTokenStatus { set: boolean; tail: string | null }
