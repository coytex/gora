/** Design versus code: the drift list of the scan. Pure functions over plain data; never throws, never reads files. */
import {
  DESIGN_SCAN_LIMITS, driftId,
  type DriftStatus, type ScanBinding, type ScanDrift, type ScanRoute, type ScanToken,
} from "../../../../shared/design-scan"
import { canonicalEndpointRef, type DesignModel, type DesignScreen } from "../../../../shared/design"
import { tokensOf } from "../../../../shared/design-checks"
import { cssVarNameOfToken } from "../../../../shared/design-css"
import { endpointSuffixMatch } from "../../../../shared/structure"
import type { EndpointFact, RawFact, StateHints } from "./facts"
import { sameColor, COLOR_TOLERANCE } from "./colors"
import { routeScreenKey } from "./keys"
import { appOfScreenKey, matchRoutesToScreens } from "./match"

export interface DriftInput {
  model: DesignModel
  /** `screenKey` is set where a route is matched to a design screen. */
  routes: ScanRoute[]
  tokens: ScanToken[]
  raw: RawFact[]
  bindings: ScanBinding[]
  /** By route id. */
  states: Record<string, StateHints>
  endpoints: EndpointFact[]
  /** False when the server structure has no code snapshot: request-gone is then never reported. */
  endpointsKnown: boolean
  /** App ids found in code. */
  scannedApps: string[]
}

/** Most severe first; the cap cuts from the end. */
const SEVERITY: readonly DriftStatus[] = [
  "request-gone", "binding-without-call", "unplanned-call", "missing-in-code", "token-diverged", "state-not-found", "extra-in-code", "raw-value",
]

const L = DESIGN_SCAN_LIMITS
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + "…" : s)

/** An endpoint key without its unit prefix: `endpoint:orders/GET /x` -> `endpoint:GET /x`. */
const stripUnit = (key: string): string => key.replace(/^endpoint:[a-z0-9][a-z0-9-]*\/(?=[A-Z]+ \/)/, "endpoint:")
export const canonRef = (ref: string): string => stripUnit(canonicalEndpointRef(ref) ?? ref.trim())
export function sameEndpoint(a: string, b: string): boolean {
  const x = stripUnit(a), y = stripUnit(b)
  return x === y || endpointSuffixMatch(x, y) || endpointSuffixMatch(y, x)
}

export interface Ref { key: string; planned: boolean }
/** The endpoints a screen reads and calls. */
export function refsOf(screen: DesignScreen): Ref[] {
  const out: Ref[] = []
  for (const d of screen.data ?? []) out.push({ key: canonRef(d.reads), planned: d.planned === true })
  for (const a of screen.actions ?? []) if (a.calls) out.push({ key: canonRef(a.calls), planned: a.planned === true })
  return out
}
const refsOnly = (refs: Ref[], key: string) => refs.some((r) => sameEndpoint(r.key, key))

const normValue = (v: string): string =>
  v.trim().toLowerCase().replace(/\s*!important$/, "").replace(/\s+/g, " ")
    .replace(/(-?(?:\d+\.\d+|\d+|\.\d+))(rem|px)(?![\w-])/g, (_m, n: string, u: string) => `${Math.round((u === "rem" ? Number(n) * 16 : Number(n)) * 1000) / 1000}px`)

