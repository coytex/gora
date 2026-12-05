/**
 * The Mac mirror, end to end. The main chat raises a request (`requestMirror`: nothing is copied); the owner's approval
 * makes the desktop pack the Mac folder and upload it (`beginRequest`, `completeRequest`); the server registers a normal
 * project with a baseline commit and a manifest (`finishRequest`). Finished work that reaches the project's main tree is
 * written back to the Mac by `trigger` (see ./apply.ts for the rules), resumes by itself when the Mac returns, can be
 * decided per file (`resolve`) and taken back (`undo`).
 */
import { randomUUID } from "node:crypto"
import { basename } from "node:path"
import {
  computeChangeSet, isSecretPath, normalizeMacRoot, skipKey,
  type ChangeKind, type ConflictChoice, type MacApplyView, type MirrorProjectView, type MirrorRequestView, type MirrorScanSummary, type PlannedChange,
} from "../../../shared/mac-mirror"
import type { ExecutorEndpoint } from "../../../server/mac-executor/endpoint"
import { MacWaiting, runApply, runUndo, type EngineChange, type MacFilesPort } from "./apply"
import { changedPaths, commitBaseline, headCommit, headFiles, manifestOf, readHeadBytes } from "./git"
import { createExecutorMacPort, MIRROR_TASK_PREFIX } from "./mac-port"
import { MirrorStore, type ApplySession, type MirrorProjectMeta, type MirrorRequestRecord } from "./store"

/** First path segments a mirror root may never be under (the Mac's system folders). */
const SYSTEM_ROOTS = new Set(["system", "library", "private", "etc", "usr", "bin", "sbin", "var", "dev", "applications", "cores"])
const REQUEST_REUSE_MS = 24 * 3_600_000
/** After the owner declined, the same folder is not asked about again for this long (the answer is «declined», not a new card). */
const DECLINE_MEMORY_MS = 30 * 60_000

export interface CreatedProject {
  status: "running" | "done" | "failed"
  project?: { id: string; name: string }
  path?: string
  error?: string
}

export interface MirrorDeps {
  store: MirrorStore
  now?: () => number
  endpoint?: () => Pick<ExecutorEndpoint, "ledger" | "listDevices" | "clientFor" | "stopPending"> | undefined
  /** Tests: the Mac. */
  portFor?: (meta: MirrorProjectMeta) => MacFilesPort
  projectPath: (projectId: string) => string | null
  isPrivate: (projectId: string) => boolean
  projectIdOfChat: (chatId: string) => string | null
  /** Start the creation of a project from the uploaded archive and wait up to `waitMs`. */
  createFromUpload: (input: { name: string; uploadId: string }, waitMs: number) => Promise<{ opId: string; status: CreatedProject }>
  creationStatus: (opId: string) => CreatedProject | null
  /** Ask the owner's Mac for access to one folder (the existing signed request path); resolves with the decision. */
  requestFolderAccess?: (input: { deviceId: string; macRoot: string; projectId: string }) => Promise<{ approved: boolean }>
  publish?: (channel: string, payload: unknown) => void
  log?: (message: string) => void
}

export type RequestResult =
  | { ok: true; pendingApproval: true; requestId: string; macRoot: string; name: string; note: string }
  | { ok: true; status: "working"; requestId: string; note: string }
  | { ok: true; status: "declined"; requestId: string; macRoot: string; note: string }
  | { ok: true; status: "done"; requestId: string | null; projectId: string; macRoot: string; note: string }
  | { ok: false; error: string }

/** Folders under a home folder that hold the Mac's own configuration or things that start by themselves. */
function homeFolderProblem(rest: string[]): boolean {
  const first = rest[0]?.toLowerCase() ?? ""
  return first === "library" || first.startsWith(".")
}

function pathProblem(macRoot: string): string | null {
  const parts = macRoot.split("/").filter(Boolean)
  if (parts.length < 3) return "The folder must be a project folder inside the owner's home or a volume (for example /Users/<name>/<folder>), not the home folder itself or a system folder."
  // A volume is looked at by what follows its name: /Volumes/<disk>/Library is the system folder of that disk
  let inner = parts
  if (parts[0]!.toLowerCase() === "volumes") inner = parts.slice(2)
  if (inner.length === 0) return "The folder must be a project folder, not a whole volume."
  if (SYSTEM_ROOTS.has(inner[0]!.toLowerCase())) return "System folders of the Mac cannot be mirrored."
  // /Users/<name>/<folder>: the Library, dot-folders (.config, .kube, .zsh, ...) and the home folder itself are not project folders
  if (inner[0]!.toLowerCase() === "users") {
    const rest = inner.slice(2)
    if (rest.length === 0) return "The folder must be a project folder inside the owner's home, not the home folder itself."
    if (homeFolderProblem(rest)) return "Library and configuration folders of the home folder (Library, .config, .kube, ...) cannot be mirrored: files written there can start programs."
  }
  if (isSecretPath(`${parts.join("/")}/x`)) return "Key and credential folders (.ssh, .aws, .gnupg, .kube, .docker) cannot be mirrored."
  return null
}

