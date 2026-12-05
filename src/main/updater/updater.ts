/**
 * Desktop auto-updater. The server stores signed releases (`updates.latest`,
 * `GET /updates/...`); this class checks, downloads into a staging directory,
 * verifies, installs through a detached helper on quit or on request, and confirms
 * or undoes the install on the next start. Everything environment-specific comes in
 * through `UpdaterDeps`, so the decision, download, staging and rollback logic is
 * unit-tested without Electron.
 */
import { chmod, mkdir, readdir, rm, statfs } from "node:fs/promises"
import { existsSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  decideUpdate, desktopProductFor, isUpdateChannel, parseManifest, UPDATES_PREFIX,
  type LatestAnswerWire, type ReleaseManifest, type ReleaseNotes, type UpdateChannel, type UpdateProduct,
} from "../../shared/updates"
import { verifyManifestSignature } from "../lib/updates/signing"
import { MAX_ATTEMPTS_BEFORE_ROLLBACK } from "./boot-guard"
import { reasonBlocksBuild } from "./reasons"
import { downloadArtifact, DownloadError, type ResourceFetch } from "./download"
import { currentAppOf, helperPlatformOf, scheduleHelper } from "./helper-run"
import { rollbackPathFor, type HelperKind, type HelperPlatform } from "./helper-script"
import { verifyMacBundle, type Exec } from "./mac-verify"
import {
  clearPending, helperCancelPath, loadPending, loadPersisted, quitMarkerPath, savePending, savePersisted, takeHelperRollbackReason, updatesDir,
  type InstallPending, type RollbackCopy, type StagedUpdate, type UpdaterPersisted,
} from "./state"

export type UpdaterPhase = "disabled" | "idle" | "checking" | "downloading" | "ready" | "installing"
export type DisabledReason = "not-packaged" | "unsupported-platform" | "unsupported-install" | "not-server-mode"
export type CheckResult = "up-to-date" | "available" | "server-too-old" | "server-too-new" | "unreachable" | "bad-signature" | "invalid" | "blocked" | "no-releases"

export interface UpdaterStatus {
  phase: UpdaterPhase
  disabledReason: DisabledReason | null
  /** The channel this app asks for; null follows the server's default channel. */
  channel: UpdateChannel | null
  /** The channel the server answered for on the last check. */
  serverChannel: UpdateChannel | null
  installOnQuit: boolean
  currentVersion: string
  currentBuild: number
  available: { version: string; build: number; notes: ReleaseNotes; size: number } | null
  progress: { received: number; total: number } | null
  lastCheckAt: number | null
  lastCheckResult: string | null
  lastError: string | null
  canRollback: boolean
  rollbackVersion: string | null
  /** The running build was just installed and has not yet proven itself. */
  unconfirmed: boolean
  lastRollbackReason: string | null
}

export interface UpdaterDeps {
  userData: string
  platform: string
  arch: string
  isPackaged: boolean
  serverMode: boolean
  appVersion: string
  currentBuild: number
  execPath: string
  /** Linux: `process.env.APPIMAGE`. */
  appImagePath?: string | undefined
  pid: number
  /** Pinned release public keys (src/shared/release-pubkey.ts). With none, every release is refused. */
  publicKeys: readonly string[]
  query: (path: string, input: unknown) => Promise<unknown>
  fetchResource: ResourceFetch
  exec: Exec
  /** Starts the helper detached from this process. */
  spawnHelper: (command: string, args: string[]) => void
  quit: () => void
  log: (message: string) => void
  now?: () => number
  /** The window must finish loading within this long after an install's first start. Default 90 s. */
  healthTimeoutMs?: number
  /** After the window loaded, the build must run this long without its renderer dying to count as healthy. Default 20 s. */
  stableMs?: number
  /** Options of the helper's post-relaunch watch; `false` turns it off (tests). */
  helperWatch?: Partial<import("./helper-script").WatchPlan> | false
  /** The pre-swap self-test of the staged app (unix installs). On by default; `false` turns it off (tests with fake payloads). */
  selfTest?: false | { seconds?: number }
  /**
   * How long after an install or rollback asked the app to quit it may keep running before the updater concludes the
   * quit was cancelled and gives the install up (the helper's own wait is 120 s). Default 130 s.
   */
  quitTimeoutMs?: number
  intervalMs?: number
  firstCheckDelayMs?: number
  freeBytes?: (dir: string) => Promise<number>
  extractZip?: (zip: string, dest: string) => Promise<void>
}

