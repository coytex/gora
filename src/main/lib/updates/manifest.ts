/**
 * The release manifest: what one published build of one product is.
 *
 * A release lives in `<root>/<product>/<channel>/<version>/` next to its
 * `manifest.json` (this document, written once, byte-exact) and
 * `manifest.sig` (a detached Ed25519 signature over those exact bytes).
 * Clients verify the signature with the public key pinned in the app and
 * compare the artifact's sha256 and size before installing anything.
 *
 * Validation is strict on purpose: unknown fields are refused so what was
 * signed is exactly what is read.
 */

export const RELEASE_PRODUCTS = ["desktop-mac-arm64", "desktop-mac-x64", "desktop-win-x64", "desktop-linux-x64", "android-arm64"] as const
export type ReleaseProduct = (typeof RELEASE_PRODUCTS)[number]

export const RELEASE_CHANNELS = ["stable", "beta"] as const
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number]
export const DEFAULT_RELEASE_CHANNEL: ReleaseChannel = "stable"

/** Largest artifact the store accepts (a full desktop app is about 1 GB). */
export const MAX_ARTIFACT_BYTES = 4 * 1024 ** 3
export const MAX_NOTES_CHARS = 8000
export const MAX_MANIFEST_BYTES = 64 * 1024

export interface ReleaseManifest {
  product: ReleaseProduct
  channel: ReleaseChannel
  /** Semver, e.g. `0.0.114` or `2.0.0-beta.39`. */
  version: string
  /** Monotonic build number inside a version (desktop: build sequence; Android: versionCode). */
  build: number
  /** The server must be at least this version for the client to work. */
  minServerVersion: string
  maxServerVersion?: string
  /** File name of the artifact inside the release directory. */
  artifact: string
  sha256: string
  size: number
  notes: { ru: string; en: string }
  publishedAt: string
  /** Source commit, for humans. */
  commit?: string
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
/** Plain file name: no path, no leading dot. */
export const RELEASE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/
const KEYS = new Set(["product", "channel", "version", "build", "minServerVersion", "maxServerVersion", "artifact", "sha256", "size", "notes", "publishedAt", "commit"])
/** Names the store itself writes into a release directory. */
export const RESERVED_RELEASE_FILES: ReadonlySet<string> = new Set(["manifest.json", "manifest.sig", "SHA256"])

export function isReleaseProduct(value: unknown): value is ReleaseProduct {
  return typeof value === "string" && (RELEASE_PRODUCTS as readonly string[]).includes(value)
}
export function isReleaseChannel(value: unknown): value is ReleaseChannel {
  return typeof value === "string" && (RELEASE_CHANNELS as readonly string[]).includes(value)
}
export function isValidVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && SEMVER.test(value)
}

interface Parsed { core: [number, number, number]; pre: string[] }
function parseVersion(version: string): Parsed {
  const m = SEMVER.exec(version)
  if (!m) throw new Error(`invalid version: ${version}`)
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] }
}

/** Semver precedence (prerelease aware: `beta.9` < `beta.10` < release). Negative when a < b. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! < y.core[i]! ? -1 : 1
  if (x.pre.length === 0 || y.pre.length === 0) return x.pre.length === y.pre.length ? 0 : x.pre.length === 0 ? 1 : -1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

/** Order of two releases of one product: version first, then build. */
export function compareReleases(a: { version: string; build: number }, b: { version: string; build: number }): number {
  return compareVersions(a.version, b.version) || Math.sign(a.build - b.build)
}

/** Whether a server of `serverVersion` can serve this client release. */
export function isServerCompatible(manifest: Pick<ReleaseManifest, "minServerVersion" | "maxServerVersion">, serverVersion: string): boolean {
  if (!isValidVersion(serverVersion)) return false
  if (compareVersions(serverVersion, manifest.minServerVersion) < 0) return false
  if (manifest.maxServerVersion && compareVersions(serverVersion, manifest.maxServerVersion) > 0) return false
  return true
}

export type ManifestResult = { ok: true; manifest: ReleaseManifest } | { ok: false; errors: string[] }

/** Check an untrusted document (parsed JSON) against the schema. */
export function validateManifest(input: unknown): ManifestResult {
  const errors: string[] = []
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["manifest must be an object"] }
  const m = input as Record<string, unknown>
  for (const key of Object.keys(m)) if (!KEYS.has(key)) errors.push(`unknown field: ${key}`)
  if (!isReleaseProduct(m.product)) errors.push(`product must be one of ${RELEASE_PRODUCTS.join(", ")}`)
  if (!isReleaseChannel(m.channel)) errors.push(`channel must be one of ${RELEASE_CHANNELS.join(", ")}`)
  if (!isValidVersion(m.version)) errors.push("version must be semver (x.y.z or x.y.z-pre.N)")
  if (!Number.isSafeInteger(m.build) || (m.build as number) < 0) errors.push("build must be a non-negative integer")
  if (!isValidVersion(m.minServerVersion)) errors.push("minServerVersion must be semver")
  if (m.maxServerVersion !== undefined) {
    if (!isValidVersion(m.maxServerVersion)) errors.push("maxServerVersion must be semver")
    else if (isValidVersion(m.minServerVersion) && compareVersions(m.maxServerVersion, m.minServerVersion as string) < 0) errors.push("maxServerVersion is below minServerVersion")
  }
  if (typeof m.artifact !== "string" || !RELEASE_FILE_NAME.test(m.artifact) || RESERVED_RELEASE_FILES.has(m.artifact)) errors.push("artifact must be a plain file name")
  if (typeof m.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(m.sha256)) errors.push("sha256 must be 64 lowercase hex characters")
  if (!Number.isSafeInteger(m.size) || (m.size as number) <= 0 || (m.size as number) > MAX_ARTIFACT_BYTES) errors.push("size must be a positive integer within the artifact limit")
  const notes = m.notes as Record<string, unknown> | undefined
  if (!notes || typeof notes !== "object" || Array.isArray(notes) || Object.keys(notes).some((k) => k !== "ru" && k !== "en")
    || typeof notes.ru !== "string" || typeof notes.en !== "string" || notes.ru.length > MAX_NOTES_CHARS || notes.en.length > MAX_NOTES_CHARS) {
    errors.push(`notes must be { ru: string, en: string } up to ${MAX_NOTES_CHARS} characters each`)
  }
  if (typeof m.publishedAt !== "string" || Number.isNaN(Date.parse(m.publishedAt))) errors.push("publishedAt must be an ISO date")
  if (m.commit !== undefined && (typeof m.commit !== "string" || !/^[0-9A-Za-z._-]{1,64}$/.test(m.commit))) errors.push("commit must be a short id")
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, manifest: m as unknown as ReleaseManifest }
}

/** Parse manifest bytes (UTF-8 JSON) and validate them. */
export function parseManifestBytes(bytes: Buffer): ManifestResult {
  if (bytes.length === 0 || bytes.length > MAX_MANIFEST_BYTES) return { ok: false, errors: ["manifest size is out of range"] }
  let value: unknown
  try { value = JSON.parse(bytes.toString("utf8")) } catch { return { ok: false, errors: ["manifest is not valid JSON"] } }
  return validateManifest(value)
}

/** The canonical bytes a manifest is stored and signed as. */
export function serializeManifest(manifest: ReleaseManifest): Buffer {
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8")
}