export class MacMirrorService {
  readonly store: MirrorStore
  private readonly now: () => number
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly running = new Set<string>()
  /** The apply that is running for a project: «Отменить» stops it before it takes the work back. */
  private readonly aborts = new Map<string, AbortController>()
  private readonly finishing = new Map<string, Promise<MirrorRequestView>>()

  constructor(private readonly deps: MirrorDeps) {
    this.store = deps.store
    this.now = deps.now ?? Date.now
  }

  private publish(channel: string, payload: unknown) {
    try {
      this.deps.publish?.(channel, payload)
    } catch { /* nothing listens in tests */ }
  }

  // ---------------------------------------------------------------------------------------------------------
  // The request (the main chat) and the owner's answer
  // ---------------------------------------------------------------------------------------------------------

  /** The hub action: records what the owner is asked to approve. Nothing is read, packed or copied here. */
  requestMirror(input: { chatId: string; path: string; name?: string }): RequestResult {
    const macRoot = normalizeMacRoot(input.path)
    if (!macRoot) return { ok: false, error: "path must be an absolute folder path on the owner's Mac (no .., no relative parts)." }
    const problem = pathProblem(macRoot)
    if (problem) return { ok: false, error: problem }
    for (const projectId of this.store.projectIds()) {
      const meta = this.store.project(projectId)
      if (meta?.macRoot === macRoot && this.deps.projectPath(projectId)) {
        return { ok: true, status: "done", requestId: null, projectId, macRoot, note: "This Mac folder is already mirrored: delegate work to this projectId with action=create. Its finished work lands on the Mac by itself." }
      }
    }
    const now = this.now()
    const open = this.store.requests().find((r) => r.macRoot === macRoot && (r.status === "awaiting" || r.status === "working" || r.status === "done") && now - r.createdAt < REQUEST_REUSE_MS)
    if (open?.status === "done" && open.projectId) return { ok: true, status: "done", requestId: open.id, projectId: open.projectId, macRoot, note: "Already mirrored: delegate work to this projectId with action=create." }
    if (open?.status === "working") return { ok: true, status: "working", requestId: open.id, note: "The owner approved; the folder is being copied. Call mirror_mac_folder again with the same path in a minute to get the projectId." }
    if (open) return { ok: true, pendingApproval: true, requestId: open.id, macRoot, name: open.name, note: PENDING_NOTE }
    const declined = this.store.requests().find((r) => r.macRoot === macRoot && r.status === "declined" && now - r.updatedAt < DECLINE_MEMORY_MS)
    if (declined) return { ok: true, status: "declined", requestId: declined.id, macRoot, note: "The owner declined to copy this folder. Do not ask again and do not raise a new card; continue without it, unless the owner himself asks for this folder again later." }
    const name = (input.name?.trim() || basename(macRoot)).slice(0, 120)
    const record: MirrorRequestRecord = { id: randomUUID(), chatId: input.chatId, macRoot, name, status: "awaiting", createdAt: now, updatedAt: now, opId: null, deviceId: null, projectId: null, error: null, scan: null }
    this.store.saveRequest(record)
    this.publish("macMirror:request", { requestId: record.id })
    return { ok: true, pendingApproval: true, requestId: record.id, macRoot, name, note: PENDING_NOTE }
  }

  requestView(id: string): MirrorRequestView | null {
    const r = this.store.request(id)
    return r ? viewOf(r) : null
  }

  declineRequest(id: string): MirrorRequestView | null {
    const r = this.store.request(id)
    if (!r) return null
    if (r.status === "awaiting") {
      r.status = "declined"
      r.updatedAt = this.now()
      this.store.saveRequest(r)
    }
    return viewOf(r)
  }

