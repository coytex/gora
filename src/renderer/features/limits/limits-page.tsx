"use client"

import { toast } from "sonner"
import { Button } from "../../components/ui/button"
import { RefreshCw } from "../../icons/gora"
import { useLocale, useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { SettingsCaption, SettingsGroup, SettingsSection } from "../settings/settings-layout"
import { creditsUsedPercent, isWindowCurrent, limitTone, type LimitTone, type LimitWindow, type ProviderLimits } from "../../../shared/usage-limits"
import {
  formatCredits,
  formatLimitMoment,
  formatWindowLine,
  type LimitFormatOptions,
} from "../../../shared/usage-limits-format"
import { useNow, useUsageLimits } from "./use-usage-limits"

const TONE_BAR: Record<LimitTone, string> = { ok: "bg-foreground/35", warning: "bg-warning", critical: "bg-destructive" }

function Bar({ percent, tone }: { percent: number; tone: LimitTone }) {
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-hairline-strong" aria-hidden="true">
      <div className={cn("h-full rounded-full transition-[width] duration-300", TONE_BAR[tone])} style={{ width: `${Math.max(2, Math.min(100, percent))}%` }} />
    </div>
  )
}

function WindowRow({ window, options }: { window: LimitWindow; options: LimitFormatOptions }) {
  const current = isWindowCurrent(window, options.now)
  const percent = window.exhausted ? 100 : window.usedPercent
  const tone = limitTone(percent)
  return (
    <div className="flex flex-col gap-1.5">
      <p className={cn("text-body tabular-nums", tone === "critical" ? "text-destructive" : tone === "warning" ? "text-warning" : "text-foreground")}>
        {formatWindowLine(window, options)}
      </p>
      {current && percent != null && <Bar percent={percent} tone={tone} />}
    </div>
  )
}

function ProviderCard({ entry, options }: { entry: ProviderLimits; options: LimitFormatOptions }) {
  const { t } = options
  const windows = entry.windows.filter((window) => window.usedPercent != null || window.resetsAt != null || window.exhausted)
  const creditPercent = creditsUsedPercent(entry.credits)
  const subtitle = [entry.account, entry.plan ? t("limits.page.plan", { plan: entry.plan }) : null, entry.family === "claude" && entry.providerIds.length === 0 ? t("limits.page.inactive") : null].filter(Boolean).join(" · ")
  const empty = !windows.length && !entry.credits && entry.blockedUntil == null
  return (
    <SettingsGroup data-limits-card={entry.key}>
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <p className="text-body font-medium text-foreground">{entry.label}</p>
            {subtitle && <p className="truncate text-meta text-muted-foreground">{subtitle}</p>}
          </div>
        </div>
        {entry.blockedUntil != null && (
          <p className="text-body text-destructive">
            {entry.blockedUntil ? t("limits.page.blocked", { moment: formatLimitMoment(entry.blockedUntil, options) }) : t("limits.page.blockedUnknown")}
          </p>
        )}
        {windows.map((window) => <WindowRow key={window.id} window={window} options={options} />)}
        {entry.credits && (
          <div className="flex flex-col gap-1.5">
            <p className="text-body tabular-nums text-foreground">{formatCredits(entry.credits, options)}</p>
            {creditPercent != null && <Bar percent={creditPercent} tone={limitTone(creditPercent)} />}
          </div>
        )}
        {entry.note && (entry.note !== "no-data" || empty) ? <SettingsCaption>{t(`limits.page.note.${entry.note}`)}</SettingsCaption> : null}
      </div>
    </SettingsGroup>
  )
}

/** Settings → ИИ → Лимиты: one card per provider / account. */
export function LimitsPage({ title }: { title?: string } = {}) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const utils = trpc.useUtils()
  const { data, isLoading } = useUsageLimits()
  const refresh = trpc.limits.refresh.useMutation({
    onSuccess: (overview) => utils.limits.overview.setData(undefined, overview),
    onError: () => toast.error(t("limits.page.refreshFailed")),
  })
  const options: LimitFormatOptions = { t, locale, now }
  // Local models have no limits: no card for them.
  const providers = (data?.providers ?? []).filter((entry) => entry.family !== "local")
  return (
    <SettingsSection
      id="limits"
      title={title}
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", refresh.isPending && "animate-spin")} aria-hidden="true" />
          {refresh.isPending ? t("limits.page.refreshing") : t("limits.page.refresh")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {!isLoading && providers.length === 0 && <SettingsCaption>{t("limits.page.empty")}</SettingsCaption>}
        {providers.map((entry) => <ProviderCard key={entry.key} entry={entry} options={options} />)}
      </div>
    </SettingsSection>
  )
}
