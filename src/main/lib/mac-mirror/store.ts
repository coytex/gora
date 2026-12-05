/**
 * What the Mac mirror remembers: the requests the main chat raised, the mirror projects (their Mac folder, device and
 * the commit the mirror was copied at), each project's manifest, and the apply sessions with the pre-apply bytes that
 * «Отменить» restores. Small facts live in the profile's key/value store (hub_runtime); the pre-apply bytes are files
 * under `<data>/mac-mirror/undo`. The store takes its backends as arguments so tests run on a map and a temp folder.
 */
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  MIRROR_UNDO_KEEP_MS,
  type ChangeKind, type ConflictChoice, type MacApplyConflict, type MacApplyState, type MacWaitReason, type Manifest,
  type MirrorRequestStatus, type MirrorScanSummary, type RefusedReason,
} from "../../../shared/mac-mirror"

export const sha256Hex = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex")

export interface KvBackend {
  get<T>(key: string): T | null
  set(key: string, value: unknown): void
}

export interface MirrorRequestRecord {
  id: string
  chatId: string | null
  macRoot: string
  name: string
  status: MirrorRequestStatus
  createdAt: number
  updatedAt: number
  /** The project-creation operation after the archive arrived. */
  opId: string | null
  deviceId: string | null
  projectId: string | null
  error: string | null
  scan: MirrorScanSummary | null
}

export interface MirrorProjectMeta {
  projectId: string
  macRoot: string
  deviceId: string
  importedAt: number
  /** The commit that holds the tree as it was copied. */
  baseCommit: string
  /** Everything up to this commit is on the Mac (or settled by the owner): the next change set starts here. */
  appliedCommit: string
  lastAppliedAt: number | null
  /** What the desktop left out of the copy by looking at it (lower case, NFC; a folder ends with «/»): never read, written or backed up. */
  skipped?: string[]
}

export interface ConflictResolution {
  choice: ConflictChoice
  macSha: string | null
  agentSha: string
}

export interface AppliedOp {
  path: string
  kind: ChangeKind
  /** What the Mac file was before the apply (null for an added file). `backup` is the file name of its bytes. */
  before: { sha256: string; size: number; mode: number; backup: string | null } | null
  /** What the apply made it (null for a deleted file). */
  after: { sha256: string; mode: number } | null
  /** The owner's «Отменить» put it back (or left it, with the reason in the session). */
  undone?: boolean
  /** The create command was sent and its answer may have been lost: only then is a file of the exact size and hash ours on a repeat. */
  sent?: boolean
}

export interface ApplySession {
  id: string
  projectId: string
  chatIds: string[]
  createdAt: number
  updatedAt: number
  state: MacApplyState
  planned: { changed: number; added: number; deleted: number }
  ops: AppliedOp[]
  conflicts: MacApplyConflict[]
  /** The owner's answers, each bound to the Mac file and agent version he was shown (a different file voids it). */
  resolutions: Record<string, ConflictResolution>
  waitReason: MacWaitReason | null
  refused: { path: string; reason: RefusedReason }[]
  modeLost: string[]
  /** Paths the Mac failed on (disk full, no permission, folder gone): the apply is not finished and continues on the next try. */
  failed?: { path: string; code: string }[]
  /** The project's main commit this session brings to the Mac. */
  headCommit: string | null
  message: string | null
  undoneAt?: number
  /** The pre-apply bytes were dropped (a newer apply started, or they are older than a week). */
  backupsDropped?: boolean
}

const MAX_REQUESTS = 100
const MAX_SESSIONS = 30

export class MirrorStore {
  constructor(private readonly kv: KvBackend, private readonly dir: string, private readonly now: () => number = Date.now) {}

  // --- requests ---------------------------------------------------------------------------------------------
  request(id: string): MirrorRequestRecord | null {
    return this.kv.get<MirrorRequestRecord>(`macMirror.request.${id}`)
  }

  saveRequest(record: MirrorRequestRecord): void {
    this.kv.set(`macMirror.request.${record.id}`, record)
    const ids = (this.kv.get<string[]>("macMirror.requests") ?? []).filter((id) => id !== record.id)
    ids.push(record.id)
    while (ids.length > MAX_REQUESTS) this.kv.set(`macMirror.request.${ids.shift()!}`, null)
    this.kv.set("macMirror.requests", ids)
  }

  requests(): MirrorRequestRecord[] {
    return (this.kv.get<string[]>("macMirror.requests") ?? []).map((id) => this.request(id)).filter((r): r is MirrorRequestRecord => !!r)
  }

