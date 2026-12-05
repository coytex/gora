import { createHash, randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import { isAbsolute, join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { canonicalJson, installSpecSchema, operationArgsSchemas, RejectionCode, type CommandEnvelope, type InstallSpec } from "../../../../shared/executor-protocol"
import type { ExecutorAuditInput, ExecutorAuditSink } from "../audit"
import type { DelegationVerifier, EffectiveScope } from "../delegation"
import type { GrantStore } from "../grant-store"
import type { FixedInstallCommand, TerminalCapability } from "./terminal"
import { runBindingRejection } from "./authority"

export const MAX_INSTALL_DOWNLOAD_BYTES = 4 * 1024 ** 3
const BREW_ENV = Object.freeze({ HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_INSTALL_FROM_API: "1", HOMEBREW_NO_INSTALL_UPGRADE: "1", HOMEBREW_NO_INSTALL_CLEANUP: "1", HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: "1", CI: "1" })
export interface InstallProcess { argv: readonly string[]; cwd: string; env?: Readonly<Record<string, string>> }
export interface InstallProcessResult { exitCode: number | null; stdout: string; stderr: string; code?: RejectionCode }
export interface InstallProcessContext { command: CommandEnvelope; scope: EffectiveScope; signal: AbortSignal }
/** A trusted local review record, never a server-provided recipe/argv. */
export interface ReviewedInstallSource {
  identity: InstallSpec
  downloadUrl: string
  sha256?: string
  payload: { kind: "pkg" | "dmg-app" | "binary" | "brew-bottle"; appName?: string }
  version?: string
  bottleTag?: string
  packageVersion?: string
}
export interface StoreApplication { appId: string; bundleId: string; name: string; version: string; storeUrl: string }
export interface ResolvedInstallIdentity { identity: Readonly<InstallSpec>; sha256: string; teamId?: string; source: string; version?: string; bundleId?: string }
export interface OwnerInstallHandoff {
  readonly id: string
  readonly authorization: "native-macos-dialog"
  readonly ownerOnly: true
  readonly action: { readonly executable: string; readonly args: readonly string[]; readonly environment: Readonly<Record<string, string>> }
  /** Exact shell-quoted command for the local native authorization adapter. */
  readonly command: string
}
export type InstallResult = { ok: true; installed: true; persistsAfterGrant: true } | {
  ok: false; code: RejectionCode | "INSTALL_FAILED" | "IO_ERROR" | "LIMIT_EXCEEDED"; exitCode?: number | null
  permission?: "app-store-sign-in"; handoff?: OwnerInstallHandoff
  cleanupId?: string
}
export interface InstallCapabilityOptions {
  grantStore: Pick<GrantStore, "getStatus" | "peek" | "registerOwnedWork"> & Partial<Pick<GrantStore, "confirmOwnedWorkQuiescent">>
  delegations?: DelegationVerifier
  audit: Pick<ExecutorAuditSink, "record">
  stagingParent: string
  homeDirectory: string
  fs?: Pick<typeof fs, "mkdtemp" | "mkdir" | "open" | "rm" | "realpath" | "lstat" | "writeFile" | "chmod">
  resolveReviewedSource(identity: Readonly<InstallSpec>, signal: AbortSignal): Promise<ReviewedInstallSource | undefined>
  /** HTTPS bytes only. Adapter must honor abort and reject redirects off the reviewed URL. */
  fetchDownload(url: string, signal: AbortSignal): AsyncIterable<Uint8Array> | Promise<AsyncIterable<Uint8Array>>
  /** Production callers use the existing process-group runner via terminal. */
  terminal?: Pick<TerminalCapability, "runFixedInstall">
  /** Test/platform boundary; receives only fixed locally constructed argv. */
  run?(fixed: InstallProcess, context: InstallProcessContext): Promise<InstallProcessResult>
  /** Must inspect actual staged payload for Gora/agent execution persistence; unknown fails closed. */
  inspectArtifact(path: string, identity: Readonly<InstallSpec>, signal: AbortSignal): Promise<{ containsAgentControl: boolean }>
  resolveBrewPath?(): Promise<string | undefined>
  brewDependenciesReady?(identity: Readonly<InstallSpec>, signal: AbortSignal): Promise<boolean>
  canWriteApplications?(): Promise<boolean>
  needsAdmin?(fixed: InstallProcess): Promise<boolean>
  masSignedIn?(): Promise<boolean>
  /** Validates an already signed-in owner's staged Store package/receipt for this exact numeric app id.
   * No `mas install` re-download is allowed after verification. No default Store downloader exists. */
  verifyStoreReceipt?(path: string, appId: string, signal: AbortSignal): Promise<boolean>
  /** Exact Apple catalog identity; native Store delivery is a separate owner action. */
  resolveStoreApplication?(identity: Readonly<InstallSpec>, signal: AbortSignal): Promise<StoreApplication | undefined>
  resolveMasPath?(): Promise<string | undefined>
  inspectInstalledStoreApplication?(application: StoreApplication): Promise<{ bundleId: string; teamId: string; sha256: string; source: "Mac App Store" } | undefined>
  /** Main-owned native follow-up. Never auto-confirm a newly discovered signer,
   * digest, Store-delivered binary or official bottle provenance. */
  confirmResolvedIdentity?(details: ResolvedInstallIdentity): Promise<boolean>
  /** Fixed local cleanup boundary, usable after grant end. Must return true only when unmounted.
   * A failed/partial attach with no mount is also successfully cleaned. Never recursively delete a live mount. */
  detachDiskImage?(mountPoint: string): Promise<boolean>
  /** Local mounted-volume discovery by exact reviewed bundle identifier. */
  resolveMountedApp?(mountPoint: string, identity: Readonly<InstallSpec>, signal: AbortSignal): Promise<string | undefined>
  /** Main-owned local UI only: implementation must use a native macOS authorization dialog.
   * Its ONLY executable action is descriptor.command. No password may enter Gora. */
  authorizeFixedCommand?(descriptor: OwnerInstallHandoff): Promise<{ exitCode: number | null }>
  ownerHandoff?: {
    pause(context: { grantId: string; commandId: string }): Promise<void>
    /** Release only this pause lease. Never restart an ended/suspended grant's streams or input. */
    resume(context: { grantId: string; commandId: string; resumeAllowed: boolean }): Promise<void>
  }
  onError?(error: unknown): void
}
type InstallState = { command: CommandEnvelope; scope: EffectiveScope; identity: InstallSpec; controller: AbortController; stage?: string; mount?: string; artifact?: string; artifactSha256?: string; confirmedTeamId?: string; storeApplication?: StoreApplication; bottle?: boolean; recipe?: { path: string; sha256: string }; verified?: string; pkg?: boolean; descriptor?: OwnerInstallHandoff; held: boolean; handedOff: boolean; ownerBusy: boolean; paused?: boolean; pauseTimer?: ReturnType<typeof setTimeout>; cleanup?: Promise<void>; unregister(): void; done: Promise<void>; finish(): void }
class InstallFailure extends Error { constructor(readonly result: Exclude<InstallResult, { ok: true }>) { super(result.code) } }
function fail(code: Exclude<InstallResult, { ok: true }>["code"]): never { throw new InstallFailure({ ok: false, code }) }
const same = (a: unknown, b: unknown) => { try { return a !== undefined && b !== undefined && canonicalJson(a) === canonicalJson(b) } catch { return false } }
const digest = (s: string) => /^[a-fA-F0-9]{64}$/.test(s) ? s.toLowerCase() : Buffer.from(s, "base64url").toString("hex")
const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`
const ruby = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`
const safePath = (s: string) => isAbsolute(s) && !/[\x00-\x1f\x7f]/.test(s) && !s.split("/").some(p => p === "." || p === "..")
const inside = (path: string, root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel)) }

