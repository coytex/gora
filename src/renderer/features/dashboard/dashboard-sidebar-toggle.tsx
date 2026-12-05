"use client"

import { useAtom, useAtomValue } from "jotai"
import { rootViewAtom } from "../agents/atoms"
import { agentsSidebarOpenAtom } from "../../lib/atoms"
import { AgentsHeaderControls } from "../agents/ui/agents-header-controls"

/**
 * "Open sidebar" affordance for the Dashboard section headers. Renders the
 * button only when the left sidebar is closed, so the section nav (and the
 * Workspace toggle it hosts) is always reachable.
 */
export function DashboardSidebarToggle() {
  const [open, setOpen] = useAtom(agentsSidebarOpenAtom)
  const rootView = useAtomValue(rootViewAtom)
  if (rootView === "dashboard") return null
  return (
    <AgentsHeaderControls isSidebarOpen={open} onToggleSidebar={() => setOpen(true)} />
  )
}
