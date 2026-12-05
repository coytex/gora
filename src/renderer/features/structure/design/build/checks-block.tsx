"use client"

import { Check } from "../../../../icons/gora"
import { useT } from "../../../../lib/i18n"
import { cn } from "../../../../lib/utils"
import type { ChecksSummary } from "./build-model"

/**
 * The short result of the checks under a screen's pictures: how many findings block and how many only warn, and the rules that
 * failed with their counts (ids as the checks name them). Nothing failing reads as a quiet «checks are clean».
 */
export function ChecksBlock({ summary, className }: { summary: ChecksSummary; className?: string }) {
  const t = useT()
  if (summary.blocking === 0 && summary.warn === 0) {
    return <p className={cn("flex items-center gap-1 text-meta text-muted-foreground", className)} data-testid="build-checks" data-clean="true"><Check className="h-3 w-3" />{t("structure.designBuild.checks.clean")}</p>
  }
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)} data-testid="build-checks" data-clean="false">
      <div className="flex flex-wrap items-center gap-1.5">
        {summary.blocking > 0 ? <span className="rounded-full bg-red-500/10 px-2 text-meta leading-5 text-red-700 dark:text-red-400" data-testid="build-checks-block">{t("structure.designBuild.checks.block", { count: summary.blocking })}</span> : null}
        {summary.warn > 0 ? <span className="rounded-full bg-amber-500/15 px-2 text-meta leading-5 text-amber-700 dark:text-amber-400" data-testid="build-checks-warn">{t("structure.designBuild.checks.warn", { count: summary.warn })}</span> : null}
      </div>
      {summary.rules.length > 0 ? (
        <ul className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5" data-testid="build-checks-rules">
          {summary.rules.map((r) => (
            <li key={`${r.rule}|${r.severity}`} className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-muted-foreground" data-rule={r.rule} data-severity={r.severity}>
              <span className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", r.severity === "block" ? "bg-red-500" : "bg-amber-500")} />
              <span className="min-w-0 truncate">{r.rule}</span>
              {r.count > 1 ? <span className="tabular-nums">×{r.count}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {summary.partial ? <p className="text-[10.5px] text-muted-foreground" data-testid="build-checks-partial">{t("structure.designBuild.checks.partial")}</p> : null}
    </div>
  )
}
