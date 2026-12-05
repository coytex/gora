/**
 * The «Влияние» section's model, pure: the groups of a `design.impact` answer that have something in them (in the order a reader wants
 * them), the readable name of a key, and where a hit can be jumped to. The server computes what a change touches; this only arranges it.
 */
import type { ImpactHit, ImpactResult } from "../../../../../shared/design-pipeline"

export const IMPACT_GROUP_ORDER = ["screens", "components", "journeys", "actions", "tokens", "requests", "tables", "others"] as const
export type ImpactGroupId = (typeof IMPACT_GROUP_ORDER)[number]

export interface ImpactGroupView { id: ImpactGroupId; hits: ImpactHit[]; count: number; hidden: number }

/** The non-empty groups in reading order; `hidden` is how many hits the server's listing cap left out of the group. */
export function impactGroups(result: Pick<ImpactResult, "groups" | "counts">): ImpactGroupView[] {
  return IMPACT_GROUP_ORDER.flatMap((id) => {
    const hits = result.groups[id]
    const count = Math.max(result.counts[id] ?? 0, hits.length)
    return hits.length === 0 && count === 0 ? [] : [{ id, hits, count, hidden: Math.max(0, count - hits.length) }]
  })
}

/** `screen:web/orders.list` → `orders.list`, `endpoint:GET /api/x` → `GET /api/x`, `table:orders` → `orders`: the part after the kind. */
export function impactLabel(key: string, nameOf?: (key: string) => string | undefined): string {
  const named = nameOf?.(key)
  if (named) return named
  const afterKind = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key
  // a screen is `<app>/<slug>`: the app is not part of what the reader calls it
  return key.startsWith("screen:") ? afterKind.replace(/^[^/]+\//, "") : afterKind
}

export type ImpactJump = { kind: "select"; key: string } | { kind: "server"; key: string } | null

/**
 * Where a hit leads. A key the current view can pick is picked there; a request or a table that has a card in the server layer opens
 * that card; anything else has no jump (the hit is still listed).
 */
export function impactJump(key: string, opts: { canSelect?: (key: string) => boolean; serverKeyOf?: (key: string) => string | null | undefined; canOpenServer: boolean }): ImpactJump {
  if (opts.canSelect?.(key)) return { kind: "select", key }
  const card = opts.canOpenServer ? opts.serverKeyOf?.(key) : null
  return card ? { kind: "server", key: card } : null
}

/** The key of the change a panel asks about: a screen, an endpoint or a table is its own key; nothing to ask about otherwise. */
export const impactSubject = (key: string | null | undefined): string | null => (key && /^[a-z]+:\S/.test(key) ? key : null)
