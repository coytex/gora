"use client"

import { AlertTriangle, Check, CircleDot, Loader2 } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import type { ScreenBuildStatus } from "../../../../../shared/design-pipeline"

const STYLE: Record<ScreenBuildStatus, string> = {
  planned: "bg-foreground/[0.06] text-muted-foreground",
  in_progress: "bg-[#0034FF]/10 text-[#0034FF] dark:text-[#6f8cff]",
  built: "bg-foreground/[0.1] text-foreground",
  drifted: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  accepted: "bg-[#0034FF] text-white",
}

/** The chip with a screen's build status: planned, in progress, built, drifted, accepted. */
export function StatusBadge({ status, className }: { status: ScreenBuildStatus; className?: string }) {
  const t = useT()
  return (
    <span className={cn("inline-flex h-5 flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-meta leading-5", STYLE[status], className)} title={t(`structure.designBuild.statusHint.${status}`)} data-testid="build-status" data-status={status}>
      {status === "accepted" ? <Check className="h-3 w-3" /> : status === "in_progress" ? <Loader2 className="h-3 w-3 animate-spin" /> : status === "drifted" ? <AlertTriangle className="h-3 w-3" /> : status === "built" ? <CircleDot className="h-3 w-3" /> : null}
      {t(`structure.designBuild.status.${status}`)}
    </span>
  )
}
