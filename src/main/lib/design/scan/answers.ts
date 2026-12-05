/** What the `refresh` and `extract` actions of the design tool answer: compact, honest about truncation, data kept under `data`. */
import { driftCounts, type DesignScan, type ScanDrift } from "../../../../shared/design-scan"
import type { ExtractPlan } from "./extract"

const TOP_DRIFT = 15

const compactDrift = (d: ScanDrift) => ({
  status: d.status, subject: d.subject, message: d.message,
  ...(d.where ? { where: d.where } : {}), ...(d.probable ? { probable: true } : {}),
})

/** The answer of `refresh`: counts, the drift by status and its most severe items. File names and messages come from the project, so they sit under `data`. */
export function refreshAnswer(scan: DesignScan, reused: boolean): { summary: Record<string, unknown>; data: Record<string, unknown> } {
  const byStatus = Object.fromEntries(Object.entries(driftCounts(scan)).filter(([, n]) => n > 0))
  const coverage = scan.coverage
  const found = scan.routes.filter((r) => !r.screenKey).length
  return {
    summary: {
      scannedAt: scan.scannedAt, branch: scan.branch, reused, stacks: scan.stacks,
      counts: {
        routes: scan.routes.length, routesNotInDesign: found, tokens: scan.tokens.length, components: scan.components.length,
        filesWithRawValues: scan.rawValues.length, ...(coverage ? { calls: coverage.calls } : {}),
      },
      drift: { total: scan.drift.length, byStatus },
      ...(coverage ? {
        coverage: {
          filesScanned: coverage.filesScanned, filesSkipped: coverage.filesSkipped, truncated: coverage.truncated,
          ignoredNextFiles: coverage.ignored, durationMs: coverage.durationMs,
        },
      } : {}),
      ...(scan.stacks.length === 0 ? { warning: "No Next, react-router or Tailwind 4 app was recognised in this working copy; the lists are empty because nothing was read, not because the code has none." } : {}), // i18n-ignore: instructions for the model
    },
    data: {
      items: scan.drift.slice(0, TOP_DRIFT).map(compactDrift),
      ...(scan.drift.length > TOP_DRIFT ? { moreDrift: scan.drift.length - TOP_DRIFT } : {}),
      ...(coverage?.reasons.length ? { notes: coverage.reasons } : {}),
    },
  }
}

/** The answer of `extract`: what was found (status «найдено» = found), what was written, skipped, or the stop-and-ask. */
export function extractAnswer(plan: ExtractPlan, written?: { written: { key: string; path: string }[]; skipped: { key: string; reason: string }[] }): { summary: Record<string, unknown>; data: Record<string, unknown> } {
  const list = (f: ExtractPlan["found"]["screens"]) => ({ count: f.items.length + (f.more ?? 0), items: f.items.slice(0, 40), ...(f.items.length > 40 || f.more ? { more: Math.max(0, f.items.length - 40) + (f.more ?? 0) } : {}) })
  return {
    summary: {
      statusLabel: "найдено", // i18n-ignore: the owner's word for a found item
      written: written !== undefined,
      counts: { screens: plan.found.screens.items.length + (plan.found.screens.more ?? 0), tokens: plan.found.tokens.items.length + (plan.found.tokens.more ?? 0), components: plan.found.components.items.length + (plan.found.components.more ?? 0) },
      drafts: plan.drafts.length,
      ...(plan.stopAndAsk ? { stopAndAsk: true } : {}),
    },
    data: {
      found: { screens: list(plan.found.screens), tokens: list(plan.found.tokens), components: list(plan.found.components) },
      drafts: plan.drafts.slice(0, 60).map((d) => ({ kind: d.kind, key: d.key, summary: d.summary })),
      ...(written ? { written: written.written.slice(0, 80), skippedAtWrite: written.skipped.slice(0, 40) } : {}),
      skipped: plan.skipped.slice(0, 60),
      ...(plan.unmapped.length ? { unmapped: { count: plan.unmapped.length, items: plan.unmapped.slice(0, 20) } } : {}),
      ...(plan.stopAndAsk ? { stopAndAsk: plan.stopAndAsk } : {}),
    },
  }
}
