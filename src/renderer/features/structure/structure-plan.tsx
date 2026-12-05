import { useState } from "react"
import { toast } from "sonner"
import { MAX_BUILD_TASKS_SHOWN } from "./structure-plan-model"
import type { PlanBuildGroup, StructureItemView, StructureView } from "../../../shared/structure"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { ListChecks, Loader2 } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { Tip } from "./structure-tip"
import { planStats } from "./structure-plan-model"

const quiet = "flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md bg-foreground/[0.06] px-2 text-meta text-foreground hover:bg-foreground/[0.09] disabled:pointer-events-none disabled:opacity-50"

/** One group of the build preview: the part, its service, what it holds and a few card names. */
function GroupRow({ group }: { group: PlanBuildGroup }) {
  const t = useT()
  const kinds = [
    group.endpoints > 0 ? t("structure.summary.actions", { count: group.endpoints }) : null,
    group.tables > 0 ? t("structure.summary.tables", { count: group.tables }) : null,
    group.other > 0 ? t("structure.plan.otherKinds", { count: group.other }) : null,
  ].filter((k): k is string => k !== null).join(", ")
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-md bg-foreground/[0.04] px-2 py-1.5" data-testid="plan-build-group" data-group={group.id}>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate text-body text-foreground">{group.label ?? t("structure.plan.noPart")}</span>
        {group.unit ? <span className="flex-shrink-0 rounded-full bg-foreground/[0.06] px-1.5 text-meta leading-5 text-muted-foreground">{group.unit}</span> : null}
      </span>
      <span className="text-meta text-muted-foreground">{kinds}</span>
      <span className="min-w-0 truncate font-mono text-meta text-muted-foreground" title={group.sample.join(", ")}>{group.sample.join(", ")}</span>
    </li>
  )
}

/**
 * The plan control of the header: an icon (not a call to action; the state is its colour and its tooltip) that opens an explanation of what approving the
 * plan is, what it changes and what it does not, and how to take it back. Building what is missing is a second,
 * separate step with its own preview.
 */
