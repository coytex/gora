/**
 * Write-back for «Открыть в приложении»: the cached copy a Mac app opened
 * (Word, Pages, Numbers, Preview…) is watched, and every save goes back to
 * the server file it came from, like a synced drive.
 *
 * The copy's folder is watched (apps save by writing a temporary file and
 * renaming it over the original, which a watch on the file itself misses),
 * with a stat every couple of seconds as a safety net. A save is sent once
 * the file has stopped changing for `debounceMs`; lock and temporary files of
 * the apps never trigger anything, and only the copy itself is uploaded.
 *
 * Each upload names the server version the copy was made from (`base`): a
 * file changed elsewhere meanwhile is never overwritten, the Mac's edits are
 * uploaded next to it as «<имя> (изменено на Mac).ext» and later saves go to
 * that copy; the same happens when the server file was renamed, moved or
 * trashed. After a save the copy gets the server's new date, so the next
 * «Открыть» reuses it instead of downloading it again. Without a connection
 * a save waits for it; failures are retried with backoff, then reported, and
 * tried again from time to time and on the next save or «Открыть».
 *
 * The list is kept in a file (`store`) and a record is kept while its copy
 * exists: a copy edited while Gora was not running, or whose save had not
 * gone out, is uploaded with its stored base once that server is connected,
 * and is never downloaded over meanwhile. A copy idle for a day is only
 * polled slowly. On quit, `flush` sends what is pending.
 */
import { copyFile, mkdir, readFile, rename, stat as fsStat, utimes, writeFile } from "node:fs/promises"
import { watch as fsWatch } from "node:fs"
import { basename, dirname, extname } from "node:path"
import { isConflictError, isFinderJunk, isGoneError, isPermanentError, remoteVersion, transferError, writeCopyStamp, type FilesTransport } from "./files-transfers"
import { tm } from "../../lib/i18n"

export type WritebackState = "saving" | "saved" | "conflict" | "failed"

/** Sent to the windows on `files:writeback`. */
export interface WritebackEvent {
  /** The server file saves went to (the one opened, or the Mac's copy after a conflict). */
  path: string
  name: string
  state: WritebackState
  /** conflict: the name the Mac's edits were saved under (same folder, or the drive root when the folder is gone). */
  copyName?: string
  /** failed: why, in the owner's words. */
  error?: string
  /** A native notification already told the owner (set by files-ipc). */
  notified?: boolean
}

export interface LocalStat { size: number; mtimeMs: number; ino?: number }

/** Where the watch list is kept (default: a JSON file, see `fileStore`). */
export interface WritebackStore {
  /** null when there is none yet; throws when it cannot be read. */
  read(): Promise<string | null>
  write(text: string): Promise<void>
  /** Keep a copy of an unreadable list aside (`<file>.bad-<time>`). */
  backup?(): Promise<void>
}

/** One watched copy as kept in the store. */
export interface StoredWatch {
  /** Transport key of the server the file is on. */
  key: string
  /** The server file the copy was opened from. */
  openedPath: string
  openedName: string
  /** Where saves go: `openedPath`, or the Mac's copy after a conflict. */
  path: string
  name: string
  localPath: string
  /** Server version the copy matches (`remoteVersion`), or "unknown". */
  base: string
  /** The copy as last downloaded or uploaded (null: never synced). */
  synced: LocalStat | null
  /** Edits not on the server yet when this was written. */
  pending: boolean
  activeAt: number
}

export interface WritebackOptions {
  transport: () => FilesTransport | null
  onEvent: (event: WritebackEvent) => void
  log?: (message: string) => void
  store?: WritebackStore | null
  /** A regular file's size, date and inode, null when missing (default: fs.stat). */
  stat?: (path: string) => Promise<LocalStat | null>
  setMtime?: (path: string, mtimeMs: number) => Promise<void>
  /** Record the copy as Gora left it (default: its `.gora-stamp.json`). */
  stamp?: (path: string) => Promise<void>
  /** Watches a folder; null when it cannot (polling only). Answers the closer. */
  watchDir?: (dir: string, onChange: (name: string | null) => void) => (() => void) | null
  now?: () => number
  debounceMs?: number
  pollMs?: number
  /** After this long without use a copy is only polled every `idlePollMs` (never forgotten). */
  idleMs?: number
  idlePollMs?: number
  maxFiles?: number
  /** Delays between attempts after a failure. */
  retryMs?: number[]
  /** A failed save is tried again after this long while its server is connected, then twice as long each time, up to `failedRetryMaxMs`. */
  failedRetryMs?: number
  failedRetryMaxMs?: number
  /** How often a save waiting for a connection looks again. */
  waitMs?: number
  /** A copy missing this long is forgotten. */
  missingMs?: number
}

