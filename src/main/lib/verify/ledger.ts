/**
 * The ledger of check runs: an append-only JSONL file per repository (`<profile>/verify/<key>/ledger.jsonl`) guarded by
 * a lock folder, like the heavy-job queue. Only PASS records ever serve as a cache; failures are kept for the UI and
 * for "it failed on these very inputs, here is the log". No env values and no secrets are stored: env is names plus a hash.
 */
import { appendFileSync, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, unlinkSync } from "node:fs"
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { pidAlive, startTicksOf } from "../server-resources/slots"

export type RunStatus = "pass" | "fail" | "flaky" | "timeout" | "error"

export interface RunRecord {
  type: "run"
  v: 1
  runId: string
  checkId: string
  fingerprint: string
  commandHash: string
  /** Normalized command, redacted and cut: for the UI only. */
  command: string
  cwd: string
  status: RunStatus
  exit: number | null
  startedAt: number
  durationMs: number
  queuedMs: number
  owner: string
  branch: string
  worktree: string
  headCommit: string
  inputCount: number
  parts: Record<string, string>
  envNames: string[]
  /** Path of the log, absolute. */
  evidence: string
  /** Inputs changed while the run was going: the pass is not a cache entry. */
  stale?: boolean
  /** Why this pass can never be served from the cache (noCache check, unknown docker image). */
  uncacheable?: string
  attempts?: number
  /** In-flight dedupe: how many callers waited for this run instead of starting their own. */
  waiters: number
  cacheHits: number
  savedMs: number
  tokensSavedEst: number
  /** Tail of the output (last lines), small, for the UI. */
  tail?: string
}

export interface HitRecord {
  type: "hit"
  at: number
  checkId: string
  runId: string
  fingerprint: string
  savedMs: number
  tokensEst: number
  owner: string
  /** `cache`: served from a pass; `dedupe`: waited for an identical run in flight. */
  kind: "cache" | "dedupe"
}

export interface InvalidateRecord {
  type: "invalidate"
  at: number
  /** Empty: everything. */
  checkIds: string[]
}

export type LedgerRecord = RunRecord | HitRecord | InvalidateRecord

export const PASS_TTL_MS = 14 * 24 * 3600_000
export const FAIL_TTL_MS = 3 * 24 * 3600_000
export const MAX_RECORDS = 20_000
export const COMPACT_BYTES = 8 * 1024 * 1024
/** Evidence logs of one repository's ledger folder, newest kept (oldest deleted first) once they pass this. */
export const LOG_QUOTA_BYTES = 500 * 1024 * 1024
export const MAX_MANIFEST_FILES = 20_000
export const MAX_HIT_RECORDS = 20_000
export const LOCK_WAIT_MS = 3_000
const COMPACT_CHECK_EVERY = 200
export const TAIL_RECORDS = 5000
export const FLAKY_WINDOW_MS = 7 * 24 * 3600_000

export const TOKENS_PER_HIT = 1500
export const TOKENS_PER_SECOND = 40
export const tokensSaved = (savedMs: number): number => TOKENS_PER_HIT + Math.round((savedMs / 1000) * TOKENS_PER_SECOND)

export interface Ledger {
  dir: string
  /** The newest usable pass for a fingerprint (not stale, not expired, not invalidated); toolchain is part of the fingerprint. `ttlMs` is the check's own lifetime for a pass. */
  findPass(fingerprint: string, now?: number, ttlMs?: number): RunRecord | null
  /** The log of a run as a real path, or null: only `<runId>.log` files inside the profile's log folders are ever read or deleted. */
  evidencePath(record: Pick<RunRecord, "evidence">): string | null
  /** The newest run record (any status) of a check, or of a fingerprint. */
  lastRun(checkId: string): RunRecord | null
  lastRunForFingerprint(fingerprint: string): RunRecord | null
  byRunId(runId: string): RunRecord | null
  runs(filter?: { checkId?: string; owner?: string; branch?: string; limit?: number }): RunRecord[]
  /** Flaky runs of a check inside the last 7 days. */
  flakyCount(checkId: string, now?: number): number
  appendRun(record: RunRecord): void
  appendHit(record: HitRecord): void
  invalidate(checkIds: string[], now?: number): void
  hits(): HitRecord[]
  /** The whole file read again (tests, UI). */
  refresh(): void
  compact(now?: number): void
  manifest(checkId: string): Record<string, string> | null
  writeManifest(checkId: string, files: Map<string, string>): void
  stats(now?: number): LedgerStats
}

