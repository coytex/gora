/**
 * The screens map as the canvas's neutral model, built from what the server gives the tab: the overview rows of
 * `design.get` (name, route, state dots, bound actions), the compact view of `design.screens` (blocks and transitions,
 * journeys) and the code scan. Pure: the same inputs always give the same model, and a test can build 400 screens.
 *
 * - A screen is a node of kind `screen` (a card with a sketch) or, in a large map, `screen-row` (one line).
 * - Screens stand in a frame per route section (`/orders` holds `/orders`, `/orders/new`, …). A single-screen section is
 *   drawn without a frame unless the map is large, where every screen is inside some section so it can be folded.
 * - A transition is a solid arrow labelled with the number of the action and its verb («2 Создать»); the number is the
 *   action's position in the screen's list of actions, the same number the pin on the sketch and the actions table show.
 * - The picked journey makes its path accent blue (`tone: "accent"`) and is what the canvas lights (`focus`).
 * - Past `SCREENS_LARGE` screens the model is `large` (a grid, lines only for the card under the pointer), screens are rows
 *   and every section starts folded.
 */
import { screenOfKey } from "../../../../../shared/design"
import type { DesignOverviewScreen } from "../../../../../shared/design-findings"
import type { DesignScan, DriftStatus, ScanDrift } from "../../../../../shared/design-scan"
import type { ScreensView, ScreensViewJourney, ScreensViewRegion, ScreensViewScreen } from "../../../../../shared/design-screens-view"
import { foldCanvas } from "../../canvas/fold"
import type { CanvasEdge, CanvasGroup, CanvasModel, CanvasNode } from "../../canvas/model"

/** More screens than this: rows instead of cards, sections folded at the start, a grid instead of laid-out lines. */
export const SCREENS_LARGE = 40
/** A section needs this many screens to have a frame on a small map. */
export const SECTION_MIN = 2

export type ScreenDensity = "card" | "row"

/** What a screen card needs beyond the neutral node (the card of kind `screen` reads this from `node.data`). */
export interface ScreenNodeData {
  key: string
  route: string
  name: string
  states: DesignOverviewScreen["states"]
  bound: number
  total: number
  built: boolean
  claimedBy?: string
  blocking: number
  warnings: number
  /** The drift of the code scan on this screen: the most serious status and how many items there are in all. */
  drift: { status: DriftStatus; total: number } | null
  density: ScreenDensity
  regions: ScreensViewRegion[]
}

export interface SectionInfo { id: string; title: string; app: string; keys: string[] }

export interface ScreensMapInput {
  overview: readonly DesignOverviewScreen[]
  view: ScreensView
  scan?: DesignScan | null
  journey?: string | null
  /** Real pictures of built screens by screen key (the layout pipeline's thumbnails); a screen with one shows it in place of the sketch. */
  thumbnails?: ReadonlyMap<string, string>
  /** The words on a frame: how many screens it holds. */
  countLabel: (count: number) => string
  /** The title of the frame that holds the screens a small map leaves unframed in a large one. */
  otherTitle: string
}

export interface ScreensMap {
  /** Every screen and section, nothing folded: `foldCanvas(full, open)` is what is drawn. */
  full: CanvasModel
  sections: SectionInfo[]
  /** The section frame (or the screen itself when it has none) each screen stands in. */
  sectionOf: Map<string, string>
  large: boolean
  density: ScreenDensity
  /** Transitions drawn (to a screen that exists, not to itself); the model's edges before folding. */
  edges: number
  /** The journey's screens in order, and the pairs of consecutive ones (`from>to`). */
  path: { screens: string[]; pairs: Set<string> }
  /** Screens that carry code drift, and the drift the scan found that belongs to no screen. */
  driftScreens: number
  driftOther: number
}

