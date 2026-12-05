"use client"

import { memo, useRef } from "react"
import type { AgentMode } from "../../agents/atoms"
import { AgentPlanBody } from "../../agents/ui/agent-plan-body"
import { useFocusOnRequest } from "./use-focus-on-request"

export interface PlanTabProps {
  /** Active sub-chat: the plan belongs to it */
  subChatId: string
  planPath: string | null
  planRefetchTrigger?: number
  mode: AgentMode
  /** «Собрать по плану» (only shown in plan mode) */
  onBuildPlan?: () => void
}

/** «План»: the active sub-chat's plan document over the full height of the dock. */
export const PlanTab = memo(function PlanTab({ subChatId, planPath, planRefetchTrigger, mode, onBuildPlan }: PlanTabProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  useFocusOnRequest("plan", rootRef)
  return (
    <div ref={rootRef} tabIndex={-1} className="h-full min-h-0 outline-none">
      <AgentPlanBody
        chatId={subChatId}
        planPath={planPath}
        refetchTrigger={planRefetchTrigger}
        mode={mode}
        onBuildPlan={onBuildPlan}
      />
    </div>
  )
})
