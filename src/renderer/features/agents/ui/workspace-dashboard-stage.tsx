import type { ReactNode } from "react"
import { motion } from "motion/react"
import { ChatViewVisibilityContext } from "../context/chat-view-visibility"
import { cn } from "../../../lib/utils"

// The layer that is not shown stays mounted (its state survives) but turns visibility:hidden once the 0.18 s crossfade has ended:
// a hidden layer then costs no paint, no hit testing and no tab stops. Showing it again is immediate.
const LAYER_SHOWN = "visible"
const LAYER_HIDDEN = "invisible [transition:visibility_0s_linear_0.2s]"

export function WorkspaceDashboardStage({
  view,
  dashboard,
  workspace,
}: {
  view: "workspace" | "dashboard"
  dashboard: ReactNode
  workspace: ReactNode
}) {
  const dashboardActive = view === "dashboard"
  return (
    <div className="relative h-full overflow-hidden bg-transparent">
      {/* Quiet crossfade between the Hub/dashboard and the projects workspace */}
      <motion.div
        initial={false}
        animate={{
          opacity: dashboardActive ? 1 : 0,
          x: dashboardActive ? 0 : 8,
        }}
        transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
        aria-hidden={!dashboardActive}
        data-layer-inactive={!dashboardActive || undefined}
        className={cn(
          "absolute inset-0",
          dashboardActive
            ? "z-20 pointer-events-auto"
            : "z-10 pointer-events-none",
          dashboardActive ? LAYER_SHOWN : LAYER_HIDDEN,
        )}
      >
        <ChatViewVisibilityContext.Provider value={dashboardActive}>
          {dashboard}
        </ChatViewVisibilityContext.Provider>
      </motion.div>
      <motion.div
        initial={false}
        animate={{
          opacity: dashboardActive ? 0 : 1,
          x: dashboardActive ? -8 : 0,
        }}
        transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
        aria-hidden={dashboardActive}
        data-layer-inactive={dashboardActive || undefined}
        className={cn(
          "absolute inset-0",
          dashboardActive
            ? "z-10 pointer-events-none"
            : "z-20 pointer-events-auto",
          dashboardActive ? LAYER_HIDDEN : LAYER_SHOWN,
        )}
      >
        <ChatViewVisibilityContext.Provider value={!dashboardActive}>
          {workspace}
        </ChatViewVisibilityContext.Provider>
      </motion.div>
    </div>
  )
}
