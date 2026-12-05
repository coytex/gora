/**
 * The desktop half of «install a second server from the first»: ask the Gora server this computer is connected to for
 * its image (`GET /installer/image-info`), and download the `docker save` stream (`GET /installer/image`) to a file the
 * engine then uploads to the new host. The device token is added by the connection, inside the main process.
 */
import { createWriteStream } from "node:fs"
import { existsSync } from "node:fs"
import { rename, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { InstallerError } from "./engine"
import { DEFAULT_SERVER_IMAGE, IMAGE_FILE_EXTENSIONS, IMPORTED_IMAGE_REF, UNSET_IMAGE_REF, type ImageCandidates, type ImageSource } from "../../../shared/server-installer"

/** The part of ServerConnection this module needs. */
export interface ServerResourceFetcher {
  fetchServerResource(path: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response>
}

export const IMAGE_INFO_PATH = "/installer/image-info"
export const IMAGE_PATH = "/installer/image"

/** The connected server's image reference, or null when this computer is not connected to a server or it cannot serve one. */
export async function probeConnectedImage(connection: ServerResourceFetcher | null, timeoutMs = 4000): Promise<{ ref: string } | null> {
  if (!connection) return null
  try {
    const response = await connection.fetchServerResource(IMAGE_INFO_PATH, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return null
    const body = (await response.json()) as { available?: unknown; ref?: unknown }
    return body.available === true && typeof body.ref === "string" && body.ref ? { ref: body.ref } : null
  } catch {
    return null
  }
}

/** Download the connected server's image to `dest` (written to a temporary name first, so a cut stream leaves nothing). */
export async function downloadServerImage(connection: ServerResourceFetcher, dest: string, onProgress: (bytes: number) => void): Promise<void> {
  const response = await connection.fetchServerResource(IMAGE_PATH)
  if (!response.ok || !response.body) {
    throw new InstallerError("invalid-input", `The connected Gora server could not provide its image (HTTP ${response.status})`)
  }
  let bytes = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length
      onProgress(bytes)
      callback(null, chunk)
    },
  })
  const part = `${dest}.part`
  try {
    await pipeline(Readable.fromWeb(response.body as never), counter, createWriteStream(part, { mode: 0o600 }))
    if (bytes === 0) throw new InstallerError("invalid-input", "The connected Gora server sent an empty image")
    await rename(part, dest)
  } catch (error) {
    await rm(part, { force: true })
    throw error
  }
}

/** A picked image file must be a readable .tar / .tar.gz / .tgz. */
export async function checkImageFile(path: string): Promise<void> {
  const lower = path.toLowerCase()
  if (!IMAGE_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension))) throw new InstallerError("invalid-input", "The image file must be a .tar or .tar.gz")
  const info = await stat(path).catch(() => null)
  if (!info?.isFile() || info.size === 0) throw new InstallerError("no-key-file", "The image file was not found")
}

/** Candidates of this build: the environment image and the registry reference (GORA_REGISTRY_REF, empty until published). */
export function envImageCandidates(config: { image: ImageSource }, env: NodeJS.ProcessEnv = process.env): Pick<ImageCandidates, "env" | "registryRef"> {
  return {
    env: config.image.ref === UNSET_IMAGE_REF ? null : config.image,
    registryRef: env.GORA_REGISTRY_REF?.trim() ?? DEFAULT_SERVER_IMAGE,
  }
}

/**
 * The image shipped with this build: `server-image/gora-server.tar.gz` (or `.tar`) in the resources folder, written by
 * scripts/release/bundle-server-image.sh before packaging. It works with no server connection and no registry, so the
 * first-run wizard on a fresh computer has a source. The install script retags a loaded image, so any tag inside is fine.
 */
export function bundledImageSource(resourcesDir: string | undefined, exists: (path: string) => boolean = existsSync): ImageSource | null {
  if (!resourcesDir) return null
  for (const name of ["gora-server.tar.gz", "gora-server.tgz", "gora-server.tar"]) {
    const tarPath = join(resourcesDir, "server-image", name)
    if (exists(tarPath)) return { kind: "local-tar", ref: IMPORTED_IMAGE_REF, tarPath }
  }
  return null
}
