/**
 * The version manager of ACP agent binaries, one per agent: it installs the
 * build this Gora release pins into the profile (`<profile>/acp-agents/<id>/<version>`),
 * proves it, switches new sessions to it and switches back. It is the Claude
 * Code manager's rules (claude/cli-manager.ts) generalised:
 *  - a version becomes active only after its hashes matched and the binary
 *    answered `--version` and the ACP `initialize` handshake; a version that
 *    does not prove itself is deleted;
 *  - the previous active version stays for rollback; at most KEEP_VERSIONS
 *    versions stay on disk (never the active one or the rollback target);
 *  - only new sessions are affected: nothing here touches a running one.
 * Every effect (network, unpacking, the probe, the store) comes in through
 * `deps`, so the state machine is tested with fakes; binary-service.ts wires
 * the real ones. No image rebuild and no server restart are needed.
 */
import { existsSync, readdirSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import type { AcpAgentSpec, AcpBinaryJob, AcpInstallRecipe } from "../../../shared/acp-agent-spec"
import { installRecipeFor } from "./specs"

export const KEEP_VERSIONS = 3

export type AcpBinaryErrorCode = "busy" | "unsupported-platform" | "download-failed" | "checksum" | "probe-failed" | "not-installed" | "failed"

export class AcpBinaryError extends Error {
  constructor(readonly code: AcpBinaryErrorCode, readonly detail = "") {
    super(detail ? `${code}: ${detail}` : code)
    this.name = "AcpBinaryError"
  }
}

export interface AcpBinaryState {
  active: string | null
  previous: string | null
  activatedAt: number | null
  /** version → when it was downloaded and where its executable is (relative to the version folder). */
  downloads: Record<string, { at: number; rel: string }>
}

export const EMPTY_BINARY_STATE: AcpBinaryState = { active: null, previous: null, activatedAt: null, downloads: {} }

const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/
export const isBinaryVersion = (value: unknown): value is string => typeof value === "string" && VERSION_RE.test(value)

/** A stored state, repaired: anything that is not a plain version becomes a folder name nowhere. */
export function normalizeBinaryState(raw: unknown): AcpBinaryState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_BINARY_STATE, downloads: {} }
  const value = raw as Partial<AcpBinaryState>
  const downloads: AcpBinaryState["downloads"] = {}
  for (const [version, entry] of Object.entries(value.downloads ?? {})) {
    if (isBinaryVersion(version) && entry && typeof entry.at === "number" && typeof entry.rel === "string" && !entry.rel.includes("..")) downloads[version] = { at: entry.at, rel: entry.rel }
  }
  return {
    active: isBinaryVersion(value.active) ? value.active : null,
    previous: isBinaryVersion(value.previous) ? value.previous : null,
    activatedAt: typeof value.activatedAt === "number" ? value.activatedAt : null,
    downloads,
  }
}

export interface AcpBinaryManagerDeps {
  /** `<profile>/acp-agents`. */
  root: string
  platform: string
  readState(specId: string): AcpBinaryState
  writeState(specId: string, state: AcpBinaryState): void
  /** Installs and hash-checks one version into `destDir`; returns the executable's path relative to it. */
  install(spec: AcpAgentSpec, recipe: AcpInstallRecipe, destDir: string): Promise<string>
  /** `--version` plus the ACP handshake of the executable; throws when it does not answer. */
  probe(spec: AcpAgentSpec, binary: string): Promise<{ version: string | null }>
  /** The active binary changed: refresh what depends on it (availability, model lists). */
  onChanged(specId: string): void
  now(): number
}

const IDLE: AcpBinaryJob = { kind: null, phase: "idle", version: null, error: null, finishedAt: null }
const WORKING = new Set(["downloading", "verifying", "activating"])

