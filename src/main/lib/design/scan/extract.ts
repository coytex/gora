/**
 * Extract and adoption: turns what the code scan found (routes, CSS and config tokens, components, call bindings) into DRAFT design
 * entities. `planExtract` is pure: it lists what was found, what would be written, what is skipped and why. `applyAdoption` writes
 * the drafts, never over an existing or approved file. Rules of the owner: extract what is in the code, never guess colours, and
 * when nothing can be extracted ask instead of inventing.
 *
 * Owner-facing text inside design files is Russian; reasons and messages for the agent are English.
 */
import { lstat } from "node:fs/promises"
import { join } from "node:path"
import {
  DESIGN_DIR, DESIGN_LIMITS, designFilePath, parseDesignKey, serializeDesignFile,
  type COLOR_ROLES, type DesignBrand, type DesignModel, type DesignToken, type TokenType,
} from "../../../../shared/design"
import { slug } from "../../../../shared/structure"
import type { ScanBinding, ScanComponent, ScanRoute, ScanToken } from "../../../../shared/design-scan"
import { writeDesignFile, type LoadedDesign } from "../store"
import { parseColor, toHex } from "./colors"
import { componentSlug, routeScreenKey } from "./keys"

export type ExtractKind = "screens" | "tokens" | "components"
export type StageName = "approved" | "proposed" | "none"

export interface ExtractInput {
  facts: { routes: ScanRoute[]; tokens: ScanToken[]; components: ScanComponent[]; bindings: ScanBinding[] }
  model: DesignModel
  stages: { brand: StageName; ux: StageName }
  options: { only?: ExtractKind[]; prefix?: string; limit?: number }
}

export interface FoundItem {
  key: string
  status: "found"
  source: { file: string; line?: number }
  summary: string
  /** Already in the design (matched route, existing key or file). */
  exists: boolean
}
export type FoundScreen = FoundItem
export type FoundToken = FoundItem
export type FoundComponent = FoundItem
export interface FoundList<T> { items: T[]; more?: number }

export interface Draft {
  kind: "brand" | "component" | "screen"
  key: string
  /** A full entity valid for serializeDesignFile. */
  value: Record<string, unknown>
  summary: string
}

export interface ExtractPlan {
  found: { screens: FoundList<FoundScreen>; tokens: FoundList<FoundToken>; components: FoundList<FoundComponent> }
  drafts: Draft[]
  skipped: { key: string; reason: string }[]
  /** Tokens with no design mapping (not an error). */
  unmapped: { name: string; reason: string }[]
  stopAndAsk?: { reason: string; question: string }
}

const FOUND_CAP = 200
const REASON_UX_APPROVED = "screens are approved: unapprove them in the tab before adopting"
const REASON_BRAND_APPROVED = "brand is approved: unapprove it in the tab before adopting"
const REASON_COMPONENTS_APPROVED = "brand is approved (components are part of the brand stage)"
// i18n-ignore: text written into the owner's design files (project data), not interface text
const NOTE_NO_DARK = "в коде нет тёмной темы: то же значение"

const cap = <T,>(items: T[]): FoundList<T> => (items.length > FOUND_CAP ? { items: items.slice(0, FOUND_CAP), more: items.length - FOUND_CAP } : { items })
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s)
/** A long path must not push the Russian purpose text over its 240 character limit. */
const shortFile = (file: string) => (file.length > 120 ? `…${file.slice(-119)}` : file)
const trimSlug = (s: string, n: number) => cut(s, n).replace(/-+$/, "")
const byFileName = (a: ScanToken, b: ScanToken) =>
  a.source.file < b.source.file ? -1 : a.source.file > b.source.file ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : (a.source.line ?? 0) - (b.source.line ?? 0)