  // --- projects ---------------------------------------------------------------------------------------------
  projectIds(): string[] {
    return this.kv.get<string[]>("macMirror.projects") ?? []
  }

  project(projectId: string): MirrorProjectMeta | null {
    return this.kv.get<MirrorProjectMeta>(`macMirror.project.${projectId}`)
  }

  saveProject(meta: MirrorProjectMeta): void {
    this.kv.set(`macMirror.project.${meta.projectId}`, meta)
    const ids = this.projectIds()
    if (!ids.includes(meta.projectId)) this.kv.set("macMirror.projects", [...ids, meta.projectId])
  }

  manifest(projectId: string): Manifest {
    return this.kv.get<Manifest>(`macMirror.manifest.${projectId}`) ?? {}
  }

  saveManifest(projectId: string, manifest: Manifest): void {
    this.kv.set(`macMirror.manifest.${projectId}`, manifest)
  }

  // --- sessions ---------------------------------------------------------------------------------------------
  sessions(projectId: string): ApplySession[] {
    return this.kv.get<ApplySession[]>(`macMirror.sessions.${projectId}`) ?? []
  }

  session(projectId: string, id: string): ApplySession | null {
    return this.sessions(projectId).find((s) => s.id === id) ?? null
  }

  saveSession(session: ApplySession): void {
    const list = this.sessions(session.projectId)
    const at = list.findIndex((s) => s.id === session.id)
    session.updatedAt = this.now()
    if (at >= 0) list[at] = session
    else list.push(session)
    this.kv.set(`macMirror.sessions.${session.projectId}`, list.slice(-MAX_SESSIONS))
  }

  /** The session that is not finished (applying, waiting for the Mac, or holding conflicts), if any. */
  openSession(projectId: string): ApplySession | null {
    return this.sessions(projectId).find((s) => s.state === "applying" || s.state === "waiting" || s.state === "conflict" || (s.state === "failed" && (s.failed?.length ?? 0) > 0)) ?? null
  }

  /** The newest session that carried this chat's work. */
  sessionForChat(chatId: string, projectId: string): ApplySession | null {
    const list = this.sessions(projectId)
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.chatIds.includes(chatId)) return list[i]!
    return null
  }

  // --- pre-apply bytes --------------------------------------------------------------------------------------
  private backupDir(projectId: string, sessionId: string): string {
    return join(this.dir, "undo", projectId, sessionId)
  }

  /** Keep `bytes` for «Отменить»; returns the file name (the hash of the bytes). */
  saveBackup(projectId: string, sessionId: string, bytes: Buffer): string {
    const name = sha256Hex(bytes)
    const dir = this.backupDir(projectId, sessionId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, name), bytes, { mode: 0o600 })
    return name
  }

  readBackup(projectId: string, sessionId: string, name: string): Buffer | null {
    if (!/^[0-9a-f]{64}$/.test(name)) return null
    try {
      const bytes = readFileSync(join(this.backupDir(projectId, sessionId), name))
      return sha256Hex(bytes) === name ? bytes : null
    } catch {
      return null
    }
  }

  /** Drop the pre-apply bytes of the project's sessions: all of them except `keepId` (a newer apply started), or only the old ones. */
  dropBackups(projectId: string, options: { keepId?: string | null; onlyOld?: boolean } = {}): void {
    const list = this.sessions(projectId)
    let changed = false
    for (const session of list) {
      if (session.backupsDropped || session.id === options.keepId) continue
      if (options.onlyOld && this.now() - session.updatedAt <= MIRROR_UNDO_KEEP_MS) continue
      try {
        rmSync(this.backupDir(projectId, session.id), { recursive: true, force: true })
      } catch { /* a leftover folder is harmless */ }
      session.backupsDropped = true
      changed = true
    }
    if (changed) this.kv.set(`macMirror.sessions.${projectId}`, list)
  }

  /** Is «Отменить» still possible for the session? */
  undoable(session: ApplySession): boolean {
    if (session.undoneAt || session.backupsDropped) return false
    if (this.now() - session.updatedAt > MIRROR_UNDO_KEEP_MS) return false
    // A half-applied session (conflicts, a failed file, a Mac that went away) has written real files: it can be taken back too
    if (session.state === "conflict" || session.state === "failed" || session.state === "waiting" || session.state === "applying") return true
    return session.state === "applied" && session.ops.some((op) => !op.undone)
  }

  /** Tests and cleanup: do the backup files of a session exist? */
  hasBackups(projectId: string, sessionId: string): boolean {
    try {
      return statSync(this.backupDir(projectId, sessionId)).isDirectory() && readdirSync(this.backupDir(projectId, sessionId)).length > 0
    } catch {
      return false
    }
  }
}
