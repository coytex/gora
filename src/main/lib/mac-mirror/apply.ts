/**
 * Writing finished work back to the Mac (and taking it back). Data safety is the heart of it:
 *
 *  - every path stays inside the mirror's Mac folder and is never a secret, a `.git` internal or a rebuilt folder;
 *  - a changed file is written only when the Mac file still has the hash the manifest holds (`ifMatchSha256`, atomic);
 *  - an added file is created only where nothing exists (`createOnly`: the executor refuses to truncate a file that appeared
 *    meanwhile); a deleted file goes to the Trash after the same check;
 *  - a file the copy never had (not in the manifest: skipped secrets, ignored files) is never read, written or backed up;
 *  - anything the owner changed on the Mac meanwhile is a conflict: never overwritten, listed, decided per file;
 *  - every step first looks at what the Mac has, so a repeat after a cut connection writes nothing twice;
 *  - the bytes a file had before are kept, so «Отменить» restores exactly the files this apply changed, again guarded.
 *
 * The Mac is reached through `MacFilesPort` (the executor on a server, a fake in tests).
 */
import {
  MIRROR_MAX_FILE_BYTES, confineMacPath, refusalFor,
  type ConflictChoice, type ConflictKind, type Manifest, type ManifestEntry, type PlannedChange, type RefusedReason,
} from "../../../shared/mac-mirror"
import type { MacWaitReason } from "../../../shared/mac-mirror"
import { sha256Hex, type AppliedOp, type ApplySession, type MirrorStore } from "./store"

/** The Mac is not reachable now (offline, access ended, Stop): the work waits and continues by itself. */
export class MacWaiting extends Error {
  /** `beforeSend`: nothing of this command reached the Mac (offline link, no grant): no file can be half-written by it. */
  constructor(readonly reason: MacWaitReason, readonly beforeSend = false) {
    super(`MAC_WAITING/${reason}`)
  }
}
/** The Mac app is too old to guard writes itself (create-exclusive, hash-guarded trash, no symlink following): nothing is written. */
export class MacOutdated extends Error {
  constructor() {
    super("MAC_OUTDATED")
  }
}
/** The Mac refused one file (`CONFLICT`, `LIMIT_EXCEEDED`, `UNSUPPORTED_FILE_TYPE`, `PATH_OUTSIDE_ROOTS`, …). */
export class MacRefusal extends Error {
  constructor(readonly code: string) {
    super(`MAC_REFUSED/${code}`)
  }
}

export interface MacStat {
  type: "file" | "directory" | "other"
  size: number
}
export interface MacFilesPort {
  /** Throws MacWaiting when the Mac cannot be written to now. */
  ready(): Promise<void>
  /** null: nothing there. */
  stat(abs: string): Promise<MacStat | null>
  /** null: nothing there. A file over the executor's limit throws MacRefusal("LIMIT_EXCEEDED"). */
  read(abs: string): Promise<Buffer | null>
  /**
   * `ifMatchSha256`: the file must have this hash; `createOnly`: the file must not exist (it appears whole, never replaces or
   * truncates anything); `mode`: permission bits of the result (omitted: an existing file keeps its own, a new one gets 0600).
   * The Mac's executor enforces all of it itself.
   */
  write(abs: string, bytes: Buffer, options: { ifMatchSha256?: string; atomic: boolean; createOnly?: boolean; mode?: number }): Promise<void>
  mkdir(abs: string): Promise<void>
  /** `ifMatchSha256`: only a file that still has this content goes to the Trash (checked by the Mac's executor). */
  trash(abs: string, options?: { ifMatchSha256?: string }): Promise<void>
}

export interface EngineChange extends PlannedChange {
  /** The agent's bytes (read from the project's main commit). */
  bytes?: () => Promise<Buffer>
}

export interface EngineInput {
  macRoot: string
  changes: EngineChange[]
  session: ApplySession
  manifest: Manifest
  port: MacFilesPort
  store: Pick<MirrorStore, "saveBackup" | "readBackup" | "saveManifest" | "saveSession">
  signal?: AbortSignal
  /** What the desktop left out of the copy by content (see `refusalFor`). */
  skipped?: ReadonlySet<string>
  /** Save the manifest after this many entries changed (a cut loses at most that much; a repeat is idempotent). */
  flushEvery?: number
}

