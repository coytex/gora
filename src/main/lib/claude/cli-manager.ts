/**
 * «Claude Code на сервере»: the version manager. It downloads a release into
 * the profile, proves it, switches new sessions to it and switches back. All
 * effects (network, the probe, the store) come in through `deps`, so the state
 * machine is tested with fakes; cli-service.ts wires the real ones.
 *
 * Rules it keeps:
 *  - a version becomes active only after `--version` and a model list came
 *    back from it; a failed probe deletes the download;
 *  - the previous active version stays for rollback; the profile keeps at most
 *    `KEEP_VERSIONS` versions (never the active one or the rollback target);
 *  - only new sessions are affected: nothing here touches a running one.
 */
import { existsSync, readdirSync, statSync } from "node:fs"
import { rm } from "node:fs/promises"
import {
  compareClaudeCodeVersions,
  isClaudeCodeVersion,
  type ClaudeCodeErrorCode,
  type ClaudeCodeJob,
  type ClaudeCodeModel,
  type ClaudeCodeStatus,
} from "../../../shared/claude-code"
import {
  claudeCodeVersionBinary,
  claudeCodeVersionDir,
  type ClaudeCodeState,
} from "./cli-active"
import { ClaudeCodeError } from "./cli-dist"

export const KEEP_VERSIONS = 3
/** A cached «latest» answer is reused for this long unless a check is forced. */
export const LATEST_MAX_AGE_MS = 6 * 60 * 60_000
/** Even a forced check (the settings card opening) does not hit the bucket more often than this. */
export const LATEST_FORCE_FLOOR_MS = 60_000

export interface ClaudeCodeManagerDeps {
  /** `<profile>/claude-code`. */
  root: string
  imageBinary(): string
  imageVersion(): string | null
  readState(): ClaudeCodeState
  writeState(state: ClaudeCodeState): void
  readLatest(): { version: string; checkedAt: number } | null
  writeLatest(latest: { version: string; checkedAt: number }): void
  fetchLatest(): Promise<string>
  /** Downloads and checksum-verifies one version into `destDir`; returns the binary path. */
  download(version: string, destDir: string): Promise<string>
  probe(binary: string, expectedVersion?: string): Promise<{ version: string; models: ClaudeCodeModel[] }>
  /** The active version changed: refresh what depends on the binary (the model lists). */
  onActivated(): void
  now(): number
}

const IDLE_JOB: ClaudeCodeJob = { kind: null, phase: "idle", version: null, unchanged: false, error: null, change: null, finishedAt: null }

const WORKING = new Set(["checking", "downloading", "verifying", "activating"])

