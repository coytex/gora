import { trpc } from "../../lib/trpc"
import { AgentGlyph } from "./agent-glyph"

/** Which agent a task or a helper ran as: its icon and name, quiet, in front of the task's title. */
export function AgentMark({ agentId, slug }: { agentId?: string | null; slug?: string | null }) {
  const list = trpc.goraAgents.list.useQuery({ includeArchived: true }, { staleTime: 60_000 })
  const agent = list.data?.find((entry) => (agentId ? entry.id === agentId : entry.slug === slug))
  if (!agent) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-meta text-muted-foreground" data-agent-mark={agent.slug} title={agent.name}>
      <AgentGlyph icon={agent.icon} color={agent.color} size={12} className="!size-4 !rounded-[5px]" />
      <span className="max-w-[8rem] truncate">{agent.name}</span>
    </span>
  )
}

/** «→ Архитектор: задача»: the target of a delegating call when it names one of the owner's agents; the plain text otherwise. */
export function DelegatedTarget({ slug, text, plain }: { slug: string; text: string; plain: string }) {
  const list = trpc.goraAgents.list.useQuery({ includeArchived: true }, { staleTime: 60_000, enabled: Boolean(slug) })
  const agent = slug ? list.data?.find((entry) => entry.slug === slug) : undefined
  return <>{agent ? `→ ${agent.name}${text ? `: ${text}` : ""}` : plain}</>
}
