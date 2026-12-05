"use client"

import { DelegatedTarget } from "../../gora-agents/agent-mark"
import { memo, useEffect, useRef, useState } from "react"
import { useLocale, useT } from "../../../lib/i18n"
import { BackgroundTasks } from "../../../icons/gora"
import { SparklesIcon } from "../../../components/ui/icons"
import { IconAction } from "../../../components/ui/icon-action"
import type { DockReveal } from "../../dock/dock-model"
import { useDock } from "../../dock/use-dock"
import { getToolStatus } from "./agent-tool-registry"
import { ToolRow, ToolRowShell, toolRowStatus } from "./agent-tool-row"
import { ToolText } from "./agent-tool-text"
import { areTaskToolPropsEqual, formatToolDuration, getToolOutputText, getToolTiming, oneLine } from "./agent-tool-utils"
import { cn } from "../../../lib/utils"
import { TaskEngineSuffix } from "./task-engine-suffix"

interface AgentTaskToolProps {
  part: any
  nestedTools: any[]
  chatStatus?: string
}

// Constants for rendering
const MAX_VISIBLE_TOOLS = 5
const TOOL_HEIGHT_PX = 24

/**
 * The «Фоновые» row of a subagent card: `run:<runId>` when the part carries the run id. Tool parts do not carry it
 * yet, then the tab opens without a selection.
 */
export function taskRevealFor(part: { output?: any; callProviderMetadata?: any }): DockReveal | undefined {
  const runId = part.callProviderMetadata?.custom?.runId ?? part.output?.runId
  return typeof runId === "string" && runId ? { kind: "task", taskId: `run:${runId}` } : undefined
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="mb-0.5 text-meta text-muted-foreground">{children}</div>
}

/**
 * A subagent: one row (status, name, task, duration) that opens to the prompt it was given, its steps as the same
 * rows the main list uses, and the result it returned.
 */
export const AgentTaskTool = memo(function AgentTaskTool({ part, nestedTools, chatStatus }: AgentTaskToolProps) {
  const t = useT()
  const locale = useLocale()
  const status = getToolStatus(part, chatStatus)
  const { isPending } = status
  // Rule 10: the card opens «Фоновые» with its run selected, when the part names the run
  const { isShown, openPanel } = useDock()
  const panelOpen = isShown("tasks")
  const reveal = taskRevealFor(part)

  const [isExpanded, setIsExpanded] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Elapsed time of a running task
  const [elapsedMs, setElapsedMs] = useState(0)
  // ACP providers (Codex, Kimi) may send no start time: count from when the running card first showed.
  const [shownAt] = useState(() => Date.now())
  const timing = getToolTiming(part)
  const startedAt = timing.startedAt ?? shownAt

  useEffect(() => {
    if (!isPending) return
    setElapsedMs(Date.now() - startedAt)
    const interval = setInterval(() => setElapsedMs(Date.now() - startedAt), 1000)
    return () => clearInterval(interval)
  }, [isPending, startedAt])

  const hasNestedTools = nestedTools.length > 0

  // Auto-scroll to bottom while steps are added to a running task
  useEffect(() => {
    if (isPending && isExpanded && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [nestedTools.length, isPending, isExpanded])

  const description = oneLine(part.input?.description || "", 120)
  const prompt = typeof part.input?.prompt === "string" ? part.input.prompt : ""
  const result = getToolOutputText(part)
  const duration = formatToolDuration(isPending ? elapsedMs : timing.durationMs, t, locale)
  const taskKey = typeof part.input?.idempotencyKey === "string" && part.input.idempotencyKey ? part.input.idempotencyKey : null
  const rowStatus = toolRowStatus(status)
  const name = typeof part.input?.subagent_type === "string" && part.input.subagent_type !== "unknown-agent" ? part.input.subagent_type : ""
  const verb = isPending ? t("chatTools.taskTool.working") : status.isInterrupted ? t("chatTools.toolInterrupted.interrupted", { name: t("chatTools.taskTool.subagent") }) : t("chatTools.taskTool.finished")

  return (
    <div data-tool-type="tool-Task">
      <ToolRowShell
        icon={SparklesIcon}
        status={rowStatus}
        verb={verb}
        target={taskKey ? <><DelegatedTarget slug={name} text={description} plain={description || name} /><TaskEngineSuffix taskKey={taskKey} startedAt={timing.startedAt ?? null} pending={isPending} /></> : <DelegatedTarget slug={name} text={description} plain={description || name} />}
        duration={duration}
        statusLabel={rowStatus === "error" ? t("chatTools.row.error") : undefined}
        open={isExpanded}
        onToggle={() => setIsExpanded((value) => !value)}
        expandLabel={isExpanded ? t("chatTools.row.collapse") : t("chatTools.row.expand")}
        partType="tool-Task"
        trailing={
          // The panel lists this run with its status and a stop button
          !panelOpen ? (
            <IconAction
              label={t("chatTools.taskTool.showInPanel")}
              size="sm"
              onClick={(e) => {
                e.stopPropagation()
                openPanel("tasks", reveal ? { reveal } : undefined)
              }}
              className="size-5 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3"
            >
              <BackgroundTasks />
            </IconAction>
          ) : undefined
        }
      />

      {isExpanded && (
        <div data-tool-details className="mx-2 mb-1 mt-0.5 space-y-2 rounded-md border border-hairline bg-muted/30 px-2 py-1.5">
          {prompt && (
            <div>
              <Label>{t("chatTools.row.prompt")}</Label>
              <ToolText text={prompt} tone="normal" maxHeight={200} />
            </div>
          )}
          {hasNestedTools && (
            <div>
              <Label>{t("chatTools.row.steps")}</Label>
              <div
                ref={scrollRef}
                className={cn("-mx-2 space-y-0.5", isPending && nestedTools.length > MAX_VISIBLE_TOOLS && "overflow-y-auto scrollbar-hide")}
                style={isPending && nestedTools.length > MAX_VISIBLE_TOOLS ? { maxHeight: `${MAX_VISIBLE_TOOLS * TOOL_HEIGHT_PX}px` } : undefined}
              >
                {nestedTools.map((nestedPart, idx) => (
                  <ToolRow key={nestedPart.toolCallId ?? idx} part={nestedPart} chatStatus={chatStatus} nested />
                ))}
              </div>
            </div>
          )}
          {result && (
            <div>
              <Label>{t("chatTools.row.result")}</Label>
              <ToolText text={result} tone={status.isError ? "error" : "muted"} maxHeight={320} />
            </div>
          )}
          {!prompt && !hasNestedTools && !result && (
            <div className="text-meta text-muted-foreground">{isPending ? t("chatTools.row.waiting") : t("chatTools.row.noDetails")}</div>
          )}
        </div>
      )}
    </div>
  )
}, areTaskToolPropsEqual)
