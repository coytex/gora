"use client"

import { memo, useEffect, useMemo, useRef, useState } from "react"
import { FolderSearch } from "../../../icons/gora"
import { useLocale, useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { getToolStatus } from "./agent-tool-registry"
import { ToolRow, ToolRowShell } from "./agent-tool-row"
import { areExploringGroupPropsEqual, formatToolDuration, getToolTiming } from "./agent-tool-utils"

interface AgentExploringGroupProps {
  parts: any[]
  chatStatus?: string
  isStreaming: boolean
}

// Constants for rendering
const MAX_VISIBLE_TOOLS = 5
const TOOL_HEIGHT_PX = 24

const FILE_TOOLS = new Set(["tool-Read", "tool-Grep", "tool-Glob"])
const SEARCH_TOOLS = new Set(["tool-WebSearch", "tool-WebFetch", "tool-ToolSearch"])

/**
 * A run of two or more read-only steps (read, search, fetch) under one summary row, «Изучено: 5 файлов · 2 поиска».
 * Its children are the same rows as anywhere else, each opening to its own details.
 */
export const AgentExploringGroup = memo(function AgentExploringGroup({ parts, chatStatus, isStreaming }: AgentExploringGroupProps) {
  const t = useT()
  const locale = useLocale()
  // Default: expanded while streaming, collapsed when done
  const [isExpanded, setIsExpanded] = useState(isStreaming)
  const scrollRef = useRef<HTMLDivElement>(null)
  const wasStreamingRef = useRef(isStreaming)

  // Auto-collapse when streaming ends (transition from true -> false)
  useEffect(() => {
    if (wasStreamingRef.current && !isStreaming) setIsExpanded(false)
    wasStreamingRef.current = isStreaming
  }, [isStreaming])

  // Auto-scroll to bottom when streaming and new parts added
  useEffect(() => {
    if (isStreaming && isExpanded && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [parts.length, isStreaming, isExpanded])

  const summary = useMemo(() => {
    const fileCount = parts.filter((p) => FILE_TOOLS.has(p.type)).length
    const searchCount = parts.filter((p) => SEARCH_TOOLS.has(p.type)).length
    const skillCount = parts.filter((p) => p.type === "tool-Skill").length
    const bits: string[] = []
    if (fileCount > 0) bits.push(t("chatTools.exploring.files", { count: fileCount }))
    if (searchCount > 0) bits.push(t("chatTools.exploring.searches", { count: searchCount }))
    if (skillCount > 0) bits.push(t("chatTools.exploring.skills", { count: skillCount }))
    return bits.join(" · ")
  }, [parts, t])

  const statuses = parts.map((part) => getToolStatus(part, chatStatus))
  const anyPending = statuses.some((s) => s.isPending)
  const anyInterrupted = statuses.some((s) => s.isInterrupted)
  const settledAll = !anyPending && !anyInterrupted
  const totalMs = settledAll ? parts.reduce((sum, part) => sum + (getToolTiming(part).durationMs ?? 0), 0) : 0
  const verb = anyPending || isStreaming ? t("chatTools.exploring.exploring") : t("chatTools.exploring.explored")

  return (
    <div data-tool-group="exploring">
      <ToolRowShell
        icon={FolderSearch}
        status={anyPending ? "pending" : anyInterrupted ? "interrupted" : "done"}
        verb={`${verb}:`}
        target={summary}
        duration={formatToolDuration(totalMs || undefined, t, locale)}
        open={isExpanded}
        onToggle={() => setIsExpanded((value) => !value)}
        expandLabel={isExpanded ? t("chatTools.row.collapse") : t("chatTools.row.expand")}
        partType="exploring-group"
      />
      {isExpanded && (
        <div className="relative mt-0.5">
          <div
            ref={scrollRef}
            className={cn("space-y-0.5", isStreaming && parts.length > MAX_VISIBLE_TOOLS && "overflow-y-auto scrollbar-hide")}
            style={isStreaming && parts.length > MAX_VISIBLE_TOOLS ? { maxHeight: `${MAX_VISIBLE_TOOLS * TOOL_HEIGHT_PX}px` } : undefined}
          >
            {parts.map((part, idx) => (
              <ToolRow key={part.toolCallId ?? idx} part={part} chatStatus={chatStatus} nested />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}, areExploringGroupPropsEqual)
