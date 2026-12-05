/**
 * Студия engines, add from Hugging Face: from a classified repo and the owner's chosen files to a checked plan and a model
 * spec. Everything the client sends is re-resolved first (`resolveSelection` in hf/service.ts): sizes and checksums here come
 * from the Hub's answer, never from the request.
 */
import { createHash } from "node:crypto"
import { basename } from "node:path"
import type { StudioEngineFile, StudioEngineModelSpec, StudioHfPlan, StudioHfReason, StudioHfRole, StudioSdcppRun, StudioUserModelOrigin } from "../../../../../shared/studio-engines"
import { checkPreflight, PreflightFailure, type HostFigures } from "../preflight"
import type { HfFileInfo, HfRepoInfo } from "./api"
import { licenseOf } from "./license"
import { GiB, MiB, SD_EXT, SD_ROLE, type FitDraft } from "./rules"

/** One model's download may not exceed this, whatever the disk budget says. */
export const MODEL_MAX_BYTES = 40 * GiB
/** A file without a published checksum is only trusted when it is small (configs, tokenizers). */
export const UNVERIFIED_FILE_MAX_BYTES = 16 * MiB
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,200}$/

export type Selection = Partial<Record<StudioHfRole, StudioEngineFile[]>>

const reason = (key: string, params: Record<string, string> = {}): StudioHfReason => ({ key, params })
const gb = (bytes: number): string => (bytes / GiB).toFixed(1)

export const refOf = (repo: string, revision: string, file: HfFileInfo, dest?: string): StudioEngineFile => ({
  repo, revision, path: file.path, bytes: file.bytes, sha256: file.sha256 ?? "", ...(dest ? { dest } : {}),
})

/** The preselection of a draft as file refs (every slot's `selected`, or its single known-good prefill), per role. */
export function defaultSelection(draft: FitDraft, info: HfRepoInfo): Selection {
  const selection: Selection = {}
  for (const slot of draft.slots) {
    const picked = slot.selected.map((f) => refOf(info.repo, info.sha, f, draft.dest[f.path]))
    selection[slot.role] = picked.length || slot.prefill.length !== 1 ? picked : [{ ...slot.prefill[0]! }]
  }
  return selection
}

/** The slot roles of a draft, in order (for sd.cpp the main weights first, then the companions in command-line order). */
export function roleOrder(draft: FitDraft): StudioHfRole[] {
  return draft.slots.map((slot) => slot.role)
}

export function flatten(selection: Selection, order: StudioHfRole[]): StudioEngineFile[] {
  return order.flatMap((role) => selection[role] ?? [])
}

export function ramEstimate(draft: FitDraft, bytes: number): number {
  if (draft.engineId === "sdcpp") return Math.round(bytes * 1.5 + 1.5 * GiB)
  if (draft.family === "whisper-ct2") return Math.round(bytes * 1.3 + 0.5 * GiB)
  return Math.round(bytes + 600 * MiB)
}

export interface PlanContext {
  info: HfRepoInfo
  host: HostFigures
  /** Memory cap of the engine (its limits, or the defaults before it exists). */
  engineMemoryBytes: number
  engineInstalled: boolean
  tokenSet: boolean
  /** Ids already in the engine (built-in or added). */
  existingModelIds: ReadonlySet<string>
  /** Other repos the selection draws from. */
  extraRepos?: ReadonlyArray<{ repo: string; gated: boolean }>
}