// ---- screens ----
function matchesRoutePrefix(route: string, prefix: string): boolean {
  let p = prefix.trim()
  if (!p.startsWith("/")) p = "/" + p
  p = p.replace(/\/+$/, "")
  if (p === "") return true
  const r = route.split(/[?#]/)[0]!.replace(/\/+$/, "")
  return r === p || r.startsWith(p + "/")
}

const isParamSegment = (s: string) => s.startsWith(":") || /^\{.*\}$/.test(s) || /^\[.*\]$/.test(s)

/** The last path segment that names something: not a parameter, not `api`, not a version. */
function lastMeaningful(path: string): string {
  const segs = path.split("/").filter(Boolean).filter((s) => !isParamSegment(s) && s.toLowerCase() !== "api" && !/^v\d+$/i.test(s))
  return trimSlug(slug(segs[segs.length - 1] ?? ""), 40)
}

function uniqueId(base: string, used: Set<string>): string {
  let id = base, n = 2
  while (used.has(id)) id = `${trimSlug(base, DESIGN_LIMITS.slug - String(n).length - 1)}-${n++}`
  used.add(id)
  return id
}

/** Data reads and actions of a screen, only from calls the scan matched to exactly one request of the server structure. */
function bindingParts(bindings: readonly ScanBinding[]): { data: Record<string, unknown>[]; actions: Record<string, unknown>[] } {
  const data: Record<string, unknown>[] = [], actions: Record<string, unknown>[] = []
  const dataIds = new Set<string>(), actionIds = new Set<string>(), seen = new Set<string>()
  for (const b of bindings) {
    if (b.matched !== 1) continue
    const p = parseDesignKey(b.endpoint)
    if (!p || p.kind !== "endpoint" || seen.has(b.endpoint)) continue
    seen.add(b.endpoint)
    const last = lastMeaningful(p.path)
    if (p.method === "GET") {
      if (data.length >= DESIGN_LIMITS.data) continue
      data.push({ id: uniqueId(last || "read", dataIds), reads: b.endpoint })
    } else {
      if (actions.length >= DESIGN_LIMITS.actions) continue
      const method = p.method.toLowerCase()
      actions.push({ id: uniqueId(trimSlug(last ? `${method}-${last}` : method, DESIGN_LIMITS.slug), actionIds), kind: "mutate", calls: b.endpoint })
    }
  }
  return { data, actions }
}

function planScreens(input: ExtractInput, plan: ExtractPlan): void {
  const { model, stages, options } = input
  const existingKeys = new Set(model.screens.map((s) => s.key))
  const sourceFiles = new Set(model.screens.map((s) => s.source?.file).filter((f): f is string => !!f))
  const bindingsByScreen = new Map<string, ScanBinding[]>()
  for (const b of input.facts.bindings) {
    const list = bindingsByScreen.get(b.screen)
    if (list) list.push(b)
    else bindingsByScreen.set(b.screen, [b])
  }
  const found: FoundScreen[] = []
  const room = Math.max(0, Math.min(options.limit ?? Infinity, DESIGN_LIMITS.screens - model.screens.length))
  let drafted = 0
  const taken = new Set(existingKeys)
  for (const route of input.facts.routes) {
    if (route.confidence === "low") continue
    if (options.prefix !== undefined && !matchesRoutePrefix(route.route, options.prefix)) continue
    const base = route.screenKey ?? routeScreenKey(route.app, route.route)
    const matched = route.screenKey !== undefined
    const sameFile = sourceFiles.has(route.file)
    found.push({
      key: base, status: "found", source: { file: route.file },
      summary: `${route.kind} route ${route.route}${route.name ? ` (${route.name})` : ""}`,
      exists: matched || sameFile,
    })
    if (matched) continue
    if (sameFile) { plan.skipped.push({ key: base, reason: "exists" }); continue }
    if (stages.ux === "approved") { plan.skipped.push({ key: base, reason: REASON_UX_APPROVED }); continue }
    if (drafted >= room) { plan.skipped.push({ key: base, reason: "limit reached" }); continue }
    let key = base, n = 2
    while (taken.has(key)) key = `${trimSlugKey(base, String(n).length + 1)}-${n++}`
    const { data, actions } = bindingParts(bindingsByScreen.get(base) ?? [])
    const value = {
      key, ...(route.name ? { name: cut(route.name, 80) } : {}), route: route.route,
      // i18n-ignore: draft text written into the owner's design files (project data), not interface text
      purpose: `Найден в коде: ${shortFile(route.file)}. Черновик: опишите назначение экрана.`,
      regions: [], states: [], data, actions, source: { file: route.file },
    }
    const ser = serializeDesignFile("screen", value)
    if (!ser.ok) { plan.skipped.push({ key, reason: issueText(ser.issues) }); continue }
    taken.add(key)
    drafted++
    // i18n-ignore: a line of the tool answer, project data
    plan.drafts.push({ kind: "screen", key, value, summary: `Экран из кода: ${route.route} (${shortFile(route.file)}); данных: ${data.length}, действий: ${actions.length}` })
  }
  plan.found.screens = cap(found)
}

/** The screen key without room for a suffix of `extra` characters in its slug part. */
function trimSlugKey(key: string, extra: number): string {
  const at = key.indexOf("/")
  const head = key.slice(0, at + 1), rest = key.slice(at + 1)
  return head + rest.slice(0, Math.max(1, DESIGN_LIMITS.dotted - extra)).replace(/[.-]+$/, "")
}

const issueText = (issues: readonly { path: string; message: string }[]) => issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; ")

// ---- tokens ----
interface Mapped { type: TokenType; group: string; name: string; forceColor: boolean }

const TAILWIND_GROUPS: Record<string, { type: TokenType; group: string }> = {
  colors: { type: "color", group: "color" }, spacing: { type: "spacing", group: "space" }, borderRadius: { type: "radius", group: "radius" },
  fontFamily: { type: "font", group: "font" }, fontSize: { type: "size", group: "size" }, boxShadow: { type: "shadow", group: "shadow" },
}

/** The design token a scanned name stands for, or the reason it has none. */
function mapToken(token: ScanToken): Mapped | { unmapped: string } {
  const name = token.name.trim()
  const tw = /^theme(?:\.extend)?\.([A-Za-z]+)\.(.+)$/.exec(name)
  if (tw) {
    const g = TAILWIND_GROUPS[tw[1]!]
    if (!g) return { unmapped: `tailwind group "${tw[1]}" has no design mapping` }
    let parts = tw[2]!.split(".")
    if (parts.length > 1 && parts[parts.length - 1] === "DEFAULT") parts = parts.slice(0, -1)
    else if (parts.length === 1 && parts[0] === "DEFAULT") parts = g.type === "radius" || g.type === "spacing" ? ["base"] : []
    if (!parts.length) return { unmapped: "a DEFAULT value of this group has no design mapping" }
    return { type: g.type, group: g.group, name: slug(parts.join("-")), forceColor: g.type === "color" }
  }
  if (!name.startsWith("--")) return { unmapped: "not a CSS custom property or a tailwind theme value" }
  const css = name.slice(2)
  const rest = (prefix: string) => (css.startsWith(prefix) ? css.slice(prefix.length) : null)
  const sub = (r: string) => r.includes("--")
  let r: string | null
  if ((r = rest("color-")) !== null) return sub(r) ? { unmapped: "sub-property of a token" } : { type: "color", group: "color", name: slug(r), forceColor: true }
  if ((r = rest("font-size-")) !== null) return sub(r) ? { unmapped: "sub-property of a token" } : { type: "size", group: "size", name: slug(r), forceColor: false }
  if ((r = rest("font-")) !== null) return sub(r) ? { unmapped: "sub-property of a token" } : { type: "font", group: "font", name: slug(r), forceColor: false }
  if (css === "radius") return { type: "radius", group: "radius", name: "base", forceColor: false }
  if ((r = rest("radius-")) !== null) return sub(r) ? { unmapped: "sub-property of a token" } : { type: "radius", group: "radius", name: slug(r), forceColor: false }
  if (css === "spacing") return { type: "spacing", group: "space", name: "base", forceColor: false }
  if (css === "gutter") return { type: "spacing", group: "space", name: "gutter", forceColor: false }
  for (const p of ["spacing-", "space-"]) if ((r = rest(p)) !== null) return sub(r) ? { unmapped: "sub-property of a token" } : { type: "spacing", group: "space", name: slug(r), forceColor: false }
  if ((r = rest("text-")) !== null) return sub(r) ? { unmapped: "sub-property of a token" } : { type: "size", group: "size", name: slug(r), forceColor: false }
  if ((r = rest("shadow-")) !== null) return sub(r) ? { unmapped: "sub-property of a token" } : { type: "shadow", group: "shadow", name: slug(r), forceColor: false }
  const literal = token.values.light ?? token.values.default ?? token.values.dark
  if (literal !== undefined && parseColor(literal, { hslTriplet: true })) return { type: "color", group: "color", name: slug(css), forceColor: true }
  return { unmapped: "no design mapping for this name" }
}

const ROLE_BY_NAME: Record<string, (typeof COLOR_ROLES)[number]> = {
  background: "background", bg: "background", foreground: "text", fg: "text", text: "text", "muted-foreground": "text-muted",
  primary: "accent", accent: "accent", brand: "accent", border: "border", destructive: "danger", danger: "danger", error: "danger",
  success: "success", warning: "warning", surface: "surface", card: "surface",
}

type Scope = "light" | "dark"
const valueIn = (t: ScanToken, scope: Scope): string | undefined => (scope === "dark" ? t.values.dark ?? t.values.light ?? t.values.default : t.values.light ?? t.values.default)

interface Resolved { hex: string; sawDark: boolean }

/** A literal colour, following `var(--other)` through the scanned tokens (at most 5 hops); null when it never becomes one. */
function resolveColor(raw: string | undefined, scope: Scope, byCss: Map<string, ScanToken>): Resolved | null {
  if (raw === undefined) return null
  let v = raw, sawDark = false
  for (let hop = 0; hop <= 5; hop++) {
    const c = parseColor(v, { hslTriplet: true })
    if (c) return { hex: toHex(c), sawDark }
    if (hop === 5 || !/var\(/.test(v)) return null
    let failed = false
    v = v.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_m, name: string, fallback: string | undefined) => {
      const ref = byCss.get(name)
      const val = ref ? valueIn(ref, scope) : undefined
      if (ref && scope === "dark" && ref.values.dark !== undefined) sawDark = true
      if (val !== undefined) return val
      if (fallback !== undefined && fallback.trim()) return fallback.trim()
      failed = true
      return _m
    })
    if (failed) return null
  }
  return null
}

function tokenPrefixMatches(key: string, prefix: string): boolean {
  const p = prefix.trim().replace(/^token:/, "")
  return key.slice("token:".length).startsWith(p)
}

function planTokens(input: ExtractInput, plan: ExtractPlan): void {
  const { model, stages, options } = input
  // a route prefix (/orders) narrows screens only: tokens are out of the run, and so is the "no colours" question
  if (options.prefix?.trim().startsWith("/")) return
  const brand = model.brand ?? null
  const existing = new Set((brand?.tokens ?? []).map((t) => t.key))
  const takenRoles = new Set((brand?.tokens ?? []).map((t) => t.role).filter(Boolean))
  const existingCount = (brand?.tokens.length ?? 0) + (brand?.overrides ?? []).reduce((n, o) => n + o.tokens.length, 0)
  const room = Math.max(0, Math.min(options.limit ?? Infinity, DESIGN_LIMITS.tokens - existingCount))
  const sorted = [...input.facts.tokens].sort(byFileName)
  const byCss = new Map<string, ScanToken>()
  for (const t of sorted) if (t.name.startsWith("--") && !byCss.has(t.name)) byCss.set(t.name, t)

  const found: FoundToken[] = []
  const seen = new Set<string>()
  const fresh: { token: DesignToken; colorName: string }[] = []
  // colours the code holds, before any prefix or existing-entity filter: a prefix that narrows the run must not read as "no colours at all"
  let colorsInCode = 0
  for (const t of sorted) {
    const m = mapToken(t)
    if (!("unmapped" in m) && m.type === "color" && resolveColor(t.values.light ?? t.values.default, "light", byCss)) colorsInCode++
  }
  for (const t of sorted) {
    const m = mapToken(t)
    if ("unmapped" in m) {
      if (options.prefix === undefined) plan.unmapped.push({ name: t.name, reason: m.unmapped })
      continue
    }
    const key = `token:${m.group}.${m.name}`
    if (!m.name || !parseDesignKey(key)) {
      if (options.prefix === undefined) plan.unmapped.push({ name: t.name, reason: "the name cannot be made a valid token key" })
      continue
    }
    if (options.prefix !== undefined && !tokenPrefixMatches(key, options.prefix)) continue
    if (seen.has(key)) { plan.skipped.push({ key, reason: "duplicate" }); continue }
    seen.add(key)
    const isColor = m.type === "color"
    const summary = isColor
      ? `color ${t.name}: ${[t.values.light ?? t.values.default, t.values.dark].filter(Boolean).join(" / ") || "(no value)"}`
      : `${m.type} ${t.name}: ${t.values.default ?? t.values.light ?? t.values.dark ?? "(no value)"}`
    found.push({ key, status: "found", source: t.source, summary: cut(summary, 200), exists: existing.has(key) })

    if (stages.brand === "approved") { plan.skipped.push({ key, reason: REASON_BRAND_APPROVED }); continue }
    if (existing.has(key)) { plan.skipped.push({ key, reason: "exists" }); continue }

    let token: DesignToken
    if (isColor) {
      const lightRaw = t.values.light ?? t.values.default
      const light = resolveColor(lightRaw, "light", byCss)
      if (!light) { plan.skipped.push({ key, reason: `value is not a literal colour: ${lightRaw ?? "(none)"}` }); continue }
      let dark: Resolved | null, note: string | undefined
      if (t.values.dark !== undefined) {
        dark = resolveColor(t.values.dark, "dark", byCss)
        if (!dark) { plan.skipped.push({ key, reason: `value is not a literal colour: ${t.values.dark}` }); continue }
      } else {
        dark = resolveColor(lightRaw, "dark", byCss) ?? light
        if (!dark.sawDark) note = NOTE_NO_DARK
      }
      token = { key, type: "color", themes: { light: light.hex, dark: dark.hex }, ...(note ? { note } : {}) } as DesignToken
    } else {
      const value = (t.values.default ?? t.values.light ?? t.values.dark ?? "").trim()
      if (!value) { plan.skipped.push({ key, reason: "no value in the code" }); continue }
      token = { key, type: m.type, value: cut(value, 200) } as DesignToken
    }
    fresh.push({ token, colorName: m.name })
  }
  plan.found.tokens = cap(found)

  // Roles: only exact conventional names, one token per role, first by name order.
  for (const f of [...fresh].sort((a, b) => (a.token.key < b.token.key ? -1 : 1))) {
    if (f.token.type !== "color") continue
    const role = ROLE_BY_NAME[f.colorName]
    if (role && !takenRoles.has(role)) { f.token.role = role; takenRoles.add(role) }
  }

  const hasBrandColors = (brand?.tokens ?? []).some((t) => t.type === "color")
  if (colorsInCode === 0 && !hasBrandColors) {
    plan.stopAndAsk = {
      reason: "no brand colours can be extracted from the code",
      question: "No colour could be read from the project's code (no CSS custom properties or tailwind theme colours with literal values). Ask the owner where the brand colours live: a URL, a design file, a screenshot, or the colour values themselves, and stop. Do not invent tokens or pick colours.",
    }
  }

  const kept = fresh.slice(0, room)
  for (const f of fresh.slice(room)) plan.skipped.push({ key: f.token.key, reason: "limit reached" })
  if (!kept.length) return
  const tokens = kept.map((f) => f.token)
  const value = brand
    ? { ...brand, tokens: [...brand.tokens, ...tokens] }
    : { key: "brand", essence: "", tone: "", prohibitions: [], tokens, typeScale: [], radii: [], rules: [] }
  const ser = serializeDesignFile("brand", value)
  if (!ser.ok) {
    plan.skipped.push({ key: "brand", reason: issueText(ser.issues) })
    return
  }
  plan.drafts.push({
    kind: "brand", key: "brand", value: value as Record<string, unknown>,
    // i18n-ignore: a line of the tool answer, project data
    summary: brand ? `Бренд: добавлено токенов из кода: ${tokens.length}` : `Бренд из кода: ${tokens.length} токенов; суть и тон не описаны`,
  })
}

// ---- components ----
function planComponents(input: ExtractInput, plan: ExtractPlan): void {
  const { model, stages, options } = input
  const existing = new Set(model.components.map((c) => c.key))
  const room = Math.max(0, Math.min(options.limit ?? Infinity, DESIGN_LIMITS.components - model.components.length))
  const found: FoundComponent[] = []
  const seen = new Set<string>()
  let drafted = 0
  const list = [...input.facts.components].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const c of list) {
    const s = componentSlug(c.name)
    if (!s) { plan.skipped.push({ key: c.name, reason: "the name cannot be made a component key" }); continue }
    const key = `component:${s}`
    if (options.prefix !== undefined) {
      const p = options.prefix.trim().replace(/^\.\//, "")
      if (!(c.file.startsWith(p) || key.startsWith(p) || key.startsWith(`component:${p}`))) continue
    }
    if (seen.has(key)) { plan.skipped.push({ key, reason: "duplicate name" }); continue }
    seen.add(key)
    found.push({ key, status: "found", source: { file: c.file, ...(c.line ? { line: c.line } : {}) }, summary: `component ${c.name}, used by ${c.usedBy}`, exists: existing.has(key) })
    if (stages.brand === "approved") { plan.skipped.push({ key, reason: REASON_COMPONENTS_APPROVED }); continue }
    if (existing.has(key)) { plan.skipped.push({ key, reason: "exists" }); continue }
    if (drafted >= room) { plan.skipped.push({ key, reason: "limit reached" }); continue }
    const variants = [...new Set((c.variants ?? []).map((v) => slug(v.includes(":") ? v.slice(v.indexOf(":") + 1) : v)).filter((v) => v && v.length <= DESIGN_LIMITS.slug))].slice(0, DESIGN_LIMITS.variants)
    const value = {
      // i18n-ignore: draft text written into the owner's design files (project data), not interface text
      key, name: cut(c.name, 80), purpose: `Найден в коде: ${shortFile(c.file)}. Черновик: опишите назначение компонента.`,
      ...(variants.length ? { variants } : {}), states: [], source: { file: c.file },
    }
    const ser = serializeDesignFile("component", value)
    if (!ser.ok) { plan.skipped.push({ key, reason: issueText(ser.issues) }); continue }
    drafted++
    // i18n-ignore: a line of the tool answer, project data
    plan.drafts.push({ kind: "component", key, value, summary: `Компонент из кода: ${c.name} (${shortFile(c.file)})${variants.length ? `; вариантов: ${variants.length}` : ""}` })
  }
  plan.found.components = cap(found)
}

export function planExtract(input: ExtractInput): ExtractPlan {
  const plan: ExtractPlan = {
    found: { screens: { items: [] }, tokens: { items: [] }, components: { items: [] } },
    drafts: [], skipped: [], unmapped: [],
  }
  const only = input.options.only
  const wants = (k: ExtractKind) => !only || only.includes(k)
  if (wants("tokens")) planTokens(input, plan)
  if (wants("components")) planComponents(input, plan)
  if (wants("screens")) planScreens(input, plan)
  // Brand first, then components, then screens: the order the stages are approved in.
  const rank = { brand: 0, component: 1, screen: 2 } as const
  plan.drafts.sort((a, b) => rank[a.kind] - rank[b.kind])
  return plan
}

// ---- adoption ----
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

async function onDisk(root: string, rel: string): Promise<boolean> {
  try {
    await lstat(join(root, DESIGN_DIR, rel))
    return true
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") return false
    return true // unreadable: treat as present, never write over it
  }
}

/** The brand draft may only add tokens to the brand now on disk. */
function brandVerdict(current: DesignBrand | null, draft: Record<string, unknown>): "write" | "exists" | "changed" {
  if (!current) return "write"
  const draftTokens = (draft.tokens as DesignToken[] | undefined) ?? []
  const { tokens: curTokens, ...curRest } = current
  const { tokens: _t, ...draftRest } = draft
  const isPrefix = curTokens.length <= draftTokens.length && curTokens.every((t, i) => sameJson(t, draftTokens[i]))
  if (isPrefix && sameJson(curRest, draftRest)) return curTokens.length === draftTokens.length ? "exists" : "write"
  const have = new Set(curTokens.map((t) => t.key))
  return draftTokens.every((t) => have.has(t.key)) ? "exists" : "changed"
}

export async function applyAdoption(
  root: string, plan: ExtractPlan, loaded: LoadedDesign,
): Promise<{ written: { key: string; path: string }[]; skipped: { key: string; reason: string }[] }> {
  const written: { key: string; path: string }[] = []
  const skipped: { key: string; reason: string }[] = []
  const live: LoadedDesign = { ...loaded, files: [...loaded.files] }
  const done = new Set<string>()
  for (const d of plan.drafts) {
    try {
      const parsed = parseDesignKey(d.key)
      const okKey = d.kind === "brand" ? d.key === "brand" : d.kind === "component" ? parsed?.kind === "component" : parsed?.kind === "screen"
      const rel = okKey ? designFilePath(d.key) : null
      if (!rel) { skipped.push({ key: d.key, reason: "not a draft this plan may write" }); continue }
      if (done.has(d.key)) { skipped.push({ key: d.key, reason: "exists" }); continue }
      if (d.kind === "brand") {
        const verdict = brandVerdict(live.brand, d.value)
        if (verdict !== "write") { skipped.push({ key: d.key, reason: verdict === "exists" ? "exists" : "brand changed since the plan" }); continue }
        if (!live.brand && (live.files.some((f) => f.path === rel) || (await onDisk(root, rel)))) { skipped.push({ key: d.key, reason: "exists" }); continue }
      } else if (live.files.some((f) => f.path === rel) || (await onDisk(root, rel))) {
        skipped.push({ key: d.key, reason: "exists" })
        continue
      }
      const ser = serializeDesignFile(d.kind, d.value)
      if (!ser.ok) { skipped.push({ key: d.key, reason: issueText(ser.issues) }); continue }
      await writeDesignFile(root, rel, ser.text, live)
      done.add(d.key)
      written.push({ key: d.key, path: `${DESIGN_DIR}/${rel}` })
      live.files = [...live.files.filter((f) => f.path !== rel), { path: rel, content: ser.text }]
      if (d.kind === "brand") live.brand = ser.value as DesignBrand
    } catch (e) {
      skipped.push({ key: d.key, reason: e instanceof Error ? e.message : "write failed" })
    }
  }
  return { written, skipped }
}
