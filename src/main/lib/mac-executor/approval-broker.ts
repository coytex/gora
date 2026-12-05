import { randomBytes, type KeyObject } from "node:crypto"
import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, normalize } from "node:path"
import { accessRequestSchema, canonicalHash, DEFAULT_GRANT_DURATION_MS, TASK_GRANT_DURATION_MS, isBroadScope, maximumDurationMs, BROAD_DURATION_OPTIONS_MS, MAX_CLOCK_SKEW_MS, MAX_STANDING_GRANT_MS, MIN_STANDING_GRANT_MS, STANDING_SCOPES, signRecord, verifyRecord, type AccessRequest, type Grant, type Scope } from "../../../shared/executor-protocol"
import type { AccessRequestView, ExecutorOwnerDecision } from "../../../shared/executor-protocol/local-api"
import { createExecutorClock, type ExecutorClock } from "./clock"
import type { ExecutorApprovalDecision } from "./connection"
import type { GrantStore } from "./grant-store"
import { isVaultQuiescent, type VaultGate } from "./vault-gate"
import type { ExecutorAuditSink } from "./audit"

type Pending = { request: AccessRequest; view: AccessRequestView; context: { sessionId: string; signal: AbortSignal }; resolve(result: ExecutorApprovalDecision): void; dispose(): void; busy: boolean; startedMono: bigint; expiresWall: number }
export interface ExecutorApprovalBrokerOptions {
  grants: GrantStore; clock?: ExecutorClock
  identity: { deviceId: string; signingPrivateKey: KeyObject }
  peer: { serverId: string; profileId: string; ownerId: string; signingPublicKey: KeyObject | string; label: string }
  vault: VaultGate & { lockFromOwner?(): Promise<void> }
  publish(view: AccessRequestView | null): void
  nativeConfirm(view: AccessRequestView, scopes: Scope[], durationMs: number): Promise<boolean>
  permissions?(request: AccessRequest): AccessRequestView["permissions"]
  audit?: Pick<ExecutorAuditSink, "record">
  onChanged?(): void
  /** «Постоянный доступ», already confirmed natively by the owner. Returning
   * null (mode off, expired, or a server without standing support) keeps the
   * per-request owner dialog. */
  standing?(): { scopes: readonly Scope[]; deadlineAt: number | null; homeDirectory: string } | null
  /** True when the owner may switch standing access on from this card for `scopes`
   * (access on, a paired server that supports standing). Feeds `alwaysAvailable`. */
  canEnableStanding?(scopes: readonly Scope[]): boolean
  /** «Всегда для этого набора прав»: switches standing access with the «Навсегда» term on for
   * `scopes` (added to any standing scopes already on), through the same macOS confirmation
   * Settings uses. Resolves true when standing access is on afterwards, false when the owner
   * declined the macOS dialog; throws a user-facing error when it could not be turned on. */
  enableStanding?(scopes: Scope[]): Promise<boolean>
}
const random = (bytes = 16) => randomBytes(bytes).toString("base64url")

/** Terminals, IDEs with a built-in terminal, and script/automation hosts.
 * Typing into them is shell access that skips the terminal capability's sudo
 * ban and autostart deny-list, so standing mode never covers them: such a
 * request always goes to the owner dialog, which names the app. */
