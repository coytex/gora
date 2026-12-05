/**
 * The official Claude Code release bucket: which version is newest, and a
 * verified download of one version for this platform. Same source and same
 * SHA-256 check as scripts/download-claude-binary.mjs (a test keeps the two
 * base URLs equal); this copy runs inside the server at run time.
 */
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { chmod, mkdir, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { isClaudeCodeVersion, type ClaudeCodeErrorCode } from "../../../shared/claude-code"

export const CLAUDE_CODE_DIST_BASE =
  "https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases"

/** Release folder and file name per `${platform}-${arch}`, as in the download script. */
const PLATFORMS: Record<string, { dir: string; binary: string }> = {
  "darwin-arm64": { dir: "darwin-arm64", binary: "claude" },
  "darwin-x64": { dir: "darwin-x64", binary: "claude" },
  "linux-arm64": { dir: "linux-arm64", binary: "claude" },
  "linux-x64": { dir: "linux-x64", binary: "claude" },
}

export class ClaudeCodeError extends Error {
  constructor(readonly code: ClaudeCodeErrorCode, readonly detail = "") {
    super(detail ? `${code}: ${detail}` : code)
    this.name = "ClaudeCodeError"
  }
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>

/** The newest published release. Fails instead of guessing: an unknown version is never installed. */
export async function fetchLatestClaudeCodeVersion(fetchImpl: FetchLike = fetch): Promise<string> {
  let text: string
  try {
    const response = await fetchImpl(`${CLAUDE_CODE_DIST_BASE}/latest`, { signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    text = (await response.text()).trim()
  } catch (error) {
    throw new ClaudeCodeError("lookup-failed", error instanceof Error ? error.message : String(error))
  }
  if (!isClaudeCodeVersion(text)) throw new ClaudeCodeError("lookup-failed", "invalid version")
  return text
}

function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256")
    const stream = createReadStream(path)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("end", () => resolve(hash.digest("hex")))
    stream.on("error", reject)
  })
}

export function claudePlatformKey(platform: string = process.platform, arch: string = process.arch): string | null {
  const key = `${platform}-${arch}`
  return PLATFORMS[key] ? key : null
}

/**
 * Downloads `version` to `<destDir>/<binary>`: manifest first, then the file
 * into a temporary name, checked against the manifest's SHA-256, made
 * executable and only then renamed into place. Nothing is left behind on a
 * failure. Returns the binary's path.
 */
export async function downloadClaudeCode(input: {
  version: string
  destDir: string
  platformKey?: string | null
  fetchImpl?: FetchLike
  signal?: AbortSignal
}): Promise<string> {
  const { version, destDir, fetchImpl = fetch, signal } = input
  if (!isClaudeCodeVersion(version)) throw new ClaudeCodeError("failed", "invalid version")
  const key = input.platformKey === undefined ? claudePlatformKey() : input.platformKey
  const platform = key ? PLATFORMS[key] : undefined
  if (!platform) throw new ClaudeCodeError("unsupported-platform", `${process.platform}-${process.arch}`)
  const target = join(destDir, platform.binary)
  const temp = `${target}.partial`
  try {
    let expected: string
    try {
      const response = await fetchImpl(`${CLAUDE_CODE_DIST_BASE}/${version}/manifest.json`, { signal })
      if (!response.ok) throw new Error(`manifest HTTP ${response.status}`)
      const manifest = (await response.json()) as { platforms?: Record<string, { checksum?: string }> }
      expected = manifest.platforms?.[platform.dir]?.checksum ?? ""
    } catch (error) {
      throw new ClaudeCodeError("download-failed", error instanceof Error ? error.message : String(error))
    }
    if (!/^[0-9a-f]{64}$/.test(expected)) throw new ClaudeCodeError("download-failed", "no checksum in the manifest")
    await mkdir(dirname(target), { recursive: true })
    try {
      const response = await fetchImpl(`${CLAUDE_CODE_DIST_BASE}/${version}/${platform.dir}/${platform.binary}`, { signal })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(temp, { mode: 0o755 }))
    } catch (error) {
      throw new ClaudeCodeError("download-failed", error instanceof Error ? error.message : String(error))
    }
    if ((await sha256(temp)) !== expected) throw new ClaudeCodeError("checksum-mismatch")
    await chmod(temp, 0o755)
    await rename(temp, target)
    return target
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}