export interface LedgerStats {
  hits: number
  savedMs: number
  tokensEst: number
  runs: number
  passes: number
  hitRate: number
}

function readJsonl(path: string): LedgerRecord[] {
  let text: string
  try { text = readFileSync(path, "utf8") } catch { return [] }
  const out: LedgerRecord[] = []
  for (const line of text.split("\n")) {
    if (!line) continue
    try {
      const rec = JSON.parse(line) as LedgerRecord
      if (rec && typeof rec === "object" && (rec.type === "run" || rec.type === "hit" || rec.type === "invalidate")) out.push(rec)
    } catch { /* a torn line: skipped */ }
  }
  return out
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const EVIDENCE_NAME = /^[0-9a-z]{6,40}\.log$/

/** The profile folder a ledger folder (`<profile>/verify/<key>`) lives in. */
const profileOf = (dir: string): string => dirname(dirname(dir))

/** A record read from the ledger is data an agent could have written: its log path must look like one of ours. */
function lexicalEvidenceOk(path: unknown, profile: string): path is string {
  return typeof path === "string" && isAbsolute(path) && normalize(path) === path && path.startsWith(profile.endsWith(sep) ? profile : profile + sep) &&
    EVIDENCE_NAME.test(basename(path)) && ["logs", "verify"].includes(basename(dirname(path)))
}

function realEvidencePath(path: string, profile: string): string | null {
  try {
    if (!lexicalEvidenceOk(path, profile)) return null
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) return null
    const real = realpathSync(path)
    const root = realpathSync(profile)
    return real.startsWith(root + sep) && EVIDENCE_NAME.test(basename(real)) ? real : null
  } catch { return null }
}