const DEFAULT_FILE_MODE = 0o644
const EXEC_FILE_MODE = 0o755
const hashOf = (bytes: Buffer | null): string | null => (bytes ? sha256Hex(bytes) : null)

function opFor(session: ApplySession, path: string): AppliedOp | undefined {
  return session.ops.find((op) => op.path === path)
}

function dropOp(session: ApplySession, path: string) {
  session.ops = session.ops.filter((op) => op.path !== path)
}

/** `macSha`: the Mac file the owner is shown (null: not read or not there); `agentSha`: the agent version ("" for a deletion). */
function addConflict(session: ApplySession, path: string, kind: ConflictKind, change: PlannedChange["kind"], macSha: string | null, agentSha: string) {
  session.conflicts = session.conflicts.filter((c) => c.path !== path)
  session.conflicts.push({ path, kind, change, macSha, agentSha })
}

function refuse(session: ApplySession, path: string, reason: RefusedReason) {
  if (!session.refused.some((r) => r.path === path)) session.refused.push({ path, reason })
}

function waitingFor(error: unknown): MacWaiting | null {
  if (error instanceof MacWaiting) return error
  return null
}

/** Run (or continue) `session`'s change set against the Mac. Never throws for Mac trouble: the session says what happened. */
export async function runApply(input: EngineInput): Promise<void> {
  const { macRoot, session, manifest, port, store } = input
  const flushEvery = input.flushEvery ?? 20
  let dirty = 0
  const flush = () => {
    if (dirty === 0) return
    store.saveManifest(session.projectId, manifest)
    dirty = 0
  }
  const setEntry = (path: string, entry: ManifestEntry | null) => {
    if (entry) manifest[path] = entry
    else delete manifest[path]
    if (++dirty >= flushEvery) flush()
  }
  const knownDirs = new Set<string>()
  const ensureDirs = async (abs: string) => {
    const rel = abs.slice(macRoot.length + 1).split("/")
    rel.pop()
    let dir = macRoot
    for (const part of rel) {
      dir = `${dir}/${part}`
      if (knownDirs.has(dir)) continue
      const st = await port.stat(dir)
      if (!st) await port.mkdir(dir)
      else if (st.type !== "directory") throw new MacRefusal("UNSUPPORTED_FILE_TYPE")
      knownDirs.add(dir)
    }
  }

  session.conflicts = []
  session.failed = []
  session.waitReason = null
  session.state = "applying"
  store.saveSession(session)

  /**
   * The owner's answer for `path`, but only when it still applies to what he was shown: the same Mac file (`macSha`) and the same
   * agent version (`agentSha`). A newer edit on either side voids it and the conflict is raised again.
   */
  const resolved = (path: string, macSha: string | null, agentSha: string): ConflictChoice | undefined => {
    const answer = session.resolutions[path]
    if (!answer) return undefined
    if (typeof answer === "object" && answer.macSha === macSha && answer.agentSha === agentSha) return answer.choice
    delete session.resolutions[path]
    return undefined
  }

  try {
    await port.ready()
    for (const change of input.changes) {
      if (input.signal?.aborted) throw new MacWaiting("stopped")
      const { path } = change
      const reason = refusalFor(macRoot, path, input.skipped)
      if (reason) {
        refuse(session, path, reason)
        continue
      }
      const abs = confineMacPath(macRoot, path)!
      try {
        await applyOne(change, abs)
        // An answer is used once: the file is settled now, or a new conflict asks again
        delete session.resolutions[path]
      } catch (error) {
        const waiting = waitingFor(error)
        if (waiting) throw waiting
        if (error instanceof MacRefusal) {
          delete session.resolutions[path]
          if (error.code === "LIMIT_EXCEEDED") refuse(session, path, "too-large")
          else if (error.code === "UNSUPPORTED_FILE_TYPE") refuse(session, path, "special")
          else if (error.code === "PATH_OUTSIDE_ROOTS") refuse(session, path, "symlink")
          else if (error.code === "CONFLICT") {
            // Lost a race: look at what the Mac has now, so the card names the file the owner will be deciding about
            const now = change.kind === "added" ? null : await port.read(abs).then(hashOf, () => null)
            addConflict(session, path, change.kind === "added" ? "exists-on-mac" : "changed-on-mac", change.kind, now, change.target?.sha256 ?? "")
          }
          else {
            // The Mac could not do it (disk full, no permission, the folder is gone): not a property of the file. The apply is not
            // finished, the commit is not marked as applied, and the next try does this file again.
            session.failed ??= []
            if (!session.failed.some((f) => f.path === path)) session.failed.push({ path, code: error.code })
          }
          continue
        }
        throw error
      }
    }
    if ((session.failed?.length ?? 0) > 0) {
      session.state = "failed"
      session.message = "incomplete"
    } else {
      session.state = session.conflicts.length > 0 ? "conflict" : "applied"
      session.message = null
      if (session.state === "applied") session.resolutions = {}
    }
  } catch (error) {
    const waiting = waitingFor(error)
    if (waiting) {
      session.state = "waiting"
      session.waitReason = waiting.reason
    } else if (error instanceof MacOutdated) {
      session.state = "failed"
      session.message = "mac-outdated"
    } else {
      session.state = "failed"
      session.message = error instanceof Error ? error.message.slice(0, 300) : "failed"
    }
  } finally {
    flush()
    store.saveSession(session)
  }

  async function applyOne(change: EngineChange, abs: string): Promise<void> {
    const { path } = change
    const target = change.target
    const bytes = change.kind === "deleted" ? null : await change.bytes!()
    if (bytes && bytes.length > MIRROR_MAX_FILE_BYTES) throw new MacRefusal("LIMIT_EXCEEDED")
    if (change.kind !== "deleted" && target && target.kind !== "file") {
      refuse(session, path, target.kind === "symlink" ? "symlink" : "special")
      return
    }
    const wantedMode = change.kind === "deleted" ? 0 : target!.exec ? EXEC_FILE_MODE : (change.base ? change.base.mode & 0o777 : DEFAULT_FILE_MODE) || DEFAULT_FILE_MODE
    const targetSha = target?.sha256 ?? ""
    const existingOp = opFor(session, path)
    // The executor keeps the mode a replaced file has; the mode is asked for only where the agent changed the executable bit
    const baseExec = change.base ? (change.base.mode & 0o111) !== 0 : false
    const askMode = change.kind === "changed" && target!.exec === baseExec ? undefined : wantedMode
    const recordMode = askMode ?? change.base?.mode ?? wantedMode

    if (change.kind === "added") {
      const st = await port.stat(abs)
      if (!st) {
        await ensureDirs(abs)
        await createFile(path, abs, bytes!, targetSha, wantedMode)
        return
      }
      if (st.type !== "file") throw new MacRefusal("CONFLICT")
      // Something is there. A create appears whole or not at all, so it is ours only when an earlier try of this very apply
      // sent it (the op says so: the answer was lost, not the command) and it has exactly the size of what we write. Anything
      // else is the owner's or a file the copy never had: it is not read, so its content never leaves the Mac, and never replaced.
      if (existingOp?.kind !== "added" || !existingOp.sent || st.size !== bytes!.length) return notCopied(path, targetSha)
      const current = await port.read(abs)
      if (!current) throw new MacRefusal("CONFLICT")
      if (sha256Hex(current) === targetSha) {
        // Already there (a repeat after a cut connection)
        setEntry(path, { sha256: targetSha, mode: existingOp.after?.mode ?? wantedMode, size: current.length })
        return
      }
      return notCopied(path, targetSha)
    }

    if (change.kind === "deleted" && change.base!.sha256 === "") {
      setEntry(path, null)
      return
    }
    const current = await port.read(abs)
    if (change.kind === "deleted") {
      if (!current) {
        setEntry(path, null)
        return
      }
      const currentSha = sha256Hex(current)
      const base = change.base!
      const choice = resolved(path, currentSha, "")
      // A file the owner chose to keep (his edit against the agent's version) is asked about again, as a changed one is
      if ((currentSha === base.sha256 && base.keep === undefined) || choice === "use-agent") {
        const before = await keepBefore(path, current, currentSha, base.mode)
        dropOp(session, path)
        session.ops.push({ path, kind: "deleted", before, after: null })
        store.saveSession(session)
        try {
          // The Mac's executor trashes it only while it still has the content we just read and kept
          await port.trash(abs, { ifMatchSha256: currentSha })
        } catch (error) {
          dropOp(session, path)
          throw error
        }
        setEntry(path, null)
        return
      }
      if (choice === "keep-mac") {
        setEntry(path, { sha256: currentSha, mode: base.mode, size: current.length, keep: "deleted" })
        return
      }
      throw new MacRefusal("CONFLICT")
    }

    // changed
    const base = change.base!
    if (!current) {
      const choice = resolved(path, null, targetSha)
      if (choice === "keep-mac") {
        setEntry(path, { sha256: "", mode: base.mode, size: 0, keep: targetSha })
        return
      }
      if (choice === "use-agent") {
        await ensureDirs(abs)
        await createFile(path, abs, bytes!, targetSha, wantedMode)
        return
      }
      addConflict(session, path, "missing-on-mac", "changed", null, targetSha)
      return
    }
    const currentSha = sha256Hex(current)
    if (currentSha === targetSha) {
      setEntry(path, { sha256: targetSha, mode: base.mode, size: current.length })
      return
    }
    const choice = resolved(path, currentSha, targetSha)
    // A file the owner chose to keep as it is on the Mac is his decision to take again, not a clean base for the next version
    const kept = base.keep !== undefined
    if (currentSha === base.sha256 && (!kept || choice === "use-agent")) {
      await backupAndWrite(path, abs, current, currentSha, bytes!, targetSha, recordMode, askMode, "changed", base.sha256, base.mode)
      return
    }
    // The file changed on the Mac since it was copied
    if (choice === "keep-mac") {
      setEntry(path, { sha256: currentSha, mode: base.mode, size: current.length, keep: targetSha })
      return
    }
    if (choice === "use-agent") {
      await backupAndWrite(path, abs, current, currentSha, bytes!, targetSha, recordMode, askMode, "changed", currentSha, base.mode)
      return
    }
    addConflict(session, path, "changed-on-mac", "changed", currentSha, targetSha)
  }

  /** The file is not in the copy's manifest: the owner's own file, or one the copy left out. Never read; «keep» is the only answer. */
  function notCopied(path: string, targetSha: string) {
    const choice = resolved(path, null, targetSha)
    if (choice === "keep-mac") {
      setEntry(path, { sha256: "", mode: DEFAULT_FILE_MODE, size: 0, keep: targetSha })
      return
    }
    if (choice === "use-agent") {
      refuse(session, path, "not-copied")
      return
    }
    addConflict(session, path, "exists-on-mac", "added", null, targetSha)
  }

  /** Create `path` where nothing exists. The op is recorded first so a cut connection can recognise its own half-written file. */
  async function createFile(path: string, abs: string, bytes: Buffer, targetSha: string, mode: number) {
    dropOp(session, path)
    session.ops.push({ path, kind: "added", before: null, after: { sha256: targetSha, mode } })
    store.saveSession(session)
    try {
      await port.write(abs, bytes, { atomic: true, createOnly: true, mode })
    } catch (error) {
      // Nothing was written: a refusal that says so, or a wait before the command left the server. Otherwise the answer may have
      // been lost after the file appeared: the op stays, marked as sent, so the next try can recognise exactly its own file.
      const nothing = error instanceof MacWaiting ? error.beforeSend : error instanceof MacRefusal && ["CONFLICT", "NOT_FOUND", "PATH_OUTSIDE_ROOTS", "UNSUPPORTED_FILE_TYPE", "LIMIT_EXCEEDED"].includes(error.code)
      if (nothing) dropOp(session, path)
      else {
        const op = opFor(session, path)
        if (op) op.sent = true
      }
      throw error
    }
    setEntry(path, { sha256: targetSha, mode, size: bytes.length })
  }

  async function keepBefore(path: string, current: Buffer, currentSha: string, mode: number) {
    const existing = opFor(session, path)
    // The earlier backup is reused only while it still describes the bytes about to be replaced (a retry of the same pre-apply file);
    // after an owner's edit the bytes actually read are what undo must bring back
    if (existing?.before && existing.before.sha256 === currentSha) return existing.before
    const backup = store.saveBackup(session.projectId, session.id, current)
    return { sha256: currentSha, size: current.length, mode, backup }
  }

  async function backupAndWrite(path: string, abs: string, current: Buffer, currentSha: string, bytes: Buffer, targetSha: string, mode: number, askMode: number | undefined, kind: "changed", guardSha: string, previousMode?: number) {
    const before = await keepBefore(path, current, currentSha, previousMode ?? mode)
    // The guard of the write is what the file must still be; the pre-apply bytes are what undo restores
    // A fresh record on every write: a stale one (earlier try, other bytes) must not describe this replace
    dropOp(session, path)
    session.ops.push({ path, kind, before, after: { sha256: targetSha, mode } })
    store.saveSession(session)
    try {
      await port.write(abs, bytes, { ifMatchSha256: guardSha, atomic: true, ...(askMode !== undefined ? { mode: askMode } : {}) })
    } catch (error) {
      if (!(error instanceof MacWaiting)) dropOp(session, path)
      throw error
    }
    setEntry(path, { sha256: targetSha, mode, size: bytes.length })
  }
}

