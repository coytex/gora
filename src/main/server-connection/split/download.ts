/**
 * Download server assets for the desktop halves (S16, plan §7 "Desktop
 * cache"): `GET /assets/:id` through the authenticated fetch into
 * `${userData}/cache/assets/<serverId>/<assetId>/<safeName>` (an asset id
 * never changes content, so an existing complete file is reused), or into an
 * explicit destination for Markdown exports. Written via a `.part` file and
 * renamed, so a half-downloaded file is never mistaken for a complete one.
 */
import { createWriteStream } from "node:fs"
import { mkdir, rename, rm, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { safeFileName } from "../../lib/assets/confine"
import type { SplitDeps } from "./types"

export class DownloadError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "DownloadError"
  }
}

/** Stream `GET /assets/:id` into `destination` (parent directories are created). */
export async function downloadAssetTo(
  deps: Pick<SplitDeps, "fetchResource">,
  assetId: string,
  destination: string,
  options: { signal?: AbortSignal } = {},
): Promise<{ path: string; bytes: number }> {
  const response = await deps.fetchResource(`/assets/${encodeURIComponent(assetId)}`, { method: "GET", signal: options.signal })
  if (!response.ok) {
    let reason = `HTTP ${response.status}`
    try {
      const body = (await response.json()) as { error?: string }
      if (typeof body.error === "string") reason = body.error
    } catch {
      // keep the status
    }
    throw new DownloadError(
      reason === "asset_external" ? "asset_external" : "download_failed",
      reason === "asset_external"
        ? `Asset ${assetId} lives on another Mac and is not stored on the server`
        : `Asset ${assetId} could not be downloaded (${reason})`,
      response.status,
    )
  }
  if (!response.body) throw new DownloadError("empty_body", `Asset ${assetId} came back without a body`)
  await mkdir(dirname(destination), { recursive: true })
  const part = `${destination}.part`
  try {
    await pipeline(Readable.fromWeb(response.body as import("stream/web").ReadableStream), createWriteStream(part), {
      signal: options.signal,
    })
    await rename(part, destination)
  } catch (error) {
    await rm(part, { force: true }).catch(() => {})
    throw error
  }
  const info = await stat(destination)
  return { path: destination, bytes: info.size }
}

/**
 * The cached copy of an asset, downloading it when missing or when its size
 * disagrees with the server's record. Returns the local path to open/reveal.
 */
export async function downloadAssetToCache(
  deps: Pick<SplitDeps, "fetchResource" | "cacheDir" | "log">,
  asset: { id: string; name: string; size?: number | null },
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  if (!/^[a-z0-9]{8,64}$/.test(asset.id)) throw new DownloadError("invalid_asset_id", "Invalid asset id")
  const target = join(deps.cacheDir, asset.id, safeFileName(asset.name))
  try {
    const info = await stat(target)
    if (info.isFile() && (asset.size === undefined || asset.size === null || info.size === asset.size)) return target
  } catch {
    // not cached yet
  }
  const { bytes } = await downloadAssetTo(deps, asset.id, target, options)
  deps.log(`[server-connection] cached asset ${asset.id} (${bytes} bytes) at ${target}`)
  return target
}
