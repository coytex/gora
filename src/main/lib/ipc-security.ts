import { normalize, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export function isTrustedControlIpcUrl(
  rawUrl: string,
  options: {
    trustedRendererFilePaths?: string[]
    /**
     * The dev server origin (ELECTRON_RENDERER_URL). Pass it only when the
     * app is not packaged; without it no http(s) sender is trusted.
     */
    devRendererUrl?: string | null
  } = {},
): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  if (url.username || url.password) return false
  if (url.protocol === "file:") {
    const trustedPaths = options.trustedRendererFilePaths ?? []
    if (trustedPaths.length === 0) return false
    const senderPath = fileUrlPath(url)
    if (!senderPath) return false
    return trustedPaths.some((trustedPath) =>
      sameFilePath(senderPath, trustedPath),
    )
  }
  if (!["http:", "https:"].includes(url.protocol)) return false
  const devOrigin = loopbackOrigin(options.devRendererUrl)
  return devOrigin !== null && url.origin === devOrigin
}

function loopbackOrigin(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (!["http:", "https:"].includes(url.protocol)) return null
  if (url.username || url.password) return null
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase())
  ) {
    return null
  }
  return url.origin
}

function fileUrlPath(url: URL): string | null {
  try {
    return fileURLToPath(url)
  } catch {
    return null
  }
}

function sameFilePath(left: string, right: string): boolean {
  const normalizedLeft = normalizeResolvedPath(left)
  const normalizedRight = normalizeResolvedPath(right)
  if (process.platform === "win32") {
    return normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
  }
  return normalizedLeft === normalizedRight
}

function normalizeResolvedPath(filePath: string): string {
  return resolve(normalize(filePath))
}
