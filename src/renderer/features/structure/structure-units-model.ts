/**
 * Pure model of «Сервисы проекта»: the project's own backends (units). The service level exists only when the project
 * has two or more of them; with none or one every helper here answers «no units» and the tab looks as it always did.
 */
import type { LinkRelation, StructureItemView, UnitView } from "../../../shared/structure"

/** The units to show: the whole list for a project of several services, nothing otherwise. */
export function activeUnits(units: readonly UnitView[] | null | undefined): UnitView[] {
  return units && units.length >= 2 ? [...units] : []
}

/** The saved selection narrowed to the units that still exist. */
export function selectedUnits(units: readonly UnitView[], selection: readonly string[]): string[] {
  return units.filter((u) => selection.includes(u.key)).map((u) => u.key)
}

export interface UnitSection {
  /** null: what belongs to no service (outside services, shared pieces). */
  unit: UnitView | null
  items: StructureItemView[]
}

/** Node items split by unit, in unit order; empty units are left out and whatever has no unit goes last. */
export function groupByUnit(items: readonly StructureItemView[], units: readonly UnitView[]): UnitSection[] {
  const byKey = new Map<string, StructureItemView[]>(units.map((u) => [u.key, []]))
  const rest: StructureItemView[] = []
  for (const item of items) {
    if (item.kind === "link") continue
    const list = item.unit ? byKey.get(item.unit) : undefined
    ;(list ?? rest).push(item)
  }
  const sections: UnitSection[] = units.map((unit) => ({ unit, items: byKey.get(unit.key)! })).filter((s) => s.items.length > 0)
  if (rest.length) sections.push({ unit: null, items: rest })
  return sections
}

/** How a link between two services reads to the owner: a call, a queue between them, or shared data. */
export type UnitLinkKind = "calls" | "queue" | "data"
export const UNIT_LINK_KIND: Record<LinkRelation, UnitLinkKind> = {
  calls: "calls",
  publishes: "queue",
  consumes: "queue",
  reads: "data",
  writes: "data",
  references: "data",
}

export interface UnitLink {
  from: string
  to: string
  relation: LinkRelation
  count: number
  likely: boolean
}

/**
 * Links between services: the server's summary (`UnitView.links`) first, then link items whose two ends sit in
 * different units and that the summary does not already count (same pair, same relation).
 */
export function crossUnitLinks(units: readonly UnitView[], items: readonly StructureItemView[]): UnitLink[] {
  const known = new Set(units.map((u) => u.key))
  const id = (from: string, to: string, relation: string) => `${from}\u0000${to}\u0000${relation}`
  const merge = (into: Map<string, UnitLink>, link: UnitLink) => {
    const k = id(link.from, link.to, link.relation)
    const prev = into.get(k)
    if (prev) {
      prev.count += link.count
      prev.likely = prev.likely && link.likely
    } else into.set(k, { ...link })
  }
  const summary = new Map<string, UnitLink>()
  for (const unit of units) {
    for (const l of unit.links) {
      if (l.to !== unit.key && known.has(l.to)) merge(summary, { from: unit.key, to: l.to, relation: l.relation, count: l.count, likely: l.likely })
    }
  }
  const unitOf = new Map<string, string>()
  for (const item of items) if (item.kind !== "link" && item.unit && known.has(item.unit)) unitOf.set(item.key, item.unit)
  const extra = new Map<string, UnitLink>()
  for (const item of items) {
    if (item.kind !== "link") continue
    const { from, to, relation } = item.details
    const a = from ? unitOf.get(from) : undefined
    const b = to ? unitOf.get(to) : undefined
    if (!a || !b || a === b || !relation || summary.has(id(a, b, relation))) continue
    merge(extra, { from: a, to: b, relation, count: 1, likely: item.likely })
  }
  return [...summary.values(), ...extra.values()]
}

export interface UnitLinkLine {
  to: string
  toName: string
  kind: UnitLinkKind
  count: number
  likely: boolean
}

/** The «→ billing · 3 вызова» lines of one service card: its outgoing links, one line per target and kind. */
export function unitLinkLines(unit: UnitView, units: readonly UnitView[], links: readonly UnitLink[]): UnitLinkLine[] {
  const names = new Map(units.map((u) => [u.key, u.name]))
  const lines = new Map<string, UnitLinkLine>()
  for (const l of links) {
    if (l.from !== unit.key) continue
    const kind = UNIT_LINK_KIND[l.relation]
    const k = `${l.to}\u0000${kind}`
    const prev = lines.get(k)
    if (prev) {
      prev.count += l.count
      prev.likely = prev.likely && l.likely
    } else lines.set(k, { to: l.to, toName: names.get(l.to) ?? l.to, kind, count: l.count, likely: l.likely })
  }
  return [...lines.values()]
}

/** The unit a code file belongs to: the one with the longest folder that holds it (the root unit holds the rest). */
export function unitOfPath(path: string, units: readonly UnitView[]): string | null {
  const clean = path.replace(/^\.?\/+/, "")
  let best: UnitView | null = null
  for (const unit of units) {
    const dir = unit.dir.replace(/^\.?\/+|\/+$/g, "")
    if (dir !== "" && clean !== dir && !clean.startsWith(`${dir}/`)) continue
    if (!best || dir.length > best.dir.replace(/^\.?\/+|\/+$/g, "").length) best = unit
  }
  return best?.key ?? null
}

export interface PickerRow {
  unit: UnitView
  /** The name, with the folder added when another service has the same name. */
  label: string
}

/**
 * The rows of the services picker: the biggest services first (actions plus tables), the ones that are only planned or not
 * readable last, and no two equal labels (a name two services share is told apart by its folder).
 */
export function pickerRows(units: readonly UnitView[]): PickerRow[] {
  const weight = (u: UnitView) => u.counts.endpoints + u.counts.tables
  const readable = (u: UnitView) => u.source !== "plan" && u.recognised
  const ordered = units
    .map((unit, index) => ({ unit, index }))
    .sort((a, b) => Number(readable(b.unit)) - Number(readable(a.unit)) || weight(b.unit) - weight(a.unit) || a.index - b.index)
    .map((x) => x.unit)
  const seen = new Map<string, number>()
  for (const u of ordered) seen.set(u.name.toLowerCase(), (seen.get(u.name.toLowerCase()) ?? 0) + 1)
  return ordered.map((unit) => ({ unit, label: (seen.get(unit.name.toLowerCase()) ?? 0) > 1 && unit.dir ? `${unit.name} · ${unit.dir}` : unit.name }))
}
