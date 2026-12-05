/**
 * The Mac side of files an agent sent into a chat (contract C2): «Открыть»,
 * «Сохранить как…» and «Показать в Finder» for a `gora-asset://<id>` file.
 *
 * Bytes come through the asset protocol (`fetchAsset`: in server mode the
 * main process adds the device token, in local mode it streams from the
 * assets root), land in a `.part` file and are renamed, so a half-downloaded
 * file is never taken for a whole one. What opens is a copy in the cache
 * (`<cacheDir>/<assetId>/<safe name>`), never a path the window names; a
 * file macOS would run, mount or unpack is revealed in Finder instead of
 * opened, and `reveal` only shows paths this module produced.
 */
import { createWriteStream } from "node:fs"
import { mkdir, rename, rm, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { ASSET_ID_PATTERN } from "../assets/confine"

export type ChatFileErrorCode = "invalid_asset" | "not_found" | "download_failed" | "no_connection"

export class ChatFileError extends Error {
  constructor(readonly code: ChatFileErrorCode, message: string) {
    super(message)
    this.name = "ChatFileError"
  }
}

export interface ChatFilesDeps {
  /** `<userData>/cache/chat-files`: where «Открыть» keeps its copies. */
  cacheDir: string
  /** The Downloads folder: where the Save As dialog starts. */
  downloadsDir: string
  /** The asset's bytes (`gora-asset://<id>` through the asset protocol). */
  fetchAsset: (assetId: string, signal?: AbortSignal) => Promise<Response>
  openPath: (path: string) => Promise<string>
  showItemInFolder: (path: string) => void
  /** The chosen destination, or null when the owner cancelled. */
  showSaveDialog: (options: { defaultPath: string }) => Promise<string | null>
  /** Files that macOS would run or unpack when opened (they are only revealed). */
  isRunnableName: (name: string) => boolean
  /** Mark a finished download as one that came from the network (Gatekeeper). */
  markQuarantined?: (path: string) => Promise<void>
  /** A free name next to existing files (`name (2).ext`). */
  freeName: (dir: string, name: string) => Promise<string>
}

export type OpenResult = { opened: true; path: string } | { opened: false; reason: "runnable"; path: string } | { opened: false; reason: "no_app"; path: string }
export type SaveResult = { saved: false } | { saved: true; path: string }

const KNOWN_PATHS_LIMIT = 500

function assertAssetId(assetId: unknown): string {
  if (typeof assetId !== "string" || !ASSET_ID_PATTERN.test(assetId)) throw new ChatFileError("invalid_asset", "Invalid asset id")
  return assetId
}

/**
 * A Mac file name from a name the server (an agent) chose: its last segment,
 * no slashes, colons or control characters, no leading dots, at most 120
 * characters (the extension is kept). Letters of any language stay.
 */
export function chatFileName(name: unknown): string {
  const last = (typeof name === "string" ? name : "").split(/[\\/]/).pop() ?? ""
  // eslint-disable-next-line no-control-regex
  const cleaned = last.replace(/[\u0000-\u001f\u007f:]+/g, "_").replace(/^[.\s]+/, "").trim()
  if (!cleaned) return "file"
  if (cleaned.length <= 120) return cleaned
  const dot = cleaned.lastIndexOf(".")
  const ext = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : ""
  return cleaned.slice(0, 120 - ext.length) + ext
}

export function createChatFilesDesktop(deps: ChatFilesDeps) {
  /** Paths this module wrote: the only ones `reveal` accepts. */
  const produced = new Set<string>()
  const remember = (path: string) => {
    produced.delete(path)
    produced.add(path)
    while (produced.size > KNOWN_PATHS_LIMIT) produced.delete(produced.values().next().value!)
  }

  async function download(assetId: string, destination: string, signal?: AbortSignal): Promise<number> {
    let response: Response
    try {
      response = await deps.fetchAsset(assetId, signal)
    } catch (error) {
      throw new ChatFileError("no_connection", error instanceof Error ? error.message : String(error))
    }
    if (response.status === 404) throw new ChatFileError("not_found", `Asset ${assetId} not found`)
    if (!response.ok || !response.body) throw new ChatFileError("download_failed", `Asset ${assetId} could not be downloaded (HTTP ${response.status})`)
    await mkdir(dirname(destination), { recursive: true })
    const part = `${destination}.part`
    try {
      await pipeline(Readable.fromWeb(response.body as import("stream/web").ReadableStream), createWriteStream(part), { signal })
      await deps.markQuarantined?.(part)
      await rename(part, destination)
    } catch (error) {
      await rm(part, { force: true }).catch(() => {})
      throw error
    }
    return (await stat(destination)).size
  }

  /** The cached copy of an asset (downloaded when missing or when its size differs from `size`). */
  async function cachedCopy(assetId: string, name: string, size?: number, signal?: AbortSignal): Promise<string> {
    const target = join(deps.cacheDir, assetId, chatFileName(name))
    try {
      const info = await stat(target)
      if (info.isFile() && info.size > 0 && (size === undefined || info.size === size)) return target
    } catch {
      // not cached yet
    }
    await download(assetId, target, signal)
    return target
  }

  return {
    /** «Открыть»: the file in the app macOS picks for it (a runnable one is revealed instead). */
    async open(input: { assetId: string; name: string; size?: number }, signal?: AbortSignal): Promise<OpenResult> {
      const assetId = assertAssetId(input.assetId)
      const path = await cachedCopy(assetId, input.name, input.size, signal)
      remember(path)
      if (deps.isRunnableName(chatFileName(input.name))) {
        deps.showItemInFolder(path)
        return { opened: false, reason: "runnable", path }
      }
      const failure = await deps.openPath(path)
      if (failure) {
        deps.showItemInFolder(path)
        return { opened: false, reason: "no_app", path }
      }
      return { opened: true, path }
    },

    /** «Сохранить как…»: asks where, then writes the file there. */
    async saveAs(input: { assetId: string; name: string }, signal?: AbortSignal): Promise<SaveResult> {
      const assetId = assertAssetId(input.assetId)
      const name = chatFileName(input.name)
      const chosen = await deps.showSaveDialog({ defaultPath: join(deps.downloadsDir, await deps.freeName(deps.downloadsDir, name)) })
      if (!chosen) return { saved: false }
      await download(assetId, chosen, signal)
      remember(chosen)
      return { saved: true, path: chosen }
    },

    /** «Показать в Finder» for a file this module saved or opened; false for any other path. */
    reveal(path: unknown): boolean {
      if (typeof path !== "string" || !produced.has(path)) return false
      deps.showItemInFolder(path)
      return true
    },
  }
}

export type ChatFilesDesktop = ReturnType<typeof createChatFilesDesktop>
