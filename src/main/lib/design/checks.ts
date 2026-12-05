/**
 * Rule checks over a loaded design: the rules themselves are pure functions in src/shared/design-checks.ts (schema stages 1-2 and the
 * link check, strictness from design.json). This module only adapts a `LoadedDesign` to them.
 */
import type { DesignModel } from "../../../shared/design"
import { belongsTo, blockingCount, runModelChecks, type DesignRuleReport, type DesignViolation } from "../../../shared/design-checks"
import { isEmptyScan } from "../../../shared/design-scan"
import { brandScanReport } from "./brand-rules"
import { liveShots, type ShotDeps } from "./shots"
import { lintScreens, runCodeChecks, undeclaredTokenReports } from "./scan/code-checks"
import { listScanFiles } from "./scan/files"
import { SCAN_DEFAULT_BUDGET } from "./scan/types"
import { ensureScan, storedScanFor, structureEndpoints, type ScanRoots, type ScanServiceDeps } from "./scan/service"
import type { LoadedDesign } from "./store"

export type { DesignRuleReport, DesignViolation }
export { blockingCount }

export const modelOf = (loaded: LoadedDesign): DesignModel => ({
  manifest: loaded.manifest, brand: loaded.brand, components: loaded.components, screens: loaded.screens, journeys: loaded.journeys,
})

/** Run every model rule. `only` keeps the violations of one entity (a screen with its actions, or any key). */
export const runDesignChecks = (loaded: LoadedDesign, only?: string): DesignRuleReport[] => runModelChecks(modelOf(loaded), only)

// ---- stage 3: the rules that need code ----
export interface Stage3Options {
  /**
   * `fresh`: scan again when the files, the design or the server's requests changed since the stored scan (a scan costs time).
   * `stored`: only what is stored; never scans, never reads files.
   */
  mode: "fresh" | "stored"
  /** Keep only the violations of this entity. */
  only?: string
  /** Screens under an active claim: their files are where blocking rules block. */
  claimed: ReadonlySet<string>
  /** Screens whose files the anti-slop lint reads (fresh mode only). */
  lint?: readonly string[]
  /** Where the pictures are kept (tests); default: the process-wide asset store. */
  shots?: ShotDeps
}

export interface Stage3Result {
  reports: DesignRuleReport[]
  /** The scan behind the reports; null when none was available. */
  scan: { scannedAt: number; reused: boolean; truncated: boolean } | null
  /** Why no code rules ran, or what to know about them. */
  note?: string
}

/**
 * The stage 3 rules over the code of a working copy: binding.exists, code.raw-values, code.unplanned-calls, css.token-drift, shots.coverage
 * and (fresh mode, for the screens in `lint`) the anti-slop lint. Never throws: a failure becomes a note, so a broken scan can neither stop
 * a write nor stop a task from reporting.
 */
export async function runStage3Checks(roots: ScanRoots, loaded: LoadedDesign, options: Stage3Options, deps: ScanServiceDeps = {}): Promise<Stage3Result> {
  try {
    const outcome = options.mode === "fresh" ? await ensureScan(roots, loaded, deps) : { scan: await storedScanFor(roots, deps), reused: true }
    // i18n-ignore: instructions for the model
    if (isEmptyScan(outcome.scan)) return { reports: [], scan: null, note: "No code scan yet: design refresh scans the code and turns the code rules on." }
    const now = (deps.now ?? Date.now)()
    const { endpoints, known } = (deps.endpoints ?? ((id: string) => structureEndpoints(id, now, deps.sqlite)))(roots.projectId)
    const model = modelOf(loaded)
    const reports = runCodeChecks({
      model, scan: outcome.scan, endpoints, endpointsKnown: known, claimed: options.claimed, shots: liveShots(roots.projectId, { sqlite: deps.sqlite, ...options.shots }), only: options.only,
    })
    // the brand against what the code already holds (stage 1 rule, needs the scan)
    const brandReport = brandScanReport(loaded.brand, outcome.scan, loaded.manifest, (v) => !options.only || belongsTo(v.where, options.only))
    if (brandReport) reports.push(brandReport)
    if (options.mode === "fresh") {
      if (options.lint?.length) reports.push(...await lintScreens(roots.root, model, outcome.scan, options.lint, options.claimed))
      // CSS variables used but declared nowhere: only when the whole design is looked at, never in a one-screen check
      if (!options.only) {
        const started = Date.now()
        const listing = await listScanFiles(roots.root, { ...SCAN_DEFAULT_BUDGET, ...deps.budget }, () => Date.now() - started > 10_000)
        const merged = await undeclaredTokenReports(roots.root, model, listing.files.filter((f) => f.kind === "style").map((f) => f.path))
        for (const r of merged) {
          const own = reports.find((x) => x.id === r.id && x.severity === r.severity)
          if (own) own.violations.push(...r.violations)
          else reports.push(r)
        }
      }
    }
    return { reports, scan: { scannedAt: outcome.scan.scannedAt, reused: outcome.reused, truncated: outcome.scan.coverage?.truncated === true } }
  } catch (error) {
    // i18n-ignore: instructions for the model
    return { reports: [], scan: null, note: `The code rules did not run: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) }
  }
}