/** Lock and temporary files of Office, LibreOffice, TextEdit, editors, and Finder's own files. */
export function isWritebackJunk(name: string): boolean {
  return isFinderJunk(name) || name.startsWith(".gora-") || /^~\$|^\.~lock\.|^~WRL\d+\.tmp$|^\.#|\.sb-[0-9a-z]+-[0-9a-z]+$|\.(tmp|temp|part|swp|swx|crdownload)$|~$/i.test(name)
}

const MAX_NAME_BYTES = 255
/** Room left for the server's « (12345)» numbering. */
const NUMBERING_BYTES = 10

/** «Отчёт.docx» → «Отчёт (изменено на Mac).docx», shortened to fit a file name. */
export function conflictCopyName(name: string): string {
  let ext = extname(name), stem = ext && ext !== name ? name.slice(0, -ext.length) : name
  if (ext === name || Buffer.byteLength(ext) > 32) { stem = name; ext = "" }
  const suffix = ` (${tm("srvConnection.writeback.editedOnMac")})`
  const room = MAX_NAME_BYTES - NUMBERING_BYTES - Buffer.byteLength(suffix + ext)
  const bytes = Buffer.from(stem, "utf8")
  if (bytes.length > room) stem = bytes.subarray(0, room).toString("utf8").replace(/\uFFFD+$/, "").trimEnd()
  return `${stem}${suffix}${ext}`
}

/** The watch list in a JSON file, written atomically (temp file + rename), private to the user. */
export function fileStore(path: string): WritebackStore {
  return {
    async read() {
      try { return await readFile(path, "utf8") } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
        throw error
      }
    },
    async write(text) {
      const temp = `${path}.${process.pid}.tmp`
      await mkdir(dirname(path), { recursive: true })
      await writeFile(temp, text, { mode: 0o600 })
      await rename(temp, path)
    },
    async backup() { await copyFile(path, `${path}.bad-${Date.now()}`) },
  }
}

interface Watched extends StoredWatch {
  /** The copy as last seen. */
  seen: LocalStat | null
  timer: ReturnType<typeof setTimeout> | null
  /** The upload in flight, and how to stop it. */
  running: Promise<void> | null
  abort: AbortController | null
  attempts: number
  failed: boolean
  /** Another attempt would not help: only a new save or «Открыть» tries again. */
  permanent: boolean
  failedAt: number
  /** Background retries of a failed save so far (each waits twice as long). */
  failedRetries: number
  /** Checks that found the copy empty (an app writing it, or emptied on purpose). */
  emptyChecks: number
  holds: number
  /** Closes the folder watch (null: idle or polling only). */
  close: (() => void) | null
  idle: boolean
  polledAt: number
  missingSince: number | null
}

const same = (a: LocalStat | null, b: LocalStat | null) => (a === null || b === null ? a === b : a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 1)
const sameInode = (a: LocalStat | null, b: LocalStat | null) => a?.ino === undefined || b?.ino === undefined || a.ino === b.ino
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/")
const sleep = (ms: number) => new Promise<void>((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.() })
const isAbort = (error: unknown, signal: AbortSignal) => signal.aborted || (error instanceof Error && error.name === "AbortError")

const isStat = (value: unknown): value is LocalStat =>
  Boolean(value) && typeof (value as LocalStat).size === "number" && typeof (value as LocalStat).mtimeMs === "number"
function isStored(value: unknown): value is StoredWatch {
  const v = value as Record<string, unknown> | null
  return Boolean(v) && ["key", "openedPath", "openedName", "path", "name", "localPath", "base"].every((field) => typeof v![field] === "string" && v![field] !== "")
    && String(v!.localPath).startsWith("/") && (v!.synced === null || isStat(v!.synced))
}

async function defaultStat(path: string): Promise<LocalStat | null> {
  const info = await fsStat(path).catch(() => null)
  return info?.isFile() ? { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino } : null
}

function defaultWatchDir(dir: string, onChange: (name: string | null) => void): (() => void) | null {
  try {
    const watcher = fsWatch(dir, { persistent: false }, (_event, name) => onChange(name ? String(name) : null))
    const close = () => { try { watcher.close() } catch { /* gone */ } }
    // The folder went away (cache pruned): polling still sees the copy come back.
    watcher.on("error", close)
    return close
  } catch { return null }
}