export function openLedger(dir: string, clock: () => number = Date.now): Ledger {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { chmodSync(dir, 0o700) } catch { /* not ours to change */ }
  const profile = profileOf(dir)
  const file = join(dir, "ledger.jsonl")
  const hitsFile = join(dir, "hits.jsonl")
  const lockDir = join(dir, "ledger.lock")
  let loaded: { size: number; mtime: number; records: LedgerRecord[] } | null = null
  let hitsLoaded: { size: number; mtime: number; records: HitRecord[] } | null = null
  let appends = 0

  const readOwner = (): { pid: number; ticks: number } | null => {
    try { const [pid, ticks] = readFileSync(join(lockDir, "owner"), "utf8").trim().split(" ").map(Number); return pid ? { pid, ticks: ticks ?? 0 } : null } catch { return null }
  }
  const steal = (seen: { pid: number; ticks: number } | null) => {
    const again = readOwner()
    if ((again?.pid ?? 0) !== (seen?.pid ?? 0)) return // somebody else got there first
    const grave = `${lockDir}.dead.${randomBytes(3).toString("hex")}`
    try { renameSync(lockDir, grave); rmSync(grave, { recursive: true, force: true }) } catch { /* raced */ }
  }

  /**
   * The lock is held for the length of one append (or the final swap of a compaction): milliseconds. A holder that is
   * alive is never robbed; a dead one (pid gone) is. A caller that waits longer than any append can take appends anyway
   * (a single O_APPEND write): the only record that can then be lost is one racing a compaction's rename, never a corrupt file.
   */
  const withLock = <T>(job: () => T, fallbackToUnlocked = true): T => {
    const deadline = Date.now() + LOCK_WAIT_MS
    let held = false
    for (;;) {
      try {
        mkdirSync(lockDir, { mode: 0o700 })
        try { writeFileSync(join(lockDir, "owner"), `${process.pid} ${startTicksOf(process.pid)}`) } catch { /* the folder exists: it is ours */ }
        held = true
        break
      } catch {
        const owner = readOwner()
        if (owner && !pidAlive(owner.pid, owner.ticks)) { steal(owner); continue }
        if (!owner) { try { if (Date.now() - statSync(lockDir).mtimeMs > 5_000) { steal(null); continue } } catch { continue } }
        if (Date.now() > deadline) { if (fallbackToUnlocked) break; throw new Error("ledger is busy") }
        sleepSync(5)
      }
    }
    try { return job() } finally { if (held) rmSync(lockDir, { recursive: true, force: true }) }
  }

  const clean = (rec: LedgerRecord): LedgerRecord => {
    if (rec.type === "run" && !lexicalEvidenceOk(rec.evidence, profile)) return { ...rec, evidence: "" }
    return rec
  }

  const records = (): LedgerRecord[] => {
    let size = 0
    let mtime = 0
    try { const s = statSync(file); size = s.size; mtime = s.mtimeMs } catch { /* none yet */ }
    if (!loaded || loaded.size !== size || loaded.mtime !== mtime) {
      const all = readJsonl(file).map(clean)
      loaded = { size, mtime, records: all.length > TAIL_RECORDS ? all.slice(-TAIL_RECORDS) : all }
    }
    return loaded.records
  }

  /** Cache hits live in their own file: a polling agent cannot push real runs out of the record window. */
  const hitRecords = (): HitRecord[] => {
    let size = 0
    let mtime = 0
    try { const s = statSync(hitsFile); size = s.size; mtime = s.mtimeMs } catch { /* none yet */ }
    if (!hitsLoaded || hitsLoaded.size !== size || hitsLoaded.mtime !== mtime) {
      hitsLoaded = { size, mtime, records: readJsonl(hitsFile).filter((r): r is HitRecord => r.type === "hit") }
    }
    return hitsLoaded.records
  }

  const invalidatedAt = (recs: LedgerRecord[], checkId: string): number => {
    let at = 0
    for (const r of recs) if (r.type === "invalidate" && (r.checkIds.length === 0 || r.checkIds.includes(checkId))) at = Math.max(at, r.at)
    return at
  }

  const append = (rec: LedgerRecord) => {
    const target = rec.type === "hit" ? hitsFile : file
    withLock(() => appendFileSync(target, `${JSON.stringify(rec)}\n`, { mode: 0o600 }))
    if (rec.type === "hit") hitsLoaded = null
    else loaded = null
    // size is checked now and then, not only when a folder is opened: a long-lived server never reopens it
    appends += 1
    if (appends % COMPACT_CHECK_EVERY === 0) { try { if (statSync(file).size > COMPACT_BYTES || statSync(hitsFile).size > COMPACT_BYTES) ledger.compact() } catch { /* best effort */ } }
  }

  const runsOf = (): RunRecord[] => records().filter((r): r is RunRecord => r.type === "run")

  const ledger: Ledger = {
    dir,
    evidencePath: (record) => realEvidencePath(record.evidence, profile),
    findPass(fingerprint, now = clock(), ttlMs = PASS_TTL_MS) {
      const recs = records()
      for (let i = recs.length - 1; i >= 0; i -= 1) {
        const r = recs[i]!
        if (r.type !== "run" || r.fingerprint !== fingerprint) continue
        if (r.status !== "pass" || r.stale || r.uncacheable) continue
        if (now - r.startedAt > Math.min(ttlMs, PASS_TTL_MS)) return null
        if (invalidatedAt(recs, r.checkId) > r.startedAt + r.durationMs) return null
        return r
      }
      return null
    },
    lastRun: (checkId) => [...runsOf()].reverse().find((r) => r.checkId === checkId) ?? null,
    lastRunForFingerprint: (fp) => [...runsOf()].reverse().find((r) => r.fingerprint === fp) ?? null,
    byRunId: (runId) => runsOf().find((r) => r.runId === runId) ?? null,
    runs(filter = {}) {
      let list = runsOf().filter((r) => (!filter.checkId || r.checkId === filter.checkId) && (!filter.owner || r.owner === filter.owner) && (!filter.branch || r.branch === filter.branch))
      list = list.reverse()
      return filter.limit ? list.slice(0, filter.limit) : list
    },
    flakyCount: (checkId, now = clock()) => runsOf().filter((r) => r.checkId === checkId && r.status === "flaky" && now - r.startedAt < FLAKY_WINDOW_MS).length,
    appendRun: (record) => append(record),
    appendHit: (record) => append(record),
    invalidate(checkIds, now = clock()) { append({ type: "invalidate", at: now, checkIds }) },
    hits: () => [...records().filter((r): r is HitRecord => r.type === "hit"), ...hitRecords()],
    refresh() { loaded = null; hitsLoaded = null },
    compact(now = clock()) {
      // The heavy part (read, filter, write a temp file) runs without the lock; the lock covers only the swap, where
      // whatever was appended meanwhile is copied over so no record is lost.
      const readSize = (path: string): number => { try { return statSync(path).size } catch { return 0 } }
      const baseSize = readSize(file)
      const baseHits = readSize(hitsFile)
      const all = readJsonl(file)
      const hitAll = readJsonl(hitsFile).filter((r): r is HitRecord => r.type === "hit")
      const keep: LedgerRecord[] = []
      let folded = { hits: 0, savedMs: 0, tokensEst: 0 }
      const fold = (r: HitRecord) => { folded = { hits: folded.hits + 1, savedMs: folded.savedMs + r.savedMs, tokensEst: folded.tokensEst + r.tokensEst } }
      for (const r of all) {
        if (r.type === "run") {
          if (now - r.startedAt > (r.status === "pass" ? PASS_TTL_MS : FAIL_TTL_MS)) continue
        } else if (r.type === "hit") {
          if (now - r.at > 30 * 24 * 3600_000) { fold(r); continue }
        } else if (now - r.at > PASS_TTL_MS) continue
        keep.push(r)
      }
      const trimmed = keep.length > MAX_RECORDS ? keep.slice(-MAX_RECORDS) : keep
      const hitKeep: HitRecord[] = []
      for (const r of hitAll) { if (now - r.at > 30 * 24 * 3600_000) fold(r); else hitKeep.push(r) }
      while (hitKeep.length > MAX_HIT_RECORDS) fold(hitKeep.shift()!)
      const swap = (path: string, base: number, lines: LedgerRecord[]) => {
        if (!existsSync(path) && !lines.length) return
        const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`
        writeFileSync(tmp, lines.map((r) => JSON.stringify(r)).join("\n") + (lines.length ? "\n" : ""), { mode: 0o600 })
        withLock(() => {
          // bytes appended after the read are carried over
          try {
            const size = statSync(path).size
            if (size > base) {
              const fd = openSync(path, "r")
              try { const buf = Buffer.alloc(size - base); readSync(fd, buf, 0, buf.length, base); appendFileSync(tmp, buf) } finally { closeSync(fd) }
            }
          } catch { /* nothing appended */ }
          renameSync(tmp, path)
        })
      }
      swap(file, baseSize, trimmed)
      swap(hitsFile, baseHits, hitKeep)
      if (folded.hits) {
        const prev = readStats(dir)
        writeFileSync(join(dir, "stats.json"), JSON.stringify({ hits: prev.hits + folded.hits, savedMs: prev.savedMs + folded.savedMs, tokensEst: prev.tokensEst + folded.tokensEst }), { mode: 0o600 })
      }
      // logs of dropped runs go with them, and only logs that pass the path check (a forged record deletes nothing)
      const live = new Set(trimmed.filter((r): r is RunRecord => r.type === "run").map((r) => r.evidence))
      for (const r of all) if (r.type === "run" && r.evidence && !live.has(r.evidence)) { const real = realEvidencePath(r.evidence, profile); if (real) { try { unlinkSync(real) } catch { /* gone */ } } }
      enforceLogQuota()
      pruneManifests(new Set(trimmed.filter((r): r is RunRecord => r.type === "run").map((r) => r.checkId)))
      loaded = null
      hitsLoaded = null
    },
    manifest(checkId) {
      try { return JSON.parse(readFileSync(join(dir, "manifests", `${safe(checkId)}.json`), "utf8")) as Record<string, string> } catch { return null }
    },
    writeManifest(checkId, files) {
      try {
        mkdirSync(join(dir, "manifests"), { recursive: true, mode: 0o700 })
        const path = join(dir, "manifests", `${safe(checkId)}.json`)
        // a manifest of a huge folder is not worth its size: the explanation falls back to the fingerprint parts
        if (files.size > MAX_MANIFEST_FILES) { rmSync(path, { force: true }); return }
        writeFileSync(path, JSON.stringify(Object.fromEntries(files)), { mode: 0o600 })
      } catch { /* the explanation just loses its file list */ }
    },
    stats(now = clock()) {
      void now
      const old = readStats(dir)
      const hits = ledger.hits()
      const runs = runsOf()
      const total = old.hits + hits.length
      const executed = runs.filter((r) => r.status !== "error").length
      return {
        hits: total,
        savedMs: old.savedMs + hits.reduce((n, h) => n + h.savedMs, 0),
        tokensEst: old.tokensEst + hits.reduce((n, h) => n + h.tokensEst, 0),
        runs: executed,
        passes: runs.filter((r) => r.status === "pass").length,
        hitRate: total + executed ? total / (total + executed) : 0,
      }
    },
  }
  // Housekeeping at open: a big or old file is compacted once.
  try {
    if ((existsSync(file) && statSync(file).size > COMPACT_BYTES) || (existsSync(hitsFile) && statSync(hitsFile).size > COMPACT_BYTES)) ledger.compact()
  } catch { /* best effort */ }
  return ledger

  /** Logs of this ledger folder past the quota: the oldest go first (by modification time). */
  function enforceLogQuota(): void {
    const logs = join(dir, "logs")
    try {
      const entries = readdirSync(logs).filter((n) => EVIDENCE_NAME.test(n)).map((n) => { const st = statSync(join(logs, n)); return { path: join(logs, n), size: st.size, at: st.mtimeMs } }).sort((a, b) => a.at - b.at)
      let total = entries.reduce((n, e) => n + e.size, 0)
      for (const e of entries) { if (total <= LOG_QUOTA_BYTES) break; try { unlinkSync(e.path); total -= e.size } catch { /* gone */ } }
    } catch { /* no logs yet */ }
  }

  /** Manifests of checks that have no run left (ad-hoc ones after their runs expired, removed checks) are dropped. */
  function pruneManifests(live: Set<string>): void {
    const folder = join(dir, "manifests")
    try {
      const keepNames = new Set([...live].map((id) => `${safe(id)}.json`))
      for (const name of readdirSync(folder)) if (!keepNames.has(name)) rmSync(join(folder, name), { force: true })
    } catch { /* none */ }
  }
}

const safe = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) + "-" + createHash("sha1").update(id).digest("hex").slice(0, 6)

function readStats(dir: string): { hits: number; savedMs: number; tokensEst: number } {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "stats.json"), "utf8")) as { hits?: number; savedMs?: number; tokensEst?: number }
    return { hits: raw.hits ?? 0, savedMs: raw.savedMs ?? 0, tokensEst: raw.tokensEst ?? 0 }
  } catch { return { hits: 0, savedMs: 0, tokensEst: 0 } }
}

/** A ledger folder per repository: worktrees of one repo share it, so a pass in one task serves the others. */
export function ledgerDirFor(profileRoot: string, repoKey: string): string {
  return join(profileRoot, "verify", repoKey.replace(/[^A-Za-z0-9._-]/g, "_"))
}
