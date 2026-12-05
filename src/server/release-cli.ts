/**
 * Operator CLI for the release store, run on the server host (as root or the
 * `gora` user), never inside the server container:
 *
 *   gora-release keygen   [--dir /root/.gora-release]
 *   gora-release pubkey   [--key <private key>]
 *   gora-release publish  --product P --channel C --version V --build N --artifact FILE
 *                         --min-server V [--max-server V] [--notes-ru T] [--notes-en T]
 *                         [--notes-file notes.json] [--commit SHA] [--name FILE]
 *                         [--force-rollback] [--rotate-key] [--keep N]
 *   gora-release list     [--product P] [--channel C]
 *   gora-release set-latest --product P --channel C --version V [--build N]
 *   gora-release prune    --product P --channel C [--keep N]
 *
 *   --root <dir>   release store (default $GORA_RELEASES_DIR or /srv/gora/profile/releases)
 *   --key <file>   Ed25519 private key (default $GORA_RELEASE_KEY or /root/.gora-release/ed25519)
 *   --json         machine-readable output
 *
 * Releases live in <root>/<product>/<channel>/<version>-<build>/. set-latest only
 * changes what is offered: it withdraws a bad release from devices that have not
 * updated, it cannot take it back from devices that have (clients never
 * downgrade), so for those publish a higher build.
 *
 * The private key is read only to sign; nothing prints it. The store lives in a directory the
 * server's unprivileged user can write, so a run as root reads the key and opens the artifact first
 * and then becomes the store's owner for good (release-privileges.ts): a planted symlink inside
 * the store can then do no more than that user could do anyway. A store owned by root itself is
 * used as root, and any directory in it that root does not own is refused.
 */
import { closeSync, readFileSync } from "node:fs"
import { isReleaseChannel, isReleaseProduct, RELEASE_CHANNELS, RELEASE_PRODUCTS, type ReleaseChannel, type ReleaseProduct } from "../main/lib/updates/manifest"
import { generateReleaseKey, publicKeyOf } from "../main/lib/updates/signing"
import { dropToStoreOwner, openArtifact, type ProcessIdentity } from "./release-privileges"
import { DEFAULT_KEEP, listReleases, PublishError, pruneReleases, publishRelease, serverPublicKeys, setLatest } from "../main/lib/updates/store"

export interface ReleaseCliIo {
  out: (line: string) => void
  err: (line: string) => void
  env: NodeJS.ProcessEnv
  /** Tests only: a stand-in for the process's uid/gid calls. */
  identity?: ProcessIdentity | null
}

const USAGE = `usage: gora-release <keygen|pubkey|publish|list|set-latest|prune> [options]
products: ${RELEASE_PRODUCTS.join(", ")}
channels: ${RELEASE_CHANNELS.join(", ")}
see the header of src/server/release-cli.ts for every option`

const BOOLEAN_FLAGS = new Set(["force-rollback", "rotate-key", "json"])

function parseFlags(args: string[]): { flags: Map<string, string | true>; rest: string[] } {
  const flags = new Map<string, string | true>()
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (!arg.startsWith("--")) { rest.push(arg); continue }
    const name = arg.slice(2)
    if (BOOLEAN_FLAGS.has(name)) { flags.set(name, true); continue }
    const value = args[++i]
    if (value === undefined || value.startsWith("--")) throw new PublishError(`--${name} needs a value`)
    flags.set(name, value)
  }
  return { flags, rest }
}

