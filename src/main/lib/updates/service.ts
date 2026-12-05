/**
 * What the server offers a client asking «is there an update?» and the
 * `updates.channel` setting. The store (`./store.ts`) is read per call: a
 * release published by the CLI is visible at once, with no restart.
 */
import { kv } from "../db/kv"
import {
  compareReleases, DEFAULT_RELEASE_CHANNEL, isReleaseChannel, isServerCompatible,
  type ReleaseChannel, type ReleaseManifest, type ReleaseProduct,
} from "./manifest"
import { listReleases, readPointer, releaseDirName, serverPublicKeys, type StoredRelease } from "./store"

export interface UpdatesConfig {
  /** Release store root (`<profile>/releases`); null when the runtime has none (a desktop running locally). */
  root: string | null
  /** The version of this server, for min/max compatibility. */
  serverVersion: string
  /** Keys that count as «verified»; default: the key pinned in the build plus GORA_RELEASE_PUBKEY (`serverPublicKeys`). */
  publicKeys?: readonly string[]
}

const keysOf = (cfg: UpdatesConfig, env: NodeJS.ProcessEnv): readonly string[] => cfg.publicKeys ?? serverPublicKeys(env)

let config: UpdatesConfig = { root: null, serverVersion: "0.0.0" }
export function configureUpdates(next: UpdatesConfig): void { config = next }
export function updatesConfig(): UpdatesConfig { return config }

const CHANNEL_KEY = "updates_channel"
export function readUpdateChannel(): ReleaseChannel {
  try {
    const value = kv.get(CHANNEL_KEY)
    return isReleaseChannel(value) ? value : DEFAULT_RELEASE_CHANNEL
  } catch {
    return DEFAULT_RELEASE_CHANNEL
  }
}
export function writeUpdateChannel(channel: ReleaseChannel): void { kv.set(CHANNEL_KEY, channel) }

export interface OfferedRelease {
  manifest: ReleaseManifest
  /** The exact `manifest.json` text; the signature covers its UTF-8 bytes. */
  manifestText: string
  /** Base64 Ed25519 signature (`manifest.sig`). */
  signature: string
  /** Authenticated download paths on this server (Range supported). */
  artifactPath: string
  manifestPath: string
  signaturePath: string
}

export type LatestStatus = "available" | "up-to-date" | "blocked" | "none" | "unavailable"
export interface LatestAnswer {
  status: LatestStatus
  channel: ReleaseChannel
  serverVersion: string
  /** The release to install (status `available`) or the newest one for reference (`up-to-date`, `blocked`). */
  release?: OfferedRelease
  /** `blocked`: the newest release needs a different server version. */
  blockedBy?: { version: string; minServerVersion: string; maxServerVersion?: string }
  reason?: "no-store" | "no-key"
}

export function offered(release: StoredRelease): OfferedRelease {
  const m = release.manifest
  const base = `/updates/${m.product}/${m.channel}/${releaseDirName(m.version, m.build)}`
  return {
    manifest: m, manifestText: release.manifestBytes.toString("utf8"), signature: release.signature,
    artifactPath: `${base}/${m.artifact}`, manifestPath: `${base}/manifest.json`, signaturePath: `${base}/manifest.sig`,
  }
}

export interface LatestInput {
  product: ReleaseProduct
  channel?: ReleaseChannel
  currentVersion?: string
  currentBuild?: number
}

/**
 * The channel's pointer target (else its newest verified release), stepped
 * back to the newest one this server is compatible with. Releases whose
 * signature does not verify are never offered.
 */
export function findLatest(input: LatestInput, cfg: UpdatesConfig = config, env: NodeJS.ProcessEnv = process.env): LatestAnswer {
  const channel = input.channel ?? readUpdateChannel()
  const base = { channel, serverVersion: cfg.serverVersion }
  if (!cfg.root) return { ...base, status: "unavailable", reason: "no-store" }
  const keys = keysOf(cfg, env)
  if (keys.length === 0) return { ...base, status: "unavailable", reason: "no-key" }
  const verified = listReleases(cfg.root, { product: input.product, channel }, keys).filter((r) => r.verified)
  if (verified.length === 0) return { ...base, status: "none" }
  const pointer = readPointer(cfg.root, input.product, channel)
  const target = (pointer && verified.find((r) => r.manifest.version === pointer.version && r.manifest.build === pointer.build)) || verified[0]!
  const eligible = verified.filter((r) => compareReleases(r.manifest, target.manifest) <= 0 && isServerCompatible(r.manifest, cfg.serverVersion))
  const pick = eligible[0]
  if (!pick) {
    const m = target.manifest
    return { ...base, status: "blocked", release: offered(target), blockedBy: { version: m.version, minServerVersion: m.minServerVersion, ...(m.maxServerVersion ? { maxServerVersion: m.maxServerVersion } : {}) } }
  }
  const current = input.currentVersion !== undefined ? { version: input.currentVersion, build: input.currentBuild ?? 0 } : null
  let newer = true
  if (current) {
    try { newer = compareReleases(pick.manifest, current) > 0 } catch { newer = true }
  }
  return { ...base, status: newer ? "available" : "up-to-date", release: offered(pick) }
}

export interface ReleaseSummary {
  product: ReleaseProduct
  channel: ReleaseChannel
  version: string
  build: number
  size: number
  publishedAt: string
  verified: boolean
  isLatest: boolean
  minServerVersion: string
  maxServerVersion?: string
  compatible: boolean
}

/** Every release in the store, newest first, for the read-only admin view. */
export function summarizeReleases(cfg: UpdatesConfig = config, env: NodeJS.ProcessEnv = process.env): { channel: ReleaseChannel; serverVersion: string; hasKey: boolean; releases: ReleaseSummary[] } {
  const channel = readUpdateChannel()
  if (!cfg.root) return { channel, serverVersion: cfg.serverVersion, hasKey: false, releases: [] }
  const keys = keysOf(cfg, env)
  const releases = listReleases(cfg.root, {}, keys).map((r): ReleaseSummary => {
    const m = r.manifest
    const pointer = readPointer(cfg.root!, m.product, m.channel)
    return {
      product: m.product, channel: m.channel, version: m.version, build: m.build, size: m.size, publishedAt: m.publishedAt, verified: r.verified,
      isLatest: pointer?.version === m.version && pointer.build === m.build, minServerVersion: m.minServerVersion, ...(m.maxServerVersion ? { maxServerVersion: m.maxServerVersion } : {}),
      compatible: isServerCompatible(m, cfg.serverVersion),
    }
  })
  return { channel, serverVersion: cfg.serverVersion, hasKey: keys.length > 0, releases }
}
