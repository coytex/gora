/**
 * The stage 3 rules that need code: pure functions over the stored scan, the design model, the server's requests and the claims.
 * The scan is a derived record (src/shared/design-scan.ts); nothing here reads a file except `lintScreens`, which reads only the
 * files of the screens it is asked about (the claimed ones), under a size cap.
 *
 * Scope rules (doc section 6): a rule that blocks only blocks in the files of a CLAIMED screen; elsewhere it is a warning, so old debt
 * never stops new work. Findings are attributed to the screen (`where` is the screen or action key, the file and line are in the message)
 * so the closing gate and `check <screen>` can pick them up with the same key logic as the schema rules.
 */
import { readFile } from "node:fs/promises"
import { isAbsolute, join, normalize } from "node:path"
import { actionKey, DESIGN_CHECKS, effectiveSeverity, type DesignCheckId, type DesignModel, type DesignScreen, type Severity } from "../../../../shared/design"
import { belongsTo } from "../../../../shared/design-checks"
import { checkCssTokens } from "../../../../shared/design-css"
import type { DesignRuleReport, DesignViolation } from "../../../../shared/design-findings"
import { lintDesignCode, type LintResult } from "../../../../shared/design-lint"
import type { DesignScan, ScanRoute } from "../../../../shared/design-scan"
import { canonRef, computeDrift, refsOf, sameEndpoint } from "./drift"
import type { EndpointFact, RawFact } from "./facts"
import { routeScreenKey } from "./keys"
import { matchRoutesToScreens } from "./match"

/** A screenshot the owner or an agent attached to a state of a screen (stored by `attach_shot`). */
export interface ShotRef { screen: string; state: string }

export interface CodeChecksInput {
  model: DesignModel
  scan: DesignScan
  endpoints: readonly EndpointFact[]
  /** False when the server structure has no code snapshot. */
  endpointsKnown: boolean
  /** Screen keys under an active claim. */
  claimed: ReadonlySet<string>
  /** The attached screenshots; null or absent = none attached. */
  shots?: readonly ShotRef[] | null
  /** Keep only the violations of this entity (a screen with its actions). */
  only?: string
}

const titleOf = (id: DesignCheckId) => DESIGN_CHECKS.find((c) => c.id === id)!.title
const VIOLATION_CAP = 200
/** Hairline of the "what is shown" lists: the report builder in the tool shows 40 per rule. */
const noText = (s: string) => s.replace(/\s+/g, " ").trim()

const scanKeyOfRoute = (r: ScanRoute): string => r.screenKey ?? routeScreenKey(r.app, r.route)

interface Matched { screen: DesignScreen; route: ScanRoute }

/** The design's screens paired with the scan's routes, freshly (the stored screenKey is as of scan time). */
function pairs(model: DesignModel, scan: DesignScan): Matched[] {
  const byRoute = matchRoutesToScreens(scan.routes, model.screens)
  const screens = new Map(model.screens.map((s) => [s.key, s]))
  const out: Matched[] = []
  for (const r of scan.routes) {
    const key = byRoute.get(r.id)
    const screen = key ? screens.get(key) : undefined
    if (screen) out.push({ screen, route: r })
  }
  return out
}

const report = (id: DesignCheckId, severity: Severity, violations: DesignViolation[]): DesignRuleReport => ({ id, severity, title: titleOf(id), violations: violations.slice(0, VIOLATION_CAP) })

/** Downgrade a blocking rule to a warning outside the claimed screens. */
const outside = (sev: Severity): Severity => (sev === "block" ? "warn" : sev)

