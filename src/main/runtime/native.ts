import type { RuntimeHost } from "./types"

/**
 * Native desktop operations contract (server-runtime slice S4).
 *
 * Shared domain code must not import `dialog`, `shell`, `clipboard` or
 * `Notification` from `electron`. It calls the installed runtime
 * (`getRuntime().native`) and each runtime decides what that means:
 *  - Electron: delegates to the real APIs (see `./electron/native.ts`).
 *  - Node server: every operation except `trash()` throws `CapabilityError`
 *    (see `./node/native.ts`); the tRPC error formatter turns that into
 *    PRECONDITION_FAILED with `data.capability`, so the desktop can fall back
 *    to doing the operation on the Mac.
 *  - Tests: unsupported unless a test overrides a method (see `./testing.ts`).
 */

export interface FileFilter {
  name: string
  extensions: string[]
}

export type CapabilityCode =
  | "native.pickFiles"
  | "native.pickDirectory"
  | "native.saveFile"
  | "native.openExternal"
  | "native.openPath"
  | "native.showItemInFolder"
  | "native.trash"
  | "native.clipboard"
  | "native.notify"
  | "lifecycle.relaunch"

/** The runtime cannot perform this operation (e.g. a headless server has no dialogs). */
export class CapabilityError extends Error {
  readonly code = "CAPABILITY_UNSUPPORTED" as const

  constructor(
    readonly capability: CapabilityCode,
    readonly runtime: RuntimeHost["kind"],
  ) {
    super(`${capability} is not supported by the ${runtime} runtime`)
    this.name = "CapabilityError"
  }
}

/** Duck-typed so it also matches errors that crossed a module-reload boundary. */
export function isCapabilityError(error: unknown): error is CapabilityError {
  if (error instanceof CapabilityError) return true
  if (typeof error !== "object" || error === null) return false
  const candidate = error as { code?: unknown; capability?: unknown }
  return (
    candidate.code === "CAPABILITY_UNSUPPORTED" &&
    typeof candidate.capability === "string"
  )
}

/**
 * Window addressing for dialogs (Electron only; ignored by the server):
 *  - omitted: no parent window (application-modal dialog);
 *  - a number: that window, or the focused one if it no longer exists;
 *  - null: the focused window, else the first open window.
 */
export type DialogWindowId = number | null | undefined

export interface PickFilesOptions {
  title?: string
  /** Label of the confirm button (macOS). */
  buttonLabel?: string
  filters?: FileFilter[]
  multiple?: boolean
  windowId?: DialogWindowId
}

export interface PickDirectoryOptions {
  title?: string
  /** Label of the confirm button (macOS). */
  buttonLabel?: string
  defaultPath?: string
  /** Offer a "New Folder" button (macOS). */
  createDirectory?: boolean
  windowId?: DialogWindowId
}

export interface SaveFileOptions {
  defaultPath: string
  filters?: FileFilter[]
  windowId?: DialogWindowId
}

export interface NativeOps {
  /** Selected paths, or null when the user cancelled. */
  pickFiles(opts: PickFilesOptions): Promise<string[] | null>
  /** Selected directory, or null when the user cancelled. */
  pickDirectory(opts: PickDirectoryOptions): Promise<string | null>
  /** Chosen destination, or null when the user cancelled. */
  saveFile(opts: SaveFileOptions): Promise<string | null>
  openExternal(url: string): Promise<void>
  /** Rejects with the OS-reported message when the path cannot be opened. */
  openPath(path: string): Promise<void>
  showItemInFolder(path: string): Promise<void>
  /** Electron: the OS trash. Server: moved into `paths.trash/<date>/`. */
  trash(path: string): Promise<void>
  clipboardWrite(text: string): Promise<void>
  notify(opts: { title: string; body: string }): Promise<void>
}

/**
 * `openPath` for callers that historically ignored the error string
 * `shell.openPath` resolves with. A missing capability still surfaces.
 */
export async function openPathBestEffort(native: NativeOps, path: string): Promise<void> {
  try {
    await native.openPath(path)
  } catch (error) {
    if (isCapabilityError(error)) throw error
  }
}
