"use client"

import { memo } from "react"
import { useT } from "../../../lib/i18n"

interface AgentToolInterruptedProps {
  toolName: string
  subtitle?: string
}

export const AgentToolInterrupted = memo(function AgentToolInterrupted({
  toolName,
  subtitle,
}: AgentToolInterruptedProps) {
  const t = useT()
  return (
    <div className="flex items-center gap-2 rounded-md py-0 min-h-5 px-2">
      <span className="text-meta text-muted-foreground">
        {t("chatTools.toolInterrupted.interrupted", { name: toolName })}
      </span>
      {subtitle && (
        <span className="text-meta text-muted-foreground truncate">
          {subtitle}
        </span>
      )}
    </div>
  )
})
