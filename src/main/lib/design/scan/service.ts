/**
 * The scan as the tool, the checks and the tab use it: where a scan is stored (per project and branch, in the profile store),
 * the server structure's requests it is matched against, and "reuse when nothing changed, else scan again".
 */
import type { KvSqlite } from "../../db/kv"
import type { DesignScan } from "../../../../shared/design-scan"
import type { DesignModel } from "../../../../shared/design"
import { isEmptyScan } from "../../../../shared/design-scan"
import { buildStructureView } from "../../structure/view"
import { loadScan, saveScan } from "../profile-store"
import type { LoadedDesign } from "../store"
import { currentBranch } from "./branch"
import type { EndpointFact, ScanFacts } from "./facts"
import { currentFingerprint, designHashOf, runDesignScan } from "./scan"
import type { ScanBudget, TS } from "./types"

const modelOf = (loaded: LoadedDesign): DesignModel => ({
  manifest: loaded.manifest, brand: loaded.brand, components: loaded.components, screens: loaded.screens, journeys: loaded.journeys,
})

export interface ScanRoots {
  projectId: string
  /** The working copy that is read (the chat's own, else the project's main copy). */
  root: string
  /** The project's main copy: a scan of it is kept under the plain project key. */
  projectPath: string
}

export interface ScanServiceDeps {
  sqlite?: KvSqlite
  now?: () => number
  /** The server's requests; default: the structure view of the project. */
  endpoints?: (projectId: string) => { endpoints: EndpointFact[]; known: boolean }
  /** Default: git. */
  branchOf?: (root: string) => Promise<string | null>
  budget?: Partial<ScanBudget>
  ts?: TS
}

/** The server's requests as the scan matches calls against them, from the structure view (code merged with the approved plan). */
export function structureEndpoints(projectId: string, now: number, sqlite?: KvSqlite): { endpoints: EndpointFact[]; known: boolean } {
  try {
    const view = buildStructureView(projectId, now, { sqlite })
    const endpoints = view.items
      .filter((i) => i.kind === "endpoint" && i.method)
      .map((i) => ({ key: i.key, method: i.method!, path: i.path ?? i.name, inCode: i.inCode, approved: i.planState === "approved" }))
    return { endpoints, known: view.enabled && view.code.hasSnapshot }
  } catch {
    return { endpoints: [], known: false }
  }
}

/** The branch name that keys a working copy's scan: none for the project's own main copy. */
export async function scanBranchKey(roots: ScanRoots, deps: ScanServiceDeps): Promise<{ key: string | null; label: string | null }> {
  const label = await (deps.branchOf ?? currentBranch)(roots.root)
  if (roots.root === roots.projectPath) return { key: null, label }
  return { key: label ?? `wt:${roots.root.split("/").filter(Boolean).slice(-2).join("/")}`, label }
}

export interface ScanOutcome {
  scan: DesignScan
  /** The stored scan was still current (nothing changed): no scan was run. */
  reused: boolean
  /** Only after a run: the facts behind it (call sites, states). */
  facts?: ScanFacts
}

async function context(roots: ScanRoots, loaded: LoadedDesign, deps: ScanServiceDeps) {
  const now = (deps.now ?? Date.now)()
  const { endpoints, known } = (deps.endpoints ?? ((id) => structureEndpoints(id, now, deps.sqlite)))(roots.projectId)
  const designHash = designHashOf(loaded.files)
  const branch = await scanBranchKey(roots, deps)
  return { endpoints, known, designHash, branch, now }
}

/** What is stored for this working copy; the empty scan when none. */
export async function storedScanFor(roots: ScanRoots, deps: ScanServiceDeps = {}): Promise<DesignScan> {
  const branch = await scanBranchKey(roots, deps)
  return loadScan(roots.projectId, deps.sqlite, branch.key)
}

/**
 * Scans running right now, by working copy and by what they read: a second caller (a check while a refresh runs, a double click on
 * «rescan») waits for the same run instead of starting another one that would hold the files and trees in memory twice.
 */
const running = new Map<string, Promise<ScanOutcome>>()

/** Scan the working copy now and store the result. */
export async function refreshScan(roots: ScanRoots, loaded: LoadedDesign, deps: ScanServiceDeps = {}): Promise<ScanOutcome> {
  const c = await context(roots, loaded, deps)
  const key = `${roots.projectId}|${roots.root}|${c.designHash}|${c.known ? 1 : 0}|${c.endpoints.map((e) => `${e.key}${e.inCode ? 1 : 0}${e.approved ? 1 : 0}`).join(",")}`
  const live = running.get(key)
  if (live) return live
  const run = (async (): Promise<ScanOutcome> => {
    const out = await runDesignScan({
      root: roots.root, branch: c.branch.label, model: modelOf(loaded), endpoints: c.endpoints, endpointsKnown: c.known, designHash: c.designHash,
      now: deps.now, budget: deps.budget, ts: deps.ts,
    })
    saveScan(roots.projectId, out.scan, deps.sqlite, c.branch.key)
    return { scan: out.scan, reused: false, facts: out.facts }
  })().finally(() => running.delete(key))
  running.set(key, run)
  return run
}

/** A scan the time budget cut short is not complete: it is never taken for one later (a size or file cap is the same every time and is). */
const cutByTime = (scan: DesignScan): boolean => scan.coverage?.truncated === true && scan.coverage.reasons.some((r) => /time budget/i.test(r))

/** The stored scan when its files, the design and the server's requests are unchanged since; otherwise a fresh scan (stored). */
export async function ensureScan(roots: ScanRoots, loaded: LoadedDesign, deps: ScanServiceDeps = {}): Promise<ScanOutcome> {
  const c = await context(roots, loaded, deps)
  const stored = loadScan(roots.projectId, deps.sqlite, c.branch.key)
  if (!isEmptyScan(stored) && stored.coverage?.fingerprint && !cutByTime(stored)) {
    const current = await currentFingerprint({ root: roots.root, designHash: c.designHash, endpoints: c.endpoints, endpointsKnown: c.known, budget: deps.budget, now: deps.now })
    if (current === stored.coverage.fingerprint) return { scan: stored, reused: true }
  }
  return refreshScan(roots, loaded, deps)
}