/** Already-admitted install.run only; admission owns replay/timestamps. All authority is rechecked across I/O.
 * Publisher code runs with user rights and is not sandboxed. No uninstall is registered on grant end.
 * Formulae use a reviewed local bottle (or an explicitly reviewed signed binary);
 * no source builds or installation of additional package identities are allowed.
 */
export class InstallCapability {
  readonly #options: InstallCapabilityOptions
  readonly #fs: NonNullable<InstallCapabilityOptions["fs"]>
  readonly #running = new Map<string, InstallState>()
  readonly #handoffs = new Map<string, InstallState>()
  readonly #pendingCleanup = new Map<string, InstallState>()
  constructor(options: InstallCapabilityOptions) {
    if (!safePath(options.stagingParent) || !safePath(options.homeDirectory)) throw new TypeError("Trusted absolute install paths required")
    this.#options = { ...options }; this.#fs = options.fs ?? fs
  }

  async execute(command: CommandEnvelope, effectiveScope: EffectiveScope, context?: { signal: AbortSignal }): Promise<InstallResult> {
    let state: InstallState | undefined
    let result: InstallResult
    let removeAbortListener = () => {}
    try {
      if (context?.signal.aborted) fail(RejectionCode.GRANT_REVOKED)
      if (command.scope !== "install.typed" || command.op !== "install.run" || !operationArgsSchemas["install.run"].safeParse(command.args).success) fail(RejectionCode.SCOPE_DENIED)
      command = structuredClone(command); effectiveScope = structuredClone(effectiveScope)
      const identity = installSpecSchema.safeParse(effectiveScope.install)
      if (!identity.success) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      let finish!: () => void
      state = { command, scope: effectiveScope, identity: identity.data, controller: new AbortController(), held: false, handedOff: false, ownerBusy: false, unregister: () => {}, done: new Promise<void>(resolve => { finish = resolve }), finish: () => finish() }
      if (context?.signal) {
        const current = state
        const abort = () => {
          current.controller.abort()
          if (current.held && !current.ownerBusy && !current.handedOff) {
            current.held = false
            void this.#cleanup(current).catch(error => this.#error(error))
          }
        }
        context.signal.addEventListener("abort", abort, { once: true })
        removeAbortListener = () => context.signal.removeEventListener("abort", abort)
        if (context.signal.aborted) abort()
      }
      this.#check(state)
      if (this.#running.has(command.commandId)) fail(RejectionCode.REPLAY_REJECTED)
      this.#running.set(command.commandId, state)
      const current = state
      state.unregister = this.#options.grantStore.registerOwnedWork(command.grantId, {
        id: `install:${command.commandId}`, kind: "transfer",
        stop: async () => {
          current.controller.abort()
          // Native OS installation cannot be killed as an executor process group.
          if (current.handedOff) return { outcome: "UNCANCELLABLE", identity: current.identity.identifier }
          if (current.held && !current.ownerBusy) await this.#cleanup(current)
          else await current.done
          return current.stage ? { outcome: "UNCANCELLABLE", identity: current.identity.identifier } : { outcome: "ABORTED" }
        },
      })
      const spec = state.identity
      if ((spec.expectedTeamId && !/^[A-Z0-9]{10}$/.test(spec.expectedTeamId)) || ((!spec.expectedTeamId || !spec.expectedSha256) && !this.#options.confirmResolvedIdentity)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      if (spec.kind === "mas") {
        if (!/^[1-9][0-9]*$/.test(spec.identifier)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        if (await this.#options.masSignedIn?.() !== true) throw new InstallFailure({ ok: false, code: RejectionCode.PERMISSION_MISSING, permission: "app-store-sign-in" })
        this.#check(state)
      }
      if (spec.kind === "mas" && this.#options.resolveStoreApplication) {
        const application = await this.#options.resolveStoreApplication(spec, state.controller.signal); this.#check(state)
        const mas = await this.#options.resolveMasPath?.(); this.#check(state)
        if (!application || application.appId !== spec.identifier || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(application.bundleId) || !["/opt/homebrew/bin/mas", "/usr/local/bin/mas"].includes(mas ?? "") || !this.#options.inspectInstalledStoreApplication) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        state.storeApplication = Object.freeze(structuredClone(application))
        const held = this.#hold(state, this.#fixed(state, [mas!, "install", spec.identifier]))
        await this.#audit(command, held, state.identity); removeAbortListener(); return held
      }
      const review = structuredClone(await this.#options.resolveReviewedSource(Object.freeze({ ...spec }), state.controller.signal))
      this.#check(state)
      if (!review || !same(review.identity, spec) || (spec.expectedSha256 && (!review.sha256 || digest(review.sha256) !== digest(spec.expectedSha256))) || !this.#validDownload(review.downloadUrl)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      if (["pkg", "dmg"].includes(spec.kind) && review.downloadUrl !== spec.source) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      if ((spec.kind === "pkg" && review.payload.kind !== "pkg") || (spec.kind === "dmg" && review.payload.kind !== "dmg-app") ||
        (spec.kind === "brew-formula" && review.payload.kind !== "binary" && review.payload.kind !== "brew-bottle") || (spec.kind === "brew-cask" && review.payload.kind !== "dmg-app" && review.payload.kind !== "pkg") ||
        (spec.kind === "mas" && review.payload.kind !== "pkg")) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      let brew: string | undefined
      if (spec.kind.startsWith("brew-")) {
        if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(spec.identifier) || !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(spec.source) || !review.version || !/^[A-Za-z0-9._+-]{1,80}$/.test(review.version)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        brew = await this.#options.resolveBrewPath?.(); this.#check(state)
        if (brew !== "/opt/homebrew/bin/brew" && brew !== "/usr/local/bin/brew") fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        await this.#brewInfo(state, brew, review)
        if (await this.#options.brewDependenciesReady?.(spec, state.controller.signal) !== true) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        this.#check(state)
      }
      const parent = await this.#fs.realpath(this.#options.stagingParent); this.#check(state)
      state.stage = await this.#fs.mkdtemp(join(parent, "gora-install-")); this.#check(state)
      if (review.packageVersion && !/^[A-Za-z0-9._+-]{1,80}$/.test(review.packageVersion)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      const artifact = join(state.stage, review.payload.kind === "pkg" ? "artifact.pkg" : review.payload.kind === "dmg-app" ? "artifact.dmg" : review.payload.kind === "brew-bottle" ? `${spec.identifier}--${review.packageVersion ?? review.version}.${review.bottleTag}.bottle.tar.gz` : "artifact")
      await this.#download(state, review, artifact)
      state.artifact = artifact
      let verified = artifact
      if (review.payload.kind === "dmg-app") {
        if (!this.#options.detachDiskImage) fail("INSTALL_FAILED")
        if (review.payload.appName && (!/^[^/\\\x00-\x1f\x7f]+\.app$/.test(review.payload.appName) || review.payload.appName.startsWith("."))) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        await this.#verifiedRun(state, ["/usr/sbin/spctl", "--assess", "--type", "open", "--context", "context:primary-signature", artifact])
        state.mount = join(state.stage, "mount"); await this.#fs.mkdir(state.mount, { mode: 0o700 })
        await this.#verifiedRun(state, ["/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", state.mount, artifact])
        if (!review.payload.appName) { review.payload.appName = await this.#options.resolveMountedApp?.(state.mount, Object.freeze({ ...spec }), state.controller.signal); this.#check(state) }
        if (!review.payload.appName || !/^[^/\\\x00-\x1f\x7f]+\.app$/.test(review.payload.appName) || review.payload.appName.startsWith(".")) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        verified = await this.#fs.realpath(join(state.mount, review.payload.appName)); this.#check(state)
        if (!inside(verified, await this.#fs.realpath(state.mount))) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      }
      state.bottle = review.payload.kind === "brew-bottle"
      if (state.bottle) {
        if (!review.sha256 || !review.bottleTag || !/^[a-z0-9_]+$/.test(review.bottleTag)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      } else {
        await this.#verify(state, verified, review.payload.kind === "pkg")
        if ((!spec.expectedTeamId || !spec.expectedSha256) && !await this.#options.confirmResolvedIdentity?.({ identity: spec, sha256: state.artifactSha256!, teamId: state.confirmedTeamId, source: review.downloadUrl, version: review.version })) fail(RejectionCode.SCOPE_DENIED)
        this.#check(state)
      }
      state.verified = verified; state.pkg = review.payload.kind === "pkg"
      const inspected = await this.#options.inspectArtifact(verified, Object.freeze({ ...spec }), state.controller.signal); this.#check(state)
      if (inspected?.containsAgentControl !== false) fail(RejectionCode.PERSISTENCE_REJECTED)
      if (state.bottle && (!spec.expectedTeamId || !spec.expectedSha256)) {
        if (!await this.#options.confirmResolvedIdentity?.({ identity: spec, sha256: state.artifactSha256!, teamId: spec.expectedTeamId, source: `Homebrew core bottle: ${review.downloadUrl}`, version: review.version })) fail(RejectionCode.SCOPE_DENIED)
        this.#check(state)
      }
      if (spec.kind === "mas") {
        if (await this.#options.verifyStoreReceipt?.(verified, spec.identifier, state.controller.signal) !== true) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        this.#check(state)
      }
      let fixed: InstallProcess
      if (review.payload.kind === "pkg") {
        fixed = this.#fixed(state, ["/usr/sbin/installer", "-pkg", artifact, "-target", "/"])
        result = this.#hold(state, fixed)
      } else if (brew && state.bottle) {
        // A local checksum-verified bottle is poured directly. No source URL,
        // arbitrary install recipe, dependency installation or fallback build.
        result = await this.#install(state, this.#fixed(state, [brew, "install", "--formula", "--force-bottle", "--ignore-dependencies", artifact], BREW_ENV))
      } else if (brew) {
        if (spec.kind === "brew-formula") { await this.#fs.chmod(artifact, 0o755); this.#check(state) }
        const recipe = join(state.stage, `${spec.identifier}.rb`)
        const header = `  version ${ruby(review.version!)}\n  sha256 ${ruby(state.artifactSha256!)}\n  url ${ruby(pathToFileURL(artifact).href)}\n  homepage ${ruby(review.downloadUrl)}\n`
        const text = spec.kind === "brew-cask" ? `cask ${ruby(spec.identifier)} do\n${header}  app ${ruby(review.payload.appName!)}\nend\n` : `class ${spec.identifier.split("-").map(p => p[0].toUpperCase() + p.slice(1)).join("")} < Formula\n${header}  def install\n    bin.install ${ruby(artifact)} => ${ruby(spec.identifier)}\n  end\nend\n`
        await this.#fs.writeFile(recipe, text, { mode: 0o600, flag: "wx" }); this.#check(state)
        state.recipe = { path: recipe, sha256: createHash("sha256").update(text).digest("hex") }
        fixed = this.#fixed(state, [brew, "install", ...(spec.kind === "brew-cask" ? ["--cask", "--skip-cask-deps"] : ["--formula", "--ignore-dependencies"]), recipe], BREW_ENV)
        // Never elevate automatically. Prefer the fixed copy action for casks. A formula's
        // exact brew action may itself refuse native elevation; propagate that result honestly.
        if ((spec.kind === "brew-cask" && await this.#options.canWriteApplications?.() !== true) || await this.#options.needsAdmin?.(fixed) !== false) {
          this.#check(state)
          if (spec.kind === "brew-cask") result = this.#hold(state, this.#fixed(state, ["/usr/bin/ditto", verified, join("/Applications", review.payload.appName!)]))
          else result = this.#hold(state, fixed)
        } else result = await this.#install(state, fixed, true)
      } else {
        fixed = this.#fixed(state, ["/usr/bin/ditto", verified, join("/Applications", review.payload.appName!)])
        if (await this.#options.canWriteApplications?.() !== true) { this.#check(state); result = this.#hold(state, fixed) }
        else result = await this.#install(state, fixed)
      }
    } catch (error) {
      const authority = state && this.#authority(state)
      result = authority ? { ok: false, code: authority } : state?.controller.signal.aborted ? { ok: false, code: RejectionCode.GRANT_REVOKED } : error instanceof InstallFailure ? error.result : { ok: false, code: "IO_ERROR" }
      if (!(error instanceof InstallFailure)) this.#error(error)
    } finally {
      if (state && !state.held) {
        try { await this.#cleanup(state) } catch (error) { this.#error(error); result = { ok: false, code: RejectionCode.UNCANCELLABLE, cleanupId: state.command.commandId } }
      }
    }
    await this.#audit(command, result!, state?.identity)
    removeAbortListener()
    return result!
  }

  /** Local owner UI lifecycle only. The wire protocol has no handoff execution/release operation.
   * Keep staging alive until the fixed native action has finished or the card is dismissed. */
  async releaseOwnerHandoff(id: string): Promise<void> {
    const state = this.#handoffs.get(id)
    if (state && !state.ownerBusy) {
      this.#handoffs.delete(id); state.held = false; await this.#cleanup(state)
      if (state.handedOff) this.#options.grantStore.confirmOwnedWorkQuiescent?.(state.command.grantId, `install-native:${state.command.commandId}`)
      await this.#finishPause(state)
    }
  }

  /** Local owner "Done" ends the pause, without assuming native installation has finished. */
  async finishOwnerPauseFromOwner(id: string, action: { ownerInitiated: true }): Promise<{ ok: boolean }> {
    const state = this.#handoffs.get(id)
    if (action?.ownerInitiated !== true || !state?.paused) return { ok: false }
    try { await this.#finishPause(state); return { ok: true } } catch (error) { this.#error(error); return { ok: false } }
  }

  /** Fixed cleanup retry after an unmount failure; usable after grant end, local owner UI only. */
  async retryCleanupFromOwner(commandId: string, action: { ownerInitiated: true }): Promise<{ ok: boolean }> {
    if (action?.ownerInitiated !== true) return { ok: false }
    const state = this.#pendingCleanup.get(commandId)
    if (!state) return { ok: false }
    try { await this.#cleanup(state); return { ok: true } } catch (error) { this.#error(error); return { ok: false } }
  }

  /** Call-site marker is not an IPC authorization token. Bind only to sender-validated local owner UI.
   * The agent-facing dispatcher has no operation for this method. */
  async runOwnerHandoff(id: string, action: { ownerInitiated: true }): Promise<InstallResult> {
    if (action?.ownerInitiated !== true) return { ok: false, code: RejectionCode.SCOPE_DENIED }
    const state = this.#handoffs.get(id)
    if (!state || state.ownerBusy || state.handedOff || !this.#options.authorizeFixedCommand || !this.#options.ownerHandoff) return { ok: false, code: RejectionCode.SCOPE_DENIED }
    // Consume the UI action synchronously; duplicate clicks cannot authorize twice.
    state.ownerBusy = true
    let paused = false, started = false, completed = false
    let result: InstallResult
    try {
      this.#check(state)
      if (state.storeApplication) {
        const current = await this.#options.resolveStoreApplication?.(state.identity, state.controller.signal); this.#check(state)
        if (!same(current, state.storeApplication)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      } else {
        await this.#rehash(state); this.#check(state)
        if (!state.bottle) await this.#verify(state, state.verified!, state.pkg!)
        const inspected = await this.#options.inspectArtifact(state.verified!, Object.freeze({ ...state.identity }), state.controller.signal); this.#check(state)
        if (inspected?.containsAgentControl !== false) fail(RejectionCode.PERSISTENCE_REJECTED)
      }
      if (state.identity.kind === "mas" && !state.storeApplication) {
        if (await this.#options.masSignedIn?.() !== true || await this.#options.verifyStoreReceipt?.(state.verified!, state.identity.identifier, state.controller.signal) !== true) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        this.#check(state)
      }
      await this.#options.ownerHandoff.pause({ grantId: state.command.grantId, commandId: state.command.commandId }); paused = true; state.paused = true
      state.pauseTimer = setTimeout(() => { void this.#finishPause(state).catch(error => this.#error(error)) }, 120_000)
      state.pauseTimer.unref?.()
      this.#check(state)
      await this.#audit(state.command, { ok: false, code: RejectionCode.ADMIN_REQUIRED }, state.identity, "handoff.started"); this.#check(state)
      state.unregister()
      state.unregister = this.#options.grantStore.registerOwnedWork(state.command.grantId, { id: `install-native:${state.command.commandId}`, kind: "os-owned", stop: () => ({ outcome: "UNCANCELLABLE", identity: state.identity.identifier }) })
      state.handedOff = true; started = true
      const native = await this.#options.authorizeFixedCommand(state.descriptor!); completed = true
      result = native.exitCode === 0 ? { ok: true, installed: true, persistsAfterGrant: true } : { ok: false, code: "INSTALL_FAILED", exitCode: native.exitCode }
      if (native.exitCode === 0 && state.storeApplication) {
        const installed = await this.#options.inspectInstalledStoreApplication?.(state.storeApplication)
        if (!installed || installed.bundleId !== state.storeApplication.bundleId || installed.source !== "Mac App Store" || (state.identity.expectedTeamId && state.identity.expectedTeamId !== installed.teamId) || (state.identity.expectedSha256 && digest(state.identity.expectedSha256) !== digest(installed.sha256))) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        if ((!state.identity.expectedTeamId || !state.identity.expectedSha256) && !await this.#options.confirmResolvedIdentity?.({ identity: state.identity, sha256: installed.sha256, teamId: installed.teamId, bundleId: installed.bundleId, source: state.storeApplication.storeUrl, version: state.storeApplication.version })) fail(RejectionCode.SCOPE_DENIED)
      }
    } catch (error) {
      result = error instanceof InstallFailure ? error.result : started ? { ok: false, code: RejectionCode.UNCANCELLABLE } : { ok: false, code: this.#authority(state) ?? "IO_ERROR" }
      if (!(error instanceof InstallFailure)) this.#error(error)
    } finally {
      if (started && !completed) {
        // Completion was lost: retain inputs and keep automation paused until the owner observes
        // the native installer has finished, then calls releaseOwnerHandoff.
        state.ownerBusy = false
      } else {
        if (completed) this.#options.grantStore.confirmOwnedWorkQuiescent?.(state.command.grantId, `install-native:${state.command.commandId}`)
        state.held = false
        try { await this.#cleanup(state) } catch (error) { this.#error(error); result = { ok: false, code: RejectionCode.UNCANCELLABLE, cleanupId: state.command.commandId } }
        if (paused) try { await this.#finishPause(state) } catch (error) { this.#error(error); result = { ok: false, code: RejectionCode.UNCANCELLABLE } }
      }
    }
    await this.#audit(state.command, result!, state.identity, "handoff.finished")
    return result!
  }

  async #finishPause(state: InstallState): Promise<void> {
    if (state.pauseTimer) clearTimeout(state.pauseTimer)
    state.pauseTimer = undefined
    if (!state.paused) return
    state.paused = false
    await this.#options.ownerHandoff?.resume({ grantId: state.command.grantId, commandId: state.command.commandId, resumeAllowed: !this.#authority(state) })
  }

  #authority(state: InstallState): RejectionCode | undefined {
    const status = this.#options.grantStore.getStatus(state.command.grantId)
    if (!status.ok) return status.code
    const { grant, sessionId } = status.grant; const cmd = state.command
    if (cmd.sessionId !== sessionId) return RejectionCode.STALE_SESSION
    const binding = runBindingRejection(grant, cmd)
    if (binding) return binding
    if (!grant.scopes.includes("install.typed") || !state.scope.scopes.includes("install.typed")) return RejectionCode.SCOPE_DENIED
    if (!same(grant.install, state.identity) || !same(state.scope.install, state.identity)) return RejectionCode.INSTALL_IDENTITY_MISMATCH
    if (cmd.delegationId) {
      const delegated = this.#options.delegations?.get(status.grant, cmd.delegationId)
      if (!delegated?.ok || !delegated.delegation.effectiveScope.scopes.includes("install.typed")) return RejectionCode.DELEGATION_INVALID
      if (!same(delegated.delegation.delegation.agentPath, cmd.agentPath)) return RejectionCode.LINEAGE_DENIED
      if (!same(delegated.delegation.effectiveScope.install, state.identity)) return RejectionCode.INSTALL_IDENTITY_MISMATCH
    }
    return undefined
  }
  #check(state: InstallState): void { const code = this.#authority(state); if (code) fail(code); if (state.controller.signal.aborted) fail(RejectionCode.GRANT_REVOKED) }
  #validDownload(value: string): boolean { try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password && !u.hash } catch { return false } }
  #fixed(state: InstallState, argv: string[], env?: Readonly<Record<string, string>>): InstallProcess { return Object.freeze({ argv: Object.freeze(argv), cwd: state.stage ?? this.#options.stagingParent, ...(env ? { env } : {}) }) }
  async #run(state: InstallState, argv: string[], env?: Readonly<Record<string, string>>): Promise<InstallProcessResult> {
    this.#check(state)
    const fixed = this.#fixed(state, argv, env)
    let result: InstallProcessResult
    if (this.#options.run) result = await this.#options.run(fixed, { command: state.command, scope: state.scope, signal: state.controller.signal })
    else if (this.#options.terminal) {
      let stdout = "", stderr = "", bytes = 0
      const command: FixedInstallCommand = { ...fixed, onOutput: (stream, data) => { bytes += data.byteLength; if (bytes <= 1024 * 1024) { if (stream === "stdout") stdout += Buffer.from(data).toString("utf8"); else stderr += Buffer.from(data).toString("utf8") } } }
      const started = await this.#options.terminal.runFixedInstall(state.command, state.scope, command, { signal: state.controller.signal })
      if (!started.ok) throw new InstallFailure({ ok: false, code: started.code })
      if (!started.completion) fail("INSTALL_FAILED")
      const completed = await started.completion
      result = { exitCode: completed.exitCode, stdout, stderr, ...(completed.code ? { code: completed.code } : {}) }
      if (bytes > 1024 * 1024 || completed.outcome !== "success") throw new InstallFailure({ ok: false, code: completed.code ?? "INSTALL_FAILED", exitCode: completed.exitCode })
    } else fail("INSTALL_FAILED")
    this.#check(state)
    if (result.code) throw new InstallFailure({ ok: false, code: result.code, exitCode: result.exitCode })
    return result
  }
  async #verifiedRun(state: InstallState, argv: string[], env?: Readonly<Record<string, string>>): Promise<InstallProcessResult> { const result = await this.#run(state, argv, env); if (result.exitCode !== 0) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH); return result }
  async #verify(state: InstallState, path: string, pkg: boolean): Promise<void> {
    const signer = pkg ? await this.#verifiedRun(state, ["/usr/sbin/pkgutil", "--check-signature", path]) : await this.#verifiedRun(state, ["/usr/bin/codesign", "-dv", "--verbose=4", path])
    const output = `${signer.stdout}\n${signer.stderr}`
    const team = pkg ? /^\s*1\.\s+(?:Developer ID Installer|Apple Distribution|3rd Party Mac Developer Installer):[^\r\n]*\(([A-Z0-9]{10})\)\s*$/m.exec(output)?.[1] : /^TeamIdentifier=([A-Z0-9]{10})\s*$/m.exec(output)?.[1]
    if (!team || (state.identity.expectedTeamId && team !== state.identity.expectedTeamId) || (state.confirmedTeamId && team !== state.confirmedTeamId)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
    state.confirmedTeamId = team
    if (!pkg) await this.#verifiedRun(state, ["/usr/bin/codesign", "--verify", "--deep", "--strict", path])
    await this.#verifiedRun(state, ["/usr/sbin/spctl", "--assess", "--type", pkg ? "install" : "execute", path])
  }
  async #download(state: InstallState, review: ReviewedInstallSource, path: string): Promise<void> {
    const stream = await this.#options.fetchDownload(review.downloadUrl, state.controller.signal); this.#check(state)
    const file = await this.#fs.open(path, "wx", 0o600)
    let bytes = 0; const hash = createHash("sha256")
    try {
      for await (const chunk of stream) {
        this.#check(state)
        if (!(chunk instanceof Uint8Array)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
        bytes += chunk.byteLength; if (bytes > MAX_INSTALL_DOWNLOAD_BYTES) fail("LIMIT_EXCEEDED")
        hash.update(chunk)
        let offset = 0
        while (offset < chunk.byteLength) { const written = await file.write(chunk, offset, chunk.byteLength - offset); if (written.bytesWritten <= 0) fail("IO_ERROR"); offset += written.bytesWritten; this.#check(state) }
      }
    } finally { await file.close() }
    this.#check(state)
      const actual = hash.digest("hex")
      if (!bytes || (review.sha256 && actual !== digest(review.sha256)) || (state.identity.expectedSha256 && actual !== digest(state.identity.expectedSha256))) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
      state.artifactSha256 = actual
  }
  async #brewInfo(state: InstallState, brew: string, review: ReviewedInstallSource): Promise<void> {
    const formula = state.identity.kind === "brew-formula"
    const result = await this.#verifiedRun(state, [brew, "info", "--json=v2", formula ? "--formula" : "--cask", state.identity.identifier], BREW_ENV)
    let info: { casks?: Array<{ token: string; tap: string; version: string; url: string; sha256: string }>; formulae?: Array<{ name: string; tap: string; versions: { stable: string }; urls: { stable: { url: string; checksum: string } } }> }
    try { info = JSON.parse(result.stdout) } catch { fail(RejectionCode.INSTALL_IDENTITY_MISMATCH) }
    const cask = info!.casks?.[0], f = info!.formulae?.[0]
    const bottle = formula && review.payload.kind === "brew-bottle" ? (f as unknown as { bottle?: { stable?: { files?: Record<string, { url: string; sha256: string }> } } })?.bottle?.stable?.files?.[review.bottleTag!] : undefined
    const item = formula ? f && { identifier: f.name, tap: f.tap, version: f.versions?.stable, url: bottle?.url ?? f.urls?.stable?.url, sha: bottle?.sha256 ?? f.urls?.stable?.checksum } : cask && { identifier: cask.token, tap: cask.tap, version: cask.version, url: cask.url, sha: cask.sha256 }
    const checksumMatches = item?.sha === "no_check" && !formula || !!item?.sha && !!review.sha256 && digest(item.sha) === digest(review.sha256)
    if ((formula ? info!.formulae?.length : info!.casks?.length) !== 1 || !item || item.identifier !== state.identity.identifier || item.tap !== state.identity.source || item.version !== review.version || item.url !== review.downloadUrl || !checksumMatches) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
  }
  async #install(state: InstallState, fixed: InstallProcess, checkedAdmin = false): Promise<InstallResult> {
    if (!checkedAdmin && await this.#options.needsAdmin?.(fixed) !== false) { this.#check(state); return this.#hold(state, fixed) }
    this.#check(state)
    await this.#rehash(state); this.#check(state)
    const installed = await this.#run(state, [...fixed.argv], fixed.env)
    return installed.exitCode === 0 ? { ok: true, installed: true, persistsAfterGrant: true } : { ok: false, code: "INSTALL_FAILED", exitCode: installed.exitCode }
  }
  #hold(state: InstallState, fixed: InstallProcess): InstallResult {
    this.#check(state)
    const id = randomUUID()
    const environment = Object.freeze({ HOME: this.#options.homeDirectory, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C", LC_ALL: "C", SUDO_ASKPASS: "/usr/bin/false", SSH_ASKPASS: "/usr/bin/false", ...fixed.env })
    const action = Object.freeze({ executable: fixed.argv[0], args: Object.freeze(fixed.argv.slice(1)), environment })
    const handoff: OwnerInstallHandoff = Object.freeze({ id, authorization: "native-macos-dialog", ownerOnly: true, action, command: ["/usr/bin/env", "-i", ...Object.entries(environment).map(([key, value]) => `${key}=${value}`), ...fixed.argv].map(quote).join(" ") })
    state.descriptor = handoff; state.held = true; this.#handoffs.set(id, state)
    return { ok: false, code: RejectionCode.ADMIN_REQUIRED, handoff }
  }
  #cleanup(state: InstallState): Promise<void> {
    if (state.cleanup) return state.cleanup
    const pending = this.#performCleanup(state)
    state.cleanup = pending
    void pending.catch(() => { state.cleanup = undefined; this.#pendingCleanup.set(state.command.commandId, state) })
    return pending
  }
  async #performCleanup(state: InstallState): Promise<void> {
    let cleaned = false
    try {
      if (state.mount) {
        if (await this.#options.detachDiskImage?.(state.mount) !== true) throw new Error("Could not detach install disk image")
        state.mount = undefined
      }
      if (state.stage) { await this.#fs.rm(state.stage, { recursive: true, force: true }); state.stage = undefined }
      cleaned = true
    } finally {
      if (cleaned) {
        for (const [id, held] of this.#handoffs) if (held === state) this.#handoffs.delete(id)
        if (this.#pendingCleanup.get(state.command.commandId) === state) this.#pendingCleanup.delete(state.command.commandId)
        state.unregister()
        if (this.#running.get(state.command.commandId) === state) this.#running.delete(state.command.commandId)
      }
      state.finish()
    }
  }
  async #rehash(state: InstallState): Promise<void> {
    if (!state.artifact || !state.artifactSha256) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
    await this.#hashFile(state, state.artifact, state.artifactSha256)
    if (state.recipe) await this.#hashFile(state, state.recipe.path, state.recipe.sha256)
  }
  async #hashFile(state: InstallState, path: string, expected: string): Promise<void> {
    if (await this.#fs.realpath(path) !== path || !(await this.#fs.lstat(path)).isFile()) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
    const file = await this.#fs.open(path, "r")
    const hash = createHash("sha256"), buffer = Buffer.alloc(64 * 1024)
    let bytes = 0
    try { while (true) { this.#check(state); const read = await file.read(buffer, 0, buffer.length, null); if (!read.bytesRead) break; bytes += read.bytesRead; if (bytes > MAX_INSTALL_DOWNLOAD_BYTES) fail("LIMIT_EXCEEDED"); hash.update(buffer.subarray(0, read.bytesRead)) } }
    finally { await file.close() }
    if (hash.digest("hex") !== digest(expected)) fail(RejectionCode.INSTALL_IDENTITY_MISMATCH)
  }
  async #audit(command: CommandEnvelope, result: InstallResult, identity?: InstallSpec, event?: ExecutorAuditInput["event"]): Promise<void> {
    const grant = this.#options.grantStore.peek(command.grantId)?.grant
    if (!grant) return
    try {
      await this.#options.audit.record({ event: event ?? (result.ok ? "cmd.completed" : result.code === RejectionCode.PERSISTENCE_REJECTED ? "policy.hit" : "cmd.rejected"), serverId: grant.serverId, deviceId: grant.deviceId, profileId: grant.profileId, grantId: grant.grantId, commandId: command.commandId, taskId: grant.taskId, runId: grant.runId, scope: "install.typed", commandClass: "install.run", ...(identity ? { installIdentity: { kind: identity.kind, identifier: identity.identifier, teamId: identity.expectedTeamId } } : {}), ...(result.ok ? { outcome: "success" } : Object.values(RejectionCode).includes(result.code as RejectionCode) ? { reasonCode: result.code as RejectionCode, decision: "rejected" } : { outcome: "error" }) })
    } catch (error) { this.#error(error) }
  }
  #error(error: unknown): void { try { this.#options.onError?.(error) } catch { /* Observer only. */ } }
}