export async function runReleaseCli(argv: string[], io: ReleaseCliIo): Promise<number> {
  try {
    const [command, ...args] = argv
    if (!command || command === "--help" || command === "help") { io.out(USAGE); return command ? 0 : 2 }
    const { flags, rest } = parseFlags(args)
    if (rest.length > 0) throw new PublishError(`unexpected argument: ${rest[0]}`)
    const text = (name: string): string | undefined => { const v = flags.get(name); return typeof v === "string" ? v : undefined }
    const need = (name: string): string => { const v = text(name); if (!v) throw new PublishError(`--${name} is required`); return v }
    const json = flags.has("json")
    const root = text("root") ?? io.env.GORA_RELEASES_DIR ?? "/srv/gora/profile/releases"
    const keyFile = text("key") ?? io.env.GORA_RELEASE_KEY ?? "/root/.gora-release/ed25519"
    const drop = (): void => {
      const owner = dropToStoreOwner(root, io.identity === undefined ? undefined : io.identity)
      if (owner && !json) io.err(`note: running as uid ${owner.uid} (the owner of ${root}) for everything that touches the store`)
    }
    const product = (): ReleaseProduct => { const v = need("product"); if (!isReleaseProduct(v)) throw new PublishError(`unknown product "${v}"`); return v }
    const channel = (): ReleaseChannel => { const v = need("channel"); if (!isReleaseChannel(v)) throw new PublishError(`unknown channel "${v}"`); return v }
    const intFlag = (name: string, fallback?: number): number => {
      const v = text(name)
      if (v === undefined) { if (fallback === undefined) throw new PublishError(`--${name} is required`); return fallback }
      if (!/^\d+$/.test(v)) throw new PublishError(`--${name} must be a whole number`)
      return Number(v)
    }

    switch (command) {
      case "keygen": {
        const dir = text("dir") ?? "/root/.gora-release"
        const made = generateReleaseKey(dir)
        io.out(json ? JSON.stringify({ publicKey: made.publicKey, privatePath: made.privatePath, publicPath: made.publicPath }) : `release key created\nprivate key: ${made.privatePath} (mode 0600, never printed)\npublic key (pin this in the apps): ${made.publicKey}`)
        return 0
      }
      case "pubkey": {
        io.out(publicKeyOf(readFileSync(keyFile, "utf8")))
        return 0
      }
      case "publish": {
        let notes = { ru: text("notes-ru") ?? "", en: text("notes-en") ?? "" }
        const notesFile = text("notes-file")
        if (notesFile) {
          const parsed = JSON.parse(readFileSync(notesFile, "utf8")) as { ru?: unknown; en?: unknown }
          notes = { ru: String(parsed.ru ?? ""), en: String(parsed.en ?? "") }
        }
        const args = {
          root, product: need("product"), channel: need("channel"), version: need("version"), build: intFlag("build"),
          minServerVersion: need("min-server"), maxServerVersion: text("max-server"), artifactPath: need("artifact"), artifactName: text("name"),
          notes, commit: text("commit"),
          forceRollback: flags.has("force-rollback"), rotateKey: flags.has("rotate-key"), keep: intFlag("keep", DEFAULT_KEEP),
        }
        // Everything only root can read, while still root; then become the store's owner.
        const privateKeyPem = readFileSync(keyFile, "utf8")
        const artifactFd = openArtifact(args.artifactPath)
        try { drop() } catch (error) { closeSync(artifactFd); throw error }
        const stored = await publishRelease({ ...args, privateKeyPem, artifactFd })
        const m = stored.manifest
        io.out(json ? JSON.stringify({ product: m.product, channel: m.channel, version: m.version, build: m.build, sha256: m.sha256, size: m.size, dir: stored.dir }) : `published ${m.product}/${m.channel}/${m.version} (build ${m.build}, ${m.size} bytes)\nsha256 ${m.sha256}\n${stored.dir}`)
        return 0
      }
      case "list": {
        const filter: { product?: ReleaseProduct; channel?: ReleaseChannel } = {}
        if (text("product")) filter.product = product()
        if (text("channel")) filter.channel = channel()
        // The keys clients pin, plus this host's own signing key when it is readable.
        const keys = [...serverPublicKeys(io.env)]
        try { const own = publicKeyOf(readFileSync(keyFile, "utf8")); if (!keys.includes(own)) keys.push(own) } catch { /* no signing key on this host */ }
        drop()
        const rows = listReleases(root, filter, keys).map((r) => ({ product: r.manifest.product, channel: r.manifest.channel, version: r.manifest.version, build: r.manifest.build, size: r.manifest.size, publishedAt: r.manifest.publishedAt, verified: r.verified }))
        if (json) io.out(JSON.stringify(rows))
        else if (rows.length === 0) io.out("no releases")
        else for (const r of rows) io.out(`${r.product}\t${r.channel}\t${r.version}\tbuild ${r.build}\t${r.size}\t${r.publishedAt}\t${r.verified ? "signature ok" : "SIGNATURE NOT VERIFIED"}`)
        return 0
      }
      case "set-latest": {
        drop()
        const r = setLatest(root, need("product"), need("channel"), need("version"), text("build") === undefined ? undefined : intFlag("build"))
        io.out(`${r.manifest.product}/${r.manifest.channel} now offers ${r.manifest.version} (build ${r.manifest.build})\nnote: this only changes what is offered. Devices that already installed a newer build keep it (clients never downgrade); to replace a bad release publish a higher build.`)
        return 0
      }
      case "prune": {
        drop()
        const removed = pruneReleases(root, product(), channel(), intFlag("keep", DEFAULT_KEEP))
        io.out(json ? JSON.stringify({ removed }) : removed.length === 0 ? "nothing to remove" : `removed: ${removed.join(", ")}`)
        return 0
      }
      default:
        io.err(`unknown command: ${command}\n${USAGE}`)
        return 2
    }
  } catch (error) {
    io.err(`gora-release: ${error instanceof Error ? error.message : String(error)}`)
    return error instanceof PublishError ? 1 : 3
  }
}

// Entry when bundled as a standalone script (scripts/release/build-cli.mjs defines GORA_RELEASE_CLI_MAIN).
declare const GORA_RELEASE_CLI_MAIN: boolean | undefined
if (typeof GORA_RELEASE_CLI_MAIN !== "undefined" && GORA_RELEASE_CLI_MAIN) {
  void runReleaseCli(process.argv.slice(2), { out: (l) => console.log(l), err: (l) => console.error(l), env: process.env }).then((code) => process.exit(code))
}
