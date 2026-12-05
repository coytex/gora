/** What the tool's `get` and the tab's `design.get` show: the loaded design with stage statuses, claims and gaps. No file text. */
import { claimActive, type ApprovalStage, type DesignClaim } from "../../../shared/design"
import type { KvSqlite } from "../db/kv"
import { buildDesignOverview } from "../../../shared/design-checks"
import type { DesignOverview } from "../../../shared/design-findings"
import type { PipelineView } from "../../../shared/design-pipeline"
import { blockingCount, modelOf, runDesignChecks } from "./checks"
import { loadApprovals, loadClaims } from "./profile-store"
import { computePipeline } from "./pipeline/status"
import { stageStates, type StageState } from "./approval"
import { readDesignModel, type DesignGap, type LoadedDesign } from "./store"

export interface DesignSnapshot {
  exists: boolean
  stages: Record<ApprovalStage, StageState>
  /** `brandOptions` is the number of entries in the brand history (`brand.options/`), not alternatives to choose from. */
  counts: { screens: number; components: number; journeys: number; tokens: number; brandOptions: number; gaps: number }
  /** Blocking violations of the model rules. */
  blocking: number
  gaps: DesignGap[]
  claims: DesignClaim[]
  /** What the tab lists: brand, components, screens with state dots, journeys and the findings (no file text). */
  overview: DesignOverview
  /** The layout pipeline: every screen's build status (planned, in progress, built, drifted, accepted), shots, acceptance and notes. */
  pipeline: PipelineView
}

export function snapshotOf(loaded: LoadedDesign, projectId: string, now: number, sqlite?: KvSqlite): DesignSnapshot {
  const tokens = (loaded.brand?.tokens.length ?? 0) + (loaded.brand?.overrides ?? []).reduce((n, o) => n + o.tokens.length, 0)
  const reports = runDesignChecks(loaded)
  const claims = loadClaims(projectId, now, sqlite).filter((c) => claimActive(c, now))
  return {
    exists: loaded.exists,
    stages: stageStates(loaded, loadApprovals(projectId, sqlite)),
    counts: {
      screens: loaded.screens.length, components: loaded.components.length, journeys: loaded.journeys.length, tokens,
      brandOptions: loaded.brandOptions.length, gaps: loaded.gaps.length,
    },
    blocking: blockingCount(reports),
    gaps: loaded.gaps,
    claims,
    overview: buildDesignOverview(modelOf(loaded), reports, { claimedBy: new Map(claims.map((c) => [c.key, c.by])) }),
    pipeline: computePipeline({ loaded, projectId, now, reports, sqlite }),
  }
}

export async function buildDesignSnapshot(input: { projectId: string; root: string; now?: number; sqlite?: KvSqlite }): Promise<{ loaded: LoadedDesign; snapshot: DesignSnapshot }> {
  const now = input.now ?? Date.now()
  const loaded = await readDesignModel(input.root)
  return { loaded, snapshot: snapshotOf(loaded, input.projectId, now, input.sqlite) }
}
