/**
 * The rule checks of the design model, schema stages 1 (brand) and 2 (UX schema): pure functions over a loaded `DesignModel`.
 * One function per rule of `DESIGN_CHECKS`; `runModelChecks` runs them with the manifest's strictness (design.json) and returns one
 * report per rule. The code-level rules of stage 3 (anti-slop lint, CSS inventory) live in design-lint.ts / design-css.ts and are
 * never applied here: a schema has no markup to lint.
 *
 * Every violation says where it is, what is wrong and how to fix it. Heuristic rules (the wording of an error state) only warn.
 */
import {
  actionKey, COMPONENT_STATES, DESIGN_CHECKS, deriveLinks, designNodeKeys, effectiveSeverity, missingScreenStates, parseDesignKey, parseOklch,
  screenOfKey, stateCovered, SCREEN_STATES, unreachableScreens,
  type DesignCheckId, type DesignComponent, type DesignModel, type DesignScreen, type DesignState, type DesignToken, type DesignLink, type ScreenAction,
} from "./design"
import { checkAccentDefault, checkBrandComplete, checkBrandEffects, checkBrandGeneric, checkBrandRationale, checkRationaleQuality } from "./design-brand-rules"
import {
  blockingCount, flattenFindings, type DesignOverview, type DesignOverviewScreen, type DesignRuleReport, type DesignViolation, type StateDotStatus,
} from "./design-findings"

export { blockingCount, flattenFindings }
export type { DesignRuleReport, DesignViolation }

// ---- colour maths (WCAG 2.x relative luminance) ----
type Rgb = [number, number, number]

/** `#rgb`, `#rrggbb` or `#rrggbbaa` as 0-255 channels (alpha ignored); null when it is not a hex colour. */
export function hexToRgb(hex: string): Rgb | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim())
  if (!m) return null
  let h = m[1]!
  if (h.length <= 4) h = [...h].map((c) => c + c).join("")
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

const linear = (c: number): number => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
export const luminance = ([r, g, b]: Rgb): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a), lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** An OKLch colour string as sRGB channels (out-of-gamut values are clamped); null when it does not parse. */
export function oklchToRgb(raw: string): Rgb | null {
  const p = parseOklch(raw)
  if (!p) return null
  const a = p.c * Math.cos((p.h * Math.PI) / 180), b = p.c * Math.sin((p.h * Math.PI) / 180)
  const l_ = p.l + 0.3963377774 * a + 0.2158037573 * b, m_ = p.l - 0.1055613458 * a - 0.0638541728 * b, s_ = p.l - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
  const gamma = (v: number) => { const c = Math.min(1, Math.max(0, v)); return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)) }
  return [gamma(lin[0]!), gamma(lin[1]!), gamma(lin[2]!)]
}

export const CONTRAST_MIN = 4.5
/** More distinct type sizes than this is a scale that is not one. */
export const TYPE_SIZE_MAX = 8

// ---- tokens: alias resolution ----
type ColorTheme = { light: string; dark: string }

/** The tokens of the brand, with one app's overrides laid over them (the base brand when `app` is absent). */
export function tokensOf(model: Pick<DesignModel, "brand">, app?: string): DesignToken[] {
  const base = model.brand?.tokens ?? []
  const over = app ? model.brand?.overrides?.find((o) => o.app === app)?.tokens ?? [] : []
  if (!over.length) return [...base]
  const keys = new Set(over.map((t) => t.key))
  return [...base.filter((t) => !keys.has(t.key)), ...over]
}

/** The token a slot token stands for, following aliases (cycle-safe, at most 8 hops); the token itself when it has no alias. null when the chain is broken. */
export function resolveToken(tokens: readonly DesignToken[], token: DesignToken): DesignToken | null {
  const byKey = new Map(tokens.map((t) => [t.key, t]))
  let cur: DesignToken | undefined = token
  for (let i = 0; i < 8 && cur; i++) {
    if (!cur.alias) return cur
    cur = byKey.get(cur.alias)
  }
  return null
}

const colorThemes = (tokens: readonly DesignToken[], t: DesignToken): ColorTheme | null => {
  const r = resolveToken(tokens, t)
  return r?.type === "color" && r.themes ? r.themes : null
}

const THEME_IDS = ["light", "dark"] as const