export function createWriteback(options: WritebackOptions) {
  const now = options.now ?? Date.now
  const stat = options.stat ?? defaultStat
  const setMtime = options.setMtime ?? (async (path: string, mtimeMs: number) => { await utimes(path, mtimeMs / 1000, mtimeMs / 1000) })
  const watchDir = options.watchDir ?? defaultWatchDir
  const log = options.log ?? (() => {})
  const store = options.store ?? null
  const debounceMs = options.debounceMs ?? 2500
  const pollMs = options.pollMs ?? 2000
  const idleMs = options.idleMs ?? 24 * 3600_000
  const idlePollMs = options.idlePollMs ?? 30_000
  const maxFiles = Math.max(1, options.maxFiles ?? 50)
  const retryMs = options.retryMs ?? [5_000, 15_000, 30_000, 60_000, 120_000]
  const failedRetryMs = options.failedRetryMs ?? 60_000
  const failedRetryMaxMs = options.failedRetryMaxMs ?? 30 * 60_000
  const stampCopy = options.stamp ?? (async (path: string) => { await writeCopyStamp(path) })
  const waitMs = options.waitMs ?? 5_000
  const missingMs = options.missingMs ?? 5 * 60_000
  const watched = new Map<string, Watched>()
  let poll: ReturnType<typeof setInterval> | null = null
  let disposed = false
  let loaded: Promise<number> | null = null
  let writing: Promise<void> = Promise.resolve()
  let writeQueued = false
  let lastWritten: string | null = null
  /** The kept list could not be read: never write over it in this run. */
  let storeLocked = false

  const emit = (event: WritebackEvent) => { try { options.onEvent(event) } catch { /* a window went away */ } }
  const dirty = (w: Watched) => w.running !== null || w.timer !== null || w.failed
  const clean = (w: Watched) => !dirty(w) && same(w.seen, w.synced)

  /** Keep the list (coalesced: one write in flight, the next one takes the latest state). */
  function persist() {
    if (!store || disposed || writeQueued || storeLocked) return
    writeQueued = true
    writing = writing.then(async () => {
      writeQueued = false
      const files: StoredWatch[] = [...watched.values()].map((w) => ({
        key: w.key, openedPath: w.openedPath, openedName: w.openedName, path: w.path, name: w.name, localPath: w.localPath,
        base: w.base, synced: w.synced, pending: !clean(w), activeAt: w.activeAt,
      }))
      const text = JSON.stringify({ version: 1, files })
      // Nothing changed (a save waiting for a connection looks again every few seconds).
      if (text === lastWritten) return
      try { await store.write(text); lastWritten = text } catch (error) { log(`[files] could not keep the write-back list: ${transferError(error)}`) }
    })
  }

  function schedule(w: Watched, delay: number) {
    if (disposed) return
    if (w.timer) clearTimeout(w.timer)
    w.timer = setTimeout(() => { w.timer = null; void settle(w) }, delay)
    w.timer.unref?.()
  }

  function arm(w: Watched) {
    w.idle = false
    if (w.close) return
    const own = basename(w.localPath)
    w.close = watchDir(dirname(w.localPath), (name) => {
      if (name && name !== own && isWritebackJunk(name)) return
      void observe(w)
    })
  }

  /** Something may have changed: a save starts the quiet period again. */
  async function observe(w: Watched) {
    if (disposed || w.holds > 0 || w.running) return
    const current = await stat(w.localPath)
    if (!current) {
      // Gone for good (not just mid-save): nothing left to keep in sync.
      w.missingSince ??= now()
      if (now() - w.missingSince > missingMs && !w.running) close(w)
      w.seen = null
      return
    }
    w.missingSince = null
    if (same(current, w.seen)) return
    w.seen = current
    w.activeAt = now()
    if (w.idle) arm(w)
    if (!same(current, w.synced)) {
      const fresh = !dirty(w)
      Object.assign(w, { attempts: 0, failed: false, permanent: false, failedRetries: 0 })
      schedule(w, debounceMs)
      if (fresh) persist()
    }
  }

  /**
   * The quiet period is over: upload if the copy is still as last seen and
   * differs from the server. `force` (quit, retries) does not wait for it to settle.
   */
  async function settle(w: Watched, force = false) {
    if (disposed || !watched.has(w.localPath) || w.running) return
    if (w.holds > 0) { schedule(w, debounceMs); return }
    const current = await stat(w.localPath)
    if (!force && !same(current, w.seen)) { w.seen = current; if (current) schedule(w, debounceMs); return }
    w.seen = current
    if (!current || same(current, w.synced)) { w.failed = false; return }
    // An app that empties the file before writing it: wait for the real save; still empty after a few periods: meant so.
    if (current.size === 0 && !force && ++w.emptyChecks < 3) { schedule(w, debounceMs); return }
    w.emptyChecks = 0
    // Set after the call: a failure without a connection settles synchronously.
    const run = upload(w, current)
    w.running = run
    try { await run } finally { w.running = null }
    persist()
    // Saved again while uploading: that save goes next.
    if (!w.timer && !w.failed) await observe(w)
  }

  function fail(w: Watched, target: { path: string; name: string }, error: string, permanent: boolean) {
    const reported = w.failed
    Object.assign(w, { failed: true, permanent, failedAt: now(), attempts: 0 })
    if (reported) return
    emit({ ...target, state: "failed", error })
    log(`[files] could not save ${target.path} back to the server: ${error}`)
  }

  async function upload(w: Watched, snapshot: LocalStat) {
    const target = { path: w.path, name: w.name }
    const transport = options.transport()
    // Not connected: wait for it (no attempt counted, nothing reported).
    if (!transport) { schedule(w, waitMs); return }
    if (transport.key !== w.key) { fail(w, target, tm("srvConnection.writeback.otherServer"), false); return }
    if (w.attempts === 0 && !w.failed) emit({ ...target, state: "saving" })
    const controller = new AbortController()
    w.abort = controller
    try {
      try {
        const entry = await transport.uploadOver({ localPath: w.localPath, path: w.path, base: w.base }, { signal: controller.signal })
        w.base = remoteVersion(entry)
        await markSynced(w, snapshot, entry.mtimeMs)
        emit({ ...target, state: "saved" })
      } catch (error) {
        if (!isConflictError(error) && !isGoneError(error)) throw error
        await saveAside(w, transport, snapshot, target, controller.signal)
      }
      Object.assign(w, { attempts: 0, failed: false, permanent: false, failedRetries: 0 })
    } catch (error) {
      if (isAbort(error, controller.signal)) return
      const text = transferError(error)
      if (isPermanentError(error)) { fail(w, target, text, true); return }
      // A background retry of a failed save: stays failed, reported once.
      if (w.failed) { w.failedAt = now(); return }
      w.attempts++
      const delay = retryMs[w.attempts - 1]
      if (delay !== undefined) schedule(w, delay)
      else fail(w, target, text, false)
    } finally {
      if (w.abort === controller) w.abort = null
    }
  }

  /**
   * The server file changed meanwhile, or is gone: the Mac's edits go next to
   * it (into the drive root when its folder is gone too), later saves there.
   */
  async function saveAside(w: Watched, transport: FilesTransport, snapshot: LocalStat, target: { path: string; name: string }, signal: AbortSignal) {
    const name = conflictCopyName(w.name)
    const quiet = { signal, onProgress: () => {}, onPrepare: () => {} }
    let dir = parentOf(w.path)
    let copy: { name: string }
    try { copy = await transport.upload({ localPath: w.localPath, dir, name, onConflict: "keepBoth" }, quiet) } catch (error) {
      const root = w.path.split("/")[0]!
      if (!isGoneError(error) || !dir || dir === root) throw error
      dir = root
      copy = await transport.upload({ localPath: w.localPath, dir, name, onConflict: "keepBoth" }, quiet)
    }
    const path = dir ? `${dir}/${copy.name}` : copy.name
    Object.assign(w, { path, name: copy.name, base: "unknown", synced: snapshot })
    try { w.base = remoteVersion(await transport.stat(path, signal)) } catch { /* the next save compares bytes */ }
    const current = await stat(w.localPath)
    if (same(current, snapshot) && sameInode(current, snapshot)) await stampCopy(w.localPath).catch(() => {})
    emit({ ...target, state: "conflict", copyName: copy.name })
    log(`[files] ${target.path} changed or moved on the server; the Mac's edits were saved as ${path}`)
  }

  /** The copy matches the server: give it the server's date, so the next «Открыть» reuses it. */
  async function markSynced(w: Watched, snapshot: LocalStat, serverMtimeMs: number) {
    w.synced = snapshot
    const current = await stat(w.localPath)
    if (!same(current, snapshot) || !sameInode(current, snapshot)) return
    await setMtime(w.localPath, serverMtimeMs).catch(() => {})
    // A save that landed between the check and the date change keeps the snapshot: it uploads next.
    const after = await stat(w.localPath)
    if (after && after.size === snapshot.size && sameInode(after, snapshot) && Math.abs(after.mtimeMs - serverMtimeMs) < 1) {
      w.synced = after
      w.seen = after
      await stampCopy(w.localPath).catch(() => {})
    }
  }

  function close(w: Watched, forget = true) {
    if (w.timer) clearTimeout(w.timer)
    w.timer = null
    w.close?.()
    w.close = null
    watched.delete(w.localPath)
    if (!watched.size && poll) { clearInterval(poll); poll = null }
    if (forget) persist()
  }

  function tick() {
    const at = now()
    for (const w of [...watched.values()]) {
      // A day unused: the folder watch stops, a slow poll still notices a save.
      if (!w.idle && clean(w) && at - w.activeAt > idleMs) { w.close?.(); w.close = null; w.idle = true }
      if (w.idle && at - w.polledAt < idlePollMs) continue
      w.polledAt = at
      const wait = Math.min(failedRetryMaxMs, failedRetryMs * 2 ** Math.min(w.failedRetries, 20))
      if (w.failed && !w.permanent && !w.running && !w.timer && at - w.failedAt >= wait && options.transport()?.key === w.key) {
        w.failedAt = at
        w.failedRetries++
        void settle(w, true)
        continue
      }
      void observe(w)
    }
  }

  /**
   * Starts watching a copy. At the limit, a copy that is still exactly as
   * synced (checked on disk; idle ones first) makes room; never one with
   * unsaved edits: then this copy is refused with the reason.
   */
  async function attach(record: StoredWatch, current: LocalStat | null): Promise<Watched> {
    if (watched.size >= maxFiles) {
      const candidates = [...watched.values()].filter(clean).sort((a, b) => Number(b.idle) - Number(a.idle) || a.activeAt - b.activeAt)
      let made = false
      for (const victim of candidates) {
        const now = await stat(victim.localPath)
        if (!clean(victim) || (now && !same(now, victim.synced))) { void observe(victim); continue }
        close(victim)
        made = true
        break
      }
      if (!made) throw new Error(tm("srvConnection.writeback.tooManyPending", { count: String(maxFiles) }))
    }
    const w: Watched = {
      ...record, seen: current, timer: null, running: null, abort: null, attempts: 0, failed: false, permanent: false, failedAt: 0, failedRetries: 0, emptyChecks: 0,
      holds: 0, close: null, idle: false, polledAt: 0, missingSince: null,
    }
    watched.set(w.localPath, w)
    arm(w)
    if (!poll) { poll = setInterval(tick, pollMs); poll.unref?.() }
    return w
  }

  async function lockStore(why: string, backup: boolean) {
    log(`[files] the write-back list could not be read (${why}); it is left as it is`)
    if (backup && store?.backup) { try { await store.backup(); return } catch { /* keep it locked */ } }
    storeLocked = true
  }

  const api = {
    /**
     * Restore the kept list (once; later calls wait for the first). A copy
     * that differs from what was last synced is uploaded with its stored base.
     */
    load(): Promise<number> {
      loaded ??= (async () => {
        if (!store) return 0
        let text: string | null
        try { text = await store.read() } catch (error) { await lockStore(transferError(error), false); return 0 }
        let records: unknown[] = []
        if (text !== null) {
          try {
            const parsed = JSON.parse(text) as { files?: unknown }
            if (!Array.isArray(parsed?.files)) throw new Error("no list")
            records = parsed.files
          } catch (error) { await lockStore(transferError(error), true); return 0 }
        }
        let restored = 0
        for (const record of records.slice(0, maxFiles)) {
          if (disposed || !isStored(record) || watched.has(record.localPath)) continue
          const current = await stat(record.localPath)
          if (!current) continue // the copy is gone (cache pruned)
          const w = await attach({ ...record, activeAt: typeof record.activeAt === "number" ? record.activeAt : now() }, current)
          restored++
          if (!same(current, w.synced)) schedule(w, debounceMs)
        }
        persist()
        return restored
      })()
      return loaded
    },

    /**
     * Watch a copy that was just made from (or checked against) the server
     * file `path` at version `base`. A copy already watched is reused: it
     * takes the new version unless it holds edits not on the server yet.
     * `edited`: a copy with changes Gora has no record of (base unknown): it
     * is uploaded now, and goes next to the server file if that differs.
     * Throws when no more copies can be watched.
     */
    async track(input: { path: string; name: string; localPath: string; base: string; key: string; edited?: boolean }): Promise<void> {
      if (loaded) await loaded
      if (disposed) return
      const current = await stat(input.localPath)
      const existing = watched.get(input.localPath)
      if (existing) {
        existing.activeAt = now()
        arm(existing)
        // Only a copy still exactly as synced takes the new version (an edit saved meanwhile keeps its base).
        if (!dirty(existing) && !input.edited && same(current, existing.synced)) {
          Object.assign(existing, { openedPath: input.path, openedName: input.name, path: input.path, name: input.name, base: input.base, key: input.key, synced: current, seen: current })
        } else void observe(existing)
        persist()
        return
      }
      const w = await attach({
        key: input.key, openedPath: input.path, openedName: input.name, path: input.path, name: input.name, localPath: input.localPath,
        base: input.edited ? "unknown" : input.base, synced: input.edited ? null : current, pending: Boolean(input.edited), activeAt: now(),
      }, current)
      if (input.edited) schedule(w, 0)
      persist()
    },

    /** Copies of the server file `openedPath` on server `key`, and whether each holds edits not on the server yet. */
    async copiesOf(key: string, openedPath: string): Promise<Array<{ localPath: string; base: string; dirty: boolean; activeAt: number }>> {
      if (loaded) await loaded
      const out = []
      for (const w of watched.values()) {
        if (w.key !== key || w.openedPath !== openedPath) continue
        const current = await stat(w.localPath)
        if (!current) continue
        out.push({ localPath: w.localPath, base: w.base, dirty: dirty(w) || !same(current, w.synced), activeAt: w.activeAt })
      }
      return out
    },

    /** The copy holds edits that are not on the server yet (never download over it), also after a restart. */
    async hasLocalChanges(localPath: string): Promise<boolean> {
      if (loaded) await loaded
      const w = watched.get(localPath)
      if (!w) return false
      if (dirty(w)) return true
      const current = await stat(localPath)
      return Boolean(current && !same(current, w.synced))
    },

    /** Folders of every watched copy (the cache prune leaves them alone). */
    watchedDirs: (): Set<string> => new Set([...watched.keys()].map((path) => dirname(path))),

    /** Ignore changes to the copy while Gora itself rewrites it (a fresh download); answers the release. */
    hold(localPath: string): () => void {
      const w = watched.get(localPath)
      if (!w) return () => {}
      w.holds++
      let released = false
      // Released: anything the app saved meanwhile is looked at now.
      return () => { if (!released) { released = true; w.holds--; void observe(w) } }
    },

    /** The owner opened the copy again: watched closely again, and a save that failed is tried again. */
    reopened(localPath: string) {
      const w = watched.get(localPath)
      if (!w) return
      w.activeAt = now()
      arm(w)
      if (w.failed && !w.running) { Object.assign(w, { failed: false, permanent: false, attempts: 0, failedRetries: 0 }); schedule(w, 0) }
    },

    /** Saves waiting for their quiet period, a connection or a retry, or uploading. */
    pending: () => [...watched.values()].filter((w) => w.running || w.timer).length,

    /**
     * Quit: send waiting saves now and wait for uploads, at most `timeoutMs`;
     * what is still pending stays in the store for the next launch.
     */
    async flush(timeoutMs = 8000): Promise<void> {
      if (loaded) await Promise.race([loaded, sleep(timeoutMs)])
      const work: Promise<void>[] = []
      for (const w of watched.values()) {
        if (w.running) work.push(w.running)
        else if (w.timer) { clearTimeout(w.timer); w.timer = null; work.push(settle(w, true)) }
      }
      if (work.length) await Promise.race([Promise.allSettled(work), sleep(timeoutMs)])
      persist()
      await Promise.race([writing, sleep(1000)])
    },

    /** Server path the copy saves to now, or null when not watched (tests, diagnostics). */
    targetOf(localPath: string): string | null { return watched.get(localPath)?.path ?? null },

    size: () => watched.size,

    /** Stop watching and stop uploads in flight; the kept list stays as it is for the next launch. */
    dispose() {
      if (disposed) return
      disposed = true
      for (const w of [...watched.values()]) { w.abort?.abort(); close(w, false) }
    },
  }
  return api
}

export type Writeback = ReturnType<typeof createWriteback>