const SHELL_HOST_BUNDLES = new Set([
  "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "dev.warp.warp", "dev.warp.warp-preview",
  "net.kovidgoyal.kitty", "org.alacritty", "io.alacritty", "com.github.wez.wezterm", "co.zeit.hyper", "com.mitchellh.ghostty", "org.tabby",
  "com.apple.scripteditor2", "com.apple.automator", "com.apple.shortcuts", "com.apple.shortcuts.mac-helper", "com.apple.systemevents",
  "com.latenightsw.scriptdebugger8", "com.latenightsw.scriptdebugger7", "com.apple.dt.xcode", "com.microsoft.vscode", "com.microsoft.vscodeinsiders",
  "com.todesktop.230313mzl4w4u92", "com.vscodium", "dev.zed.zed", "com.sublimetext.4", "com.panic.nova", "com.barebones.bbedit",
  "com.runningwithcrayons.alfred", "com.raycast.macos", "com.knollsoft.hammerspoon", "org.hammerspoon.hammerspoon", "com.stairways.keyboardmaestro.editor", "com.stairways.keyboardmaestro.engine",
])
const SHELL_HOST_PREFIXES = ["com.jetbrains.", "com.google.android.studio"]
export function isShellHostBundle(bundleId: string): boolean {
  const id = bundleId.toLowerCase()
  return SHELL_HOST_BUNDLES.has(id) || SHELL_HOST_PREFIXES.some(prefix => id.startsWith(prefix))
}
/** Canonical path for a root that may not exist yet: the deepest existing
 * ancestor is resolved through symlinks, the rest is appended unchanged. */
