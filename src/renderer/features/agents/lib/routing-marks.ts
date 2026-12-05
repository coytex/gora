import type { RoutingCeiling } from "../../../../shared/subagent-routing"
import type { SubagentCatalog } from "../../../../shared/subagent-selection"

/** An engine or model the owner's routing rules keep the AI off: the short kind and the server's reason (English, for the tooltip). */
export interface RoutingMark {
  kind: "forbidden" | "notAllowed" | "tier"
  reason: string
}

function markOf(reason: string): RoutingMark {
  const kind = /allowed list/.test(reason) ? "notAllowed" : /ceiling is/.test(reason) ? "tier" : "forbidden"
  return { kind, reason }
}

/** The mark of a whole engine in an annotated catalog (`subagents.catalog({ policy: true })`); null when it may be used. */
export function engineMark(catalog: SubagentCatalog | null | undefined, provider: string): RoutingMark | null {
  const entry = catalog?.providers.find((item) => item.id === provider)
  if (!entry || entry.state !== "forbidden") return null
  return markOf((entry.status ?? "").replace(/^forbidden by owner policy:\s*/, ""))
}

/** The mark of one model; an engine that is forbidden as a whole marks its models too. */
export function modelMark(catalog: SubagentCatalog | null | undefined, provider: string, model: string): RoutingMark | null {
  const entry = catalog?.providers.find((item) => item.id === provider)
  if (!entry) return null
  const found = entry.models.find((item) => item.id === model)
  if (found?.policy?.startsWith("forbidden")) return markOf(found.policy.replace(/^forbidden:\s*/, ""))
  return engineMark(catalog, provider)
}

/** «models up to standard · effort up to high», from the ceiling; null when the owner set none. */
export function ceilingLimits(ceiling: RoutingCeiling | null | undefined, t: (key: string, params?: Record<string, string>) => string): string | null {
  if (!ceiling) return null
  const parts: string[] = []
  if (ceiling.maxTier) parts.push(t("chat.modelSelector.policy.ceilingTier", { tier: ceiling.maxTier }))
  if (ceiling.maxEffort) parts.push(t("chat.modelSelector.policy.ceilingEffort", { effort: ceiling.maxEffort }))
  return parts.length ? t("chat.modelSelector.policy.ceiling", { limits: parts.join(" · ") }) : null
}