export function createClaudeCodeManager(deps: ClaudeCodeManagerDeps) {
  let job: ClaudeCodeJob = IDLE_JOB
  let running: Promise<void> = Promise.resolve()

  const setJob = (patch: Partial<ClaudeCodeJob>) => { job = { ...job, ...patch } }
  const busy = () => WORKING.has(job.phase)

  function downloaded(): string[] {
    let names: string[] = []
    try { names = readdirSync(deps.root) } catch { return [] }
    return names
      .filter((name) => isClaudeCodeVersion(name) && existsSync(claudeCodeVersionBinary(deps.root, name)))
      .sort((a, b) => compareClaudeCodeVersions(b, a))
  }

  function activeBinary(state: ClaudeCodeState): string {
    return state.active && existsSync(claudeCodeVersionBinary(deps.root, state.active)) ? claudeCodeVersionBinary(deps.root, state.active) : deps.imageBinary()
  }

  function status(): ClaudeCodeStatus {
    const state = deps.readState()
    const onDisk = downloaded()
    const profileActive = state.active && onDisk.includes(state.active) ? state.active : null
    const activeVersion = profileActive ?? deps.imageVersion()
    const latest = deps.readLatest()
    return {
      activeVersion,
      source: profileActive ? "update" : "image",
      activatedAt: profileActive ? state.activatedAt : null,
      imageVersion: deps.imageVersion(),
      latest,
      updateAvailable: latest ? (activeVersion ? compareClaudeCodeVersions(latest.version, activeVersion) > 0 : true) : false,
      previous: state.previous && (state.previous.version === null || onDisk.includes(state.previous.version)) ? state.previous : null,
      downloaded: onDisk,
      job,
    }
  }

  /** The newest release, from the bucket at most every 6 h (a forced check, at most once a minute). */
  async function checkLatest(options: { force?: boolean } = {}): Promise<ClaudeCodeStatus> {
    const cached = deps.readLatest()
    const age = cached ? deps.now() - cached.checkedAt : Infinity
    if (cached && age < (options.force ? LATEST_FORCE_FLOOR_MS : LATEST_MAX_AGE_MS)) return status()
    try {
      deps.writeLatest({ version: await deps.fetchLatest(), checkedAt: deps.now() })
    } catch {
      // Offline or the bucket is down: keep showing the last known answer.
    }
    return status()
  }

  function fail(error: unknown) {
    const known = error instanceof ClaudeCodeError ? error : new ClaudeCodeError("failed", "")
    setJob({ phase: "failed", error: { code: known.code, detail: known.code === "probe-failed" || known.code === "download-failed" ? known.detail : "" }, finishedAt: deps.now() })
  }

  /** Keeps the active version, the rollback target and the newest ones up to KEEP_VERSIONS. */
  async function prune(state: ClaudeCodeState): Promise<void> {
    const keep = new Set<string>()
    if (state.active) keep.add(state.active)
    if (state.previous?.version) keep.add(state.previous.version)
    const mtime = (version: string) => { try { return statSync(claudeCodeVersionBinary(deps.root, version)).mtimeMs } catch { return 0 } }
    const order = downloaded().sort((a, b) => (state.downloads[b] ?? mtime(b)) - (state.downloads[a] ?? mtime(a)) || compareClaudeCodeVersions(b, a))
    for (const version of order) if (keep.size < KEEP_VERSIONS) keep.add(version)
    const downloads = { ...state.downloads }
    for (const version of order) {
      if (keep.has(version)) continue
      await rm(claudeCodeVersionDir(deps.root, version), { recursive: true, force: true })
      delete downloads[version]
    }
    if (Object.keys(downloads).length !== Object.keys(state.downloads).length) deps.writeState({ ...state, downloads })
  }

  async function activate(target: string | null, before: ClaudeCodeModel[] | null, after: ClaudeCodeModel[]): Promise<void> {
    const state = deps.readState()
    if (state.active === target) return
    const next: ClaudeCodeState = {
      ...state,
      active: target,
      previous: { version: state.active },
      activatedAt: deps.now(),
      downloads: target && state.downloads[target] === undefined ? { ...state.downloads, [target]: deps.now() } : state.downloads,
    }
    deps.writeState(next)
    await prune(next)
    deps.onActivated()
    setJob({ change: { before, after } })
  }

  async function probeQuietly(binary: string): Promise<ClaudeCodeModel[] | null> {
    try { return (await deps.probe(binary)).models } catch { return null }
  }

  async function runUpdate(): Promise<void> {
    // The folder of the version being proven: deleted when it does not prove itself.
    let candidate: { version: string; dir: string } | null = null
    try {
      const state = deps.readState()
      const current = status().activeVersion
      deps.writeLatest({ version: await deps.fetchLatest(), checkedAt: deps.now() })
      const latest = deps.readLatest()!.version
      setJob({ version: latest })
      if (current && compareClaudeCodeVersions(latest, current) <= 0) {
        setJob({ phase: "done", unchanged: true, finishedAt: deps.now() })
        return
      }
      const dir = claudeCodeVersionDir(deps.root, latest)
      const binary = claudeCodeVersionBinary(deps.root, latest)
      candidate = { version: latest, dir }
      if (!existsSync(binary)) {
        setJob({ phase: "downloading" })
        await deps.download(latest, dir)
      }
      setJob({ phase: "verifying" })
      const before = await probeQuietly(activeBinary(state))
      const after = await deps.probe(binary, latest)
      setJob({ phase: "activating" })
      await activate(latest, before, after.models)
      candidate = null
      setJob({ phase: "done", finishedAt: deps.now() })
    } catch (error) {
      if (candidate && !isActiveOrPrevious(candidate.version)) await rm(candidate.dir, { recursive: true, force: true })
      fail(error)
    }
  }

  function isActiveOrPrevious(version: string): boolean {
    const state = deps.readState()
    return state.active === version || state.previous?.version === version
  }

  /** Starts an update in the background and answers at once; the card polls `status`. */
  function startUpdate(): ClaudeCodeStatus {
    if (busy()) return status()
    job = { ...IDLE_JOB, kind: "update", phase: "checking" }
    running = runUpdate()
    return status()
  }

  async function runRollback(target: string | null): Promise<void> {
    try {
      const state = deps.readState()
      setJob({ phase: "verifying" })
      const binary = target === null ? deps.imageBinary() : claudeCodeVersionBinary(deps.root, target)
      if (!existsSync(binary)) throw new ClaudeCodeError("not-installed")
      // The image's own binary is what the build shipped; a profile version is proved again before it is switched back to.
      const after = target === null ? await probeQuietly(binary) : (await deps.probe(binary, target)).models
      if (!after) throw new ClaudeCodeError("probe-failed", "")
      const before = await probeQuietly(activeBinary(state))
      setJob({ phase: "activating" })
      await activate(target, before, after)
      setJob({ phase: "done", finishedAt: deps.now() })
    } catch (error) {
      fail(error)
    }
  }

  /**
   * Switches to the previous version (`previous`), the image's own (`image`)
   * or any downloaded one. Resolves when it is done.
   */
  async function rollback(target: "previous" | "image" | string): Promise<ClaudeCodeStatus> {
    if (busy()) throw new ClaudeCodeError("busy")
    const state = deps.readState()
    let version: string | null
    if (target === "image") version = null
    else if (target === "previous") {
      if (!state.previous) throw new ClaudeCodeError("not-installed")
      version = state.previous.version
    } else if (isClaudeCodeVersion(target)) version = target
    else throw new ClaudeCodeError("not-installed")
    if (version === state.active) return status()
    job = { ...IDLE_JOB, kind: "rollback", phase: "checking", version: version ?? deps.imageVersion() }
    running = runRollback(version)
    await running
    return status()
  }

  return { status, checkLatest, startUpdate, rollback, /** Resolves when the running job is over (tests). */ idle: () => running }
}

export type ClaudeCodeManager = ReturnType<typeof createClaudeCodeManager>
export type { ClaudeCodeErrorCode }