export function runCodeChecks(input: CodeChecksInput): DesignRuleReport[] {
  const { model, scan } = input
  const keep = (v: DesignViolation) => !input.only || belongsTo(v.where, input.only)
  const reports: DesignRuleReport[] = []
  const matched = pairs(model, scan)
  const routeOf = new Map(matched.map((m) => [m.screen.key, m.route]))
  const rawByFile = new Map(scan.rawValues.map((r) => [r.file, r]))
  const rawLine = new Map<string, number>()
  for (const d of scan.drift) if (d.status === "raw-value" && d.where?.line) rawLine.set(d.subject, d.where.line)

  // ---- binding.exists ----
  const bindSev = effectiveSeverity("binding.exists", model.manifest)
  if (bindSev !== "off") {
    const v: DesignViolation[] = []
    const live = input.endpoints.filter((e) => e.inCode || e.approved)
    // with no code snapshot and no approved plan nothing can be judged: the rule stays silent rather than blocking everything
    if (input.endpointsKnown || live.length > 0) {
      for (const s of model.screens) {
        const refs: { where: string; ref: string; planned: boolean }[] = [
          ...s.data.map((d) => ({ where: s.key, ref: d.reads, planned: d.planned === true })),
          ...s.actions.filter((a) => a.calls).map((a) => ({ where: actionKey(s.key, a.id), ref: a.calls!, planned: a.planned === true })),
        ]
        for (const r of refs) {
          if (live.some((e) => sameEndpoint(canonRef(r.ref), e.key))) continue
          v.push({
            where: r.where,
            message: `${r.where} is bound to ${r.ref}, which is in neither the code nor the approved server plan${r.planned ? " (it is marked planned)" : ""}`,
            fix: "Build the request (structure propose_plan, then the owner approves it) or bind the action to a request that exists (design bind).",
          })
        }
      }
    }
    reports.push(report("binding.exists", bindSev, v.filter(keep)))
  }

  // ---- code.raw-values: block in the files of a claimed screen, warn elsewhere ----
  const rawSev = effectiveSeverity("code.raw-values", model.manifest)
  if (rawSev !== "off") {
    const inClaimed: DesignViolation[] = []
    const elsewhere: DesignViolation[] = []
    for (const m of matched) {
      const files = m.route.files?.length ? m.route.files : [m.route.file]
      for (const f of files) {
        const raw: Pick<RawFact, "colors" | "sizes" | "spacing"> | undefined = rawByFile.get(f)
        if (!raw || raw.colors + raw.sizes + raw.spacing <= 0) continue
        const line = rawLine.get(f)
        const v: DesignViolation = {
          where: m.screen.key,
          message: `${f}${line ? `:${line}` : ""}: ${raw.colors} colour, ${raw.sizes} size and ${raw.spacing} spacing literals outside tokens`,
          fix: "Replace literal colours, pixel sizes and spacing with the brand tokens (var(--token) or the token's class).",
        }
        ;(input.claimed.has(m.screen.key) ? inClaimed : elsewhere).push(v)
      }
    }
    reports.push(report("code.raw-values", rawSev, inClaimed.filter(keep)))
    const rest = elsewhere.filter(keep)
    if (rest.length && outside(rawSev) !== rawSev) reports.push(report("code.raw-values", outside(rawSev), rest))
    else if (rest.length) reports[reports.length - 1]!.violations.push(...rest)
  }

  // ---- code.unplanned-calls: block for calls in the screen's own files, warn for calls in shared files ----
  const callSev = effectiveSeverity("code.unplanned-calls", model.manifest)
  if (callSev !== "off") {
    const own: DesignViolation[] = []
    const shared: DesignViolation[] = []
    const seen = new Set<string>()
    for (const m of matched) {
      const key = scanKeyOfRoute(m.route)
      const refs = refsOf(m.screen)
      const ownFiles = new Set(m.route.files?.length ? m.route.files : [m.route.file])
      for (const b of scan.bindings) {
        if (b.screen !== key || refs.some((r) => sameEndpoint(r.key, b.endpoint))) continue
        const id = `${m.screen.key}|${b.endpoint}|${b.file}|${b.line}`
        if (seen.has(id)) continue
        seen.add(id)
        const v: DesignViolation = {
          where: m.screen.key,
          message: `${b.file}:${b.line} calls ${b.endpoint}${b.unmatched > 0 ? " (not a request of the server structure)" : ""}, which is not in the schema of ${m.screen.key}`,
          fix: "Add the request to the screen (set_screen data or an action, then bind), or remove the call if the screen should not make it.",
        }
        ;(ownFiles.has(b.file) ? own : shared).push(v)
      }
    }
    reports.push(report("code.unplanned-calls", callSev, own.filter(keep)))
    const rest = shared.filter(keep)
    if (rest.length && outside(callSev) !== callSev) reports.push(report("code.unplanned-calls", outside(callSev), rest))
    else if (rest.length) reports[reports.length - 1]!.violations.push(...rest)
  }

  // ---- css.token-drift: the brand's tokens against the CSS values, from the stored token list ----
  const driftSev = effectiveSeverity("css.token-drift", model.manifest)
  if (driftSev !== "off") {
    const drift = computeDrift({
      model, routes: scan.routes, tokens: scan.tokens, raw: [], bindings: [], states: {}, endpoints: [...input.endpoints], endpointsKnown: false, scannedApps: [],
    }).drift.filter((d) => d.status === "token-diverged")
    reports.push(report("css.token-drift", driftSev, drift.map((d) => ({
      where: d.subject.replace(/#dark$/, ""),
      message: `${noText(d.message)}${d.where ? ` (${d.where.file}${d.where.line ? `:${d.where.line}` : ""})` : ""}`,
      fix: "Make the CSS value and the brand token agree: change the CSS token scope, or change the brand token if the CSS is the intended value.",
    })).filter(keep)))
  }

  // ---- shots.coverage ----
  const shotSev = effectiveSeverity("shots.coverage", model.manifest)
  if (shotSev !== "off") {
    const have = new Set((input.shots ?? []).map((s) => `${s.screen}#${s.state}`))
    const v: DesignViolation[] = []
    for (const s of model.screens) {
      if (!s.source && !routeOf.has(s.key)) continue
      const missing = s.states.filter((st) => st.notNeeded === undefined && !have.has(`${s.key}#${st.id}`)).map((st) => st.id)
      if (missing.length) {
        v.push({
          where: s.key,
          message: `${s.key} has no screenshot for ${missing.length === 1 ? "state" : "states"} ${missing.join(", ")}`,
          fix: "Open each state in the preview and attach a screenshot (design attach_shot).",
        })
      }
    }
    reports.push(report("shots.coverage", shotSev, v.filter(keep)))
  }
  return reports
}

// ---- anti-slop lint over the files of the screens a task claims ----
const MAX_LINT_FILES = 60
const MAX_LINT_BYTES = 200_000

const safeRel = (rel: string): boolean => !!rel && !isAbsolute(rel) && !normalize(rel).split(/[\\/]/).includes("..")

/**
 * The lint rules (src/shared/design-lint.ts) over the files of the given screens, one screen at a time (the accent-overuse rule counts
 * per screen). Findings are attributed to the screen; the file and line are in the message. Reads only those files, capped in number and size.
 */
export async function lintScreens(root: string, model: DesignModel, scan: DesignScan, screenKeys: readonly string[], claimed: ReadonlySet<string> = new Set(screenKeys)): Promise<DesignRuleReport[]> {
  const byRule = new Map<string, DesignRuleReport>()
  const matched = pairs(model, scan)
  const accentNames = ["accent", ...model.brand?.tokens.filter((t) => t.role === "accent").map((t) => t.key.split(".").pop()!) ?? []]
  for (const key of new Set(screenKeys)) {
    const m = matched.find((x) => x.screen.key === key)
    if (!m) continue
    const files = (m.route.files?.length ? m.route.files : [m.route.file]).filter(safeRel).slice(0, MAX_LINT_FILES)
    const loaded: { path: string; content: string }[] = []
    for (const f of files) {
      try { loaded.push({ path: f, content: (await readFile(join(root, f), "utf8")).slice(0, MAX_LINT_BYTES) }) } catch { /* vanished or unreadable: skipped */ }
    }
    if (!loaded.length) continue
    let results: LintResult[] = []
    try { results = lintDesignCode(loaded, { stage: 3, manifest: model.manifest, accentNames }) } catch { continue }
    for (const r of results) {
      // like the other rules: a blocking finding blocks only in the files of a claimed screen
      const severity = claimed.has(key) ? (r.severity as Severity) : outside(r.severity as Severity)
      const slot = `${r.rule}|${severity}`
      const rep = byRule.get(slot) ?? { id: r.rule, severity, title: titleOf(r.rule), violations: [] }
      rep.violations.push({ where: key, message: `${r.where}: ${noText(r.message)}`, fix: r.fix })
      byRule.set(slot, rep)
    }
  }
  return [...byRule.values()]
}

// ---- CSS variables used but declared nowhere (checkCssTokens over the project's stylesheets) ----
const MAX_STYLE_FILES = 300
const MAX_STYLE_BYTES = 6_000_000
/** Variables a library defines at runtime: referenced in project CSS, declared in no project file. */
const LIBRARY_VARS = /^--(tw-|radix-|cmdk-|vaul-|sonner-|rsbs-|swiper-|embla-)/

/**
 * `var(--x)` references that no stylesheet declares and that are not a brand token: an undeclared reference silently drops the rule.
 * Runs `checkCssTokens` (src/shared/design-css.ts) over the stylesheets and keeps its undeclared findings, as warnings on a code place
 * (they belong to no screen, so they never block a task). Drift of declared values is judged by `runCodeChecks`, in OKLab.
 */
export async function undeclaredTokenReports(root: string, model: DesignModel, styleFiles: readonly string[]): Promise<DesignRuleReport[]> {
  const severity = effectiveSeverity("css.token-drift", model.manifest)
  if (severity === "off") return []
  // a variable declared in a stylesheet that was not read would read as "declared nowhere": with more than the cap, say nothing
  const candidates = styleFiles.filter(safeRel)
  if (candidates.length > MAX_STYLE_FILES) return []
  const files: { path: string; content: string }[] = []
  let bytes = 0
  for (const f of candidates) {
    try {
      const content = (await readFile(join(root, f), "utf8")).slice(0, MAX_LINT_BYTES)
      bytes += content.length
      if (bytes > MAX_STYLE_BYTES) return []
      files.push({ path: f, content })
    } catch { /* vanished or unreadable: skipped */ }
  }
  if (!files.length) return []
  const brandTokens = (model.brand?.tokens ?? []).map((t) => ({ key: t.key, type: t.type, ...(t.value !== undefined ? { value: t.value } : {}), ...(t.themes ? { themes: t.themes } : {}) }))
  const result = checkCssTokens(files, brandTokens, { manifest: model.manifest })
  const violations = result.findings
    .filter((f) => f.rule === "css.token-drift" && f.message.includes("undeclared token"))
    .filter((f) => !LIBRARY_VARS.test(/var\((--[\w-]+)\)/.exec(f.message)?.[1] ?? ""))
    .map((f) => ({ where: f.where, message: noText(f.message), fix: f.fix }))
  return violations.length ? [report("css.token-drift", severity, violations)] : []
}
