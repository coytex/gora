import type { ComponentType } from "react"
import { BackgroundTasks, TabChanges, Artifact, TabDetails, TabFiles, TabGoal, TabPlan, TabPreview, TabResults, TabStructure, TabTerminal, TabVerify } from "../../icons/gora"
import type { TabId } from "./dock-model"

/** The icon of every dock tab: a different silhouette each, drawn in the tab strip, the «+» menu, the rails and the peek. */
export const DOCK_TAB_ICONS: Record<TabId, ComponentType<{ className?: string }>> = {
  details: TabDetails,
  changes: TabChanges,
  files: TabFiles,
  preview: TabPreview,
  results: TabResults,
  goal: TabGoal,
  structure: TabStructure,
  artifact: Artifact,
  verify: TabVerify,
  plan: TabPlan,
  tasks: BackgroundTasks,
  terminal: TabTerminal,
}