  /** The desktop looked at the folder: how much would travel, and which secret-like files stay. */
  recordScan(id: string, scan: MirrorScanSummary): MirrorRequestView | null {
    const r = this.store.request(id)
    if (!r) return null
    if (r.status === "awaiting") {
      r.scan = scan
      r.updatedAt = this.now()
      this.store.saveRequest(r)
    }
    return viewOf(r)
  }

  /** The owner approved (the desktop's answer to the card): from here the desktop may upload. */
  beginRequest(id: string): { macRoot: string; name: string } {
    const r = this.store.request(id)
    if (!r) throw new MirrorError("NOT_FOUND")
    if (r.status !== "awaiting") throw new MirrorError(r.status === "declined" ? "DECLINED" : "NOT_AWAITING")
    // The folder is checked again here: the request is the owner's, but its path was the model's
    if (pathProblem(r.macRoot)) throw new MirrorError("NOT_FOUND")
    r.status = "working"
    r.updatedAt = this.now()
    this.store.saveRequest(r)
    return { macRoot: r.macRoot, name: r.name }
  }

  failRequest(id: string, error: string): void {
    const r = this.store.request(id)
    if (!r || r.status === "done") return
    r.status = "failed"
    r.error = error.slice(0, 300)
    r.updatedAt = this.now()
    this.store.saveRequest(r)
  }

  /** The archive is up: create the project from it. Refused unless the owner approved (`beginRequest`). */
  async completeRequest(id: string, input: { uploadId: string; deviceId: string }): Promise<MirrorRequestView> {
    const r = this.store.request(id)
    if (!r) throw new MirrorError("NOT_FOUND")
    if (r.status !== "working" || r.opId) throw new MirrorError("NOT_APPROVED")
    r.deviceId = input.deviceId
    const started = await this.deps.createFromUpload({ name: r.name, uploadId: input.uploadId }, 20_000)
    r.opId = started.opId
    r.updatedAt = this.now()
    this.store.saveRequest(r)
    return this.finishRequest(id)
  }

  /** Where the creation stands; once the folder is in place: baseline commit, manifest, the mirror marker. */
  finishRequest(id: string): Promise<MirrorRequestView> {
    const existing = this.finishing.get(id)
    if (existing) return existing
    const work = this.finish(id).finally(() => this.finishing.delete(id))
    this.finishing.set(id, work)
    return work
  }

  private async finish(id: string): Promise<MirrorRequestView> {
    const r = this.store.request(id)
    if (!r) throw new MirrorError("NOT_FOUND")
    if (r.status !== "working" || !r.opId) return viewOf(r)
    const status = this.deps.creationStatus(r.opId)
    if (!status) {
      this.failRequest(id, "The project creation was lost (the server restarted). Ask again.")
      return viewOf(this.store.request(id)!)
    }
    if (status.status === "running") return viewOf(r)
    if (status.status === "failed" || !status.project || !status.path) {
      this.failRequest(id, status.error ?? "The copy could not be created.")
      return viewOf(this.store.request(id)!)
    }
    try {
      const baseCommit = await commitBaseline(status.path)
      const manifest = await manifestOf(status.path)
      this.store.saveManifest(status.project.id, manifest)
      this.store.saveProject({ projectId: status.project.id, macRoot: r.macRoot, deviceId: r.deviceId ?? "", importedAt: this.now(), baseCommit, appliedCommit: baseCommit, lastAppliedAt: null, skipped: (r.scan?.skippedSecrets ?? []).map(skipKey) })
      r.status = "done"
      r.projectId = status.project.id
      r.updatedAt = this.now()
      this.store.saveRequest(r)
      this.publish("macMirror:changed", { projectId: status.project.id })
    } catch (error) {
      this.failRequest(id, `The copy was created but could not be prepared: ${error instanceof Error ? error.message : String(error)}`)
    }
    return viewOf(this.store.request(id)!)
  }

  // ---------------------------------------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------------------------------------

  projectView(projectId: string): MirrorProjectView | null {
    const meta = this.store.project(projectId)
    if (!meta) return null
    return { projectId, macRoot: meta.macRoot, deviceId: meta.deviceId, importedAt: meta.importedAt, lastAppliedAt: meta.lastAppliedAt }
  }

  mirrorProjects(): MirrorProjectView[] {
    return this.store.projectIds().map((id) => this.projectView(id)).filter((v): v is MirrorProjectView => !!v)
  }