const SIX_HOURS = 6 * 60 * 60_000
const STABLE_MS = 20_000
const HEALTH_TIMEOUT_MS = 90_000
const QUIT_TIMEOUT_MS = 130_000
/** An install that changed nothing and proved nothing about the build is tried again; the third time the build is blocked. */
const MAX_UNEXPLAINED_FAILURES = 3

/** Directory name of a staged release. */
function stageDirName(manifest: Pick<ReleaseManifest, "version" | "build">): string {
  return `${manifest.version}-${manifest.build}`
}

export class Updater {
  private persisted: UpdaterPersisted
  private phase: UpdaterPhase = "idle"
  private available: UpdaterStatus["available"] = null
  private progress: UpdaterStatus["progress"] = null
  private unconfirmed = false
  private busy: Promise<void> | null = null
  private abort: AbortController | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private firstTimer: ReturnType<typeof setTimeout> | null = null
  private healthTimer: ReturnType<typeof setTimeout> | null = null
  private stableTimer: ReturnType<typeof setTimeout> | null = null
  private windowLoaded = false
  private serverChannel: UpdateChannel | null = null
  private installStarted = false
  /** What to put back when the quit that should have run the helper never happens. */
  private undo: { kind: "install" | "rollback"; staged?: StagedUpdate; previousRollback?: RollbackCopy | null; blockedBuild?: number; hadBlocked?: boolean; previousReason?: string | null } | null = null
  private quitTimer: ReturnType<typeof setTimeout> | null = null
  private readonly listeners = new Set<(status: UpdaterStatus) => void>()
  private readonly product: UpdateProduct | null
  private readonly helperPlatform: HelperPlatform | null
  /** The installed app: Gora.app, the AppImage or the exe. Null when the install is not updatable. */
  private readonly currentApp: string | null
  readonly disabledReason: DisabledReason | null