// ---- rule: links.dangling ----
const RELATION_PHRASE: Record<DesignLink["relation"], string> = {
  uses: "uses", contains: "contains", navigates: "leads to", reads: "reads", calls: "calls", steps: "has the step", implements: "implements", aliases: "is an alias of",
}
/** Links whose target is a design node that does not exist. Endpoints and processes belong to the server layer and are not judged here. */
export function checkLinks(model: DesignModel): DesignViolation[] {
  const nodes = designNodeKeys(model)
  return deriveLinks(model)
    .filter((l) => {
      const kind = parseDesignKey(l.to)?.kind
      return kind !== "endpoint" && kind !== "process" && !nodes.has(l.to)
    })
    .map((l) => ({
      where: l.from,
      message: `${l.from} ${RELATION_PHRASE[l.relation]} ${l.to}, which does not exist${l.via ? ` (via ${l.via})` : ""}`,
      fix: `create ${l.to}, or point ${l.via ?? l.from} at an existing node`,
    }))
}

// ---- rule: brand.contrast ----
/** Text roles and the surfaces they sit on. */
const CONTRAST_PAIRS: readonly { fg: string; bg: string }[] = [
  { fg: "text", bg: "background" }, { fg: "text", bg: "surface" },
  { fg: "text-muted", bg: "background" }, { fg: "text-muted", bg: "surface" },
  { fg: "accent-text", bg: "accent" },
]

export function checkContrast(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  const apps = [undefined, ...(model.brand?.overrides ?? []).map((o) => o.app)]
  for (const app of apps) {
    const tokens = tokensOf(model, app)
    const own = new Set(app ? (model.brand?.overrides?.find((o) => o.app === app)?.tokens ?? []).map((t) => t.key) : [])
    const byRole = (role: string) => tokens.filter((t) => t.type === "color" && t.role === role)
    for (const pair of CONTRAST_PAIRS) {
      for (const fg of byRole(pair.fg)) {
        for (const bg of byRole(pair.bg)) {
          // An override only judges the pairs it changed; the base brand judged the rest.
          if (app && !own.has(fg.key) && !own.has(bg.key)) continue
          const f = colorThemes(tokens, fg), b = colorThemes(tokens, bg)
          if (!f || !b) continue
          for (const theme of THEME_IDS) {
            const fa = hexToRgb(f[theme]), ba = hexToRgb(b[theme])
            if (!fa || !ba) continue
            const ratio = contrastRatio(fa, ba)
            if (ratio < CONTRAST_MIN) {
              out.push({
                where: fg.key,
                message: `${fg.key} on ${bg.key} has contrast ${ratio.toFixed(2)} in the ${theme} theme (${f[theme]} on ${b[theme]}); the minimum is ${CONTRAST_MIN}${app ? ` (app ${app})` : ""}`,
                fix: `change the ${theme} value of ${fg.key} or ${bg.key} until the ratio is at least ${CONTRAST_MIN}`,
              })
            }
          }
        }
      }
    }
  }
  // The direction's six colours, when the brand carries them (OKLch).
  const b = model.brand
  for (const [label, palette] of [["light", b?.palette], ["dark", b?.paletteDark]] as const) {
    if (!palette) continue
    for (const fgKey of ["fg", "muted"] as const) {
      const fg = oklchToRgb(palette[fgKey]), bg = oklchToRgb(palette.bg)
      if (!fg || !bg) continue
      const ratio = contrastRatio(fg, bg)
      if (ratio < CONTRAST_MIN) {
        out.push({
          where: "brand",
          message: `The ${label} palette: ${fgKey} on bg has contrast ${ratio.toFixed(2)}; the minimum is ${CONTRAST_MIN}`,
          fix: `${fgKey === "fg" ? "make fg darker or lighter against bg" : "move muted away from bg"} in the ${label} palette until the ratio is at least ${CONTRAST_MIN}`,
        })
      }
    }
  }
  return out
}