  applyView(session: ApplySession): MacApplyView {
    return {
      id: session.id,
      projectId: session.projectId,
      chatIds: session.chatIds,
      state: session.state,
      at: session.updatedAt,
      changed: session.planned.changed,
      added: session.planned.added,
      deleted: session.planned.deleted,
      done: session.ops.filter((op) => !op.undone).length,
      conflicts: session.conflicts,
      waitReason: session.waitReason,
      refused: session.refused,
      modeLost: session.modeLost,
      undoable: this.store.undoable(session),
      message: session.message,
    }
  }

  applyForChat(chatId: string): MacApplyView | null {
    const projectId = this.deps.projectIdOfChat(chatId)
    if (!projectId || !this.store.project(projectId)) return null
    const session = this.store.sessionForChat(chatId, projectId)
    return session ? this.applyView(session) : null
  }

  applies(projectId: string): MacApplyView[] {
    return this.store.sessions(projectId).slice(-10).reverse().map((s) => this.applyView(s))
  }

  // ---------------------------------------------------------------------------------------------------------
  // Apply to the Mac
  // ---------------------------------------------------------------------------------------------------------

  private portFor(meta: MirrorProjectMeta): MacFilesPort {
    if (this.deps.portFor) return this.deps.portFor(meta)
    const endpoint = this.deps.endpoint?.()
    if (!endpoint) return offlinePort("offline")
    let deviceId = meta.deviceId
    if (!deviceId) {
      // The desktop could not name its executor when it copied the folder: the one connected Mac is this one
      const connected = endpoint.listDevices().filter((d) => d.connected)
      if (connected.length !== 1) return offlinePort("offline")
      deviceId = connected[0]!.deviceId
      this.store.saveProject({ ...meta, deviceId })
    }
    return createExecutorMacPort({ endpoint, deviceId, macRoot: meta.macRoot })
  }