  constructor(private readonly deps: UpdaterDeps) {
    this.persisted = loadPersisted(deps.userData)
    this.product = desktopProductFor(deps.platform, deps.arch)
    this.helperPlatform = helperPlatformOf(deps.platform)
    this.currentApp = currentAppOf(deps.platform, deps.execPath, deps.appImagePath)
    this.disabledReason = !deps.isPackaged ? "not-packaged" : !deps.serverMode ? "not-server-mode" : !this.product || !this.helperPlatform ? "unsupported-platform" : !this.currentApp ? "unsupported-install" : null
    if (this.disabledReason) this.phase = "disabled"
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private log(message: string): void {
    this.deps.log(`[updater] ${message}`)
  }

  getStatus(): UpdaterStatus {
    const p = this.persisted
    return {
      phase: this.phase, disabledReason: this.disabledReason, channel: p.channel, serverChannel: this.serverChannel, installOnQuit: p.installOnQuit,
      currentVersion: this.deps.appVersion, currentBuild: this.deps.currentBuild,
      available: this.available, progress: this.progress, lastCheckAt: p.lastCheckAt, lastCheckResult: p.lastCheckResult, lastError: p.lastError,
      canRollback: this.rollbackAvailable(), rollbackVersion: this.rollbackAvailable() ? p.rollback!.version : null,
      unconfirmed: this.unconfirmed, lastRollbackReason: p.lastRollbackReason,
    }
  }

  onStatus(listener: (status: UpdaterStatus) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(): void {
    const status = this.getStatus()
    for (const listener of this.listeners) {
      try { listener(status) } catch { /* a broken listener must not stop the updater */ }
    }
  }

  private save(): void {
    try { savePersisted(this.deps.userData, this.persisted) } catch (error) { this.log(`could not save state: ${error instanceof Error ? error.message : String(error)}`) }
  }

  private rollbackAvailable(): boolean {
    const r = this.persisted.rollback
    return this.helperPlatform !== "windows" && !!r && existsSync(r.path)
  }

  /** Start-up: settle a pending install (health check), drop stale staging, schedule checks. */
  start(): void {
    if (this.disabledReason) { this.log(`disabled (${this.disabledReason})`); return }
    this.settlePending()
    this.dropStaleStaging()
    if (this.persisted.rollback && !existsSync(this.persisted.rollback.path)) { this.persisted.rollback = null; this.save() }
    const interval = this.deps.intervalMs ?? SIX_HOURS
    this.firstTimer = setTimeout(() => { void this.check({ manual: false }) }, this.deps.firstCheckDelayMs ?? 30_000)
    this.timer = setInterval(() => { void this.check({ manual: false }) }, interval)
    this.firstTimer.unref?.()
    this.timer.unref?.()
    this.emit()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.firstTimer) clearTimeout(this.firstTimer)
    if (this.healthTimer) clearTimeout(this.healthTimer)
    if (this.stableTimer) clearTimeout(this.stableTimer)
    if (this.quitTimer) clearTimeout(this.quitTimer)
    this.timer = this.firstTimer = this.healthTimer = this.stableTimer = this.quitTimer = null
    this.abort?.abort()
  }

  // ---- health of a just-installed build -------------------------------------------------
  //
  // A new build is healthy when its main window loaded and it then ran for `stableMs`
  // without its renderer dying. Whether the server is reachable is deliberately not part of
  // it: an offline laptop, a restarting server or a VPN that is down says nothing about the
  // build, and rolling back a good build for that would also block it forever.

  private settlePending(): void {
    const pending = loadPending(this.deps.userData)
    if (!pending) return
    const helperReason = takeHelperRollbackReason(this.deps.userData)
    if (pending.toBuild !== this.deps.currentBuild) {
      // The swap never happened or the helper put the old app back. Only evidence about the build blocks it: a failed
      // self-test, a bundle the helper refused, a failed health check. «The app did not quit» and failed moves say
      // nothing about the build, so it stays offered (a build that keeps failing for no stated reason is blocked at the third try).
      this.log(`install of build ${pending.toBuild} did not take effect (running ${this.deps.currentBuild})${helperReason ? `: ${helperReason}` : ""}`)
      this.restoreRollbackRecord(pending.previousRollback ?? null)
      if (reasonBlocksBuild(helperReason)) {
        this.persisted.lastError = `${pending.toVersion} was rolled back: ${helperReason}`
        this.persisted.lastRollbackReason = `health: ${helperReason}`
        if (!this.persisted.blockedBuilds.includes(pending.toBuild)) this.persisted.blockedBuilds.push(pending.toBuild)
      } else {
        this.persisted.lastError = helperReason ? `install of ${pending.toVersion} did not happen: ${helperReason}` : `install of ${pending.toVersion} did not take effect`
        this.persisted.failedInstalls.push(pending.toBuild)
        if (this.persisted.failedInstalls.filter((b) => b === pending.toBuild).length >= MAX_UNEXPLAINED_FAILURES && !this.persisted.blockedBuilds.includes(pending.toBuild)) {
          this.persisted.blockedBuilds.push(pending.toBuild)
          this.persisted.lastRollbackReason = "install-failed"
        }
      }
      clearPending(this.deps.userData)
      this.save()
      return
    }
    // The boot guard (first code of the build) counted this start; without it (tests, a guard that failed) count here.
    this.unconfirmed = true
    this.log(`running ${pending.toVersion} build ${pending.toBuild} for the first time (start ${pending.attempts}), waiting for health`)
    if (pending.attempts >= MAX_ATTEMPTS_BEFORE_ROLLBACK) { this.failHealth(`start ${pending.attempts} without confirmation`); return }
    this.healthTimer = setTimeout(() => this.failHealth("the main window did not load"), this.deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS)
    this.healthTimer.unref?.()
    if (this.windowLoaded) this.armStableTimer()
  }

  /** The main window finished loading. */
  reportWindowLoaded(): void {
    this.windowLoaded = true
    if (this.unconfirmed) this.armStableTimer()
  }

  /** The window's renderer crashed or was killed: a build that does that right after install is not healthy. */
  reportRendererGone(reason: string): void {
    if (!this.unconfirmed || reason === "clean-exit") return
    this.failHealth(`the window's renderer died (${reason})`)
  }

  /** The server connection is up. Only schedules an update check; it is not a health signal. */
  reportServerConnected(): void {
    void this.maybeCheckOnConnect()
  }

  private armStableTimer(): void {
    if (this.stableTimer || !this.unconfirmed) return
    this.stableTimer = setTimeout(() => this.confirmHealthy(), this.deps.stableMs ?? STABLE_MS)
    this.stableTimer.unref?.()
  }

  private confirmHealthy(): void {
    if (!this.unconfirmed) return
    if (this.healthTimer) clearTimeout(this.healthTimer)
    if (this.stableTimer) clearTimeout(this.stableTimer)
    this.healthTimer = this.stableTimer = null
    this.unconfirmed = false
    clearPending(this.deps.userData)
    this.log(`build ${this.deps.currentBuild} confirmed healthy`)
    this.emit()
  }

  private failHealth(reason: string): void {
    const pending = loadPending(this.deps.userData)
    this.log(`health check failed: ${reason}`)
    this.unconfirmed = false
    if (this.healthTimer) clearTimeout(this.healthTimer)
    if (this.stableTimer) clearTimeout(this.stableTimer)
    this.healthTimer = this.stableTimer = null
    clearPending(this.deps.userData)
    if (pending && !this.persisted.blockedBuilds.includes(pending.toBuild)) this.persisted.blockedBuilds.push(pending.toBuild)
    this.persisted.lastRollbackReason = `health: ${reason}`
    this.save()
    if (this.rollbackAvailable()) { if (this.runHelper("rollback", { relaunch: true })) this.deps.quit() }
    else { this.persisted.lastError = `new build is unhealthy (${reason}) and there is no rollback copy`; this.save(); this.emit() }
  }

  private async maybeCheckOnConnect(): Promise<void> {
    if (this.disabledReason || this.busy) return
    const p = this.persisted
    const stale = p.lastCheckAt === null || this.now() - p.lastCheckAt > 60 * 60_000 || p.lastCheckResult === "unreachable"
    if (stale && !this.unconfirmed) await this.check({ manual: false })
  }

  // ---- preferences -----------------------------------------------------------------------

  /** `null` follows the server's default channel. */
  setChannel(channel: UpdateChannel | null): void {
    if (channel !== null && !isUpdateChannel(channel)) return
    if (channel === this.persisted.channel) return
    this.persisted.channel = channel
    this.persisted.lastCheckResult = null
    this.available = null
    this.save()
    this.emit()
    void this.check({ manual: true })
  }

  setInstallOnQuit(value: boolean): void {
    this.persisted.installOnQuit = value === true
    this.save()
    this.emit()
  }

  // ---- check and download ----------------------------------------------------------------

  /** Ask the server for the latest release; downloads it in the background when newer. Single flight. */
  check(_options: { manual: boolean }): Promise<UpdaterStatus> {
    if (this.disabledReason || this.phase === "installing") return Promise.resolve(this.getStatus())
    if (this.busy) return this.busy.then(() => this.getStatus())
    this.busy = this.runCheck().finally(() => { this.busy = null })
    return this.busy.then(() => this.getStatus())
  }

  private async runCheck(): Promise<void> {
    const override = this.persisted.channel
    this.phase = "checking"
    this.persisted.lastError = null
    this.emit()
    let result: CheckResult = "up-to-date"
    try {
      let answer: LatestAnswerWire
      try {
        // No channel: the server answers for its own default channel unless this app was told to follow another.
        answer = parseAnswer(await this.deps.query("updates.latest", {
          product: this.product, ...(override ? { channel: override } : {}), currentVersion: this.deps.appVersion, currentBuild: this.deps.currentBuild,
        }))
      } catch (error) {
        throw new CheckFailure("unreachable", error instanceof Error ? error.message : String(error))
      }
      this.serverChannel = answer.channel
      const channel = override ?? answer.channel
      if (!answer.release) {
        result = "no-releases"
        this.available = null
        if (answer.status === "unavailable") this.log("the server has no release store or release key")
      } else {
        if (this.deps.publicKeys.length === 0) throw new CheckFailure("invalid", "no release public key is pinned in this app")
        if (!verifyManifestSignature(Buffer.from(answer.release.manifestText, "utf8"), answer.release.signature, this.deps.publicKeys)) {
          throw new CheckFailure("bad-signature", "manifest signature does not verify against the pinned release key")
        }
        let manifest: ReleaseManifest
        try { manifest = parseManifest(answer.release.manifestText) } catch (error) { throw new CheckFailure("invalid", error instanceof Error ? error.message : "bad manifest") }
        if (!artifactPathMatches(answer.release.artifactPath, manifest)) throw new CheckFailure("invalid", "artifact path does not match the signed manifest")
        const decision = decideUpdate({ current: { version: this.deps.appVersion, build: this.deps.currentBuild }, product: this.product!, channel, serverVersion: answer.serverVersion, candidate: manifest })
        if (decision.kind === "none") {
          result = decision.reason === "server-too-old" || decision.reason === "server-too-new" ? decision.reason : decision.reason === "same" || decision.reason === "older" ? "up-to-date" : "invalid"
          this.available = null
          this.log(`no update: ${decision.reason} (release ${manifest.version} build ${manifest.build}, running ${this.deps.appVersion} build ${this.deps.currentBuild}, server ${answer.serverVersion}, status ${answer.status})`)
        } else if (this.persisted.blockedBuilds.includes(manifest.build)) {
          result = "blocked"
          this.available = null
          this.log(`build ${manifest.build} is blocked (failed before or rolled back)`)
        } else {
          result = "available"
          this.available = { version: manifest.version, build: manifest.build, notes: manifest.notes, size: manifest.size }
          this.log(`update available: ${manifest.version} build ${manifest.build} (${manifest.size} bytes)`)
          await this.stage(manifest, answer.release.artifactPath)
        }
      }
    } catch (error) {
      if (error instanceof CheckFailure) { result = error.result; this.persisted.lastError = error.message } else { result = "invalid"; this.persisted.lastError = error instanceof Error ? error.message : String(error) }
      this.log(`check failed (${result}): ${this.persisted.lastError}`)
    }
    if (result !== "available" && result !== "unreachable" && result !== "bad-signature" && result !== "invalid") await this.discardStaged()
    this.persisted.lastCheckAt = this.now()
    this.persisted.lastCheckResult = result
    this.phase = this.persisted.staged && this.available && this.persisted.staged.build === this.available.build ? "ready" : "idle"
    this.progress = null
    this.save()
    this.emit()
  }

  /** A staged build the server no longer offers (withdrawn, blocked, out of range) must not install on quit. */
  private async discardStaged(): Promise<void> {
    const staged = this.persisted.staged
    if (!staged) return
    this.log(`discarding staged build ${staged.build}: no longer offered`)
    this.persisted.staged = null
    await rm(staged.dir, { recursive: true, force: true }).catch(() => {})
  }

  private dropStaleStaging(): void {
    const staged = this.persisted.staged
    if (!staged) return
    const newer = staged.build > this.deps.currentBuild
    if (!newer || !existsSync(staged.payload)) {
      void rm(staged.dir, { recursive: true, force: true }).catch(() => {})
      this.persisted.staged = null
      this.save()
      return
    }
    this.available = { version: staged.version, build: staged.build, notes: staged.notes, size: 0 }
    this.phase = "ready"
  }

  private async freeBytes(dir: string): Promise<number> {
    if (this.deps.freeBytes) return this.deps.freeBytes(dir)
    const s = await statfs(dir)
    return Number(s.bavail) * Number(s.bsize)
  }

  private async stage(manifest: ReleaseManifest, artifactPath: string): Promise<void> {
    const staged = this.persisted.staged
    if (staged && staged.build === manifest.build && existsSync(staged.payload)) { this.phase = "ready"; return }
    const ext = this.helperPlatform === "mac" ? ".zip" : this.helperPlatform === "linux" ? ".AppImage" : ".exe"
    if (!manifest.artifact.toLowerCase().endsWith(ext.toLowerCase())) throw new CheckFailure("invalid", `artifact ${manifest.artifact} is not a ${ext} file`)
    const root = join(updatesDir(this.deps.userData), "staging")
    await mkdir(root, { recursive: true })
    // One staged build at a time: a half-finished or older one is dropped first.
    for (const name of await readdir(root).catch(() => [] as string[])) if (name !== stageDirName(manifest)) await rm(join(root, name), { recursive: true, force: true })
    const dir = join(root, stageDirName(manifest))
    const free = await this.freeBytes(root)
    // Zip plus extracted app (macOS), or one file; leave headroom for the rollback copy.
    const needed = manifest.size * (this.helperPlatform === "mac" ? 3 : 2)
    if (free < needed) throw new CheckFailure("invalid", `not enough disk space for the update (${Math.ceil(needed / 1e6)} MB needed, ${Math.floor(free / 1e6)} MB free)`)
    this.phase = "downloading"
    this.abort = new AbortController()
    this.progress = { received: 0, total: manifest.size }
    this.emit()
    const file = join(dir, manifest.artifact)
    let lastEmit = 0
    try {
      await downloadArtifact({
        fetchResource: this.deps.fetchResource, path: artifactPath, dest: file, size: manifest.size, sha256: manifest.sha256, signal: this.abort.signal,
        onProgress: (received, total) => {
          this.progress = { received, total }
          const t = this.now()
          if (t - lastEmit > 500 || received === total) { lastEmit = t; this.emit() }
        },
      })
    } catch (error) {
      if (error instanceof DownloadError) throw new CheckFailure(error.code === "http" ? "unreachable" : "invalid", error.message)
      throw new CheckFailure("unreachable", error instanceof Error ? error.message : String(error))
    } finally {
      this.abort = null
    }

    let payload = file
    if (this.helperPlatform === "mac") {
      const extracted = join(dir, "extracted")
      await rm(extracted, { recursive: true, force: true })
      await mkdir(extracted, { recursive: true })
      await (this.deps.extractZip ?? ((zip, dest) => this.deps.exec("/usr/bin/ditto", ["-x", "-k", zip, dest]).then(() => undefined)))(file, extracted)
      const app = (await readdir(extracted)).find((n) => n.endsWith(".app"))
      if (!app) throw new CheckFailure("invalid", "the archive holds no .app")
      payload = join(extracted, app)
      const verdict = await verifyMacBundle(this.deps.exec, this.currentApp!, payload)
      if (!verdict.ok) {
        await rm(dir, { recursive: true, force: true })
        throw new CheckFailure("invalid", `new bundle refused: ${verdict.reason}`)
      }
      await rm(file, { force: true })
    } else if (this.helperPlatform === "linux") {
      await chmod(file, 0o755)
    }
    this.persisted.staged = { version: manifest.version, build: manifest.build, notes: manifest.notes, dir, payload, sha256: manifest.sha256, verifiedAt: this.now() }
    this.log(`staged ${manifest.version} build ${manifest.build} at ${payload}`)
  }

  // ---- install and rollback --------------------------------------------------------------

  /** Put back the rollback record an install replaced; a record whose copy is gone is dropped. */
  private restoreRollbackRecord(previous: RollbackCopy | null): void {
    this.persisted.rollback = previous && existsSync(previous.path) ? previous : null
  }

  /** Install the staged build. `relaunch` true: restart now («Перезапустить»); false: swap after the app has quit. */
  install(options: { restartNow: boolean }): boolean {
    const staged = this.persisted.staged
    if (this.disabledReason || !staged || this.installStarted || !this.currentApp || !this.helperPlatform) return false
    if (!existsSync(staged.payload)) { this.log("staged payload is gone"); this.persisted.staged = null; this.save(); this.emit(); return false }
    const previousRollback = this.persisted.rollback
    const pending: InstallPending = { fromVersion: this.deps.appVersion, fromBuild: this.deps.currentBuild, toVersion: staged.version, toBuild: staged.build, installedAt: this.now(), attempts: 0, previousRollback }
    try { savePending(this.deps.userData, pending) } catch (error) { this.log(`cannot write pending file: ${String(error)}`); return false }
    this.persisted.rollback = this.helperPlatform === "windows" ? null : { path: rollbackPathFor(this.currentApp), version: this.deps.appVersion, build: this.deps.currentBuild }
    this.persisted.staged = null
    this.save()
    const started = this.runHelper("install", { relaunch: options.restartNow, stagingDir: staged.dir, payload: staged.payload, selfTest: { version: staged.version, build: staged.build } })
    if (!started) {
      clearPending(this.deps.userData)
      this.persisted.staged = staged
      this.restoreRollbackRecord(previousRollback)
      this.save()
      return false
    }
    this.undo = { kind: "install", staged, previousRollback }
    this.armQuitWatch()
    if (options.restartNow) this.deps.quit()
    return true
  }

  /**
   * The quit that should have let the helper swap did not happen (the before-quit handler cancelled it, a document
   * could not be saved, nothing quit within `quitTimeoutMs`). Nothing was installed and the build is not at fault:
   * stop the helper, put the pending install, the staged build and the rollback record back, and let the updater
   * work again. Safe to call at any time; it does nothing unless an install or rollback is waiting for the quit.
   */
  reportQuitCancelled(): void {
    const undo = this.undo
    if (!undo || !this.installStarted) return
    this.undo = null
    this.installStarted = false
    if (this.quitTimer) clearTimeout(this.quitTimer)
    this.quitTimer = null
    this.log(`the quit did not happen, giving up the ${undo.kind}`)
    try { writeFileSync(helperCancelPath(this.deps.userData), String(this.now()), { mode: 0o600 }) } catch { /* the helper also gives up after its own wait */ }
    if (undo.kind === "install") {
      clearPending(this.deps.userData)
      takeHelperRollbackReason(this.deps.userData)
      if (undo.staged && existsSync(undo.staged.payload)) this.persisted.staged = undo.staged
      this.restoreRollbackRecord(undo.previousRollback ?? null)
    } else {
      // The rollback was blocking the running build before it happened; take that back.
      if (undo.blockedBuild !== undefined && !undo.hadBlocked) this.persisted.blockedBuilds = this.persisted.blockedBuilds.filter((b) => b !== undo.blockedBuild)
      this.persisted.lastRollbackReason = undo.previousReason ?? null
    }
    this.phase = this.persisted.staged ? "ready" : "idle"
    this.available = this.persisted.staged ? { version: this.persisted.staged.version, build: this.persisted.staged.build, notes: this.persisted.staged.notes, size: this.available?.size ?? 0 } : this.available
    this.save()
    this.emit()
  }

  private armQuitWatch(): void {
    if (this.quitTimer) clearTimeout(this.quitTimer)
    this.quitTimer = setTimeout(() => { this.quitTimer = null; this.reportQuitCancelled() }, this.deps.quitTimeoutMs ?? QUIT_TIMEOUT_MS)
    this.quitTimer.unref?.()
  }

  /** Called on the app's will-quit: swap in a staged update the owner did not restart for. */
  onWillQuit(): void {
    this.markCleanQuit()
    if (this.disabledReason || this.installStarted || !this.persisted.installOnQuit || !this.persisted.staged) return
    this.log("installing the staged update on quit")
    this.install({ restartNow: false })
  }

  /**
   * A normal quit before the install was confirmed: tell the helper not to treat the exit as a crash and give
   * back this start (a user who opens and closes the app quickly must not use up the attempts).
   */
  private markCleanQuit(): void {
    if (!this.unconfirmed) return
    try {
      writeFileSync(quitMarkerPath(this.deps.userData), String(this.now()), { mode: 0o600 })
      const pending = loadPending(this.deps.userData)
      if (pending && pending.toBuild === this.deps.currentBuild && pending.attempts > 0) savePending(this.deps.userData, { ...pending, attempts: pending.attempts - 1 })
    } catch { /* best effort */ }
  }

  /** Swap back to the previous version kept by the last install; that build is never offered again. */
  rollback(): boolean {
    if (this.disabledReason || this.installStarted || !this.rollbackAvailable()) return false
    const current = this.deps.currentBuild
    const hadBlocked = this.persisted.blockedBuilds.includes(current)
    const previousReason = this.persisted.lastRollbackReason
    if (!hadBlocked) this.persisted.blockedBuilds.push(current)
    this.persisted.lastRollbackReason = "manual"
    this.save()
    const started = this.runHelper("rollback", { relaunch: true })
    if (started) {
      this.undo = { kind: "rollback", blockedBuild: current, hadBlocked, previousReason }
      this.armQuitWatch()
      this.deps.quit()
    } else {
      if (!hadBlocked) this.persisted.blockedBuilds = this.persisted.blockedBuilds.filter((b) => b !== current)
      this.persisted.lastRollbackReason = previousReason
      this.save()
    }
    return started
  }

  private runHelper(kind: HelperKind, options: { relaunch: boolean; stagingDir?: string; payload?: string; selfTest?: { version: string; build: number } }): boolean {
    if (!this.helperPlatform || !this.currentApp) return false
    try {
      scheduleHelper({
        userData: this.deps.userData, platform: this.helperPlatform, kind, pid: this.deps.pid, current: this.currentApp, relaunch: options.relaunch,
        rollback: this.persisted.rollback?.path, payload: options.payload, stagingDir: options.stagingDir, spawn: this.deps.spawnHelper, watch: this.deps.helperWatch,
        selfTest: options.selfTest && this.deps.selfTest !== false ? { ...options.selfTest, ...(this.deps.selfTest?.seconds ? { seconds: this.deps.selfTest.seconds } : {}) } : false,
      })
      this.installStarted = true
      this.phase = "installing"
      this.log(`${kind} helper scheduled (relaunch=${options.relaunch})`)
      this.emit()
      return true
    } catch (error) {
      this.log(`could not prepare the ${kind} helper: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }
}

class CheckFailure extends Error {
  constructor(readonly result: CheckResult, message: string) {
    super(message)
  }
}

const ANSWER_STATUSES = new Set(["available", "up-to-date", "blocked", "none", "unavailable"])

/**
 * The server's `updates.latest` reply (src/main/lib/updates/service.ts `LatestAnswer`): `status`, `channel`, `serverVersion`
 * and, when it names a release, `release.{manifestText, signature, artifactPath}` (other fields are ignored).
 */
export function parseAnswer(value: unknown): LatestAnswerWire {
  const v = value as { status?: unknown; channel?: unknown; serverVersion?: unknown; release?: unknown } | null
  if (!v || typeof v !== "object" || typeof v.status !== "string" || !ANSWER_STATUSES.has(v.status) || !isUpdateChannel(v.channel) || typeof v.serverVersion !== "string") throw new Error("unexpected answer from the server")
  const r = v.release as { manifestText?: unknown; signature?: unknown; artifactPath?: unknown } | null | undefined
  let release: LatestAnswerWire["release"] = null
  if (r !== null && r !== undefined) {
    if (typeof r !== "object" || typeof r.manifestText !== "string" || typeof r.signature !== "string" || typeof r.artifactPath !== "string") throw new Error("unexpected release shape")
    release = { manifestText: r.manifestText, signature: r.signature, artifactPath: r.artifactPath }
  }
  return { status: v.status as LatestAnswerWire["status"], channel: v.channel, serverVersion: v.serverVersion, release }
}

/**
 * The download path must be the signed manifest's artifact inside one release directory of its own product and channel:
 * `/updates/<product>/<channel>/<version>-<build>/<artifact>` (the release directory of the contract), all from the
 * signed manifest.
 */
export function artifactPathMatches(path: string, manifest: Pick<ReleaseManifest, "product" | "channel" | "version" | "build" | "artifact">): boolean {
  const prefix = `${UPDATES_PREFIX}/${manifest.product}/${manifest.channel}/`
  if (!path.startsWith(prefix)) return false
  const rest = path.slice(prefix.length).split("/")
  if (rest.length !== 2) return false
  const [dir, file] = rest as [string, string]
  return file === manifest.artifact && dir === `${manifest.version}-${manifest.build}` && !dir.includes("..")
}