export function PlanControl({ projectId, plan, items, onChanged }: { projectId: string; plan: StructureView["plan"]; items: readonly StructureItemView[]; onChanged: () => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [creating, setCreating] = useState(false)
  const approve = trpc.structure.approve.useMutation()
  const unapprove = trpc.structure.unapprove.useMutation()
  const build = trpc.structure.planBuild.useMutation()
  const preview = trpc.structure.planBuildPreview.useQuery({ projectId }, { enabled: open && previewing, retry: false, refetchOnWindowFocus: false })
  const stats = planStats(items)
  const approved = plan.approvedRev !== null
  const label = plan.pendingCount > 0 ? t("structure.plan.pillPending", { count: plan.pendingCount }) : approved ? t("structure.plan.pillApproved") : t("structure.plan.pill")
  const missing = stats.missing
  const buildable = stats.buildable

  const run = async (kind: "approve" | "unapprove") => {
    try {
      await (kind === "approve" ? approve : unapprove).mutateAsync({ projectId })
      toast.success(t(kind === "approve" ? "structure.plan.approved" : "structure.plan.unapproved"))
    } catch (error) {
      toast.error(t("structure.plan.failed"))
    } finally {
      onChanged()
    }
  }
  const create = async () => {
    setCreating(true)
    try {
      const result = await build.mutateAsync({ projectId, confirm: true })
      if (result.failed > 0) toast.error(t("structure.plan.createdFailed", { count: result.failed }))
      if (result.created > 0 || result.failed === 0) toast.success(result.existing > 0 ? t("structure.plan.createdExisting", { count: result.created, existing: result.existing }) : t("structure.plan.created", { count: result.created }))
      setPreviewing(false)
      setOpen(false)
    } catch (error) {
      toast.error(t("structure.plan.failed"))
    } finally {
      setCreating(false)
      onChanged()
    }
  }
  const data = preview.data

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setPreviewing(false) }}>
      <Tip label={label}>
        <PopoverTrigger asChild>
          <button type="button" className={cn("flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.06]", plan.pendingCount > 0 ? "text-foreground" : approved ? "text-primary" : "text-muted-foreground")} aria-label={label} data-testid="structure-plan" data-approved={approved} data-pending={plan.pendingCount}>
            <ListChecks className="h-3.5 w-3.5 flex-shrink-0" />
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="flex max-h-[70vh] w-96 flex-col gap-3 overflow-y-auto p-3" data-testid="structure-plan-popover">
        {previewing ? (
          <div className="flex min-w-0 flex-col gap-2" data-testid="plan-build-preview">
            <p className="text-body font-medium text-foreground">{t("structure.plan.previewTitle")}</p>
            {!data ? (
              <p className="flex items-center gap-1.5 text-meta text-muted-foreground">{preview.isError ? t("structure.plan.previewFailed") : <><Loader2 className="h-3.5 w-3.5 animate-spin" />{t("structure.plan.creating")}</>}</p>
            ) : data.groups.length === 0 ? (
              <p className="text-meta text-muted-foreground" data-testid="plan-build-none">{t("structure.plan.nothingMissing")}</p>
            ) : (
              <>
                <p className="text-meta text-muted-foreground">{t("structure.plan.previewHint")}</p>
                <ul className="flex flex-col gap-1">{data.groups.map((g) => <GroupRow key={g.id} group={g} />)}</ul>
                {data.deferred > 0 ? <p className="text-meta text-muted-foreground" data-testid="plan-build-deferred">{t("structure.plan.deferred", { count: data.deferred, max: MAX_BUILD_TASKS_SHOWN })}</p> : null}
                <p className="text-meta text-muted-foreground" data-testid="plan-build-branch">{data.branch?.name ? t("structure.plan.branchNote", { branch: data.branch.label || data.branch.name }) : t("structure.plan.branchNoteUnknown")}</p>
              </>
            )}
            <div className="flex items-center gap-1.5">
              {data && data.groups.length > 0 ? (
                <button type="button" className={quiet} disabled={creating} onClick={() => void create()} data-testid="plan-build-create">
                  {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {t("structure.plan.create", { count: data.groups.length })}
                </button>
              ) : null}
              <button type="button" className={quiet} onClick={() => setPreviewing(false)} data-testid="plan-build-back">{t("structure.plan.back")}</button>
            </div>
          </div>
        ) : (
          <>
            {plan.pendingCount > 0
              ? <p className="text-[13px] font-medium leading-5 text-foreground" data-testid="plan-title">{t("structure.plan.popoverTitle", { count: plan.pendingCount })}</p>
              : <p className="text-[13px] font-medium leading-5 text-foreground" data-testid="plan-title">{approved ? t("structure.plan.pillApproved") : t("structure.plan.title")}</p>}
            <p className="text-[13px] leading-5 text-muted-foreground" data-testid="plan-lead">{t("structure.plan.lead")}</p>
            <p className="text-meta text-muted-foreground" data-testid="plan-stats">{t("structure.plan.stats", { total: stats.total, inCode: stats.inCode, missing })}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {plan.pendingCount > 0 ? (
                <button type="button" className="flex h-7 items-center rounded-md bg-primary px-3 text-meta font-medium text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50" disabled={approve.isPending} onClick={() => void run("approve")} data-testid="structure-approve">
                  {t("structure.plan.approve")}
                </button>
              ) : (
                <span className="text-meta text-muted-foreground" data-testid="plan-nothing-to-approve">{t("structure.plan.nothingToApprove")}</span>
              )}
              {approved ? <button type="button" className={quiet} disabled={unapprove.isPending} onClick={() => void run("unapprove")} data-testid="structure-unapprove">{t("structure.plan.unapprove")}</button> : null}
            </div>
            <div className="flex min-w-0 flex-col gap-1.5 border-t border-hairline pt-3">
              {missing === 0 ? <p className="text-meta text-muted-foreground" data-testid="plan-build-nothing">{t("structure.plan.nothingMissing")}</p> : null}
              <button type="button" className={cn(quiet, "self-start")} disabled={!approved || buildable === 0} onClick={() => setPreviewing(true)} data-testid="plan-build-open">
                {t("structure.plan.build", { count: buildable > 0 ? buildable : missing })}
              </button>
              {buildable === 0 && missing > 0 ? <p className="text-meta text-muted-foreground" data-testid="plan-build-needs-approval">{t("structure.plan.buildLater")}</p> : null}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
