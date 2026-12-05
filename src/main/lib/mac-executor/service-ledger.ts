import { execFile } from "node:child_process"
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

/**
 * One service process group Gora started and has not yet seen end. Lives only so that, after a crash, the owner can be shown
 * what a previous run left behind. Nothing here ever sends a signal: the ledger only reads the process list.
 * `started` is the OS's start time of the group leader in UTC exactly as `ps` printed it ("" when it could not be read).
 */
export interface ServiceLedgerEntry { pid: number; pgid: number; started: string; program: string; name: string; command: string; cwd: string }
export interface ProcessIdentity { pgid: number; started: string; command: string }
export interface ServiceLedgerOptions {
  filePath: string
  /** Who is running as this pid right now: null when nobody is, a rejection when that could not be read. Default: `ps`. */
  inspect?(pid: number): Promise<ProcessIdentity | null>
  /** Pids that are members of this process group now (rejects when unreadable). Default: `ps`. */
  members?(pgid: number): Promise<number[]>
  sleep?(ms: number): Promise<void>
}
/** A leftover the owner can see: an entry from an earlier launch whose group is not provably gone. Display only. */
export interface ServiceLeftover {
  pid: number; name: string; program: string; command: string; cwd: string
  /** Processes of the group seen at the last look (the leader's pid when the list could not be read). */
  pids: number[]
}
export interface LeftoverCheckResult { ok: boolean; pids?: number[] }

const PS_ENV = { LC_ALL: "C", LANG: "C", TZ: "UTC" }
const PS_TIMEOUT_MS = 3_000
const START_READ_TRIES = 3

const IDENTITY = /^\s*(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*?)\s*$/
/** Parses `ps -o pid=,pgid=,lstart=,comm= -p <pid>` (macOS BSD and Linux): null when nothing was printed, a failure when the line is unreadable. */
export function parseIdentity(stdout: string, pid: number): ProcessIdentity | null {
  if (!stdout.trim()) return null
  for (const line of stdout.split("\n")) {
    const match = IDENTITY.exec(line)
    if (match && Number(match[1]) === pid) return { pgid: Number(match[2]), started: match[3].replace(/\s+/g, " "), command: match[4] }
  }
  throw new Error("unreadable ps output")
}
const GROUP_ROW = /^\s*(\d+)\s+(\d+)(?:\s.*)?$/
/** Parses `ps -axo pid=,pgid=` (extra columns tolerated) into the pids of one group; content with no readable line fails. */
export function parseGroupMembers(stdout: string, pgid: number): number[] {
  const pids: number[] = []
  let content = 0, parsed = 0
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue
    content++
    const match = GROUP_ROW.exec(line)
    if (!match) continue
    parsed++
    if (Number(match[2]) === pgid) pids.push(Number(match[1]))
  }
  if (content && !parsed) throw new Error("unreadable ps output")
  return pids
}

function defaultInspect(pid: number): Promise<ProcessIdentity | null> {
  return new Promise((resolve, reject) => {
    execFile("/bin/ps", ["-o", "pid=,pgid=,lstart=,comm=", "-p", String(pid)], { timeout: PS_TIMEOUT_MS, env: PS_ENV }, (error, stdout) => {
      // A pid that is not running: exit status 1 and nothing on stdout (macOS and Linux alike).
      if (error) return (error as { code?: unknown }).code === 1 && !stdout.trim() ? resolve(null) : reject(error)
      try { resolve(parseIdentity(stdout, pid)) } catch (parseError) { reject(parseError) }
    })
  })
}
function defaultMembers(pgid: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    // The whole table filtered here: `ps -g` means a process group on macOS but a group name on Linux.
    execFile("/bin/ps", ["-axo", "pid=,pgid="], { timeout: PS_TIMEOUT_MS + 2_000, maxBuffer: 8 * 1024 * 1024, env: PS_ENV }, (error, stdout) => {
      if (error) return reject(error)
      try { resolve(parseGroupMembers(stdout, pgid)) } catch (parseError) { reject(parseError) }
    })
  })
}

const text = (value: unknown, max: number): string => typeof value === "string" ? value.slice(0, max) : ""

/**
 * A small file of the service process groups that are running. After a crash or a force-quit nothing in memory remembers
 * them; at the next launch `loadLeftovers` reads the file, drops entries whose group is provably gone and keeps the rest to be
 * SHOWN to the owner. It never signals anything. An instance lock only keeps two running Goras from writing the file at once;
 * without the lock the entries are still shown, read-only.
 */
