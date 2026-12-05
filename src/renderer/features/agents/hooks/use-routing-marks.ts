import { useMemo } from "react"
import { trpc } from "../../../lib/trpc"
import { isPolicyActive } from "../../../../shared/subagent-routing"
import { ceilingLimits, engineMark, modelMark, type RoutingMark } from "../lib/routing-marks"
import { useT } from "../../../lib/i18n"

/**
 * What the owner's routing rules say about engines and models, for a picker: which are forbidden (with the reason) and the
 * ceiling. Reads the small policy first; the annotated catalog is fetched only when a rule exists and the picker is open.
 */
export function useRoutingMarks(options: { enabled: boolean; projectId?: string | null }) {
  const t = useT()
  const projectId = options.projectId ?? undefined
  const policy = trpc.subagents.routingPolicy.useQuery({ projectId }, { enabled: options.enabled, staleTime: 30_000, retry: false })
  const active = isPolicyActive(policy.data?.effective)
  const catalog = trpc.subagents.catalog.useQuery({ policy: true, projectId }, { enabled: options.enabled && active, staleTime: 30_000, retry: false })
  return useMemo(() => ({
    active,
    engine: (provider: string): RoutingMark | null => (active ? engineMark(catalog.data, provider) : null),
    model: (provider: string, model: string): RoutingMark | null => (active ? modelMark(catalog.data, provider, model) : null),
    ceilingNote: active ? ceilingLimits(policy.data?.effective.ceiling, t) : null,
  }), [active, catalog.data, policy.data?.effective.ceiling, t])
}
