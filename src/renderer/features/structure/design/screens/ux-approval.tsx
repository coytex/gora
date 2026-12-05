"use client"

import { toast } from "sonner"
import { Check, Loader2 } from "../../../../icons/gora"
import { formatDate, useT } from "../../../../lib/i18n"
import { trpc } from "../../../../lib/trpc"
import { cn } from "../../../../lib/utils"
import type { StageStatus } from "../stage-bar"

/**
 * Approval of the UX schema (stage 2) from the screens map and its detail panel: the same `design.approve` /
 * `design.unapprove` the list view uses. The owner approves what the files say now; a later edit sends the stage back to
 * «предложено» (the status says «изменён» until it is approved again). Nothing here writes a design file.
 */
export function UxApproval({ projectId, stage, blocking, compact, className }: { projectId: string; stage: StageStatus & { approvedAt?: number }; blocking: number; compact?: boolean; className?: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const approve = trpc.design.approve.useMutation()
  const unapprove = trpc.design.unapprove.useMutation()
  const pending = approve.isPending || unapprove.isPending
  const approved = stage.status === "approved"
  const statusKey = approved ? "approved" : stage.changedSinceApproval ? "changed" : "proposed"
  const act = async () => {
    try {
      if (approved) await unapprove.mutateAsync({ projectId, stage: "ux" })
      else await approve.mutateAsync({ projectId, stage: "ux" })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("structure.designScreens.approval.failed"))
    } finally {
      void utils.design.get.invalidate()
    }
  }
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1", className)} data-testid="ux-approval" data-status={stage.status}>
      <span className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
        {compact ? null : <span className="font-medium text-foreground">{t("structure.designScreens.approval.title")}</span>}
        <span className={cn("rounded-full px-2 leading-5", approved ? "bg-[#0034FF]/10 text-[#0034FF] dark:text-[#6f8cff]" : statusKey === "changed" ? "bg-amber-500/15 text-amber-700 dark:text-amber-400" : "bg-foreground/[0.06]")} data-testid="ux-approval-status">
          {approved ? <Check className="mr-0.5 inline h-3 w-3 align-[-2px]" /> : null}
          {approved && stage.approvedAt && !compact ? t("structure.design.approvedAt", { date: formatDate(stage.approvedAt, { day: "numeric", month: "short" }) }) : t(`structure.design.status.${statusKey}`)}
        </span>
      </span>
      {blocking > 0 && !approved ? <span className="text-meta text-amber-700 dark:text-amber-400" data-testid="ux-approval-blocking">{t("structure.designScreens.approval.blocking", { count: blocking })}</span> : null}
      <button
        type="button"
        disabled={pending || (!approved && stage.files === 0)}
        onClick={() => void act()}
        title={!approved && stage.files === 0 ? t("structure.design.approveNoFiles") : undefined}
        data-testid={approved ? "ux-revoke" : "ux-approve"}
        className={cn("flex h-6 flex-shrink-0 items-center gap-1 rounded-md px-2 text-meta disabled:pointer-events-none disabled:opacity-50", approved ? "bg-foreground/[0.08] text-foreground hover:bg-foreground/[0.12]" : "bg-[#0034FF] font-medium text-white hover:bg-[#0034FF]/90")}
      >
        {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
        {t(approved ? "structure.designScreens.approval.revoke" : "structure.designScreens.approval.approve")}
      </button>
    </div>
  )
}
