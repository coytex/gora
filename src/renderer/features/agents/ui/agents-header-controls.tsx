"use client"

import { UnfoldSidebarButton } from "../../sidebar/unfold-sidebar-button"

interface AgentsHeaderControlsProps {
  /** Kept for the callers; the main sidebar is folded by its own atom now. */
  isSidebarOpen?: boolean
  onToggleSidebar?: () => void
  hasUnseenChanges?: boolean
}

/**
 * The start of a content top row (chat header, new-chat form, task board): «Развернуть меню», which shows only while the main
 * sidebar is folded. The old projects column's own open button is gone with that column.
 */
export function AgentsHeaderControls(_props: AgentsHeaderControlsProps = {}) {
  return <UnfoldSidebarButton />
}
