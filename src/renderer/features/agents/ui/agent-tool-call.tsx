"use client"

import { memo } from "react"
import { ToolRowShell } from "./agent-tool-row"

interface AgentToolCallProps {
  icon: React.ComponentType<{ className?: string }>
  title: string
  subtitle?: React.ReactNode
  tooltipContent?: string
  isPending: boolean
  isError: boolean
  isNested?: boolean
  onClick?: () => void
}

/**
 * A one-line step that carries no details of its own (the single update of a todo list, «Думаю»): the same row
 * as every other step, without a chevron. Steps of a tool are drawn by `ToolRow` (agent-tool-row.tsx).
 */
export const AgentToolCall = memo(
  function AgentToolCall({ icon, title, subtitle, tooltipContent, isPending, isError, isNested, onClick }: AgentToolCallProps) {
    return (
      <ToolRowShell
        icon={icon}
        status={isPending ? "pending" : isError ? "error" : "done"}
        verb={String(title)}
        target={subtitle}
        tooltip={tooltipContent}
        open={false}
        onToggle={onClick ?? (() => undefined)}
        expandable={!!onClick}
        nested={isNested}
        expandLabel={String(title)}
      />
    )
  },
  (prev, next) =>
    prev.title === next.title &&
    prev.subtitle === next.subtitle &&
    prev.tooltipContent === next.tooltipContent &&
    prev.isPending === next.isPending &&
    prev.isError === next.isError &&
    prev.isNested === next.isNested &&
    prev.onClick === next.onClick,
)
