import type { ImpactResult } from "../../../../../shared/design-pipeline"

/** An impact answer with nothing in it; tests and scenes spread their own groups over it. */
export function impactFixture(over: Partial<ImpactResult> & { key?: string } = {}): ImpactResult {
  const groups: ImpactResult["groups"] = { screens: [], components: [], journeys: [], actions: [], tokens: [], requests: [], tables: [], others: [], ...(over.groups ?? {}) }
  const counts = Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])) as ImpactResult["counts"]
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  return {
    ok: true, key: over.key ?? "screen:web/orders.list", kind: "screen", dependents: Object.values(groups).flat().map((h) => h.key).sort(), truncated: false, tasks: [], notes: [],
    ...over, groups, counts: over.counts ?? counts, total: over.total ?? total,
  }
}