export class ServiceLedger {
  readonly #options: ServiceLedgerOptions
  #entries = new Map<number, ServiceLedgerEntry>()
  /** Entries of an earlier launch that are shown to the owner, with the pids seen at the last look. */
  #tracking = new Map<number, { pids: number[] }>()
  #ready?: Promise<void>
  #loaded?: Promise<ServiceLeftover[]>
  #chain: Promise<void> = Promise.resolve()
  /** Another live Gora owns the file: this instance does not write it. */
  #foreign = false
  #locked = false
  constructor(options: ServiceLedgerOptions) { this.#options = options }

  get #inspect() { return this.#options.inspect ?? defaultInspect }
  get #members() { return this.#options.members ?? defaultMembers }
  get #lockPath() { return `${this.#options.filePath}.lock` }
  #sleep(ms: number): Promise<void> { return (this.#options.sleep ?? ((delay: number) => new Promise<void>(resolve => { const timer = setTimeout(resolve, delay); timer.unref?.() })))(ms) }

  /** The ledger is a schema: positive integer pid that is its own group, never this app or its parent, plain strings. */
  async #load(): Promise<ServiceLedgerEntry[]> {
    try {
      const parsed = JSON.parse(await readFile(this.#options.filePath, "utf8")) as unknown
      if (!Array.isArray(parsed)) return []
      const own = new Set([process.pid, process.ppid])
      const rows: ServiceLedgerEntry[] = []
      for (const row of parsed as Array<Record<string, unknown> | null>) {
        if (!row || !Number.isSafeInteger(row.pid) || (row.pid as number) <= 1 || (row.pid as number) > 2 ** 31 - 1 || row.pgid !== row.pid || own.has(row.pid as number) || own.has(row.pgid as number)) continue
        const name = text(row.name, 200), program = text(row.program, 200)
        if (!name && !program) continue
        rows.push({ pid: row.pid as number, pgid: row.pgid as number, started: text(row.started, 64), program, name, command: text(row.command, 2000), cwd: text(row.cwd, 4096) })
      }
      return rows
    } catch { return [] }
  }
  #save(): Promise<void> {
    if (this.#foreign) return Promise.resolve()
    this.#chain = this.#chain.then(async () => {
      try {
        await mkdir(dirname(this.#options.filePath), { recursive: true, mode: 0o700 })
        const temp = `${this.#options.filePath}.tmp`
        await writeFile(temp, JSON.stringify([...this.#entries.values()]), { mode: 0o600 })
        await rename(temp, this.#options.filePath)
      } catch { /* the ledger is a safety net; a failed write never stops a service */ }
    })
    return this.#chain
  }

  /** True when this instance holds the lock; false when a live other instance holds it or the lock cannot be taken. */
  async #acquire(): Promise<boolean> {
    try {
      await mkdir(dirname(this.#options.filePath), { recursive: true, mode: 0o700 })
      let me: ProcessIdentity | null = null
      for (let attempt = 0; attempt < START_READ_TRIES && !me; attempt++) {
        if (attempt) await this.#sleep(100)
        me = await this.#inspect(process.pid).catch(() => null)
      }
      const body = JSON.stringify({ pid: process.pid, started: me?.started ?? "" })
      for (let attempt = 0; attempt < 2; attempt++) {
        try { await writeFile(this.#lockPath, body, { flag: "wx", mode: 0o600 }); return true } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false }
        let holder: { pid?: unknown; started?: unknown } = {}
        try { holder = JSON.parse(await readFile(this.#lockPath, "utf8")) as typeof holder } catch { /* an unreadable lock is stale */ }
        if (Number.isSafeInteger(holder.pid) && holder.pid !== process.pid) {
          let live: ProcessIdentity | null
          try { live = await this.#inspect(holder.pid as number) } catch { return false }
          if (live && (await this.#isHolder(live, holder.started))) return false
        }
        await rm(this.#lockPath, { force: true })
      }
      return false
    } catch { return false }
  }

  /**
   * Is the live process at the lock's pid the one that wrote the lock? With a recorded start time that is a comparison. A lock
   * written when our own start time could not be read is judged by its file time instead: a process that started after the lock
   * was written cannot be its writer (pid reuse). When that cannot be decided the live process counts as the holder (fail closed).
   */
  async #isHolder(live: ProcessIdentity, started: unknown): Promise<boolean> {
    if (typeof started === "string" && started !== "") return live.started === started
    try {
      const wrote = (await stat(this.#lockPath)).mtimeMs, liveStart = Date.parse(`${live.started} UTC`)
      return !(Number.isFinite(liveStart) && Number.isFinite(wrote) && liveStart > wrote)
    } catch { return true }
  }

  /** Takes the lock (for writing only) and loads the file. The entries are shown whether or not the lock was taken. */
  #start(): Promise<void> {
    this.#ready ??= (async () => {
      this.#locked = await this.#acquire()
      if (!this.#locked) this.#foreign = true
      for (const entry of await this.#load()) this.#entries.set(entry.pid, entry)
    })()
    return this.#ready
  }

  /**
   * Is the original group still there? gone only when proven: the leader pid runs with another start time (the OS reuses a pid only
   * once its whole group is gone), or the leader is not running and the group has no member. Anything else, an unreadable
   * process list included, is shown.
   */
  async #look(entry: ServiceLedgerEntry): Promise<{ gone: boolean; pids: number[] }> {
    let leader: ProcessIdentity | null
    try { leader = await this.#inspect(entry.pid) } catch { return { gone: false, pids: [entry.pid] } }
    if (leader && entry.started !== "" && leader.started !== entry.started) return { gone: true, pids: [] }
    let members: number[]
    try { members = await this.#members(entry.pgid) } catch { return { gone: false, pids: [entry.pid] } }
    if (!members.length && !leader) return { gone: true, pids: [] }
    return { gone: false, pids: members.length ? members : [entry.pid] }
  }

  /** Runs once per launch: entries whose group is gone are dropped from the file, the rest become leftovers. Never throws, never signals. */
  loadLeftovers(): Promise<ServiceLeftover[]> {
    this.#loaded ??= (async () => {
      await this.#start()
      for (const entry of [...this.#entries.values()]) {
        if (this.#tracking.has(entry.pid)) continue
        const look = await this.#look(entry)
        if (look.gone) { this.#entries.delete(entry.pid); await this.#save() }
        else this.#tracking.set(entry.pid, { pids: look.pids })
      }
      return this.leftovers()
    })().catch(() => [])
    return this.#loaded
  }

  async add(entry: { pid: number; program: string; name: string; command?: string; cwd?: string }): Promise<void> {
    await this.#start()
    // The start time does not change at exec: read it a few times, the process may not be listed yet.
    let identity: ProcessIdentity | null = null
    for (let attempt = 0; attempt < START_READ_TRIES && !identity; attempt++) {
      if (attempt) await this.#sleep(100)
      try { const read = await this.#inspect(entry.pid); if (read && read.pgid === entry.pid) identity = read } catch { /* retried */ }
    }
    this.#tracking.delete(entry.pid)
    this.#entries.set(entry.pid, { pid: entry.pid, pgid: entry.pid, started: identity?.started ?? "", program: entry.program, name: entry.name, command: (entry.command ?? "").slice(0, 2000), cwd: (entry.cwd ?? "").slice(0, 4096) })
    await this.#save()
  }
  async remove(pid: number): Promise<void> {
    this.#tracking.delete(pid)
    if (!this.#entries.delete(pid)) return
    await this.#save()
  }
  entries(): ServiceLedgerEntry[] { return [...this.#entries.values()] }

  /** What the owner must see: entries of an earlier launch whose group is still running or could not be proven gone. */
  leftovers(): ServiceLeftover[] {
    const rows: ServiceLeftover[] = []
    for (const [pid, info] of this.#tracking) {
      const entry = this.#entries.get(pid)
      if (!entry) continue
      rows.push({ pid, name: entry.name, program: entry.program, command: entry.command || entry.program, cwd: entry.cwd, pids: [...info.pids] })
    }
    return rows
  }

  /** The owner's button on a leftover: looks again, signals nothing. The row clears when the group is gone and stays while it is not. */
  async recheckLeftover(pid: number): Promise<LeftoverCheckResult> {
    const entry = this.#entries.get(pid), info = this.#tracking.get(pid)
    if (!entry || !info) return { ok: false }
    const look = await this.#look(entry)
    if (look.gone) { await this.remove(pid); return { ok: true } }
    info.pids = look.pids
    return { ok: false, pids: [...info.pids] }
  }
  /** «Убрать из списка»: forgets the row and the file entry. Kills nothing. */
  async dismissLeftover(pid: number): Promise<boolean> {
    if (!this.#tracking.has(pid)) return false
    await this.remove(pid)
    return true
  }

  /** Quit: give the lock back so the next launch is not mistaken for a second instance. */
  async close(): Promise<void> {
    await this.#chain
    if (this.#locked) { this.#locked = false; await rm(this.#lockPath, { force: true }).catch(() => {}) }
  }
}