/** A stable id for an sd.cpp model: the repo, plus a short digest of the exact files so two quant choices do not collide. */
export function sdModelId(repo: string, files: StudioEngineFile[]): string {
  const slug = repo.replace(/\//g, "--").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80)
  const digest = createHash("sha1").update(files.map((f) => `${f.repo}@${f.revision}:${f.path}`).join("|")).digest("hex").slice(0, 8)
  return `hf-${slug}-${digest}`
}

export function modelIdOf(draft: FitDraft, info: HfRepoInfo, selection: Selection): string {
  if (draft.speachesId) return draft.speachesId
  return sdModelId(info.repo, flatten(selection, roleOrder(draft)))
}

/** Problems with the chosen files themselves (roles, names, sizes): reasons, empty when fine. */
export function checkSelection(draft: FitDraft, selection: Selection): StudioHfReason[] {
  const reasons: StudioHfReason[] = []
  if (draft.mode === "speaches-pull") return reasons
  const known = new Set<StudioHfRole>(draft.slots.map((slot) => slot.role))
  for (const role of Object.keys(selection) as StudioHfRole[]) if (!known.has(role) && (selection[role]?.length ?? 0) > 0) reasons.push(reason("studioHf.badRole", { role }))
  const names = new Set<string>()
  for (const slot of draft.slots) {
    const files = selection[slot.role] ?? []
    if (slot.required && files.length === 0) reasons.push(reason("studioHf.missingRole", { role: slot.role }))
    if (!slot.multi && files.length > 1) reasons.push(reason("studioHf.tooManyFiles", { role: slot.role }))
    for (const file of files) {
      const name = file.dest ?? basename(file.path)
      if (!SAFE_NAME.test(name)) reasons.push(reason("studioHf.badFileName", { name: name.slice(0, 80) }))
      if (draft.engineId === "sdcpp" && !SD_EXT.test(file.path)) reasons.push(reason("studioHf.badFileType", { name: basename(file.path) }))
      if (names.has(name)) reasons.push(reason("studioHf.duplicateName", { name }))
      names.add(name)
      if (!file.sha256 && file.bytes > UNVERIFIED_FILE_MAX_BYTES) reasons.push(reason("studioHf.noChecksum", { name: basename(file.path), size: String(file.bytes) }))
      if (file.bytes <= 0) reasons.push(reason("studioHf.emptyFile", { name: basename(file.path) }))
    }
  }
  return reasons
}

export function planOf(draft: FitDraft, selection: Selection, ctx: PlanContext, label?: string): StudioHfPlan {
  const reasons: StudioHfReason[] = []
  const files = draft.mode === "speaches-pull" ? draft.pullFiles.map((f) => refOf(ctx.info.repo, ctx.info.sha, f)) : flatten(selection, roleOrder(draft))
  const diskBytes = files.reduce((sum, f) => sum + f.bytes, 0)
  const ramBytes = ramEstimate(draft, diskBytes)
  const modelId = modelIdOf(draft, ctx.info, selection)
  if (!ctx.engineInstalled) reasons.push(reason("studioHf.engineNotInstalled", { engine: draft.engineId }))
  if ((ctx.info.gated !== "no" || ctx.info.private || ctx.extraRepos?.some((r) => r.gated)) && !ctx.tokenSet) reasons.push(reason("studioHf.needsToken"))
  if (ctx.existingModelIds.has(modelId)) reasons.push(reason("studioHf.alreadyAdded", { model: modelId }))
  reasons.push(...checkSelection(draft, selection))
  if (diskBytes <= 0) reasons.push(reason("studioHf.emptyModel"))
  if (diskBytes > MODEL_MAX_BYTES) reasons.push(reason("studioHf.modelTooLarge", { size: gb(diskBytes), max: gb(MODEL_MAX_BYTES) }))
  if (ramBytes > ctx.engineMemoryBytes) reasons.push(reason("studioHf.needsMoreRam", { need: gb(ramBytes), cap: gb(ctx.engineMemoryBytes) }))
  try { checkPreflight({ host: ctx.host, memoryBytes: 0, addBytes: diskBytes }) } catch (error) {
    if (error instanceof PreflightFailure) reasons.push(reason(error.reasonKey, { add: gb(diskBytes), free: gb(ctx.host.diskFreeBytes) }))
    else throw error
  }
  return { ok: reasons.length === 0, modelId, label: label?.trim() || draft.label, diskBytes, ramBytes, reasons }
}

/** The sd.cpp recipe for the chosen files: where each goes and the flags that load them. */
export function sdcppRunOf(draft: FitDraft, selection: Selection): StudioSdcppRun {
  const arch = draft.arch!
  const layout: Record<string, string> = {}
  const flags: StudioSdcppRun["flags"] = []
  const order: StudioHfRole[] = [arch.mainRole, ...arch.companions.map((c) => c.role)]
  for (const role of order) {
    const file = selection[role]?.[0]
    if (!file) continue
    const name = file.dest ?? basename(file.path)
    const place = SD_ROLE[role]!
    layout[name] = place.folder
    flags.push(place.flag, { path: `${place.folder}/${name}` })
  }
  flags.push(...arch.extraFlags)
  const main = selection[arch.mainRole]?.[0]
  const schnell = arch.id === "flux1" && /schnell/i.test(main?.path ?? "")
  return { layout, flags, sample: { ...arch.sample, ...(schnell ? { steps: 4, distilled: undefined } : {}) }, maxSide: arch.maxSide, sides: arch.sides }
}

export interface BuildInput {
  draft: FitDraft
  info: HfRepoInfo
  selection: Selection
  url: string
  now: number
  label?: string
}

/** The model spec a user-added model is registered with. Pure: the same input gives the same spec. */
export function buildModelSpec({ draft, info, selection, url, now, label }: BuildInput): StudioEngineModelSpec {
  const pull = draft.mode === "speaches-pull"
  const files = pull ? draft.pullFiles.map((f) => refOf(info.repo, info.sha, f)) : flatten(selection, roleOrder(draft))
  const bytes = files.reduce((sum, f) => sum + f.bytes, 0)
  const lic = licenseOf(info)
  const modelId = modelIdOf(draft, info, selection)
  const user: StudioUserModelOrigin = {
    repo: info.repo, revision: info.sha, url, addedAt: now, fitId: draft.fitId, mode: draft.mode, speachesId: draft.speachesId, verified: draft.verified,
    warnings: draft.warnings.map((w) => w.key), files: pull ? files : [],
  }
  const base = {
    id: modelId, kind: draft.kind, audioKind: draft.audioKind, label: (label?.trim() || draft.label).slice(0, 80), descriptionKey: "studio.engines.model.user",
    languages: draft.languages, voices: draft.voices, diskBytes: bytes, ramBytes: ramEstimate(draft, bytes),
    license: lic.license ?? lic.licenseName ?? "unknown", commercialOk: lic.commercialOk, tier: "experimental" as const,
    speed: { realTimeFactor: null, secondsPerItem: null, measured: false }, user,
  }
  if (pull) return { ...base, source: { type: "speaches", id: draft.speachesId! } }
  if (draft.engineId === "sdcpp") return { ...base, source: { type: "hf", files }, sdcppRun: sdcppRunOf(draft, selection) }
  return { ...base, source: { type: "hf", files } }
}