  private inProject<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(projectId) ?? Promise.resolve()
    const next = previous.then(work, work)
    this.queues.set(projectId, next.catch(() => undefined))
    return next
  }

  /** The project's main tree moved (work finished, or taken back): put what differs from the Mac's copy on the Mac. */
  trigger(projectId: string, chatId: string | null): Promise<MacApplyView | null> {
    return this.inProject(projectId, () => this.applyNow(projectId, chatId))
  }

  private async applyNow(projectId: string, chatId: string | null): Promise<MacApplyView | null> {
    const meta = this.store.project(projectId)
    const path = this.deps.projectPath(projectId)
    if (!meta || !path) return null
    this.running.add(projectId)
    const abort = new AbortController()
    this.aborts.set(projectId, abort)
    try {
      return await this.plan(projectId, chatId, meta, path, abort.signal)
    } catch (error) {
      // Planning itself failed (git): the card says so, and the next finished work tries again
      const session = this.store.openSession(projectId) ?? newSession(projectId, this.now())
      if (chatId && !session.chatIds.includes(chatId)) session.chatIds.push(chatId)
      session.state = "failed"
      session.message = (error instanceof Error ? error.message : String(error)).slice(0, 300)
      this.store.saveSession(session)
      this.deps.log?.(`[mac-mirror] apply failed for ${projectId}: ${session.message}`)
      return this.applyView(session)
    } finally {
      this.running.delete(projectId)
      this.aborts.delete(projectId)
    }
  }

  private async plan(projectId: string, chatId: string | null, meta: MirrorProjectMeta, path: string, signal: AbortSignal): Promise<MacApplyView | null> {
    {
      let session = this.store.openSession(projectId)
      if (this.deps.isPrivate(projectId)) {
        // A private project never writes to the Mac by itself
        session ??= newSession(projectId, this.now())
        session.state = "failed"
        session.message = "private-project"
        if (chatId && !session.chatIds.includes(chatId)) session.chatIds.push(chatId)
        this.store.saveSession(session)
        return this.applyView(session)
      }
      const head = await headCommit(path)
      if (!head) return null
      const manifest = this.store.manifest(projectId)
      const candidates = new Set(await changedPaths(path, meta.appliedCommit))
      for (const c of session?.conflicts ?? []) candidates.add(c.path)
      const files = await headFiles(path, head, [...candidates])
      const planned = computeChangeSet(manifest, candidates, files)
      if (planned.length === 0 && !session) {
        // Nothing differs (the work only touched files kept as they are on the Mac, or came back to the copied state)
        if (meta.appliedCommit !== head) this.store.saveProject({ ...meta, appliedCommit: head })
        if (chatId) this.noteEmpty(projectId, chatId, head)
        return null
      }
      const fresh = !session
      session ??= newSession(projectId, this.now())
      if (chatId && !session.chatIds.includes(chatId)) session.chatIds.push(chatId)
      session.headCommit = head
      if (fresh) {
        this.store.dropBackups(projectId, { keepId: session.id })
      }
      const changes: EngineChange[] = []
      for (const change of planned) {
        const target = change.target
        if (target?.kind === "file" && target.sha256 === "too-large") {
          if (!session.refused.some((r) => r.path === change.path)) session.refused.push({ path: change.path, reason: "too-large" })
          continue
        }
        changes.push({ ...change, ...(change.kind === "deleted" ? {} : { bytes: () => readHeadBytes(path, head, change.path) }) })
      }
      session.planned = countPlanned(session, changes)
      this.store.saveSession(session)
      this.publish("macMirror:changed", { projectId })
      const port = this.portFor(meta)
      await runApply({ macRoot: meta.macRoot, changes, session, manifest, port, store: this.store, skipped: skippedOf(meta), signal })
      if (session.state === "applied") {
        this.store.saveProject({ ...meta, appliedCommit: head, lastAppliedAt: this.now() })
      }
      this.store.dropBackups(projectId, { onlyOld: true })
      this.publish("macMirror:changed", { projectId })
      return this.applyView(session)
    }
  }

  /** A finished chat whose work changes nothing on the Mac still gets an «applied» note (zero files) instead of silence. */
  private noteEmpty(projectId: string, chatId: string, head: string) {
    const session = newSession(projectId, this.now())
    session.chatIds.push(chatId)
    session.state = "applied"
    session.headCommit = head
    this.store.saveSession(session)
  }

  /** The owner's per-file answer for a conflict, then the apply continues. */
  async resolve(projectId: string, sessionId: string, path: string, choice: ConflictChoice): Promise<MacApplyView | null> {
    const session = this.store.session(projectId, sessionId)
    if (!session || !session.conflicts.some((c) => c.path === path)) throw new MirrorError("NO_CONFLICT")
    // The answer is for the Mac file and the agent version the owner was shown: any later edit on either side voids it
    const shown = session.conflicts.find((c) => c.path === path)!
    session.resolutions[path] = { choice, macSha: shown.macSha ?? null, agentSha: shown.agentSha ?? "" }
    this.store.saveSession(session)
    return this.trigger(projectId, null)
  }

  /** «Продолжить»: look again (the Mac came back, access was given). */
  retry(projectId: string): Promise<MacApplyView | null> {
    return this.trigger(projectId, null)
  }

  /** Waiting applies continue when the Mac is back (called every half minute and when access was granted). */
  async resumeWaiting(): Promise<void> {
    for (const projectId of this.store.projectIds()) {
      const open = this.store.openSession(projectId)
      if (!open || this.running.has(projectId)) continue
      // Conflicts wait for the owner's answer; a failure of the Mac itself (disk full, no permission) waits for «Продолжить» or the next work
      if (open.state === "conflict" || open.state === "failed") continue
      await this.trigger(projectId, null).catch((error) => this.deps.log?.(`[mac-mirror] resume failed: ${error instanceof Error ? error.message : String(error)}`))
    }
  }

  /** «Отменить»: restore exactly the files this apply changed. */
  async undo(projectId: string, sessionId: string): Promise<{ ok: boolean; restored: number; refused: string[]; waiting: string | null; reason?: string }> {
    // A running apply stops at its next file (it does not write on while it is being taken back); the undo waits its turn
    const before = this.store.session(projectId, sessionId)
    if (before && OPEN_STATES.has(before.state) && this.store.undoable(before)) this.aborts.get(projectId)?.abort()
    return this.inProject(projectId, async () => {
      const meta = this.store.project(projectId)
      const session = this.store.session(projectId, sessionId)
      if (!meta || !session) return { ok: false, restored: 0, refused: [], waiting: null, reason: "not-found" }
      if (!this.store.undoable(session)) return { ok: false, restored: 0, refused: [], waiting: null, reason: "not-undoable" }
      const wasOpen = OPEN_STATES.has(session.state)
      const open = { state: session.state, conflicts: session.conflicts, failed: session.failed, waitReason: session.waitReason, resolutions: session.resolutions, message: session.message }
      if (wasOpen) {
        // Taking back a half-applied session cancels it: no conflict is asked, no file is written on, and the commit it carried is
        // settled (the next apply starts from the work that comes after it). What it already wrote is what the undo restores.
        session.state = "applied"
        session.conflicts = []
        session.failed = []
        session.waitReason = null
        session.resolutions = {}
        session.message = null
        if (session.headCommit) this.store.saveProject({ ...meta, appliedCommit: session.headCommit })
        this.store.saveSession(session)
      }
      const manifest = this.store.manifest(projectId)
      const outcome = await runUndo({ session, macRoot: meta.macRoot, manifest, port: this.portFor(meta), skipped: skippedOf(meta), store: this.store })
      if (outcome.outdated) {
        // Nothing was touched: the session stays exactly as it was (still open, its commit still pending)
        if (wasOpen) {
          Object.assign(session, open)
          this.store.saveProject(meta)
          this.store.saveSession(session)
        }
        return { ok: false, restored: 0, refused: [], waiting: null, reason: "mac-outdated" }
      }
      if (outcome.waiting) return { ok: false, restored: outcome.restored.length, refused: outcome.refused.map((r) => r.path), waiting: outcome.waiting }
      if (session.ops.every((op) => op.undone)) {
        session.undoneAt = this.now()
        session.state = "undone"
        this.store.saveSession(session)
      }
      this.publish("macMirror:changed", { projectId })
      return { ok: outcome.refused.length === 0, restored: outcome.restored.length, refused: outcome.refused.map((r) => r.path), waiting: null }
    })
  }

  /** «Дать доступ к папке»: the existing access request for this one folder (the owner answers on the Mac). */
  async requestAccess(projectId: string): Promise<{ started: boolean }> {
    const meta = this.store.project(projectId)
    if (!meta || !this.deps.requestFolderAccess) return { started: false }
    const deviceId = meta.deviceId || this.deps.endpoint?.()?.listDevices().find((d) => d.connected)?.deviceId || ""
    if (!deviceId) return { started: false }
    void this.deps.requestFolderAccess({ deviceId, macRoot: meta.macRoot, projectId })
      .then((decision) => (decision.approved ? this.trigger(projectId, null) : undefined))
      .catch((error) => this.deps.log?.(`[mac-mirror] access request failed: ${error instanceof Error ? error.message : String(error)}`))
    return { started: true }
  }
}

