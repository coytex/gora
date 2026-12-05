import { RotateCw } from "../../icons/gora"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { useT } from "../../lib/i18n"
import { useUpdaterActions, useUpdaterStatus } from "./use-updater"

/** Quiet button at the bottom of the left rail: appears only when an update is downloaded and verified. */
export function UpdateIndicator() {
  const t = useT()
  const status = useUpdaterStatus()
  const actions = useUpdaterActions()
  if (!status || status.phase !== "ready") return null
  const label = t("updates.indicator.ready")
  return <Tooltip>
    <TooltipTrigger asChild>
      <button className="gora-update-indicator" aria-label={label} onClick={() => { void actions.install() }}><RotateCw /></button>
    </TooltipTrigger>
    <TooltipContent side="bottom">{label}</TooltipContent>
  </Tooltip>
}