function canonicalPath(path: string): string | null {
  if (!isAbsolute(path)) return null
  let current = normalize(path), rest: string[] = []
  for (let depth = 0; depth < 256; depth++) {
    try { return join(realpathSync.native(current), ...rest) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null
      const parent = dirname(current)
      if (parent === current) return null
      rest = [basename(current), ...rest]; current = parent
    }
  }
  return null
}
const insideDirectory = (path: string, root: string) => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`)

/** Only sender-validated, local owner IPC may invoke decide(). The remote channel
 * can request and abort a card, and has no decision/grant creation operation. */
export class ExecutorApprovalBroker {
  readonly #options: ExecutorApprovalBrokerOptions
  readonly #clock: ExecutorClock
  readonly #pending = new Map<string, Pending>()
  readonly #seen = new Map<string, number>()
  #closed = false
  constructor(options: ExecutorApprovalBrokerOptions) { this.#options = options; this.#clock = options.clock ?? createExecutorClock() }
  views(): AccessRequestView[] { return [...this.#pending.values()].map(p => structuredClone(p.view)) }
  request(input: AccessRequest, context: { sessionId: string; signal: AbortSignal }): Promise<ExecutorApprovalDecision> {
    const parsed = accessRequestSchema.safeParse(input), peer = this.#options.peer, now = this.#clock.wallNow()
    for (const [id, expires] of this.#seen) if (expires <= now) this.#seen.delete(id)
    if (this.#closed || !parsed.success || context.signal.aborted || !verifyRecord(input, peer.signingPublicKey, peer.serverId)) return Promise.resolve({ decision: "denied", reasonCode: "INVALID_REQUEST" })
    const request = parsed.data
    if (request.serverId !== peer.serverId || request.profileId !== peer.profileId || request.ownerId !== peer.ownerId || request.deviceId !== this.#options.identity.deviceId || request.issuedAt > now + MAX_CLOCK_SKEW_MS || request.expiresAt <= now || this.#seen.has(request.requestId) || this.#seen.has(request.nonce) || this.#pending.size >= 16 || this.#seen.size >= 65536) return Promise.resolve({ decision: "denied", reasonCode: "INVALID_REQUEST" })
    this.#seen.set(request.requestId, now + 86400000); this.#seen.set(request.nonce, now + 86400000)
    this.#audit(request, "request.received")
    const standing = this.#standingGrant(request, context.sessionId)
    if (standing) { this.#options.onChanged?.(); return Promise.resolve({ decision: "approved", grant: standing }) }
    const preview = this.#previewGrant(request, context.sessionId)
    if (preview) { this.#options.onChanged?.(); return Promise.resolve({ decision: "approved", grant: preview }) }
    const { signature: _signature, nonce: _nonce, kid: _kid, alg: _alg, ...display } = request
    const vault = this.#options.vault.state()
    const view: AccessRequestView = { requestId: request.requestId, approvalToken: random(32), serverLabel: peer.label, request: display, vaultState: vault.state, permissions: this.#options.permissions?.(request) ?? [], ...(this.#alwaysAvailable(request.scopes) ? { alwaysAvailable: true } : {}) }
    return new Promise(resolve => {
      const abort = () => this.#finish(request.requestId, { decision: "denied", reasonCode: "DISCONNECTED" })
      const timer = setTimeout(() => this.#finish(request.requestId, { decision: "denied", reasonCode: "DENIED_TIMEOUT" }), Math.min(600000, request.expiresAt - now)); timer.unref?.()
      const pending: Pending = { request, view, context, resolve, startedMono: this.#clock.monotonicNow(), expiresWall: Math.min(now + 600000, request.expiresAt), busy: false, dispose: () => { clearTimeout(timer); context.signal.removeEventListener("abort", abort) } }
      this.#pending.set(request.requestId, pending); context.signal.addEventListener("abort", abort, { once: true })
      this.#options.publish(structuredClone(view)); this.#options.onChanged?.()
    })
  }
  async decide(input: ExecutorOwnerDecision): Promise<{ ok: boolean; code?: string }> {
    const pending = this.#pending.get(input?.requestId)
    if (!pending || pending.busy || input.approvalToken !== pending.view.approvalToken || !this.#live(pending)) return { ok: false, code: "INVALID_APPROVAL" }
    if (input.decision === "denied") { this.#finish(input.requestId, { decision: "denied", reasonCode: "OWNER_DENIED" }); return { ok: true } }
    const scopes = input.scopes
    let durationMs = input.durationMs ?? DEFAULT_GRANT_DURATION_MS
    // «Всегда»: only the owner's click can ask for it, only for scopes standing mode may cover, and never twice for one card.
    const always = input.always === true
    if (always && (!scopes?.length || scopes.some(scope => !STANDING_SCOPES.includes(scope)) || !this.#alwaysAvailable(scopes))) return { ok: false, code: "INVALID_APPROVAL" }
    if (input.decision !== "approved" || !scopes?.length || scopes.length !== new Set(scopes).size || scopes.some(s => !pending.request.scopes.includes(s)) || !Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > maximumDurationMs(scopes) || (!always && scopes.some(isBroadScope) && !(BROAD_DURATION_OPTIONS_MS as readonly number[]).includes(durationMs))) return { ok: false, code: "INVALID_APPROVAL" }
    if (always) {
      pending.busy = true
      try {
        // The macOS dialog of Settings (it also closes the private vault for broad scopes). Declined: the card stays open.
        if (!await this.#options.enableStanding!([...scopes])) return { ok: false, code: "STANDING_NOT_CONFIRMED" }
        if (!this.#live(pending)) return { ok: false, code: "INVALID_APPROVAL" }
        const standing = this.#standingGrant(pending.request, pending.context.sessionId)
        if (standing) { this.#finish(input.requestId, { decision: "approved", grant: standing }); return { ok: true } }
      } catch {
        if (this.#pending.has(input.requestId)) { pending.view.blockedReason = "Standing access could not be switched on. Retry or allow for the task only."; this.#options.publish(structuredClone(pending.view)) }
        return { ok: false, code: "STANDING_FAILED" }
      } finally { pending.busy = false }
      // Standing mode is on but does not cover this very request (a folder outside the home folder, a terminal app as a target):
      // it is allowed for the task through the regular path below.
      durationMs = TASK_GRANT_DURATION_MS
    }
    pending.busy = true
    try {
      const broad = scopes.some(isBroadScope)
      if (broad && !isVaultQuiescent(this.#options.vault.state())) {
        await this.#options.vault.lockFromOwner?.()
        if (!isVaultQuiescent(this.#options.vault.state())) {
          pending.view.blockedReason = "Personal Vault could not be locked and unmounted. Close open files and retry, or deny."
          pending.view.vaultState = this.#options.vault.state().state
          this.#options.publish(structuredClone(pending.view)); return { ok: false, code: "VAULT_UNLOCKED" }
        }
      }
      if (!this.#live(pending)) return { ok: false, code: "INVALID_APPROVAL" }
      if (broad && !await this.#options.nativeConfirm(pending.view, scopes, durationMs)) { this.#finish(input.requestId, { decision: "denied", reasonCode: "OWNER_DENIED" }); return { ok: true } }
      if (!this.#live(pending) || (broad && !isVaultQuiescent(this.#options.vault.state()))) return { ok: false, code: "INVALID_APPROVAL" }
      const r = pending.request, issuedAt = this.#clock.wallNow()
      const grant: Grant = signRecord({ version: 1, kind: "grant", grantId: `grt-${random()}`, requestId: r.requestId, requestHash: canonicalHash(r), serverId: r.serverId, profileId: r.profileId, deviceId: r.deviceId, ownerId: r.ownerId, taskId: r.taskId, runId: r.runId, chatId: r.chatId, lineageRoot: [...r.lineageRoot], scopes, ...(scopes.includes("files.rw") ? { fileRoots: r.fileRoots } : {}), ...(scopes.includes("ui.app") ? { uiTargets: r.uiTargets } : {}), ...(scopes.includes("install.typed") ? { install: r.install } : {}), approvalId: `apr-${random()}`, approvalKind: broad ? "in-app+native" : "in-app", issuedAt, deadlineAt: issuedAt + durationMs, durationMs, endsWithTask: true, nonce: random() }, this.#options.identity.signingPrivateKey, r.deviceId)
      this.#options.grants.approve(grant, pending.context.sessionId)
      this.#finish(input.requestId, { decision: "approved", grant }); return { ok: true }
    } catch {
      if (this.#pending.has(input.requestId)) { pending.view.blockedReason = "Approval could not complete. Retry lock or deny."; this.#options.publish(structuredClone(pending.view)) }
      return { ok: false, code: "APPROVAL_FAILED" }
    } finally { pending.busy = false }
  }
  #alwaysAvailable(scopes: readonly Scope[]): boolean {
    if (!this.#options.enableStanding || !scopes.length || scopes.some(scope => !STANDING_SCOPES.includes(scope))) return false
    try { return this.#options.canEnableStanding?.(scopes) === true } catch { return false }
  }
  /** Issues a Mac-signed standing grant when the request lies inside the
   * standing mode the owner confirmed: standing scopes only, file roots whose
   * real location is under $HOME, no terminal or script host as a UI target,
   * no computer.full. Anything else falls back to the dialog. */
  #standingGrant(r: AccessRequest, sessionId: string): Grant | null {
    let mode: ReturnType<NonNullable<ExecutorApprovalBrokerOptions["standing"]>> = null
    try { mode = this.#options.standing?.() ?? null } catch { return null }
    if (!mode) return null
    const home = mode.homeDirectory.replace(/\/+$/, "")
    if (!home.startsWith("/") || home === "" || r.scopes.some(scope => !STANDING_SCOPES.includes(scope) || !mode!.scopes.includes(scope))) return null
    // Symlinks inside $HOME (for example to an external volume) must not widen
    // «files in the home folder»: compare canonical paths, not strings.
    if (r.fileRoots?.length) {
      const canonicalHome = canonicalPath(home)
      if (!canonicalHome || r.fileRoots.some(root => { const canonical = canonicalPath(root.path); return !canonical || !insideDirectory(canonical, canonicalHome) || !insideDirectory(normalize(root.path), home) })) return null
    }
    if (r.uiTargets?.some(target => isShellHostBundle(target.bundleId))) return null
    const issuedAt = this.#clock.wallNow()
    const remaining = mode.deadlineAt === null ? MAX_STANDING_GRANT_MS : mode.deadlineAt - issuedAt
    const durationMs = Math.floor(Math.min(MAX_STANDING_GRANT_MS, remaining, r.requestedDurationMs ?? Infinity))
    if (!Number.isSafeInteger(durationMs) || durationMs < MIN_STANDING_GRANT_MS) return null
    try {
      const grant: Grant = signRecord({ version: 1, kind: "grant", grantId: `grt-${random()}`, requestId: r.requestId, requestHash: canonicalHash(r), serverId: r.serverId, profileId: r.profileId, deviceId: r.deviceId, ownerId: r.ownerId, taskId: r.taskId, runId: r.runId, chatId: r.chatId, lineageRoot: [...r.lineageRoot], scopes: [...r.scopes], ...(r.fileRoots ? { fileRoots: r.fileRoots } : {}), ...(r.uiTargets ? { uiTargets: r.uiTargets } : {}), ...(r.install ? { install: r.install } : {}), approvalId: `apr-${random()}`, approvalKind: "standing", issuedAt, deadlineAt: issuedAt + durationMs, durationMs, endsWithTask: false, nonce: random() }, this.#options.identity.signingPrivateKey, r.deviceId)
      this.#options.grants.approve(grant, sessionId)
      return grant
    } catch { return null }
  }
  /** `ui.preview` alone is issued without a dialog: it can only drive the Preview panel of this app, on localhost
   * addresses (PreviewCapability), for one run. The request is already verified as the paired server's, for this
   * owner and this Mac. Anything that asks for more than that scope goes to the dialog. */
  #previewGrant(r: AccessRequest, sessionId: string): Grant | null {
    if (r.scopes.length !== 1 || r.scopes[0] !== "ui.preview" || r.fileRoots || r.uiTargets || r.install) return null
    const issuedAt = this.#clock.wallNow()
    const durationMs = Math.floor(Math.min(DEFAULT_GRANT_DURATION_MS, r.requestedDurationMs ?? Infinity))
    if (!Number.isSafeInteger(durationMs) || durationMs < MIN_STANDING_GRANT_MS) return null
    try {
      const grant: Grant = signRecord({ version: 1, kind: "grant", grantId: `grt-${random()}`, requestId: r.requestId, requestHash: canonicalHash(r), serverId: r.serverId, profileId: r.profileId, deviceId: r.deviceId, ownerId: r.ownerId, taskId: r.taskId, runId: r.runId, chatId: r.chatId, lineageRoot: [...r.lineageRoot], scopes: ["ui.preview"], approvalId: `apr-${random()}`, approvalKind: "in-app", issuedAt, deadlineAt: issuedAt + durationMs, durationMs, endsWithTask: true, nonce: random() }, this.#options.identity.signingPrivateKey, r.deviceId)
      this.#options.grants.approve(grant, sessionId)
      return grant
    } catch { return null }
  }
  close(): void { this.#closed = true; for (const id of this.#pending.keys()) this.#finish(id, { decision: "denied", reasonCode: "RESTART" }) }
  #live(p: Pending): boolean { const wall = this.#clock.wallNow(); return !this.#closed && this.#pending.get(p.request.requestId) === p && !p.context.signal.aborted && wall >= p.request.issuedAt - MAX_CLOCK_SKEW_MS && wall < p.expiresWall && this.#clock.monotonicNow() - p.startedMono < 600000000000n }
  #finish(id: string, result: ExecutorApprovalDecision): void { const p = this.#pending.get(id); if (!p) return; this.#pending.delete(id); p.dispose(); if (result.decision === "denied") this.#audit(p.request, "request.denied"); p.resolve(result); this.#options.publish(null); this.#options.onChanged?.() }
  #audit(request: AccessRequest, event: "request.received" | "request.denied"): void {
    try { void this.#options.audit?.record({ event, serverId: request.serverId, deviceId: request.deviceId, profileId: request.profileId, requestId: request.requestId, taskId: request.taskId, runId: request.runId, chatId: request.chatId }).catch(() => {}) } catch { /* No model text enters audit. */ }
  }
}
