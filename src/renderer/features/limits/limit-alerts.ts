import { useEffect } from "react"
import { toast } from "sonner"
import { currentLocale, translate } from "../../lib/i18n"
import type { LimitAlert } from "../../../shared/usage-limits"
import { formatPercent, formatWindowLine } from "../../../shared/usage-limits-format"
import { openLimitsSettings } from "./open-limits"

/** The toast of a window crossing 80 % / 95 % (the server sends each once per window period). */
export function showLimitAlert(alert: LimitAlert, now = Date.now()): void {
  const percent = formatPercent(alert.usedPercent)
  const title = translate(alert.threshold >= 95 ? "limits.alert.critical" : "limits.alert.warning", { provider: alert.label, percent })
  const description = formatWindowLine(
    { id: alert.windowId, kind: alert.windowKind, minutes: alert.minutes, scope: alert.scope, usedPercent: alert.usedPercent, resetsAt: alert.resetsAt },
    { t: translate, locale: currentLocale(), now },
  )
  const show = alert.threshold >= 95 ? toast.error : toast.warning
  show(title, { id: `limits-${alert.key}-${alert.windowId}`, description, duration: 12_000, action: { label: translate("limits.alert.open"), onClick: openLimitsSettings } })
}

export function useLimitAlerts(): void {
  useEffect(() => window.desktopApi?.onLimitsAlert?.((alert) => showLimitAlert(alert)), [])
}
