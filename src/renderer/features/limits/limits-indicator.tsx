"use client"

import { memo } from "react"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { useLocale, useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { isWindowCurrent, limitTone, limitsForProvider, tightestLimit } from "../../../shared/usage-limits"
import { formatCredits, formatFreshness, formatLimitMoment, formatPercent, formatWindowLine } from "../../../shared/usage-limits-format"
import { openLimitsSettings, useNow, useUsageLimits } from "./use-usage-limits"

/** «Лимит Kimi: 33 %»: the provider's tightest limit as one line (a tooltip of the model picker); null when it reports none. */
export function useLimitHint(providerId: string | null | undefined): string | null {
  const t = useT()
  const now = useNow()
  const { data } = useUsageLimits()
  const entry = limitsForProvider(data, providerId)
  if (!entry || entry.family === "local") return null
  const tight = tightestLimit(entry, now)
  if (!tight) return null
  return t("limits.indicator.label", { provider: entry.label, percent: tight.blocked ? t("limits.indicator.blocked") : formatPercent(tight.usedPercent) })
}

/**
 * The current provider's tightest limit next to the model picker («62%»),
 * amber from 80 %, red from 95 %; the windows in the tooltip. Nothing when
 * the provider reports nothing (or is a local model).
 */
export const LimitsIndicator = memo(function LimitsIndicator({ providerId, className, quiet = false }: { providerId: string | null | undefined; className?: string; /** Shown only when the limit is close (from 80 %); otherwise it is a line of the model picker's tooltip */ quiet?: boolean }) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const { data } = useUsageLimits()
  const entry = limitsForProvider(data, providerId)
  if (!entry || entry.family === "local") return null
  const tight = tightestLimit(entry, now)
  if (!tight) return null
  const tone = limitTone(tight.usedPercent)
  if (quiet && tone === "ok" && !tight.blocked) return null
  const options = { t, locale, now }
  const value = tight.blocked ? t("limits.indicator.blocked") : formatPercent(tight.usedPercent)
  const windows = entry.windows.filter((window) => isWindowCurrent(window, now) && (window.usedPercent != null || window.resetsAt != null))
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={openLimitsSettings}
          aria-label={t("limits.indicator.label", { provider: entry.label, percent: value })}
          className={cn(
            "flex h-7 items-center rounded-md px-1.5 text-meta tabular-nums transition-colors hover:bg-muted/50",
            tone === "critical" ? "text-destructive" : tone === "warning" ? "text-warning" : "text-muted-foreground hover:text-foreground",
            className,
          )}
        >
          {quiet ? t("limits.indicator.label", { provider: entry.label, percent: value }) : value}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={8} className="max-w-[280px]">
        <div className="flex flex-col gap-0.5 text-meta">
          <p className="font-medium text-foreground">{t("limits.indicator.title", { provider: entry.label })}</p>
          {entry.blockedUntil != null && (
            <p className="text-destructive">
              {entry.blockedUntil ? t("limits.page.blocked", { moment: formatLimitMoment(entry.blockedUntil, options) }) : t("limits.page.blockedUnknown")}
            </p>
          )}
          {windows.map((window) => <p key={window.id} className="text-muted-foreground">{formatWindowLine(window, options)}</p>)}
          {entry.credits && <p className="text-muted-foreground">{formatCredits(entry.credits, options)}</p>}
          {entry.updatedAt != null && <p className="text-muted-foreground/80">{formatFreshness(entry.updatedAt, options)}</p>}
          <p className="text-muted-foreground/80">{t("limits.indicator.more")}</p>
        </div>
      </TooltipContent>
    </Tooltip>
  )
})
