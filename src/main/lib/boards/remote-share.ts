const BOARD_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u
const BOARD_PATH_PREFIX = "/boards/v1/boards/"

export interface ParsedBoardShareUrl {
  origin: string
  boardId: string
  accessToken: string | null
  normalizedUrl: string
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === "localhost"
    || host.endsWith(".localhost")
    || host === "[::1]"
    || /^127(?:\.\d{1,3}){3}$/u.test(host)
}

/**
 * Parses the documented board share URL without making any network request.
 * Callers must treat `accessToken` as a secret and keep it in main-process memory.
 */
export function parseBoardShareUrl(value: string): ParsedBoardShareUrl {
  if (!value || value.trim() !== value) {
    throw new Error("Board share URL must be a single, non-empty URL")
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("Board share URL must be a valid HTTP(S) URL")
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Board share URL must use HTTP or HTTPS")
  }
  // Share URLs carry bearer/access secrets on every request, so plain HTTP is
  // accepted only for a loopback development server.
  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    throw new Error("Board share URL must use HTTPS (HTTP is allowed only for localhost)")
  }
  if (!url.hostname || url.username || url.password) {
    throw new Error("Board share URL must include a hostname and no user credentials")
  }
  if (url.port && (!/^\d+$/u.test(url.port) || Number(url.port) < 1 || Number(url.port) > 65_535)) {
    throw new Error("Board share URL port must be between 1 and 65535")
  }
  if (!url.pathname.startsWith(BOARD_PATH_PREFIX)) {
    throw new Error("Board share URL must use the /boards/v1/boards/{boardId} path")
  }

  const boardId = url.pathname.slice(BOARD_PATH_PREFIX.length)
  if (!BOARD_ID_PATTERN.test(boardId)) {
    throw new Error("Board share URL must contain a valid board ID and no path suffix")
  }

  const normalizedUrl = new URL(`${url.origin}${BOARD_PATH_PREFIX}${encodeURIComponent(boardId)}`)
  const accessToken = url.searchParams.get("access")

  return {
    origin: url.origin,
    boardId,
    accessToken: accessToken || null,
    normalizedUrl: normalizedUrl.toString(),
  }
}
