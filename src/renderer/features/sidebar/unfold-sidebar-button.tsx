"use client"

import "./main-sidebar.css"
import { MenuUnfold } from "../../icons/gora"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { useT } from "../../lib/i18n"
import { useSidebarFold } from "../mobile-shell/state"

/**
 * «Развернуть меню»: the folded sidebar keeps no toggle of its own, so this 32px icon button stands at the very start of the
 * content panel's top row (the chat header, «Рабочие проекты», Settings, the task board, the Hub pages) and brings the sidebar
 * back. It grows in with the fold (width 0 → 32px, opacity) and is out of the tab order while the sidebar is open.
 * One component, included by the shared headers (`AgentsHeaderControls`, `NavigationButtons`) and the two that have their own.
 */
export function UnfoldSidebarButton() {
  const t = useT()
  const { showUnfold: folded, unfold } = useSidebarFold()
  const label = t("shell.mainSidebar.unfoldMenu")
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-no-drag=""
          data-unfold-sidebar=""
          aria-label={label}
          aria-hidden={folded ? undefined : true}
          tabIndex={folded ? undefined : -1}
          onClick={unfold}
          className="gora-unfold-sidebar"
          style={{ width: folded ? 32 : 0, opacity: folded ? 1 : 0, pointerEvents: folded ? undefined : "none" }}
        >
          <MenuUnfold size={16} />
        </button>
      </TooltipTrigger>
      {folded && <TooltipContent side="bottom">{label}</TooltipContent>}
    </Tooltip>
  )
}
