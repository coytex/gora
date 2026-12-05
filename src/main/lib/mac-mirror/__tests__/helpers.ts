import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { MIRROR_MAX_FILE_BYTES } from "../../../../shared/mac-mirror"
import { MacRefusal, MacWaiting, type MacFilesPort, type MacStat } from "../apply"
import { MirrorStore, sha256Hex, type KvBackend } from "../store"

/** A Mac folder in memory with the semantics of the files executor (hash-guarded atomic writes, exclusive creation, Trash). */
export class FakeMac implements MacFilesPort {
  files = new Map<string, { bytes: Buffer; mode: number }>()
  dirs = new Set<string>()
  symlinks = new Set<string>()
  trashed: string[] = []
  writes: string[] = []
  online = true
  /** Go offline after this many calls (null: never). */
  failAfter: number | null = null
  /** Go offline right after the next write took effect (the answer is lost). */
  cutAfterWrite = false
  calls = 0

  /** The volume ignores case (APFS): `A.txt` and `a.txt` are the same file, which keeps the name it was created with. */
  caseInsensitive = false
  /** Reads of these absolute paths (tests: a file the copy never had must never be read). */
  reads: string[] = []
  /** Made to appear right before the next write reaches the Mac (a file the owner saved in the window between look and write). */
  appearBeforeWrite: { abs: string; content: string } | null = null
  /** Fail the next write with this code (the Mac could not do it). */
  failNextWrite: string | null = null

  constructor(readonly root: string) {
    this.dirs.add(root)
  }

  /** The real executor refuses a path with a link anywhere in it (the final name included). */
  private linked(abs: string): boolean {
    return [...this.symlinks].some((link) => abs === link || abs.startsWith(`${link}/`))
  }

  put(rel: string, content: string | Buffer, mode = 0o644) {
    const abs = `${this.root}/${rel}`
    const parts = rel.split("/")
    parts.pop()
    let dir = this.root
    for (const part of parts) { dir = `${dir}/${part}`; this.dirs.add(dir) }
    this.files.set(abs, { bytes: Buffer.from(content), mode })
  }
  text(rel: string): string | null {
    return this.files.get(`${this.root}/${rel}`)?.bytes.toString("utf8") ?? null
  }

  private key(abs: string): string {
    if (!this.caseInsensitive) return abs
    const lower = abs.toLowerCase()
    for (const k of [...this.files.keys(), ...this.dirs]) if (k.toLowerCase() === lower) return k
    return abs
  }

  private tick() {
    // Nothing of the command reached the Mac
    if (!this.online) throw new MacWaiting("offline", true)
    if (this.failAfter !== null && this.calls >= this.failAfter) {
      this.online = false
      throw new MacWaiting("offline", true)
    }
    this.calls++
  }
  async ready() { if (!this.online) throw new MacWaiting("offline") }
  async stat(abs: string): Promise<MacStat | null> {
    this.tick()
    if (this.linked(abs)) throw new MacRefusal("PATH_OUTSIDE_ROOTS")
    abs = this.key(abs)
    const f = this.files.get(abs)
    if (f) return { type: "file", size: f.bytes.length }
    if (this.dirs.has(abs)) return { type: "directory", size: 0 }
    return null
  }
  async read(abs: string) {
    this.tick()
    this.reads.push(abs)
    const f = this.files.get(this.key(abs))
    if (!f) return null
    if (f.bytes.length > MIRROR_MAX_FILE_BYTES) throw new MacRefusal("LIMIT_EXCEEDED")
    return Buffer.from(f.bytes)
  }
  async write(abs: string, bytes: Buffer, options: { ifMatchSha256?: string; atomic: boolean; createOnly?: boolean; mode?: number }) {
    this.tick()
    if (this.linked(abs)) throw new MacRefusal("PATH_OUTSIDE_ROOTS")
    if (this.appearBeforeWrite) {
      const { abs: at, content } = this.appearBeforeWrite
      this.appearBeforeWrite = null
      this.files.set(at, { bytes: Buffer.from(content), mode: 0o644 })
    }
    if (this.failNextWrite) {
      const code = this.failNextWrite
      this.failNextWrite = null
      throw new MacRefusal(code)
    }
    if (!this.dirs.has(dirname(abs))) throw new MacRefusal("NOT_FOUND")
    abs = this.key(abs)
    const current = this.files.get(abs)
    if (options.createOnly && current) throw new MacRefusal("CONFLICT")
    if (!current && (options.ifMatchSha256 !== undefined)) throw new MacRefusal("CONFLICT")
    // The real executor truncates an existing file on a direct write that has no guard: the fake does the same, so a missing
    // createOnly shows as an overwritten file instead of a polite conflict
    if (!options.atomic && current && options.ifMatchSha256 === undefined && !options.createOnly) {
      this.files.set(abs, { bytes: Buffer.from(bytes), mode: current.mode })
      this.writes.push(abs)
      return
    }
    if (options.ifMatchSha256 !== undefined && (!current || sha256Hex(current.bytes) !== options.ifMatchSha256)) throw new MacRefusal("CONFLICT")
    // An atomic replace keeps the mode the file has unless one is asked for; a new file gets the asked mode (default 0600)
    this.files.set(abs, { bytes: Buffer.from(bytes), mode: options.mode ?? (current ? current.mode : 0o600) })
    this.writes.push(abs)
    if (this.cutAfterWrite) { this.cutAfterWrite = false; this.online = false; throw new MacWaiting("offline") }
  }
  async mkdir(abs: string) { this.tick(); this.dirs.add(abs) }
  async trash(abs: string, options?: { ifMatchSha256?: string }) {
    this.tick()
    if (this.linked(abs)) throw new MacRefusal("PATH_OUTSIDE_ROOTS")
    const current = this.files.get(this.key(abs))
    if (!current) throw new MacRefusal("NOT_FOUND")
    if (options?.ifMatchSha256 !== undefined && sha256Hex(current.bytes) !== options.ifMatchSha256) throw new MacRefusal("CONFLICT")
    this.files.delete(this.key(abs))
    this.trashed.push(abs)
  }
}

export function memoryKv(): KvBackend & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>()
  return {
    map,
    get: <T>(key: string) => (map.has(key) ? (structuredClone(map.get(key)) as T) : null),
    set: (key: string, value: unknown) => { if (value === null) map.delete(key); else map.set(key, structuredClone(value)) },
  }
}

export function tempDir(prefix = "gora-mirror-"): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function makeStore(now: () => number = Date.now) {
  const kv = memoryKv()
  return { kv, store: new MirrorStore(kv, tempDir("gora-mirror-undo-"), now) }
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" })

/** Write files into `root` ({relative path: content}); a name ending in `*` gets the executable bit. */
export function writeTree(root: string, files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const exec = name.endsWith("*")
    const rel = exec ? name.slice(0, -1) : name
    const abs = join(root, ...rel.split("/"))
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
    if (exec) chmodSync(abs, 0o755)
  }
}

export const commitAll = (root: string, message: string) => { git(root, "add", "-A"); git(root, "commit", "-q", "-m", message) }
