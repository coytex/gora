"use client"

import { memo, useEffect } from "react"
import type { AgentMode } from "../../agents/atoms"
import type { TabId } from "../dock-model"
import { ChangesTab, type ChangesTabProps } from "./changes-tab"
import { FilesDockTab } from "./files-tab"
import { OverviewTab } from "./overview-tab"
import { ResultsTab } from "../../results/results-tab"
import { GoalTab } from "../../results/goal-tab"
import { StructureTab } from "../../structure"
import { ArtifactDockTab } from "./artifact-tab"
import { VerifyTab } from "../../verify/verify-tab"
import { PlanTab } from "./plan-tab"
import { PreviewTab } from "./preview-tab"
import { TasksTab } from "./tasks-tab"
import { TerminalTab } from "./terminal-tab"
import { publishDockContext, retractDockContext } from "../../mobile-shell/phone/areas/project/dock-context"

/** Everything the tab bodies need from the chat. active-chat builds it once; the dock hands it to `DockTabContent`. */
export interface DockTabContext {
  /** Workspace chat id */
  chatId: string
  /** Null when the chat has no working copy: Изменения, Файлы, Превью and Терминал are not applicable then */
  worktreePath: string | null
  /** Active sub-chat: its steps and its plan */
  activeSubChatId: string | null
  planPath: string | null
  planRefetchTrigger?: number
  mode: AgentMode
  /** «Собрать по плану» */
  onBuildPlan?: () => void
  onOpenMcpSettings?: () => void
  /** The diff and git data of «Изменения» */
  changes?: Omit<ChangesTabProps, "chatId" | "worktreePath" | "visible">
  /** The terminal scope: "path:<dir>" (shared) or "ws:<chatId>" (isolated) */
  terminalScopeKey?: string
}

/**
 * One tab body. `visible` is true while the tab is on screen (the active tab on top, or an expanded section): «Превью» uses it
 * to mount on first show and unload after ten minutes hidden, «Изменения» to mount its diff on first show.
 * The dock should hide inactive bodies with visibility, not unmount them, so xterm and the webview keep their state.
 */
export const DockTabContent = memo(function DockTabContent({
  tab,
  ctx,
  visible,
  onActivity,
}: {
  tab: TabId
  ctx: DockTabContext
  visible: boolean
  /** Something new happened in the body (terminal output): the dock may light the tab's dot */
  onActivity?: () => void
}) {
  // The phone shows this chat's panels full screen (mobile-shell/phone/areas/project): the always-mounted «Превью» body hands over the context
  useEffect(() => {
    if (tab !== "preview") return
    publishDockContext(ctx)
    return () => retractDockContext(ctx)
  }, [tab, ctx])
  switch (tab) {
    case "details":
      return (
        <OverviewTab
          chatId={ctx.chatId}
          activeSubChatId={ctx.activeSubChatId}
          planPath={ctx.planPath}
          planRefetchTrigger={ctx.planRefetchTrigger}
          mode={ctx.mode}
          onBuildPlan={ctx.onBuildPlan}
          onOpenMcpSettings={ctx.onOpenMcpSettings}
        />
      )
    case "changes":
      return ctx.changes ? (
        <ChangesTab
          {...ctx.changes}
          chatId={ctx.chatId}
          worktreePath={ctx.worktreePath}
          visible={visible}
        />
      ) : null
    case "files":
      return (
        <FilesDockTab chatId={ctx.chatId} worktreePath={ctx.worktreePath} />
      )
    case "preview":
      return ctx.worktreePath ? <PreviewTab chatId={ctx.chatId} visible={visible} /> : null
    case "results":
      return <ResultsTab chatId={ctx.chatId} />
    case "goal":
      return <GoalTab chatId={ctx.chatId} />
    case "structure":
      return <StructureTab chatId={ctx.chatId} />
    case "artifact":
      return <ArtifactDockTab chatId={ctx.chatId} visible={visible} />
    case "verify":
      return <VerifyTab chatId={ctx.chatId} />
    case "plan":
      return (
        <PlanTab
          subChatId={ctx.activeSubChatId || ctx.chatId}
          planPath={ctx.planPath}
          planRefetchTrigger={ctx.planRefetchTrigger}
          mode={ctx.mode}
          onBuildPlan={ctx.onBuildPlan}
        />
      )
    case "tasks":
      return <TasksTab chatId={ctx.chatId} />
    case "terminal":
      return ctx.worktreePath && ctx.terminalScopeKey ? (
        <TerminalTab chatId={ctx.chatId} scopeKey={ctx.terminalScopeKey} cwd={ctx.worktreePath} onOutput={onActivity} />
      ) : null
  }
})
