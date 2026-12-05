/**
 * Previous versions of edited files («Версии»).
 *
 * Before the file manager overwrites a text file (writeText / writeNote /
 * restoreVersion) the bytes it replaces are kept under
 * `<versionsDir>/<rootId>/<sha1(relativePath)>/` — outside every shared root
 * (same filesystem as the trash), so they are never listed, indexed or served
 * by Samba. Each version file is named `<savedAtMs>-<sha256>`; `meta.json`
 * names the file it belongs to. Autosave writes often, so a new version is
 * kept only when the last one is older than `minIntervalMs`; at most
 * `maxPerFile` versions per file, none older than `maxAgeMs`.
 */
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

export interface FileVersion { id: string; savedAt: number; size: number; sha256: string }

const VERSION_ID = /^(\d{10,16})-([0-9a-f]{64})$/
const keyOf = (relativePath: string) => createHash("sha1").update(relativePath).digest("hex")

export function createVersionStore(options: { dir: string; minIntervalMs?: number; maxPerFile?: number; maxAgeMs?: number }) {
  const minIntervalMs = options.minIntervalMs ?? 10 * 60_000
  const maxPerFile = options.maxPerFile ?? 50
  const maxAgeMs = options.maxAgeMs ?? 30 * 24 * 3600_000
  const folder = (rootId: string, relativePath: string) => join(options.dir, rootId, keyOf(relativePath))

  async function list(rootId: string, relativePath: string): Promise<FileVersion[]> {
    const dir = folder(rootId, relativePath)
    let names: string[] = []
    try { names = await readdir(dir) } catch { return [] }
    const out: FileVersion[] = []
    for (const name of names) {
      const match = VERSION_ID.exec(name)
      if (!match) continue
      const info = await stat(join(dir, name)).catch(() => null)
      if (info?.isFile()) out.push({ id: name, savedAt: Number(match[1]), size: info.size, sha256: match[2]! })
    }
    return out.sort((a, b) => b.savedAt - a.savedAt)
  }

  async function trim(rootId: string, relativePath: string): Promise<void> {
    const dir = folder(rootId, relativePath)
    const versions = await list(rootId, relativePath)
    const cutoff = Date.now() - maxAgeMs
    for (const [index, version] of versions.entries()) {
      // The newest version is kept however old it is: it is the one undo step left.
      if (index >= maxPerFile || (index > 0 && version.savedAt < cutoff)) await rm(join(dir, version.id), { force: true })
    }
  }

  return {
    list,

    /**
     * Keep `data` (the bytes about to be replaced) as a version, unless the
     * newest version is recent (autosave) or holds the same bytes. `force`
     * (restore) always keeps it.
     */
    async save(rootId: string, relativePath: string, data: Buffer, options: { force?: boolean } = {}): Promise<FileVersion | null> {
      const sha256 = createHash("sha256").update(data).digest("hex")
      const [latest] = await list(rootId, relativePath)
      if (latest && (latest.sha256 === sha256 || (!options.force && Date.now() - latest.savedAt < minIntervalMs))) return null
      const dir = folder(rootId, relativePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(join(dir, "meta.json"), JSON.stringify({ rootId, relativePath }), { mode: 0o600 })
      let savedAt = Date.now()
      if (latest && savedAt <= latest.savedAt) savedAt = latest.savedAt + 1
      const id = `${savedAt}-${sha256}`
      await writeFile(join(dir, id), data, { flag: "wx", mode: 0o600 })
      await trim(rootId, relativePath)
      return { id, savedAt, size: data.length, sha256 }
    },

    async read(rootId: string, relativePath: string, id: string): Promise<Buffer | null> {
      if (!VERSION_ID.test(id)) return null
      return readFile(join(folder(rootId, relativePath), id)).catch(() => null)
    },

    /** A file (or a folder's files) moved: their versions follow. */
    async relocate(rootId: string, from: string, toRootId: string, to: string): Promise<void> {
      let keys: string[] = []
      try { keys = await readdir(join(options.dir, rootId)) } catch { return }
      for (const key of keys) {
        const meta = await readFile(join(options.dir, rootId, key, "meta.json"), "utf8").then((text) => JSON.parse(text) as { relativePath?: string }).catch(() => null)
        const path = meta?.relativePath
        if (typeof path !== "string" || (path !== from && !path.startsWith(`${from}/`))) continue
        const next = to + path.slice(from.length)
        const target = folder(toRootId, next)
        if (await stat(target).then(() => true, () => false)) continue
        await mkdir(join(options.dir, toRootId), { recursive: true, mode: 0o700 })
        await rename(join(options.dir, rootId, key), target).catch(() => {})
        await writeFile(join(target, "meta.json"), JSON.stringify({ rootId: toRootId, relativePath: next }), { mode: 0o600 }).catch(() => {})
      }
    },

    /** Drop versions past their age (maintenance). */
    async prune(): Promise<void> {
      for (const rootId of await readdir(options.dir).catch(() => [] as string[])) {
        for (const key of await readdir(join(options.dir, rootId)).catch(() => [] as string[])) {
          const meta = await readFile(join(options.dir, rootId, key, "meta.json"), "utf8").then((text) => JSON.parse(text) as { relativePath?: string }).catch(() => null)
          if (typeof meta?.relativePath === "string") await trim(rootId, meta.relativePath)
        }
      }
    },
  }
}

export type VersionStore = ReturnType<typeof createVersionStore>