export function createAcpBinaryManager(deps: AcpBinaryManagerDeps) {
  const jobs = new Map<string, AcpBinaryJob>()
  const running = new Map<string, Promise<void>>()

  const specDir = (specId: string) => join(deps.root, specId)
  const versionDir = (specId: string, version: string) => join(specDir(specId), version)
  const job = (specId: string) => jobs.get(specId) ?? IDLE
  const setJob = (specId: string, patch: Partial<AcpBinaryJob>) => jobs.set(specId, { ...job(specId), ...patch })
  const busy = (specId: string) => WORKING.has(job(specId).phase)

  function binaryPath(specId: string, version: string, state: AcpBinaryState): string | null {
    const entry = state.downloads[version]
    if (!entry) return null
    const path = join(versionDir(specId, version), entry.rel)
    return existsSync(path) ? path : null
  }

  /** The versions that are on disk and recorded, newest download first. */
  function downloaded(specId: string): string[] {
    const state = deps.readState(specId)
    let names: string[] = []
    try { names = readdirSync(specDir(specId)) } catch { return [] }
    return names
      .filter((name) => isBinaryVersion(name) && binaryPath(specId, name, state))
      .sort((a, b) => (state.downloads[b]?.at ?? 0) - (state.downloads[a]?.at ?? 0))
  }

  /** The executable new sessions of this agent run from, or null when none is installed. */
  function resolve(specId: string): { path: string; version: string } | null {
    const state = deps.readState(specId)
    if (!state.active) return null
    const path = binaryPath(specId, state.active, state)
    return path ? { path, version: state.active } : null
  }

  function status(spec: AcpAgentSpec) {
    const state = deps.readState(spec.id)
    const recipe = installRecipeFor(spec, deps.platform)
    const active = resolve(spec.id)
    const onDisk = downloaded(spec.id)
    const pinned = recipe?.version ?? null
    return {
      activeVersion: active?.version ?? null,
      pinnedVersion: pinned,
      installable: Boolean(recipe),
      updateAvailable: Boolean(pinned && pinned !== (active?.version ?? null)),
      downloaded: onDisk,
      previousVersion: state.previous && onDisk.includes(state.previous) ? state.previous : null,
      job: job(spec.id),
    }
  }

  async function prune(spec: AcpAgentSpec, state: AcpBinaryState): Promise<void> {
    const keep = new Set<string>()
    if (state.active) keep.add(state.active)
    if (state.previous) keep.add(state.previous)
    const order = downloaded(spec.id)
    for (const version of order) if (keep.size < KEEP_VERSIONS) keep.add(version)
    const downloads = { ...state.downloads }
    for (const version of order) {
      if (keep.has(version)) continue
      await rm(versionDir(spec.id, version), { recursive: true, force: true })
      delete downloads[version]
    }
    if (Object.keys(downloads).length !== Object.keys(state.downloads).length) deps.writeState(spec.id, { ...state, downloads })
  }

  function activate(spec: AcpAgentSpec, version: string): void {
    const state = deps.readState(spec.id)
    if (state.active === version) return
    deps.writeState(spec.id, { ...state, active: version, previous: state.active, activatedAt: deps.now() })
    deps.onChanged(spec.id)
  }

  function fail(specId: string, error: unknown): void {
    const known = error instanceof AcpBinaryError ? error : new AcpBinaryError("failed", error instanceof Error ? error.message : String(error))
    setJob(specId, { phase: "failed", error: known.detail ? `${known.code}: ${known.detail}`.slice(0, 400) : known.code, finishedAt: deps.now() })
  }

  async function runInstall(spec: AcpAgentSpec): Promise<void> {
    let candidate: { version: string; dir: string } | null = null
    try {
      const recipe = installRecipeFor(spec, deps.platform)
      if (!recipe) throw new AcpBinaryError("unsupported-platform", deps.platform)
      const version = recipe.version
      if (!isBinaryVersion(version)) throw new AcpBinaryError("failed", "bad version")
      setJob(spec.id, { version })
      const dir = versionDir(spec.id, version)
      candidate = { version, dir }
      let state = deps.readState(spec.id)
      let binary = binaryPath(spec.id, version, state)
      if (!binary) {
        setJob(spec.id, { phase: "downloading" })
        await rm(dir, { recursive: true, force: true })
        const rel = await deps.install(spec, recipe, dir)
        state = deps.readState(spec.id)
        deps.writeState(spec.id, { ...state, downloads: { ...state.downloads, [version]: { at: deps.now(), rel } } })
        binary = join(dir, rel)
      }
      setJob(spec.id, { phase: "verifying" })
      try {
        await deps.probe(spec, binary)
      } catch (error) {
        throw new AcpBinaryError("probe-failed", error instanceof Error ? error.message : String(error))
      }
      setJob(spec.id, { phase: "activating" })
      activate(spec, version)
      candidate = null
      await prune(spec, deps.readState(spec.id))
      setJob(spec.id, { phase: "done", finishedAt: deps.now() })
    } catch (error) {
      if (candidate) {
        const state = deps.readState(spec.id)
        if (state.active !== candidate.version && state.previous !== candidate.version) {
          await rm(candidate.dir, { recursive: true, force: true })
          const downloads = { ...state.downloads }
          delete downloads[candidate.version]
          deps.writeState(spec.id, { ...state, downloads })
        }
      }
      fail(spec.id, error)
    }
  }

  /** Starts the pinned install in the background and answers at once; the card polls `status`. */
  function startInstall(spec: AcpAgentSpec): ReturnType<typeof status> {
    if (busy(spec.id)) return status(spec)
    jobs.set(spec.id, { ...IDLE, kind: "install", phase: "downloading" })
    running.set(spec.id, runInstall(spec))
    return status(spec)
  }

  /** Switches to the previous version or any downloaded one (re-proved first). Resolves when done. */
  async function rollback(spec: AcpAgentSpec, target: "previous" | string): Promise<ReturnType<typeof status>> {
    if (busy(spec.id)) throw new AcpBinaryError("busy")
    const state = deps.readState(spec.id)
    const version = target === "previous" ? state.previous : target
    if (!version || !isBinaryVersion(version)) throw new AcpBinaryError("not-installed")
    if (version === state.active) return status(spec)
    jobs.set(spec.id, { ...IDLE, kind: "rollback", phase: "verifying", version })
    const done = (async () => {
      try {
        const binary = binaryPath(spec.id, version, state)
        if (!binary) throw new AcpBinaryError("not-installed")
        try {
          await deps.probe(spec, binary)
        } catch (error) {
          throw new AcpBinaryError("probe-failed", error instanceof Error ? error.message : String(error))
        }
        setJob(spec.id, { phase: "activating" })
        activate(spec, version)
        setJob(spec.id, { phase: "done", finishedAt: deps.now() })
      } catch (error) {
        fail(spec.id, error)
      }
    })()
    running.set(spec.id, done)
    await done
    return status(spec)
  }

  return { status, resolve, startInstall, rollback, idle: (specId: string) => running.get(specId) ?? Promise.resolve() }
}

export type AcpBinaryManager = ReturnType<typeof createAcpBinaryManager>
