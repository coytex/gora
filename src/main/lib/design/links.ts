/**
 * The server part of the «Связи» layer: the design's screens, the server structure's requests and tables, and the request's
 * known reads and writes, put together by the pure model in src/shared/design-links.ts. Nothing is stored: every call reads the
 * design files, the structure view (code + plan) and the last code scan, so the layer always shows what the other views show.
 *
 * Tables are never typed: a request's reads and writes come from the structure's link cards (the plan's and the extractor's) and
 * from the flow map (the db steps of the code), and a screen reaches a table only through a request.
 */
import { buildDesignLinks, resourceOfPath, type DesignLinksInput, type DesignLinksWire, type LinksRequestIn, type LinksTableIn, type LinksTableLinkIn } from "../../../shared/design-links"
import { isEmptyScan, type DesignScan } from "../../../shared/design-scan"
import { parseKey, type MapModelWire, type StructureItemView, type StructureView } from "../../../shared/structure"
import { resolveEndpointRef } from "../structure/merge-logic"
import type { LoadedDesign } from "./store"

/** What the layer reads from the structure: its view (cards of code and plan) and its map (the flows' reads and writes). */
export interface LinksSources {
  view: Pick<StructureView, "enabled" | "items" | "plan" | "code">
  map: Pick<MapModelWire, "edges"> | null
  scan: DesignScan | null
}

const isRead = (r: string | undefined): r is "reads" | "writes" => r === "reads" || r === "writes"

function requestOf(item: StructureItemView): LinksRequestIn {
  const parts = parseKey(item.key)
  const space = parts.rest.indexOf(" ")
  return {
    key: item.key,
    method: item.method ?? (space > 0 ? parts.rest.slice(0, space) : ""),
    path: item.path ?? (space > 0 ? parts.rest.slice(space + 1) : parts.rest),
    unit: item.unit ?? parts.unit,
    group: item.resource ?? undefined,
    serverKey: item.key,
    inCode: item.inCode,
    inPlan: item.planned,
    planState: item.planState,
  }
}

/** The pure model's input from a loaded design and what the structure knows. */
export function linksInputOf(loaded: Pick<LoadedDesign, "screens">, src: LinksSources): DesignLinksInput {
  const { view } = src
  const items = view.enabled ? view.items : []
  const requests: LinksRequestIn[] = []
  const tables: LinksTableIn[] = []
  const requestKeys = new Set<string>()
  for (const item of items) {
    if (item.kind === "endpoint") { requests.push({ ...requestOf(item), group: item.resource ?? resourceOfPath(item.path ?? "") }); requestKeys.add(item.key) }
    else if (item.kind === "table") tables.push({ key: item.key, name: item.name, unit: item.unit ?? parseKey(item.key).unit, serverKey: item.key, inCode: item.inCode, inPlan: item.planned })
  }

  // a request's reads and writes: the link cards first (the plan's are planned, the code's are not), then what the flows' db steps found
  const links = new Map<string, LinksTableLinkIn>()
  const put = (request: string, table: string, relation: "reads" | "writes", planned: boolean) => {
    if (!request.startsWith("endpoint:") || !table.startsWith("table:")) return
    const id = `${request}>${relation}>${table}`
    const seen = links.get(id)
    if (seen) seen.planned = seen.planned && planned
    else links.set(id, { request, table, relation, planned })
  }
  for (const item of items) {
    if (item.kind !== "link" || !isRead(item.details.relation)) continue
    put(item.details.from ?? "", item.details.to ?? "", item.details.relation, item.planned && !item.inCode)
  }
  for (const e of src.map?.edges ?? []) if (isRead(e.relation)) put(e.from, e.to, e.relation, false)

  const byKey = new Map(requests.map((r) => [r.key, r.key]))
  const memo = new Map<string, string | null>()
  const resolve = (ref: string): string | null => {
    const hit = byKey.get(ref)
    if (hit) return hit
    if (memo.has(ref)) return memo.get(ref) ?? null
    const found = resolveEndpointRef({ items }, ref)
    memo.set(ref, found)
    return found
  }

  const scan = src.scan && !isEmptyScan(src.scan) ? src.scan : null
  return {
    screens: loaded.screens,
    requests,
    tables,
    tableLinks: [...links.values()],
    resolve,
    // a project whose server has neither a plan nor code read cannot say a request is unknown
    serverRead: view.enabled && (view.items.length > 0 || view.plan.exists || view.code.hasSnapshot),
    scan: scan
      ? { present: true, bindings: scan.bindings.map((b) => ({ screen: b.screen, endpoint: b.endpoint, matched: b.matched, unmatched: b.unmatched })), drift: scan.drift.map((d) => ({ status: d.status, subject: d.subject })) }
      : { present: false, bindings: [], drift: [] },
  }
}

export function buildLinks(loaded: Pick<LoadedDesign, "screens">, src: LinksSources): DesignLinksWire {
  return buildDesignLinks(linksInputOf(loaded, src))
}