const uncomparable = (v: string): boolean => /var\(|calc\(|env\(|\$\{/.test(v)

function tokenDrift(input: DriftInput, out: ScanDrift[]): void {
  const byName = new Map<string, ScanToken[]>()
  for (const t of input.tokens) { const l = byName.get(t.name) ?? []; l.push(t); byName.set(t.name, l) }
  const sortedTokens = (name: string) => [...(byName.get(name) ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1))
  for (const bt of tokensOf(input.model)) {
    if (bt.alias) continue
    const parts = bt.key.replace(/^token:/, "").split(".")
    const last = parts[parts.length - 1] ?? ""
    const isColor = bt.type === "color"
    // the bare `--primary` form (shadcn style) is only a candidate for a two-part key like token:color.primary: for token:color.text.primary
    // or token:space.4 a bare name would compare unrelated variables
    const names = [cssVarNameOfToken(bt.key), ...(parts.length === 2 ? [`--${last}`, ...(isColor ? [`--color-${last}`] : [])] : [])]
    const candidates: ScanToken[] = []
    for (const n of new Set(names)) candidates.push(...sortedTokens(n))
    const themes: Array<{ theme: "light" | "dark"; want: string | undefined; pick: (t: ScanToken) => string | undefined }> = isColor
      ? [
          { theme: "light", want: bt.themes?.light, pick: (t) => t.values.light ?? t.values.default },
          { theme: "dark", want: bt.themes?.dark, pick: (t) => t.values.dark },
        ]
      : [{ theme: "light", want: bt.value, pick: (t) => t.values.default ?? t.values.light }]
    for (const th of themes) {
      if (!th.want) continue
      for (const t of candidates) {
        const have = th.pick(t)
        if (!have || uncomparable(have)) continue
        let differs: boolean
        if (isColor) {
          // sameColor is false for an unparseable value too: only judge when both sides are colours
          if (!sameColor(th.want, th.want, COLOR_TOLERANCE, { hslTriplet: true }) || !parsesAsColor(have)) continue
          differs = !sameColor(th.want, have, COLOR_TOLERANCE, { hslTriplet: true })
        } else {
          differs = normValue(th.want) !== normValue(have)
        }
        if (!differs) break // a candidate that agrees settles it
        const subject = th.theme === "dark" ? `${bt.key}#dark` : bt.key
        const at = { file: t.source.file, ...(t.source.line ? { line: t.source.line } : {}) }
        const themeLabel = isColor ? ` (${th.theme})` : ""
        push(out, "token-diverged", subject, `Token ${bt.key}${themeLabel} is ${th.want} in the design but ${have} in ${t.name} at ${t.source.file}.`, at)
        break
      }
    }
  }
}

function parsesAsColor(v: string): boolean {
  return sameColor(v, v, COLOR_TOLERANCE, { hslTriplet: true })
}

function push(out: ScanDrift[], status: DriftStatus, subject: string, message: string, where?: { file: string; line?: number }, probable?: boolean): void {
  const w = where && where.file ? { file: clip(where.file, L.path), ...(where.line ? { line: where.line } : {}) } : undefined
  out.push({
    id: driftId(status, clip(subject, L.key), w), status, subject: clip(subject, L.key), message: clip(message, L.text),
    ...(w ? { where: w } : {}), ...(probable ? { probable: true } : {}),
  })
}

export function computeDrift(input: DriftInput): { drift: ScanDrift[]; truncated: boolean } {
  const out: ScanDrift[] = []
  try {
    run(input, out)
  } catch { /* keep what was found */ }
  const seen = new Set<string>()
  const rank = (s: DriftStatus) => SEVERITY.indexOf(s)
  const items = out
    .filter((d) => (seen.has(d.id) ? false : (seen.add(d.id), true)))
    .sort((a, b) => rank(a.status) - rank(b.status) || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const truncated = items.length > L.drift
  return { drift: truncated ? items.slice(0, L.drift) : items, truncated }
}

function run(input: DriftInput, out: ScanDrift[]): void {
  const screens = input.model.screens ?? []
  const screenByKey = new Map(screens.map((s) => [s.key, s]))
  // Trust a screenKey the caller set; fill the rest by matching.
  const matched = matchRoutesToScreens(input.routes.filter((r) => !r.screenKey || !screenByKey.has(r.screenKey)), screens)
  const screenOfRoute = new Map<string, string>()
  for (const r of input.routes) {
    const k = r.screenKey && screenByKey.has(r.screenKey) ? r.screenKey : matched.get(r.id)
    if (k) screenOfRoute.set(r.id, k)
  }
  const routeOfScreen = new Map<string, ScanRoute>()
  for (const r of [...input.routes].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const k = screenOfRoute.get(r.id)
    if (k && !routeOfScreen.has(k)) routeOfScreen.set(k, r)
  }
  const scanned = new Set(input.scannedApps)
  const appsWithDesign = new Set(screens.map((s) => appOfScreenKey(s.key)))

  // missing-in-code
  for (const s of screens) {
    if (routeOfScreen.has(s.key) || !scanned.has(appOfScreenKey(s.key))) continue
    push(out, "missing-in-code", s.key, `Screen ${s.key} (route ${s.route}) is in the design but no route of app ${appOfScreenKey(s.key)} matches it in the code.`, s.source?.file ? { file: s.source.file } : undefined)
  }

  // extra-in-code
  for (const r of input.routes) {
    if (screenOfRoute.has(r.id) || r.confidence === "low" || !appsWithDesign.has(r.app)) continue
    push(out, "extra-in-code", routeScreenKey(r.app, r.route), `Route ${r.route} of app ${r.app} (${r.file}) is in the code but has no screen in the design.`, { file: r.file })
  }

  tokenDrift(input, out)

  // raw-value
  for (const f of input.raw) {
    const n = f.colors + f.sizes + f.spacing
    if (n <= 0) continue
    push(out, "raw-value", f.file, `${f.file} has ${f.colors} literal colours, ${f.sizes} literal sizes and ${f.spacing} literal spacing values outside tokens.`, { file: f.file, ...(f.lines[0] ? { line: f.lines[0] } : {}) })
  }

  // state-not-found
  for (const [key, r] of routeOfScreen) {
    const s = screenByKey.get(key)
    const hints = input.states[r.id]
    if (!s || !hints || !r.file || r.confidence === "low") continue
    for (const st of s.states) {
      if (st.notNeeded !== undefined || (st.id !== "loading" && st.id !== "empty" && st.id !== "error")) continue
      if (hints[st.id]?.found !== false) continue
      push(out, "state-not-found", `${key}#${st.id}`, `Screen ${key} describes a ${st.id} state but no sign of it was found in ${r.file} (a guess: it may be built another way).`, { file: r.file }, true)
    }
  }

  // unplanned-call: only for calls in the screen's own files. A call in a file shared with other screens (a central api module)
  // is reached from every screen that imports the file, so it says nothing about this one; those are counted in the bindings only.
  for (const b of input.bindings) {
    const s = screenByKey.get(b.screen)
    const route = routeOfScreen.get(b.screen)
    if (!s || !route) continue
    if (route.files?.length && !route.files.includes(b.file)) continue
    if (refsOnly(refsOf(s), b.endpoint)) continue
    const gone = b.unmatched > 0 ? " The request is also missing from the server structure." : ""
    push(out, "unplanned-call", `${b.screen}:${b.endpoint}`, `${b.file}:${b.line} calls ${b.endpoint} for screen ${b.screen}, but the design does not list that request.${gone}`, { file: b.file, line: b.line })
  }

  // binding-without-call
  for (const [key, r] of routeOfScreen) {
    const s = screenByKey.get(key)
    if (!s || r.confidence === "low") continue
    const reached = input.bindings.filter((b) => b.screen === key)
    for (const ref of refsOf(s)) {
      if (ref.planned || reached.some((b) => sameEndpoint(ref.key, b.endpoint))) continue
      push(out, "binding-without-call", `${key}:${ref.key}`, `Screen ${key} uses ${ref.key} in the design but ${r.file} has no call to it.`, { file: r.file })
    }
  }

  // request-gone
  if (input.endpointsKnown) {
    const live = input.endpoints.filter((e) => e.inCode || e.approved)
    for (const s of screens) {
      for (const ref of refsOf(s)) {
        if (ref.planned || live.some((e) => sameEndpoint(ref.key, e.key))) continue
        push(out, "request-gone", `${s.key}:${ref.key}`, `Screen ${s.key} uses ${ref.key} but the server has no such request in code and none is approved in the plan.`)
      }
    }
  }
}
