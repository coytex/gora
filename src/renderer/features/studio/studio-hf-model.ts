import type { Translate } from "../../../shared/i18n"
import type { StudioEngineFile, StudioHfFile, StudioHfFit, StudioHfInstallInput, StudioHfPreview, StudioHfReason, StudioHfRole, StudioHfSlot } from "../../../shared/studio-engines"

/** The files chosen per role. A role with no entry or an empty list has no file. */
export type HfSelection = Partial<Record<StudioHfRole, StudioEngineFile[]>>

export const fileKey = (file: Pick<StudioEngineFile, "repo" | "path">): string => `${file.repo}\u0000${file.path}`

/** A reason the server gave as data: its own i18n key with the params filled in; an unknown key shows as itself. */
export function reasonText(t: Translate, reason: StudioHfReason): string {
  // The server names its disk and memory texts "studio.engines.*"; they live in the studioEngines pack.
  const key = reason.key.startsWith("studio.engines.") ? `studioEngines.${reason.key.slice("studio.engines.".length)}` : reason.key
  const text = t(key, reason.params)
  return text === key ? reason.key : text
}

/** Opens a link in the system browser (desktop) or a new tab. */
export function openExternal(url: string): void {
  const api = (window as { desktopApi?: { openExternal?: (url: string) => Promise<void> } }).desktopApi
  if (api?.openExternal) void api.openExternal(url)
  else window.open(url, "_blank", "noopener")
}

/** The preselection of the preview; a slot the repo cannot fill starts with the known-good files of the catalogue (visible, replaceable). */
export function initialSelection(fit: StudioHfFit): HfSelection {
  const selection: HfSelection = {}
  for (const slot of fit.slots) selection[slot.role] = slot.selected.length > 0 ? slot.selected : slot.prefill
  return selection
}

/** Roles of the install request: every slot lists its files (an empty list means no file); a whole-repo model sends none. */
export function rolesOf(fit: StudioHfFit, selection: HfSelection): StudioHfInstallInput["roles"] {
  if (fit.mode === "speaches-pull") return {}
  const roles: StudioHfInstallInput["roles"] = {}
  for (const slot of fit.slots) roles[slot.role] = (selection[slot.role] ?? []).map((file) => ({ repo: file.repo, revision: file.revision, path: file.path }))
  return roles
}

export function installInput(preview: StudioHfPreview, fit: StudioHfFit, url: string, selection: HfSelection, label?: string): StudioHfInstallInput {
  const name = label?.trim()
  return {
    engineId: fit.engineId, fitId: fit.fitId, url, revision: preview.revision, roles: rolesOf(fit, selection),
    ...(name && name !== fit.label ? { label: name.slice(0, 80) } : {}),
  }
}

/** Required slots that have no file yet. */
export const missingSlots = (fit: StudioHfFit, selection: HfSelection): StudioHfSlot[] =>
  fit.mode === "speaches-pull" ? [] : fit.slots.filter((slot) => slot.required && (selection[slot.role]?.length ?? 0) === 0)

export type HfLicense = "commercial" | "personal" | "unknown"
/** Conservative: only a recognised permissive licence is «fine for commercial work»; null stays visible as unknown. */
export const licenseOf = (preview: Pick<StudioHfPreview, "commercialOk">): HfLicense =>
  preview.commercialOk === true ? "commercial" : preview.commercialOk === false ? "personal" : "unknown"

const WEIGHT_FILE = /\.(gguf|safetensors|ckpt|pt|pth|bin|onnx)$/i

/** Files of another repo the owner could take for a role: the ones the server named for it, else any weights file. */
export function companionCandidates(preview: StudioHfPreview, role: StudioHfRole): StudioEngineFile[] {
  const named = preview.files.filter((file) => file.roles.includes(role))
  const pool: StudioHfFile[] = named.length > 0 ? named : preview.files.filter((file) => WEIGHT_FILE.test(file.path))
  return pool.map((file) => ({ repo: preview.repo, revision: preview.revision, path: file.path, bytes: file.bytes, sha256: file.sha256 ?? "" }))
}

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1)

/** The files a role may take in the main repo, flattened in the server's group order. */
export const slotFiles = (slot: StudioHfSlot): StudioEngineFile[] => slot.groups.flatMap((group) => group.files)

export const repoUrl = (repo: string): string => `https://huggingface.co/${repo}`
