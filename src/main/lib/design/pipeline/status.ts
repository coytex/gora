/**
 * The build status of every screen (planned / in progress / built / drifted / accepted) and what the tab and the orchestrator are told:
 * the pure model is src/shared/design-pipeline.ts, this module gathers its facts: the stored code scan, the claims, the registered build
 * tasks, the model's blocking findings, the shots and the owner's acceptances. Synchronous and cheap: it reads only the profile store.
 */
import { claimActive, designFilePath, type DesignModel } from "../../../../shared/design"
import { belongsTo } from "../../../../shared/design-checks"
import { flattenFindings, type DesignRuleReport } from "../../../../shared/design-findings"
import {
  pipelineCounts, screenBuildStatus, screenFileHash, thumbnailShot, type PipelineScreenView, type PipelineView, type ScreenBuildVerdict,
} from "../../../../shared/design-pipeline"
import type { DesignScan, ScanDrift } from "../../../../shared/design-scan"
import type { KvSqlite } from "../../db/kv"
import { loadApprovals, loadClaims, loadScan } from "../profile-store"
import { matchRoutesToScreens } from "../scan/match"
import type { LoadedDesign } from "../store"
import { liveShots, type ShotDeps } from "../shots"
import { screenApprovals } from "./approved"
import { latestTaskByScreen, loadDesignTasks, loadPipelineState, notesOf, RUNNING_TASK_STATUSES } from "./state"

/** Drift statuses that say a built screen no longer matches its design (guesses, token drift and raw values are reported elsewhere). */
const SCREEN_DRIFT = new Set(["unplanned-call", "binding-without-call", "request-gone"])

/** The screens the scan found code for: a route matched to a design screen (by the scan's own match, else by file and route shape). */
export function screensFoundInCode(model: Pick<DesignModel, "screens">, scan: DesignScan): Set<string> {
  const keys = new Set(model.screens.map((s) => s.key))
  const found = new Set<string>()
  const unset = scan.routes.filter((r) => !r.screenKey || !keys.has(r.screenKey))
  for (const r of scan.routes) if (r.screenKey && keys.has(r.screenKey)) found.add(r.screenKey)
  for (const key of matchRoutesToScreens(unset, model.screens).values()) found.add(key)
  return found
}

/** The drift facts of one screen (a drift subject starts with the screen key, then `:` and the request, or `#` and a state). */
export function screenDrift(drift: readonly ScanDrift[], screenKey: string): ScanDrift[] {
  return drift.filter((d) => SCREEN_DRIFT.has(d.status) && d.probable !== true && (d.subject === screenKey || d.subject.startsWith(`${screenKey}:`)))
}

export interface PipelineInput {
  loaded: LoadedDesign
  projectId: string
  now: number
  /** The model rules' reports (already computed by the caller); code rules come in through the scan's drift. */
  reports: readonly DesignRuleReport[]
  /** Default: the stored scan of the project's main copy. */
  scan?: DesignScan
  sqlite?: KvSqlite
  shots?: ShotDeps
}

/** The verdict of every screen. «Built» needs the scan to have found the screen's code: a project that was never scanned has every screen planned (a `source` in the design may be a plan, not code). */
export function screenVerdicts(input: PipelineInput): Map<string, ScreenBuildVerdict & { view: PipelineScreenView }> {
  const { loaded, projectId, now, sqlite } = input
  const model: DesignModel = { manifest: loaded.manifest, brand: loaded.brand, components: loaded.components, screens: loaded.screens, journeys: loaded.journeys }
  const scan = input.scan ?? loadScan(projectId, sqlite)
  const found = screensFoundInCode(model, scan)
  const claims = new Map(loadClaims(projectId, now, sqlite).filter((c) => claimActive(c, now)).map((c) => [c.key, c.by]))
  const tasks = latestTaskByScreen(loadDesignTasks(projectId, sqlite))
  const state = loadPipelineState(projectId, sqlite)
  const shots = liveShots(projectId, { sqlite, ...input.shots })
  const blocking = flattenFindings(input.reports).filter((f) => f.severity === "block")
  const out = new Map<string, ScreenBuildVerdict & { view: PipelineScreenView }>()
  for (const s of loaded.screens) {
    const path = designFilePath(s.key)
    const content = path ? loaded.files.find((f) => f.path === path)?.content : undefined
    const own = shots.filter((x) => x.screen === s.key)
    const task = tasks.get(s.key)
    const accepted = state.acceptances.find((a) => a.screen === s.key) ?? null
    const verdict = screenBuildStatus({
      sourceFound: found.has(s.key),
      claimed: claims.has(s.key),
      taskRunning: !!task && RUNNING_TASK_STATUSES.has(task.status),
      blocking: blocking.filter((f) => belongsTo(f.where, s.key)).length,
      drift: screenDrift(scan.drift, s.key).length,
      acceptance: accepted,
      screenHash: screenFileHash(content ?? ""),
      shotIds: own.map((x) => x.id),
    })
    const notes = notesOf(state, s.key)
    const thumb = thumbnailShot(own, s.key)
    out.set(s.key, {
      ...verdict,
      view: {
        key: s.key, status: verdict.status, acceptance: verdict.acceptance,
        ...(accepted && verdict.acceptance === "valid" ? { acceptedAt: accepted.at } : {}),
        ...(task ? { task: { id: task.taskId, status: task.status } } : {}),
        shots: own.length, ...(thumb ? { thumbnail: `gora-asset://${thumb.assetId}` } : {}),
        notes: notes.slice(-3), notesTotal: notes.length,
      },
    })
  }
  return out
}

/** The pipeline of the whole design: every screen's view, the counts, and what plan_build could do now at a glance. */
export function computePipeline(input: PipelineInput): PipelineView {
  const verdicts = screenVerdicts(input)
  const screens = input.loaded.screens.map((s) => verdicts.get(s.key)!.view)
  const approvals = screenApprovals(input.loaded, loadApprovals(input.projectId, input.sqlite))
  const buildable = input.loaded.screens.filter((s) => verdicts.get(s.key)!.status === "planned" && approvals.get(s.key) === "approved").length
  return { screens, counts: pipelineCounts(screens.map((s) => s.status)), buildable }
}
