"use client"

import { ArrowUpRight, Loader2 } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { trpc } from "../../../../lib/trpc"
import { cn } from "../../../../lib/utils"
import type { ImpactResult } from "../../../../../shared/design-pipeline"
import type { DetailSection } from "../../canvas/detail-panel"
import { impactGroups, impactJump, impactLabel, impactSubject, type ImpactGroupView } from "./impact-model"

export interface ImpactProps {
  projectId: string
  /** The key of the thing the panel is about: a screen, an endpoint, a table, a component, a token. */
  subject: string
  /** Picks a key in the view the panel belongs to (a screen on the screens map, a node on the links layer). */
  onSelectKey?: (key: string | null) => void
  /** Which keys that view can pick. */
  canSelect?: (key: string) => boolean
  /** Opens the card of the server layer; `serverKeyOf` says which card a key has. */
  onOpenServer?: (key: string) => void
  serverKeyOf?: (key: string) => string | null | undefined
  /** The name to show for a key when the panel knows it (a screen's title). */
  nameOf?: (key: string) => string | undefined
}

const TASK_DONE = new Set(["done", "completed", "merged", "closed", "cancelled", "canceled"])

function Group({ group, props }: { group: ImpactGroupView; props: ImpactProps }) {
  const t = useT()
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-testid="impact-group" data-group={group.id}>
      <p className="flex items-center gap-1.5 text-meta font-medium text-foreground">{t(`structure.designBuild.impact.group.${group.id}`)}<span className="tabular-nums text-muted-foreground">{group.count}</span></p>
      <ul className="flex flex-col">
        {group.hits.map((hit) => {
          const jump = impactJump(hit.key, { canSelect: props.canSelect, serverKeyOf: props.serverKeyOf, canOpenServer: !!props.onOpenServer })
          const label = impactLabel(hit.key, props.nameOf)
          const via = hit.depth > 1 ? t("structure.designBuild.impact.via", { name: impactLabel(hit.via, props.nameOf) }) : null
          const run = () => { if (jump?.kind === "select") props.onSelectKey?.(jump.key); else if (jump?.kind === "server") props.onOpenServer?.(jump.key) }
          return (
            <li key={hit.key} className="flex min-w-0 items-center gap-1" data-testid="impact-hit" data-key={hit.key} data-depth={hit.depth}>
              <span className="min-w-0 flex-1 truncate py-0.5 pl-1 text-body text-foreground" title={hit.key}>{label}{via ? <span className="ml-1.5 text-meta text-muted-foreground">{via}</span> : null}</span>
              {jump ? (
                <button type="button" onClick={run} className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground" title={t(jump.kind === "server" ? "structure.designBuild.impact.openServer" : "structure.designBuild.impact.jump")} aria-label={t(jump.kind === "server" ? "structure.designBuild.impact.openServer" : "structure.designBuild.impact.jump")} data-testid="impact-jump" data-kind={jump.kind}>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
      {group.hidden > 0 ? <p className="pl-1 text-[10.5px] text-muted-foreground" data-testid="impact-hidden">{t("structure.designBuild.impact.hidden", { count: group.hidden })}</p> : null}
    </div>
  )
}

/** What the answer says: the groups of things a change touches, the build tasks that would be touched, and what could not be said exactly. */
export function ImpactBody({ result, props }: { result: ImpactResult; props: ImpactProps }) {
  const t = useT()
  const groups = impactGroups(result)
  if (result.total === 0) return <p className="text-meta text-muted-foreground" data-testid="impact-none">{t("structure.designBuild.impact.none")}</p>
  return (
    <div className="flex min-w-0 flex-col gap-2.5" data-testid="impact-result" data-total={result.total}>
      <p className="text-meta text-muted-foreground" data-testid="impact-summary">{t("structure.designBuild.impact.summary", { count: result.total })}</p>
      {groups.map((g) => <Group key={g.id} group={g} props={props} />)}
      {result.tasks.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-0.5" data-testid="impact-tasks">
          <p className="text-meta font-medium text-foreground">{t("structure.designBuild.impact.tasks")}</p>
          <ul className="flex flex-col">
            {result.tasks.map((task) => (
              <li key={`${task.key}|${task.taskId}`} className="flex min-w-0 items-center gap-2 py-0.5 pl-1" data-testid="impact-task">
                <span className="min-w-0 flex-1 truncate text-body text-foreground" title={task.title}>{task.title}</span>
                <span className={cn("flex-shrink-0 rounded-full px-1.5 text-[10.5px] leading-4", TASK_DONE.has(task.status) ? "bg-foreground/[0.06] text-muted-foreground" : "bg-[#0034FF]/10 text-[#0034FF] dark:text-[#6f8cff]")}>{task.status}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {result.notes.length > 0 ? (
        <ul className="flex flex-col gap-0.5" data-testid="impact-notes">{result.notes.map((n) => <li key={n} className="break-words text-[11px] text-muted-foreground">{n}</li>)}</ul>
      ) : null}
    </div>
  )
}

/** Loads `design.impact` for the key (once per panel, no polling) and shows it; loading, failure and «nothing» each have their own words. */
export function ImpactPanelBody(props: ImpactProps) {
  const t = useT()
  const query = trpc.design.impact.useQuery({ projectId: props.projectId, key: props.subject }, { staleTime: 20_000, retry: false, refetchOnWindowFocus: false })
  if (query.isLoading) return <p className="flex items-center gap-1.5 text-meta text-muted-foreground" data-testid="impact-loading"><Loader2 className="h-3 w-3 animate-spin" />{t("structure.designBuild.impact.loading")}</p>
  if (query.isError || !query.data) {
    return (
      <div className="flex flex-col gap-1" data-testid="impact-error">
        <p className="text-meta text-muted-foreground">{t("structure.designBuild.impact.failed")}</p>
        <button type="button" onClick={() => void query.refetch()} className="flex h-6 w-fit items-center rounded-md bg-foreground/[0.08] px-2 text-meta text-foreground hover:bg-foreground/[0.12]" data-testid="impact-retry">{t("structure.designBuild.impact.retry")}</button>
      </div>
    )
  }
  return <ImpactBody result={query.data as ImpactResult} props={props} />
}

/**
 * The «Влияние» section for the shared detail panel of the Screens, Links and Build views: what a change of this screen, request, table,
 * component or token touches, with a jump to each hit the view can show. `null` for a key the question makes no sense for.
 */
export function impactSection(props: Omit<ImpactProps, "subject"> & { subject: string | null | undefined; title: string }): DetailSection | null {
  const subject = impactSubject(props.subject)
  if (!subject) return null
  return { id: "impact", title: props.title, body: <ImpactPanelBody {...props} subject={subject} /> }
}
