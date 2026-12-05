/**
 * The release store on the server: `<root>/<product>/<channel>/<version>-<build>/`
 * holding the artifact, `SHA256`, `manifest.json` and `manifest.sig`, plus a
 * `latest.json` pointer per channel (what clients are offered; a rollback
 * moves it back) and `release.pub`, the public key the server verifies with.
 *
 * A release is identified by (version, build): two builds of one version
 * coexist (the desktop ships many builds of one package.json version).
 * Releases are immutable: a published (version, build) is never overwritten, and a
 * release directory appears atomically (staged under `<root>/.staging`, then
 * renamed). Nothing here deletes a release the pointer names.
 *
 * The store directory is writable by the server's unprivileged user, and the
 * publish CLI may be started by root, so nothing here trusts a path inside it:
 * every component below the root is `lstat`ed and a symlink or a non-directory
 * is refused, a root run refuses directories it does not own, files are created
 * with O_EXCL (never through a pre-planted link) and nothing is chown'ed. The
 * CLI drops to the store owner's uid before it touches the store
 * (src/server/release-privileges.ts), which is what actually bounds a hostile
 * store: it can then do no more than its own user already could.
 */
import { createHash, randomBytes } from "node:crypto"
import { chmodSync, closeSync, createReadStream, createWriteStream, fstatSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import {
  compareReleases, isReleaseChannel, isReleaseProduct, isValidVersion, parseManifestBytes, serializeManifest, validateManifest,
  RELEASE_CHANNELS, RELEASE_FILE_NAME, RELEASE_PRODUCTS, RESERVED_RELEASE_FILES,
  type ReleaseChannel, type ReleaseManifest, type ReleaseProduct,
} from "./manifest"
import { RELEASE_PUBLIC_KEY_BASE64 } from "../../../shared/release-key"
import { publicKeyOf, readPublicKeyFile, signManifest, verifyManifestSignature } from "./signing"

export const POINTER_FILE = "latest.json"
export const PUBLIC_KEY_FILE = "release.pub"
export const DEFAULT_KEEP = 5

export interface StoredRelease {
  manifest: ReleaseManifest
  /** The exact bytes of `manifest.json` (what the signature covers). */
  manifestBytes: Buffer
  /** Base64 text of `manifest.sig`. */
  signature: string
  dir: string
  /** The signature is valid under the supplied public keys (always false when none were given). */
  verified: boolean
}

/** Directory name of one release: `<version>-<build>` (`2.0.0-beta.39-2000040`). */
export function releaseDirName(version: string, build: number): string {
  return `${version}-${build}`
}
/** Inverse of `releaseDirName`; the build is the digits after the last hyphen. */
export function parseReleaseDirName(name: string): { version: string; build: number } | null {
  const m = /^(.+)-(\d{1,15})$/.exec(name)
  if (!m || !isValidVersion(m[1])) return null
  return { version: m[1], build: Number(m[2]) }
}
export function releaseDir(root: string, product: string, channel: string, version: string, build: number): string {
  return join(root, product, channel, releaseDirName(version, build))
}

function readRegular(path: string, maxBytes: number): Buffer | null {
  try {
    const info = lstatSync(path)
    if (!info.isFile() || info.size > maxBytes) return null
    return readFileSync(path)
  } catch {
    return null
  }
}

export class PublishError extends Error {}

/**
 * `<root>/<parts...>` as a chain of plain directories, created when missing (one level at a time, never
 * `mkdir -p` through an unchecked component). A symlink or any non-directory anywhere in the chain is refused, and so is
 * a directory owned by someone else when this process is root (root never works inside a directory another user controls).
 */
function plainDirs(root: string, parts: readonly string[], create: boolean): string {
  const asRoot = typeof process.getuid === "function" && process.getuid() === 0
  let path = root
  for (const part of parts) {
    path = join(path, part)
    let info = (() => { try { return lstatSync(path) } catch { return null } })()
    if (!info) {
      if (!create) throw new PublishError(`${path} does not exist`)
      try { mkdirSync(path, { mode: 0o755 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
      info = lstatSync(path)
    }
    if (!info.isDirectory()) throw new PublishError(`${path} is not a plain directory (symlinks and files are refused inside the release store)`)
    if (asRoot && info.uid !== 0) throw new PublishError(`${path} is owned by uid ${info.uid}; refusing to write there as root (run the CLI so that it drops to the store owner, or chown the store to root)`)
  }
  return path
}

/** True when `<root>/<parts...>` exists and every component is a real directory (not a link). */
function isPlainChain(root: string, parts: readonly string[]): boolean {
  let path = root
  for (const part of parts) {
    path = join(path, part)
    try { if (!lstatSync(path).isDirectory()) return false } catch { return false }
  }
  return true
}

function lstatExists(path: string): boolean {
  try { lstatSync(path); return true } catch { return false }
}

/** One release directory, or null when it is not a complete, consistent release. */
export function loadRelease(root: string, product: ReleaseProduct, channel: ReleaseChannel, version: string, build: number, publicKeys: readonly string[] = []): StoredRelease | null {
  if (!isValidVersion(version) || !Number.isSafeInteger(build) || build < 0) return null
  const dir = releaseDir(root, product, channel, version, build)
  const manifestBytes = readRegular(join(dir, "manifest.json"), 64 * 1024)
  const sigBytes = readRegular(join(dir, "manifest.sig"), 1024)
  if (!manifestBytes || !sigBytes) return null
  const parsed = parseManifestBytes(manifestBytes)
  if (!parsed.ok) return null
  const m = parsed.manifest
  if (m.product !== product || m.channel !== channel || m.version !== version || m.build !== build) return null
  try {
    const artifact = lstatSync(join(dir, m.artifact))
    if (!artifact.isFile() || artifact.size !== m.size) return null
  } catch {
    return null
  }
  const signature = sigBytes.toString("utf8").trim()
  return { manifest: m, manifestBytes, signature, dir, verified: publicKeys.length > 0 && verifyManifestSignature(manifestBytes, signature, publicKeys) }
}

function subdirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name)
  } catch {
    return []
  }
}

/** Complete releases of the store, newest first. Incomplete or foreign directories are skipped. */
export function listReleases(root: string, filter: { product?: ReleaseProduct; channel?: ReleaseChannel } = {}, publicKeys: readonly string[] = []): StoredRelease[] {
  const out: StoredRelease[] = []
  for (const product of RELEASE_PRODUCTS) {
    if (filter.product && filter.product !== product) continue
    for (const channel of RELEASE_CHANNELS) {
      if (filter.channel && filter.channel !== channel) continue
      if (!isPlainChain(root, [product, channel])) continue
      for (const name of subdirs(join(root, product, channel))) {
        const id = parseReleaseDirName(name)
        if (!id) continue
        const release = loadRelease(root, product, channel, id.version, id.build, publicKeys)
        if (release) out.push(release)
      }
    }
  }
  return out.sort((a, b) => (a.manifest.product === b.manifest.product ? 0 : a.manifest.product < b.manifest.product ? -1 : 1)
    || (a.manifest.channel === b.manifest.channel ? 0 : a.manifest.channel < b.manifest.channel ? -1 : 1)
    || compareReleases(b.manifest, a.manifest))
}

export function readPointer(root: string, product: ReleaseProduct, channel: ReleaseChannel): { version: string; build: number } | null {
  const bytes = readRegular(join(root, product, channel, POINTER_FILE), 4096)
  if (!bytes) return null
  try {
    const value = JSON.parse(bytes.toString("utf8")) as { version?: unknown; build?: unknown }
    if (!isValidVersion(value.version) || !Number.isSafeInteger(value.build)) return null
    return { version: value.version, build: value.build as number }
  } catch {
    return null
  }
}

/** Temp file created exclusively (O_EXCL: never through a planted link), then renamed over the target (a link at the target is replaced, not followed). */
function writeAtomic(path: string, data: string | Buffer, mode = 0o644): void {
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`
  writeFileSync(tmp, data, { mode, flag: "wx" })
  renameSync(tmp, path)
}

export function writePointer(root: string, release: Pick<ReleaseManifest, "product" | "channel" | "version" | "build">): void {
  const dir = plainDirs(root, [release.product, release.channel], true)
  writeAtomic(join(dir, POINTER_FILE), `${JSON.stringify({ version: release.version, build: release.build, updatedAt: new Date().toISOString() }, null, 2)}\n`)
}

/**
 * The keys the server treats as "verified": the key pinned in the build
 * (`src/shared/release-key.ts`, the one every client pins) plus
 * `GORA_RELEASE_PUBKEY` (comma separated, set by the operator on the server).
 * Never the store's own `release.pub`: the store lives in the writable
 * profile, so a file there is advisory only (publish uses it to notice a key
 * change) and is not a trust root.
 */
export function serverPublicKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  const keys: string[] = []
  const raws = [RELEASE_PUBLIC_KEY_BASE64, ...(env.GORA_RELEASE_PUBKEY ?? "").split(",")]
  for (const raw of raws) {
    const key = raw.trim()
    // A malformed value never trusts anything.
    if (key && Buffer.from(key, "base64").length === 32 && !keys.includes(key)) keys.push(key)
  }
  return keys
}

export interface PublishInput {
  root: string
  product: string
  channel: string
  version: string
  build: number
  minServerVersion: string
  maxServerVersion?: string
  artifactPath: string
  /**
   * An already opened read-only descriptor of the artifact (the CLI opens it while it is still root, then drops to the
   * store owner). Closed by the stream. `artifactPath` still names it.
   */
  artifactFd?: number
  /** File name inside the release; default: the artifact file's own name. */
  artifactName?: string
  notes: { ru: string; en: string }
  commit?: string
  privateKeyPem: string
  /** Allow a version/build that is not newer than the channel's newest (moves the pointer back to it). */
  forceRollback?: boolean
  /** Replace a different public key already installed in the store. */
  rotateKey?: boolean
  /** Releases to keep per product and channel after publishing (the pointer's target always stays). */
  keep?: number
  now?: Date
}

async function hashFile(path: string, copyTo?: string, fd?: number): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256")
  let size = 0
  const source = fd !== undefined ? createReadStream(path, { fd, autoClose: true }) : createReadStream(path)
  source.on("data", (chunk) => { hash.update(chunk as Buffer); size += (chunk as Buffer).length })
  if (copyTo) await pipeline(source, createWriteStream(copyTo, { mode: 0o644, flags: "wx" }))
  else await new Promise<void>((done, fail) => { source.on("end", () => done()); source.on("error", fail) })
  return { sha256: hash.digest("hex"), size }
}

/** Validate, sign and install one release atomically. Returns the stored release. */
export async function publishRelease(input: PublishInput): Promise<StoredRelease> {
  if (!isReleaseProduct(input.product)) throw new PublishError(`unknown product "${input.product}" (${RELEASE_PRODUCTS.join(", ")})`)
  if (!isReleaseChannel(input.channel)) throw new PublishError(`unknown channel "${input.channel}" (${RELEASE_CHANNELS.join(", ")})`)
  if (!isValidVersion(input.version)) throw new PublishError(`invalid version "${input.version}"`)
  if (!Number.isSafeInteger(input.build) || input.build < 0) throw new PublishError(`invalid build "${input.build}"`)
  const info = (() => { try { return input.artifactFd !== undefined ? fstatSync(input.artifactFd) : lstatSync(input.artifactPath) } catch { return null } })()
  if (!info?.isFile()) throw new PublishError(`artifact is not a regular file: ${input.artifactPath}`)
  const artifact = input.artifactName ?? input.artifactPath.split("/").pop()!
  if (!RELEASE_FILE_NAME.test(artifact) || RESERVED_RELEASE_FILES.has(artifact)) throw new PublishError(`artifact name "${artifact}" is not a plain file name`)
  const product: ReleaseProduct = input.product
  const channel: ReleaseChannel = input.channel

  const publicKey = publicKeyOf(input.privateKeyPem)
  // The root itself is the operator's choice (its parents may be links); everything below it is checked.
  mkdirSync(input.root, { recursive: true })
  if (lstatSync(input.root).isSymbolicLink()) throw new PublishError(`${input.root} is a symlink; give the real path of the release store`)
  const root = realpathSync(input.root)
  const keyPath = join(root, PUBLIC_KEY_FILE)
  const installed = readPublicKeyFile(keyPath)
  if (installed && installed !== publicKey && !input.rotateKey) throw new PublishError("the store holds a different release public key; pass --rotate-key only if you really replace the signing key")

  const dir = releaseDir(root, product, channel, input.version, input.build)
  if (lstatExists(dir)) throw new PublishError(`${product}/${channel}/${input.version} build ${input.build} is already published; releases are immutable`)
  const existing = listReleases(root, { product, channel })
  const newest = existing[0]
  const candidate = { version: input.version, build: input.build }
  if (newest && compareReleases(candidate, newest.manifest) <= 0 && !input.forceRollback) {
    throw new PublishError(`${input.version} (build ${input.build}) is not newer than ${newest.manifest.version} (build ${newest.manifest.build}) on ${channel}; use --force-rollback to publish an older one`)
  }

  const stagingRoot = plainDirs(root, [".staging"], true)
  plainDirs(root, [product, channel], true)
  const stage = join(stagingRoot, `${product}-${channel}-${input.version}-${input.build}-${randomBytes(4).toString("hex")}`)
  mkdirSync(stage, { mode: 0o755 })
  try {
    const { sha256, size } = await hashFile(input.artifactPath, join(stage, artifact), input.artifactFd)
    const manifest: ReleaseManifest = {
      product, channel, version: input.version, build: input.build,
      minServerVersion: input.minServerVersion,
      ...(input.maxServerVersion ? { maxServerVersion: input.maxServerVersion } : {}),
      artifact, sha256, size, notes: input.notes, publishedAt: (input.now ?? new Date()).toISOString(),
      ...(input.commit ? { commit: input.commit } : {}),
    }
    const checked = validateManifest(manifest)
    if (!checked.ok) throw new PublishError(`manifest is invalid: ${checked.errors.join("; ")}`)
    const bytes = serializeManifest(manifest)
    const signature = signManifest(bytes, input.privateKeyPem)
    if (!verifyManifestSignature(bytes, signature, [publicKey])) throw new PublishError("signature self-check failed")
    writeFileSync(join(stage, "manifest.json"), bytes, { mode: 0o644, flag: "wx" })
    writeFileSync(join(stage, "manifest.sig"), `${signature}\n`, { mode: 0o644, flag: "wx" })
    writeFileSync(join(stage, "SHA256"), `${sha256}  ${artifact}\n`, { mode: 0o644, flag: "wx" })
    for (const name of [artifact, "manifest.json", "manifest.sig", "SHA256"]) chmodSync(join(stage, name), 0o644)
    plainDirs(root, [product, channel], true)
    renameSync(stage, dir)
  } catch (error) {
    rmSync(stage, { recursive: true, force: true })
    if (input.artifactFd !== undefined) try { closeSync(input.artifactFd) } catch { /* the stream already closed it */ }
    throw error
  }
  if (!installed || installed !== publicKey) writeAtomic(keyPath, `${publicKey}\n`)

  // The pointer follows the newest release; a forced rollback pins it to the older one.
  writePointer(root, { product, channel, version: input.version, build: input.build })
  pruneReleases(root, product, channel, input.keep ?? DEFAULT_KEEP)
  const stored = loadRelease(root, product, channel, input.version, input.build, [publicKey])
  if (!stored) throw new PublishError("release was installed but could not be read back")
  return stored
}

/**
 * Point a channel at an already published release (`build` omitted: the
 * highest build of that version). This only changes what is OFFERED. Clients
 * never downgrade (the desktop and the phone both ignore an offer that is not
 * newer than what they run), so moving the pointer back withdraws a bad
 * release from devices that have not installed it yet and does nothing for
 * the ones that have: those need a newer build published.
 */
export function setLatest(root: string, product: string, channel: string, version: string, build?: number): StoredRelease {
  if (!isReleaseProduct(product) || !isReleaseChannel(channel)) throw new PublishError("unknown product or channel")
  const release = build !== undefined
    ? loadRelease(root, product, channel, version, build)
    : listReleases(root, { product, channel }).find((r) => r.manifest.version === version) ?? null
  if (!release) throw new PublishError(`${product}/${channel}/${version}${build !== undefined ? ` build ${build}` : ""} is not published`)
  writePointer(root, release.manifest)
  return release
}

/** Keep the newest `keep` releases of a channel and the pointer's target; returns the removed `<version>-<build>` ids. */
export function pruneReleases(root: string, product: ReleaseProduct, channel: ReleaseChannel, keep: number): string[] {
  if (!Number.isInteger(keep) || keep < 1) throw new PublishError("keep must be at least 1")
  if (!isPlainChain(root, [product, channel])) return []
  plainDirs(root, [product, channel], false)
  const releases = listReleases(root, { product, channel })
  const pointer = readPointer(root, product, channel)
  const idOf = (m: { version: string; build: number }) => releaseDirName(m.version, m.build)
  const keepers = new Set(releases.slice(0, keep).map((r) => idOf(r.manifest)))
  if (pointer) keepers.add(idOf(pointer))
  const removed: string[] = []
  for (const release of releases) {
    if (keepers.has(idOf(release.manifest))) continue
    rmSync(release.dir, { recursive: true, force: true })
    removed.push(idOf(release.manifest))
  }
  return removed
}