// ---- rule: brand.accent ----
export function checkAccent(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  const brand = model.brand
  if (!brand) return out
  for (const app of [undefined, ...(brand.overrides ?? []).map((o) => o.app)]) {
    const tokens = tokensOf(model, app)
    const distinct = new Map<string, string>()
    for (const t of tokens) {
      if (t.type !== "color" || t.role !== "accent") continue
      const th = colorThemes(tokens, t)
      if (th) distinct.set(`${th.light.toLowerCase()}|${th.dark.toLowerCase()}`, t.key)
    }
    if (distinct.size > 1) {
      out.push({
        where: [...distinct.values()][0]!,
        message: `${distinct.size} different accent colours (${[...distinct.values()].join(", ")})${app ? ` in app ${app}` : ""}; a brand has one accent`,
        fix: "keep one accent token; make the others slot tokens that alias it, or change their role",
      })
    }
  }
  const sizes = new Set(brand.typeScale.map((s) => s.size))
  if (sizes.size > TYPE_SIZE_MAX) {
    out.push({
      where: "brand",
      message: `The type scale has ${sizes.size} different sizes (${[...sizes].sort((a, b) => a - b).join(", ")}); at most ${TYPE_SIZE_MAX}`,
      fix: "merge neighbouring sizes into a scale of 6-8 steps",
    })
  }
  return out
}

// ---- rule: brand.tokens (by layer) ----
export function checkTokenLayers(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  const tokens = tokensOf(model)
  for (const t of tokens) {
    if (t.layer === "structure" && t.type === "color") {
      out.push({ where: t.key, message: `${t.key} is on the structure layer (scales and grid) but is a colour`, fix: "set its layer to identity (the brand's own colour) or default, or make it a size/spacing token" })
    }
    if (t.layer === "slot" && t.alias && !tokens.some((x) => x.key === t.alias)) continue // dangling: reported by links.dangling
    if (t.layer === "slot" && t.alias && !resolveToken(tokens, t)) {
      out.push({ where: t.key, message: `${t.key} is a slot token whose alias chain does not end at a token with a value`, fix: "point the alias at a token that holds a value" })
    }
    if ((t.layer === "identity" || t.layer === "default") && t.type === "color" && !t.role) {
      out.push({ where: t.key, message: `${t.key} is a ${t.layer} colour without a role, so no contrast or accent rule can see it`, fix: `give it a role (${["background", "surface", "text", "accent"].join(", ")}, ...)` })
    }
  }
  const colours = tokens.filter((t) => t.type === "color")
  if (colours.length > 0) {
    for (const role of ["background", "text"] as const) {
      if (!colours.some((t) => t.role === role)) {
        out.push({ where: "brand", message: `The brand has colour tokens but none with the role ${role}, so contrast cannot be checked`, fix: `declare a colour token with role ${role} (light and dark values)` })
      }
    }
  }
  return out
}

// ---- rule: component.states ----
export function checkComponentStates(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  for (const c of model.components) {
    const missing = (["focus", "disabled"] as const).filter((id) => !stateCovered(c.states, id))
    if (missing.length) {
      out.push({
        where: c.key,
        message: `${c.key} does not describe ${missing.join(" and ")}`,
        fix: `add state ${missing.map((m) => `"${m}"`).join(" and ")} with a note on how it looks, or notNeeded with the reason`,
      })
    }
  }
  return out
}

// ---- rule: screen.states ----
export function checkScreenStates(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  for (const s of model.screens) {
    const missing = missingScreenStates(s.states)
    if (missing.length) {
      out.push({
        where: s.key,
        message: `${s.key} has no ${missing.join(", ")} state`,
        fix: `describe ${missing.join(", ")} (states[{id, note}]), or mark each one {id, notNeeded: "the reason"}; the five states are ${SCREEN_STATES.join(", ")}`,
      })
    }
  }
  return out
}

