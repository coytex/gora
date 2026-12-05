/**
 * The report shapes of the design checks, shared by the model checks (design-checks.ts), the code lint and CSS inventory
 * (design-lint.ts, design-css.ts), the `design` tool, the closing hook and the Схема (Blueprint) tab.
 * Plain types and two tiny pure helpers, no logic of any rule.
 */
import type { ApprovalStage, DesignCheckId, ScreenStateId, Severity } from "./design"

/** One thing a rule found: where, what, and how to fix it. */
export interface DesignViolation {
  /** The entity the violation is on (a screen, an action, a component, a token, a journey) or `file[:line]` for code. */
  where: string
  message: string
  fix: string
}

/** The result of one rule: its effective severity (the manifest's override applied) and what it found. */
export interface DesignRuleReport {
  id: DesignCheckId
  severity: Severity
  title: string
  violations: DesignViolation[]
}

/** A violation with its rule and severity, flat: the form the tab and the closing hook list. */
export interface DesignFinding extends DesignViolation {
  rule: DesignCheckId
  severity: Exclude<Severity, "off">
}

export const flattenFindings = (reports: readonly DesignRuleReport[]): DesignFinding[] =>
  reports.flatMap((r) => (r.severity === "off" ? [] : r.violations.map((v) => ({ rule: r.id, severity: r.severity as DesignFinding["severity"], ...v }))))

/** How many violations are of a rule whose severity blocks. */
export const blockingCount = (reports: readonly DesignRuleReport[]): number =>
  reports.filter((r) => r.severity === "block").reduce((n, r) => n + r.violations.length, 0)

// ---- what the tab shows (built by buildDesignOverview in design-checks.ts) ----
export type StateDotStatus = "described" | "notNeeded" | "missing"

export interface DesignOverviewScreen {
  key: string
  name: string
  route: string
  app: string
  /** One dot per required state, in the order of SCREEN_STATES. */
  states: { id: ScreenStateId; status: StateDotStatus }[]
  actions: { total: number; bound: number }
  /** The screen has code (`source`); a screen without it is "not built". */
  built: boolean
  claimedBy?: string
  blocking: number
  warnings: number
}
export interface DesignOverviewComponent { key: string; name: string; states: number; missing: string[] }
export interface DesignOverviewJourney { key: string; name: string; steps: number; successEnd: string; ok: boolean }
export interface DesignOverview {
  brand: { present: boolean; summary?: string; mood?: string; tokens: number; typeSteps: number; rules: number; prohibitions: number; blocking: number }
  components: DesignOverviewComponent[]
  screens: DesignOverviewScreen[]
  journeys: DesignOverviewJourney[]
  /** The findings of the model checks, blocking first, capped at `findingsCap`. */
  findings: DesignFinding[]
  findingsTotal: { block: number; warn: number; hint: number }
  findingsCap: number
  /** Screens without code. */
  unbuilt: number
}
export type { ApprovalStage }