export interface UndoOutcome {
  /** Paths put back. */
  restored: string[]
  /** Paths left as they are because the Mac changed again after the apply (or could not be written). */
  refused: { path: string; kind: ConflictKind }[]
  waiting: MacWaitReason | null
  /** The Mac app cannot guard writes itself: nothing was touched. */
  outdated?: boolean
}

/**
 * «Отменить»: put back exactly the files this apply changed, each guarded by the hash the apply left (the owner's later
 * edits are never overwritten). A file that was added is trashed, a deleted one written back where nothing exists.
 */
export async function runUndo(input: { session: ApplySession; macRoot: string; manifest: Manifest; port: MacFilesPort; skipped?: ReadonlySet<string>; store: Pick<MirrorStore, "readBackup" | "saveManifest" | "saveSession"> }): Promise<UndoOutcome> {
  const { session, macRoot, manifest, port, store } = input
  const outcome: UndoOutcome = { restored: [], refused: [], waiting: null }
  try {
    // Nothing to put back: no need to reach the Mac
    if (session.ops.every((op) => op.undone)) return outcome
    await port.ready()
    for (const op of [...session.ops].reverse()) {
      if (op.undone) continue
      const abs = confineMacPath(macRoot, op.path)
      if (!abs || refusalFor(macRoot, op.path, input.skipped)) {
        outcome.refused.push({ path: op.path, kind: "changed-on-mac" })
        continue
      }
      try {
        const current = await port.read(abs)
        const currentSha = current ? sha256Hex(current) : null
        if (op.kind === "added") {
          if (!current) {
            op.undone = true
          } else if (currentSha === op.after?.sha256) {
            await port.trash(abs, { ifMatchSha256: currentSha! })
            op.undone = true
            outcome.restored.push(op.path)
          } else {
            outcome.refused.push({ path: op.path, kind: "changed-on-mac" })
            continue
          }
          // Not offered again by the next apply: the agent's file stays in the copy, not on the Mac
          manifest[op.path] = { sha256: "", mode: op.after?.mode ?? DEFAULT_FILE_MODE, size: 0, keep: op.after?.sha256 }
          continue
        }
        const before = op.before
        const bytes = before?.backup ? store.readBackup(session.projectId, session.id, before.backup) : null
        if (!before || !bytes) {
          outcome.refused.push({ path: op.path, kind: "changed-on-mac" })
          continue
        }
        if (op.kind === "changed") {
          if (currentSha === before.sha256) {
            op.undone = true
          } else if (current && currentSha === op.after?.sha256) {
            await port.write(abs, bytes, { ifMatchSha256: currentSha!, atomic: true, mode: before.mode & 0o777 })
            op.undone = true
            outcome.restored.push(op.path)
          } else {
            outcome.refused.push({ path: op.path, kind: "changed-on-mac" })
            continue
          }
          manifest[op.path] = { sha256: before.sha256, mode: before.mode, size: before.size, keep: op.after?.sha256 }
        } else {
          // deleted: write it back where nothing exists
          const st = await port.stat(abs)
          if (!st) {
            await port.write(abs, bytes, { atomic: true, createOnly: true, mode: before.mode & 0o777 })
            op.undone = true
            outcome.restored.push(op.path)
          } else if (currentSha === before.sha256) {
            op.undone = true
          } else {
            outcome.refused.push({ path: op.path, kind: "exists-on-mac" })
            continue
          }
          manifest[op.path] = { sha256: before.sha256, mode: before.mode, size: before.size, keep: "deleted" }
        }
      } catch (error) {
        if (waitingFor(error)) throw error
        if (error instanceof MacRefusal) {
          outcome.refused.push({ path: op.path, kind: "changed-on-mac" })
          continue
        }
        throw error
      }
    }
  } catch (error) {
    const waiting = waitingFor(error)
    if (error instanceof MacOutdated) outcome.outdated = true
    else if (!waiting) throw error
    else outcome.waiting = waiting.reason
  } finally {
    store.saveManifest(session.projectId, manifest)
    store.saveSession(session)
  }
  return outcome
}