// ---- rule: screen.state-quality (heuristics, warn only) ----
// i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
const WEAK_REASONS = new Set(["n/a", "na", "none", "no", "-", "--", "нет", "не нужно", "не надо", "todo", "tbd", "later", "позже", "потом"])
// i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
const WHY = /(because|cause|due to|reason|since|offline|network|timeout|timed out|unavailable|server|denied|expired|invalid|потому|из-за|причин|недоступ|сбой|таймаут|нет связи|сеть|отказ|истек|истёк)/i
// i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
const TODO = /(retry|try again|try |check|contact|reload|refresh|sign in|log in|go back|повтор|попробу|проверь|обратит|обнов|войд|нажм|свяж|вернит|исправ)/i
// i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
const KEPT = /(keep|kept|preserv|retain|restore|draft|not lost|stays|stay |remain|saved|ввод|сохран|не теря|останет|черновик|не пропад|данные остаются)/i
const hasMutate = (s: DesignScreen) => s.actions.some((a) => a.kind === "mutate")
const norm = (t: string | undefined) => (t ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()

/** What an error note leaves out: why it happened, what to do, whether the input survives (only on a screen that changes data). */
export function errorNoteGaps(note: string | undefined, screen: Pick<DesignScreen, "actions">): string[] {
  const text = (note ?? "").trim()
  if (text.length < 20) return ["what happened (the note is missing or too short to say what, why and what to do)"]
  const gaps: string[] = []
  if (!WHY.test(text)) gaps.push("why it happened")
  if (!TODO.test(text)) gaps.push("what the user can do next")
  if (screen.actions.some((a) => a.kind === "mutate") && !KEPT.test(text)) gaps.push("that the user's input is kept")
  return gaps
}

const findState = (states: readonly DesignState[], id: string) => states.find((s) => s.id === id)

export function checkStateQuality(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  for (const s of model.screens) {
    for (const st of s.states) {
      if (st.notNeeded !== undefined && (st.notNeeded.trim().length < 8 || WEAK_REASONS.has(st.notNeeded.trim().toLowerCase()))) {
        out.push({ where: s.key, message: `${s.key}: the reason why "${st.id}" is not needed ("${st.notNeeded}") is not a reason`, fix: `say in a sentence why this screen cannot be in the ${st.id} state` })
      }
    }
    const empty = findState(s.states, "empty"), error = findState(s.states, "error")
    if (empty && empty.notNeeded === undefined && (empty.note ?? "").trim().length < 12) {
      out.push({ where: s.key, message: `${s.key}: the empty state has no real description`, fix: "say why it is empty and what the user can do about it (a first action, a hint), not just a blank area" })
    }
    if (error && error.notNeeded === undefined) {
      const gaps = errorNoteGaps(error.note, s)
      if (gaps.length) out.push({ where: s.key, message: `${s.key}: the error state does not say ${gaps.join("; ")}`, fix: "an error message says what happened, why, what to do next, and keeps what the user typed" })
      if (empty && empty.notNeeded === undefined && norm(error.note) !== "" && norm(error.note) === norm(empty.note)) {
        out.push({ where: s.key, message: `${s.key}: the error state is described exactly like the empty state`, fix: "an error is never shown as empty: describe the failure and the way out separately" })
      }
    }
  }
  return out
}

// ---- rules: action.binding, action.outcomes ----
const trivialReason = (r: string | undefined): boolean => { const t = (r ?? "").trim().toLowerCase(); return t.length < 4 || WEAK_REASONS.has(t) }

/** An action is bound when it leads somewhere (navigate), calls a request (mutate), or is local with a real reason. */
export function isActionBound(a: Pick<ScreenAction, "kind" | "to" | "calls" | "localReason">): boolean {
  if (a.kind === "navigate") return !!a.to?.trim()
  if (a.kind === "mutate") return !!a.calls?.trim()
  return !trivialReason(a.localReason)
}

export function checkActionBinding(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  for (const s of model.screens) {
    for (const a of s.actions) {
      if (isActionBound(a)) continue
      const where = actionKey(s.key, a.id)
      if (a.kind === "navigate") out.push({ where, message: `${where} is a navigation without a target screen`, fix: "set `to` to the screen it opens" })
      else if (a.kind === "mutate") out.push({ where, message: `${where} changes data but is not bound to a request`, fix: 'bind it with design bind (endpoint "METHOD /path"), planned:true if the request does not exist yet' })
      else out.push({ where, message: `${where} is marked local without a real reason ("${a.localReason ?? ""}")`, fix: "say in a sentence why nothing needs the server (UI-only state, local preference ...), or bind it to a request" })
    }
  }
  return out
}

export function checkActionOutcomes(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  for (const s of model.screens) {
    for (const a of s.actions) {
      if (a.kind !== "mutate") continue
      const missing = [(a.onSuccess ?? "").trim() ? "" : "onSuccess", (a.onError ?? "").trim() ? "" : "onError"].filter(Boolean)
      if (missing.length) out.push({ where: actionKey(s.key, a.id), message: `${actionKey(s.key, a.id)} changes data but does not describe ${missing.join(" and ")}`, fix: "write what the user sees on success (onSuccess) and when the request fails (onError)" })
    }
  }
  return out
}

// ---- rules: screen.reachable, journey.success ----
export function checkReachable(model: DesignModel): DesignViolation[] {
  if (model.screens.length < 2) return []
  const entry = new Set(model.screens.filter((s) => s.route === "/").map((s) => s.key))
  return unreachableScreens(model)
    .filter((k) => !entry.has(k))
    .map((k) => ({ where: k, message: `${k} is unreachable: no action leads to it and no journey passes through it`, fix: "add a navigate action to it from another screen, put it into a journey, or remove it if it is not needed" }))
}

export function checkJourneys(model: DesignModel): DesignViolation[] {
  const out: DesignViolation[] = []
  const screens = new Map(model.screens.map((s) => [s.key, s]))
  const covers = (ref: string, end: string) => ref === end || (parseDesignKey(end)?.kind === "screen" && screenOfKey(ref) === end)
  for (const j of model.journeys) {
    const last = j.steps[j.steps.length - 1]
    if (!j.steps.some((s) => covers(s.ref, j.successEnd))) {
      out.push({ where: j.key, message: `${j.key} says it ends at ${j.successEnd}, but no step reaches it`, fix: "add the step that arrives at the successful end, or change successEnd to the real last step" })
    } else if (last && !covers(last.ref, j.successEnd)) {
      out.push({ where: j.key, message: `${j.key}: the last step is ${last.ref}, not the successful end ${j.successEnd}`, fix: "end the journey at its successful end, or move the end earlier" })
    }
    for (let i = 1; i < j.steps.length; i++) {
      const from = screenOfKey(j.steps[i - 1]!.ref), to = screenOfKey(j.steps[i]!.ref)
      const src = from ? screens.get(from) : undefined
      if (!from || !to || from === to || !src || !screens.has(to)) continue
      if (!src.actions.some((a) => a.kind === "navigate" && a.to === to)) {
        out.push({ where: j.key, message: `${j.key}: step ${i + 1} (${to}) cannot be reached from step ${i} (${from}): no navigate action`, fix: `add a navigate action to ${to} on ${from}, or fix the order of the steps` })
      }
    }
  }
  return out
}

// ---- the runner ----
const RULES: Partial<Record<DesignCheckId, (m: DesignModel) => DesignViolation[]>> = {
  "links.dangling": checkLinks,
  "brand.contrast": checkContrast,
  "brand.accent": checkAccent,
  "brand.tokens": checkTokenLayers,
  "brand.rationale": checkBrandRationale,
  "brand.complete": checkBrandComplete,
  "brand.effects": checkBrandEffects,
  "brand.accent-default": checkAccentDefault,
  "brand.generic": checkBrandGeneric,
  "brand.rationale-quality": checkRationaleQuality,
  "component.states": checkComponentStates,
  "screen.states": checkScreenStates,
  "screen.state-quality": checkStateQuality,
  "action.binding": checkActionBinding,
  "action.outcomes": checkActionOutcomes,
  "screen.reachable": checkReachable,
  "journey.success": checkJourneys,
}
/** The rule ids this module runs: the stage 1 and 2 rules and the link check. Stage 3 rules need code and are not run here. */
export const MODEL_CHECK_IDS = Object.keys(RULES) as DesignCheckId[]

/** A violation is on `only` when it is on that key, on an action of that screen, or (for the brand) on one of its tokens. */
export const belongsTo = (where: string, only: string): boolean =>
  where === only || screenOfKey(where) === only || (only === "brand" && parseDesignKey(where)?.kind === "token")

/** Run every model rule with the manifest's strictness. `only` keeps the violations of one entity (a screen with its actions, or any key). */
export function runModelChecks(model: DesignModel, only?: string): DesignRuleReport[] {
  const out: DesignRuleReport[] = []
  for (const check of DESIGN_CHECKS) {
    const run = RULES[check.id]
    if (!run) continue
    const severity = effectiveSeverity(check.id, model.manifest)
    if (severity === "off") continue
    out.push({ id: check.id, severity, title: check.title, violations: run(model).filter((v) => !only || belongsTo(v.where, only)) })
  }
  return out
}

// ---- the overview the tab shows and the one-line context ----
export const OVERVIEW_FINDINGS_CAP = 60

export function buildDesignOverview(
  model: DesignModel,
  reports: readonly DesignRuleReport[],
  opts: { claimedBy?: ReadonlyMap<string, string>; cap?: number } = {},
): DesignOverview {
  const cap = opts.cap ?? OVERVIEW_FINDINGS_CAP
  const all = flattenFindings(reports)
  const order = { block: 0, warn: 1, hint: 2 } as const
  const sorted = [...all].sort((a, b) => order[a.severity] - order[b.severity])
  const total = { block: 0, warn: 0, hint: 0 }
  for (const f of all) total[f.severity]++
  const count = (key: string, severity: "block" | "warn") => all.filter((f) => f.severity === severity && belongsTo(f.where, key)).length
  const dot = (s: DesignScreen, id: string): StateDotStatus => {
    const st = findState(s.states, id)
    return !st ? "missing" : st.notNeeded === undefined ? "described" : st.notNeeded.length > 0 ? "notNeeded" : "missing"
  }
  const screens: DesignOverviewScreen[] = model.screens.map((s) => ({
    key: s.key, name: s.name ?? s.key.split("/").pop() ?? s.key, route: s.route, app: parseDesignKey(s.key)?.kind === "screen" ? (parseDesignKey(s.key) as { app: string }).app : "",
    states: SCREEN_STATES.map((id) => ({ id, status: dot(s, id) })),
    actions: { total: s.actions.length, bound: s.actions.filter(isActionBound).length },
    built: !!s.source, ...(opts.claimedBy?.get(s.key) ? { claimedBy: opts.claimedBy.get(s.key) } : {}),
    blocking: count(s.key, "block"), warnings: count(s.key, "warn"),
  }))
  const brand = model.brand
  return {
    brand: {
      present: !!brand, ...(brand?.summary ? { summary: brand.summary } : {}), ...(brand?.mood ? { mood: brand.mood } : {}),
      tokens: brand?.tokens.length ?? 0, typeSteps: brand?.typeScale.length ?? 0, rules: brand?.rules.length ?? 0, prohibitions: brand?.prohibitions.length ?? 0,
      blocking: count("brand", "block"),
    },
    components: model.components.map((c: DesignComponent) => ({
      key: c.key, name: c.name ?? c.key.replace(/^component:/, ""), states: c.states.length,
      missing: COMPONENT_STATES.filter((id) => (id === "focus" || id === "disabled") && !stateCovered(c.states, id)),
    })),
    screens,
    journeys: model.journeys.map((j) => ({
      key: j.key, name: j.name ?? j.key.replace(/^journey:/, ""), steps: j.steps.length, successEnd: j.successEnd,
      ok: !all.some((f) => f.where === j.key && (f.rule === "journey.success" || f.rule === "links.dangling")),
    })),
    findings: sorted.slice(0, cap), findingsTotal: total, findingsCap: cap,
    unbuilt: model.screens.filter((s) => !s.source).length,
  }
}

const ruPlural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10, m100 = n % 100
  return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`
}

/**
 * The one line the orchestrator is told about the design: «дизайн: бренд утверждён, UX-схема утверждена, 14 экранов, 3 не построены, 5 нарушений».
 * `violations` are the blocking and warning findings. Empty when there is nothing designed yet (the caller decides whether files exist).
 */
export function designContextLine(input: { brand: "approved" | "proposed" | "none"; ux: "approved" | "proposed" | "none"; screens: number; unbuilt: number; violations: number }): string {
  const status = (s: "approved" | "proposed" | "none", approved: string, proposed: string, none: string) => (s === "approved" ? approved : s === "proposed" ? proposed : none)
  const parts = [
    // i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
    status(input.brand, "бренд утверждён", "бренд на утверждении", "бренда нет"),
    // i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
    status(input.ux, "UX-схема утверждена", "UX-схема на утверждении", "UX-схемы нет"),
    // i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
    ruPlural(input.screens, "экран", "экрана", "экранов"),
    // i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
    input.unbuilt === 1 ? "1 не построен" : `${input.unbuilt} не построены`,
    // i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
    ruPlural(input.violations, "нарушение", "нарушения", "нарушений"),
  ]
  // i18n-ignore: patterns over what agents write, and the model-facing one-line context, not UI
  return `дизайн: ${parts.join(", ")}`
}