/** The route section of a screen: its first path segment (`/orders/new` is `/orders`, `/` is `/`). Dynamic parts of a route stay as written. */
export function routeSection(route: string): string {
  const segment = route.split(/[?#]/)[0]!.split("/").filter(Boolean)[0]
  return segment ? `/${segment}` : "/"
}

/** Drift statuses from the most to the least serious: the one a card shows. */
const DRIFT_ORDER: readonly DriftStatus[] = ["missing-in-code", "request-gone", "unplanned-call", "binding-without-call", "token-diverged", "raw-value", "extra-in-code", "state-not-found"]

/**
 * The screen a drift subject belongs to: the subject is the screen key, optionally followed by `@action` (an action), `:request` (a call the
 * design does not list, a binding without a call) or `#state` (a described state the code shows no sign of). A key is a prefix of the keys
 * of its sub-screens (`screen:web/orders` and `screen:web/orders.list`), so only these separators count.
 */
export const screenOfDriftSubject = (subject: string): string => subject.split(/[@:#]/).slice(0, 2).join(":")

/** The drift items of a screen and of its actions, requests and states. */
export function driftOfScreen(scan: Pick<DesignScan, "drift"> | null | undefined, key: string): ScanDrift[] {
  return (scan?.drift ?? []).filter((d) => d.subject === key || [`${key}@`, `${key}:`, `${key}#`].some((p) => d.subject.startsWith(p)))
}

export function worstDrift(items: readonly Pick<ScanDrift, "status">[]): { status: DriftStatus; total: number } | null {
  if (items.length === 0) return null
  const status = DRIFT_ORDER.find((s) => items.some((i) => i.status === s)) ?? items[0]!.status
  return { status, total: items.length }
}

/** The screens a journey passes through in order (an action step counts as its screen), the same screen twice in a row once, and the pairs of neighbours. */
export function journeyPath(journey: Pick<ScreensViewJourney, "steps"> | undefined, known: ReadonlySet<string>): { screens: string[]; pairs: Set<string> } {
  const screens: string[] = []
  for (const ref of journey?.steps ?? []) {
    const key = screenOfKey(ref)
    if (key && known.has(key) && screens[screens.length - 1] !== key) screens.push(key)
  }
  const pairs = new Set<string>()
  for (let i = 1; i < screens.length; i++) pairs.add(`${screens[i - 1]}>${screens[i]}`)
  return { screens, pairs }
}

const FALLBACK_STATES: DesignOverviewScreen["states"] = []

export function buildScreensMap(input: ScreensMapInput): ScreensMap {
  const { overview, view } = input
  const large = overview.length > SCREENS_LARGE
  const density: ScreenDensity = large ? "row" : "card"
  const byKey = new Map(view.screens.map((s) => [s.key, s]))
  const known = new Set(overview.map((s) => s.key))
  const apps = new Set(overview.map((s) => s.app))

  // ---- sections ----
  const grouped = new Map<string, SectionInfo>()
  for (const s of overview) {
    const section = routeSection(s.route)
    const id = `section:${s.app}${section}`
    const entry = grouped.get(id)
    if (entry) entry.keys.push(s.key)
    else grouped.set(id, { id, title: apps.size > 1 ? `${s.app} ${section}` : section, app: s.app, keys: [s.key] })
  }
  // a small map frames only sections of several screens; a large one puts the single screens of an app into one frame so every screen can fold
  const sections: SectionInfo[] = []
  const lone = new Map<string, SectionInfo>()
  for (const entry of grouped.values()) {
    if (entry.keys.length >= SECTION_MIN) sections.push(entry)
    else if (large) {
      const other = lone.get(entry.app) ?? { id: `section:${entry.app}~other`, title: apps.size > 1 ? `${entry.app} ${input.otherTitle}` : input.otherTitle, app: entry.app, keys: [] }
      other.keys.push(...entry.keys)
      lone.set(entry.app, other)
    }
  }
  // route order, which the canvas grid keeps: the apps as they come, the app's root first, then the sections by route, the lone screens last
  const appRank = new Map<string, number>()
  for (const s of overview) if (!appRank.has(s.app)) appRank.set(s.app, appRank.size)
  const routeOf = (s: SectionInfo): string => s.id.slice(`section:${s.app}`.length)
  sections.sort((a, b) => (appRank.get(a.app) ?? 0) - (appRank.get(b.app) ?? 0) || Number(routeOf(b) === "/") - Number(routeOf(a) === "/") || routeOf(a).localeCompare(routeOf(b), undefined, { numeric: true }))
  for (const [, other] of lone) sections.splice(sections.indexOf(other), 1)
  for (const [app, other] of lone) {
    let at = sections.length
    while (at > 0 && (appRank.get(sections[at - 1]!.app) ?? 0) > (appRank.get(app) ?? 0)) at--
    sections.splice(at, 0, other)
  }
  const sectionOf = new Map<string, string>()
  for (const s of sections) for (const key of s.keys) sectionOf.set(key, s.id)
  for (const key of known) if (!sectionOf.has(key)) sectionOf.set(key, key)

  // ---- journey, drift ----
  const path = journeyPath(view.journeys.find((j) => j.key === input.journey), known)
  const scan = input.scan ?? null
  let driftScreens = 0

  // ---- nodes ----
  const nodes: CanvasNode[] = overview.map((s) => {
    const compact: ScreensViewScreen | undefined = byKey.get(s.key)
    const drift = worstDrift(driftOfScreen(scan, s.key))
    if (drift) driftScreens += 1
    const data: ScreenNodeData = {
      key: s.key, route: s.route, name: s.name, states: s.states ?? FALLBACK_STATES, bound: s.actions.bound, total: s.actions.total, built: s.built,
      claimedBy: s.claimedBy, blocking: s.blocking, warnings: s.warnings, drift, density, regions: compact?.regions ?? [],
    }
    const group = sectionOf.get(s.key)
    return {
      id: s.key,
      title: s.name,
      subtitle: s.route,
      subtitleMono: true,
      kind: density === "row" ? "screen-row" : "screen",
      status: s.blocking > 0 ? "attention" : undefined,
      group: group !== s.key ? group : undefined,
      thumbnail: input.thumbnails?.get(s.key) ?? compact?.thumbnail,
      data,
    }
  })

  // ---- edges: one per transition ----
  const edges: CanvasEdge[] = []
  for (const s of view.screens) {
    if (!known.has(s.key)) continue
    for (const t of s.transitions) {
      if (!known.has(t.to) || t.to === s.key) continue
      const label = `${t.n} ${t.label}`
      edges.push({ id: `${s.key}@${t.id}`, from: s.key, to: t.to, label, relations: [label], tone: path.pairs.has(`${s.key}>${t.to}`) ? "accent" : undefined })
    }
  }

  const groups: CanvasGroup[] = sections.map((s) => ({ id: s.id, title: s.title, collapsed: true, countLabel: input.countLabel(s.keys.length), kind: "section", data: { count: s.keys.length } }))
  const driftOther = scan ? scan.drift.filter((d) => !known.has(screenOfDriftSubject(d.subject))).length : 0
  return {
    full: { nodes, groups, edges, order: [...groups.map((g) => g.id), ...nodes.map((n) => n.id)], large },
    sections, sectionOf, large, density, edges: edges.length, path, driftScreens, driftOther,
  }
}

/** The sections a map shows open at the start: all of them when it is small, none when it is large. */
export const initialOpen = (map: Pick<ScreensMap, "sections" | "large">): Set<string> => new Set(map.large ? [] : map.sections.map((s) => s.id))

/** The sections to open so that the picked screen and the journey's screens are on the drawing. */
export function sectionsToShow(map: Pick<ScreensMap, "sectionOf">, keys: readonly (string | null | undefined)[]): string[] {
  const ids = new Set<string>()
  for (const key of keys) {
    const id = key ? map.sectionOf.get(key) : undefined
    if (id && id.startsWith("section:")) ids.add(id)
  }
  return [...ids]
}

/** What is drawn for the sections that are open: the folded model of the canvas. */
export const displayedModel = (map: Pick<ScreensMap, "full">, open: ReadonlySet<string>): CanvasModel => foldCanvas(map.full, open)

/** The ids on the drawing that stand for the journey's screens (a screen in a folded section is its section), for the canvas to light; null without a journey. */
export function journeyFocus(map: Pick<ScreensMap, "sectionOf" | "path">, open: ReadonlySet<string>): string[] | null {
  if (map.path.screens.length === 0) return null
  const ids = new Set<string>()
  for (const key of map.path.screens) {
    const section = map.sectionOf.get(key)!
    ids.add(section !== key && !open.has(section) ? section : key)
  }
  return [...ids]
}

/** The words on a merged arrow: the labels of the transitions it stands for, the first two and how many more. */
export function arrowText(said: { relations: readonly string[]; count: number; label?: string }, more: (count: number) => string): string {
  if (said.label) return said.label
  const names = [...said.relations]
  if (names.length === 0) return ""
  if (names.length <= 2) return names.join(", ")
  return `${names.slice(0, 2).join(", ")} ${more(names.length - 2)}`
}
