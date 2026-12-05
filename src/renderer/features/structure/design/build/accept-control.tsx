"use client"

import { useState } from "react"
import { toast } from "sonner"
import { Check, Loader2 } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { trpc } from "../../../../lib/trpc"
import { cn } from "../../../../lib/utils"
import { PIPELINE_LIMITS } from "../../../../../shared/design-pipeline"
import { acceptButton, type BuildRow, type ShotItem } from "./build-model"

const small = "flex h-6 flex-shrink-0 items-center gap-1 rounded-md px-2 text-meta disabled:pointer-events-none disabled:opacity-50"

/**
 * «Принять» / «Отменить приёмку» of one screen, with the comment that goes to its card. Accepting records the screen file and the
 * pictures the owner is looking at (`seenShotIds`: if one was added meanwhile the server asks to look again); with no picture at all
 * the owner says so explicitly. Taking it back keeps the comment as what to fix. Owner only: any other role sees the button off, with the reason.
 */
export function AcceptControl({ projectId, row, shots, shotsLoaded, owner, className }: { projectId: string; row: Pick<BuildRow, "key" | "status" | "shots">; shots: readonly ShotItem[]; shotsLoaded: boolean; owner: boolean; className?: string }) {
  const t = useT()
  const utils = trpc.useUtils()
  const accept = trpc.design.acceptScreen.useMutation()
  const unaccept = trpc.design.unacceptScreen.useMutation()
  const [form, setForm] = useState<"accept" | "unaccept" | null>(null)
  const [comment, setComment] = useState("")
  const [ack, setAck] = useState(false)
  const button = acceptButton({ owner, status: row.status, shots: row.shots })
  const pending = accept.isPending || unaccept.isPending
  const close = () => { setForm(null); setComment(""); setAck(false) }
  const refresh = () => {
    void utils.design.get.invalidate()
    void utils.design.screenNotes.invalidate()
    void utils.design.screenShots.invalidate()
  }
  if (button.action === "none") return null

  const submit = async () => {
    try {
      if (form === "accept") {
        await accept.mutateAsync({
          projectId, screen: row.key, ...(comment.trim() ? { comment: comment.trim() } : {}),
          ...(button.needsAck ? { withoutShots: true } : { seenShotIds: shots.map((s) => s.id) }),
        })
        toast.success(t("structure.designBuild.accept.done"))
      } else {
        await unaccept.mutateAsync({ projectId, screen: row.key, ...(comment.trim() ? { comment: comment.trim() } : {}) })
        toast.success(t("structure.designBuild.accept.undone"))
      }
      close()
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t("structure.designBuild.accept.failed"))
    } finally {
      refresh()
    }
  }

  if (form) {
    const accepting = form === "accept"
    const waiting = accepting && !button.needsAck && !shotsLoaded
    const blocked = pending || waiting || (accepting && button.needsAck && !ack)
    return (
      <div className={cn("flex min-w-0 flex-col gap-1.5", className)} onClick={(e) => e.stopPropagation()} data-testid="build-accept-form" data-mode={form}>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          maxLength={PIPELINE_LIMITS.noteText}
          rows={2}
          placeholder={t(accepting ? "structure.designBuild.accept.commentPlaceholder" : "structure.designBuild.accept.fixPlaceholder")}
          aria-label={t("structure.designBuild.accept.comment")}
          className="min-h-[44px] w-full resize-y rounded-md border border-foreground/15 bg-background px-2 py-1 text-body text-foreground placeholder:text-muted-foreground focus:border-[#0034FF] focus:outline-none"
          data-testid="build-accept-comment"
        />
        {accepting && button.needsAck ? (
          <label className="flex items-start gap-1.5 text-meta text-muted-foreground" data-testid="build-accept-ack-label">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5" data-testid="build-accept-ack" />
            <span>{t("structure.designBuild.accept.withoutShots")}</span>
          </label>
        ) : null}
        <div className="flex items-center gap-1.5">
          <button type="button" disabled={blocked} onClick={() => void submit()} className={cn(small, accepting ? "bg-[#0034FF] font-medium text-white hover:bg-[#0034FF]/90" : "bg-foreground/[0.08] text-foreground hover:bg-foreground/[0.12]")} data-testid="build-accept-confirm">
            {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : accepting ? <Check className="h-3 w-3" /> : null}
            {t(accepting ? "structure.designBuild.accept.confirm" : "structure.designBuild.accept.unacceptConfirm")}
          </button>
          <button type="button" disabled={pending} onClick={close} className={cn(small, "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground")} data-testid="build-accept-cancel">{t("structure.designBuild.accept.cancel")}</button>
        </div>
      </div>
    )
  }

  const unaccepting = button.action === "unaccept"
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        disabled={!button.enabled}
        onClick={() => setForm(unaccepting ? "unaccept" : "accept")}
        title={button.reason ? t(`structure.designBuild.accept.blocked.${button.reason}`) : undefined}
        className={cn(small, "h-7 w-fit px-2.5", unaccepting ? "bg-foreground/[0.08] text-foreground hover:bg-foreground/[0.12]" : "bg-[#0034FF] font-medium text-white hover:bg-[#0034FF]/90")}
        data-testid={unaccepting ? "build-unaccept" : "build-accept"}
        data-reason={button.reason ?? ""}
      >
        {t(unaccepting ? "structure.designBuild.accept.unaccept" : "structure.designBuild.accept.accept")}
      </button>
      {button.reason ? <span className="text-[10.5px] leading-4 text-muted-foreground" data-testid="build-accept-reason">{t(`structure.designBuild.accept.blocked.${button.reason}`)}</span> : null}
    </div>
  )
}
