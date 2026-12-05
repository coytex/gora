/**
 * Files on a phone: every folder and every opened file is ONE step of the phone shell's stack (phone-nav.ts), so system Back,
 * the ‹ / ✕ buttons and a reload all walk folders and the viewer the same way. A folder is the registered screen `files`
 * (the bar stays); a file in the viewer or an editor is the screen `files-viewer` (full screen, the bar is hidden).
 * Pure helpers here; the workspace (features/files/files-workspace.tsx) reads the step and writes it through phoneNav.
 */
import type { PhoneEntry, PhoneTab } from "../../phone-model"

export const FILES_SCREEN = "files"
export const FILES_VIEWER_SCREEN = "files-viewer"
export type FilesMode = "view" | "note" | "code"
export const DEFAULT_FILES_PATH = "library"

export interface FilesStep {
  /** The folder (or `:starred`, `:recent`, `:trash`) behind the viewer. */
  path: string | null
  /** The file shown in the viewer or an editor (its row path). */
  open: string | null
  mode: FilesMode | null
}

export interface FilesStepInput { path: string; open?: string | null; mode?: FilesMode | null }

type ScreenEntry = Extract<PhoneEntry, { kind: "screen" }>
export const isFilesEntry = (entry: PhoneEntry): entry is ScreenEntry => entry.kind === "screen" && (entry.id === FILES_SCREEN || entry.id === FILES_VIEWER_SCREEN)

/** What the top entry says the workspace shows; null when the top entry is not a Files step. */
export function readFilesStep(entry: PhoneEntry): FilesStep | null {
  if (!isFilesEntry(entry)) return null
  const params = entry.params ?? {}
  const mode = params.mode === "note" || params.mode === "code" || params.mode === "view" ? params.mode : null
  const open = params.open || null
  return { path: params.path || null, open: open && entry.id === FILES_VIEWER_SCREEN ? open : null, mode: open && entry.id === FILES_VIEWER_SCREEN ? mode ?? "view" : null }
}

/** The stack entry for a folder (no `open`) or for a file in the viewer / an editor. */
export function filesEntry(tab: PhoneTab, step: FilesStepInput): ScreenEntry {
  const open = step.open || null
  const params: Record<string, string> = { path: step.path }
  if (open) { params.open = open; params.mode = step.mode ?? "view" }
  return { kind: "screen", tab, id: open ? FILES_VIEWER_SCREEN : FILES_SCREEN, params }
}

/** The folder the Files page opens in: the one remembered from the last visit. */
export function rememberedFilesPath(): string {
  try { return localStorage.getItem("files:path") || DEFAULT_FILES_PATH } catch { return DEFAULT_FILES_PATH }
}