const PENDING_NOTE = "An approval card is now shown to the owner in this chat (it names the Mac folder, how many files and bytes would be copied and which secret-like files stay on the Mac). Nothing is copied until the owner approves. Tell the owner to approve it; then call mirror_mac_folder again with the same path to get the projectId, and delegate with action=create."

/** States of a session that is not finished: its work can be taken back, which also ends it. */
const OPEN_STATES: ReadonlySet<string> = new Set(["applying", "waiting", "conflict", "failed"])

export class MirrorError extends Error {
  constructor(readonly code: "NOT_FOUND" | "DECLINED" | "NOT_AWAITING" | "NOT_APPROVED" | "NO_CONFLICT") {
    super(code)
  }
}

function skippedOf(meta: MirrorProjectMeta): ReadonlySet<string> {
  return new Set(meta.skipped ?? [])
}

function viewOf(r: MirrorRequestRecord): MirrorRequestView {
  return { id: r.id, macRoot: r.macRoot, name: r.name, status: r.status, createdAt: r.createdAt, projectId: r.projectId, error: r.error, scan: r.scan }
}

function newSession(projectId: string, now: number): ApplySession {
  return {
    id: randomUUID(), projectId, chatIds: [], createdAt: now, updatedAt: now, state: "applying",
    planned: { changed: 0, added: 0, deleted: 0 }, ops: [], conflicts: [], resolutions: {}, waitReason: null, refused: [], modeLost: [], headCommit: null, message: null,
  }
}

function countPlanned(session: ApplySession, changes: readonly PlannedChange[]) {
  const kinds = new Map<string, ChangeKind>()
  for (const op of session.ops) kinds.set(op.path, op.kind === "added" ? "added" : op.kind)
  for (const change of changes) kinds.set(change.path, change.kind)
  const total = { changed: 0, added: 0, deleted: 0 }
  for (const kind of kinds.values()) total[kind === "changed" ? "changed" : kind === "added" ? "added" : "deleted"] += 1
  return total
}

/** A Mac that cannot be reached: the apply waits for it. */
function offlinePort(reason: "offline" | "no-access"): MacFilesPort {
  const wait = async (): Promise<never> => {
    throw new MacWaiting(reason)
  }
  return { ready: wait, stat: wait, read: wait, write: wait, mkdir: wait, trash: wait }
}

export { MIRROR_TASK_PREFIX }
