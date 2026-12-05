"use client"

import { memo, useCallback, useMemo, useState } from "react"
import { ChevronDown, ChevronRight, Plus, X } from "../../../icons/gora"
import { trpc } from "../../../lib/trpc"
import { useChatMeta } from "../../agents/lib/chat-meta"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { Button } from "../../../components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../../components/ui/tooltip"
import {
  PlanComposer,
  type PlanComposerResult,
  type PlanProvider,
} from "./plan-composer"

type PlanPhase = "prep" | "agents" | "integration" | "done"
type TaskStatus = "pending" | "running" | "finished" | "error"
type PhaseStatus = "running" | "finished" | "error"

interface PlanTaskState {
  id: string
  title: string
  status: TaskStatus
  message?: string
}

interface PlanSummary {
  total: number
  succeeded: number
  failed: number
}

interface PlanState {
  planId: string
  branch: string
  status: "running" | "completed" | "error"
  startedAt: number
  phase: PlanPhase
  prepStatus?: PhaseStatus
  prepCommit?: string
  prepError?: string
  tasks: PlanTaskState[]
  integrationStatus?: PhaseStatus
  integrationError?: string
  commit?: string
  summary?: PlanSummary
  logLines: string[]
}

// Local mirror of the backend PlanChunk union (defined in subagents.ts).
// Kept local so the UI compiles independently of the backend export.
type PlanChunk =
  | { type: "plan-start"; planId: string; branch: string; taskCount: number }
  | { type: "prep-start" }
  | { type: "prep-finish"; commit?: string }
  | { type: "prep-error"; message: string }
  | { type: "agent-start"; taskId: string; title: string }
  | { type: "agent-finish"; taskId: string; success: boolean }
  | { type: "agent-error"; taskId: string; message: string }
  | { type: "integration-start" }
  | { type: "integration-finish"; success: boolean }
  | { type: "integration-error"; message: string }
  | {
      type: "plan-complete"
      planId: string
      branch: string
      commit?: string
      summary: PlanSummary
    }
  | { type: "error"; message: string }

interface ActivePlanEntry {
  planId: string
  branch: string
  status: "running" | "completed" | "error"
  startedAt: number
  taskCount: number
  succeeded: number
  failed: number
}

function taskDot(status: TaskStatus): string {
  switch (status) {
    case "running":
      return "bg-primary"
    case "finished":
      return "bg-positive"
    case "error":
      return "bg-negative"
    default:
      return "bg-muted-foreground/40"
  }
}

function phaseDot(status?: PhaseStatus): string {
  switch (status) {
    case "running":
      return "bg-primary"
    case "finished":
      return "bg-positive"
    case "error":
      return "bg-negative"
    default:
      return "bg-muted-foreground/40"
  }
}

function providerLabel(provider: PlanProvider): string {
  switch (provider) {
    case "claude-code":
      return "Claude"
    case "codex":
      return "Codex"
    case "cursor":
      return "Cursor"
    case "opencode":
      return "OpenCode"
    case "qwen":
      return "Qwen"
    case "kimi":
      return "Kimi"
    default:
      return provider
  }
}

interface PlansWidgetProps {
  chatId: string
}

export const PlansWidget = memo(function PlansWidget({ chatId }: PlansWidgetProps) {
  const t = useT()
  const [plans, setPlans] = useState<Record<string, PlanState>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [composerOpen, setComposerOpen] = useState(false)
  const [pendingLaunch, setPendingLaunch] = useState<PlanComposerResult | null>(null)

  // Resolve the main repo path (cwd) from the chat's project.
  const chatQuery = useChatMeta(chatId)
  const cwd = chatQuery.data?.project?.path ?? null

  // Poll active plans while any are running.
  const activePlansQuery = trpc.subagents.activePlans.useQuery(undefined, {
    refetchInterval: (query) => {
      const data = query.state.data
      if (data && data.some((p) => p.status === "running")) return 1500
      return false
    },
    refetchOnWindowFocus: true,
  })

  const cancelPlanMutation = trpc.subagents.cancelPlan.useMutation({
    onSuccess: () => activePlansQuery.refetch(),
  })

  const activePlans = (activePlansQuery.data ?? []) as ActivePlanEntry[]

  // Merge local live plans with polled active plans (dedupe by planId).
  const mergedPlans = useMemo(() => {
    const map = new Map<string, PlanState>()
    for (const plan of Object.values(plans)) map.set(plan.planId, plan)
    for (const entry of activePlans) {
      if (map.has(entry.planId)) continue
      map.set(entry.planId, {
        planId: entry.planId,
        branch: entry.branch,
        status: entry.status,
        startedAt: entry.startedAt,
        phase: "done",
        tasks: [],
        summary: {
          total: entry.taskCount,
          succeeded: entry.succeeded,
          failed: entry.failed,
        },
        logLines: [],
      })
    }
    return Array.from(map.values()).sort((a, b) => b.startedAt - a.startedAt)
  }, [plans, activePlans])

  const applyChunk = useCallback((planId: string, chunk: PlanChunk) => {
    setPlans((prev) => {
      const existing =
        prev[planId] ??
        ({
          planId,
          branch: "",
          status: "running",
          startedAt: Date.now(),
          phase: "prep",
          tasks: [],
          logLines: [],
        } satisfies PlanState)
      const next: PlanState = { ...existing, tasks: [...existing.tasks] }

      switch (chunk.type) {
        case "plan-start":
          next.branch = chunk.branch
          next.phase = "prep"
          break
        case "prep-start":
          next.prepStatus = "running"
          next.phase = "prep"
          break
        case "prep-finish":
          next.prepStatus = "finished"
          next.prepCommit = chunk.commit
          next.phase = "agents"
          break
        case "prep-error":
          next.prepStatus = "error"
          next.prepError = chunk.message
          next.phase = "agents"
          next.logLines = [...next.logLines, `Prep error: ${chunk.message}`]
          break
        case "agent-start": {
          next.phase = "agents"
          const idx = next.tasks.findIndex((t) => t.id === chunk.taskId)
          if (idx === -1) {
            next.tasks.push({
              id: chunk.taskId,
              title: chunk.title,
              status: "running",
            })
          } else {
            next.tasks[idx] = {
              ...next.tasks[idx],
              title: chunk.title,
              status: "running",
            }
          }
          break
        }
        case "agent-finish": {
          const idx = next.tasks.findIndex((t) => t.id === chunk.taskId)
          if (idx !== -1) {
            next.tasks[idx] = {
              ...next.tasks[idx],
              status: chunk.success ? "finished" : "error",
            }
          }
          const title = idx !== -1 ? next.tasks[idx].title : chunk.taskId
          next.logLines = [
            ...next.logLines,
            `Finished ${title} (${chunk.success ? "ok" : "fail"})`,
          ]
          break
        }
        case "agent-error": {
          const idx = next.tasks.findIndex((t) => t.id === chunk.taskId)
          if (idx !== -1) {
            next.tasks[idx] = {
              ...next.tasks[idx],
              status: "error",
              message: chunk.message,
            }
          }
          next.logLines = [
            ...next.logLines,
            `Error ${chunk.taskId}: ${chunk.message}`,
          ]
          break
        }
        case "integration-start":
          next.phase = "integration"
          next.integrationStatus = "running"
          break
        case "integration-finish":
          next.integrationStatus = chunk.success ? "finished" : "error"
          next.logLines = [
            ...next.logLines,
            `Integration ${chunk.success ? "ok" : "fail"}`,
          ]
          break
        case "integration-error":
          next.integrationStatus = "error"
          next.integrationError = chunk.message
          next.logLines = [
            ...next.logLines,
            `Integration error: ${chunk.message}`,
          ]
          break
        case "plan-complete":
          next.branch = chunk.branch
          next.commit = chunk.commit
          next.summary = chunk.summary
          next.status = chunk.summary.failed > 0 ? "completed" : "completed"
          next.phase = "done"
          break
        case "error":
          next.status = "error"
          next.logLines = [...next.logLines, `Error: ${chunk.message}`]
          break
      }

      return { ...prev, [planId]: next }
    })
  }, [])

  // Subscribe to the launched plan's event stream.
  trpc.subagents.runPlan.useSubscription(
    pendingLaunch && cwd
      ? {
          planId: pendingLaunch.planId,
          cwd,
          branch: pendingLaunch.branch,
          base: pendingLaunch.base,
          provider: pendingLaunch.provider,
          model: pendingLaunch.model,
          mode: pendingLaunch.mode,
          prep: pendingLaunch.prep,
          tasks: pendingLaunch.tasks,
          integration: pendingLaunch.integration,
        }
      : undefined as never,
    {
      enabled: !!pendingLaunch && !!cwd,
      onData: (chunk) => {
        if (!pendingLaunch) return
        applyChunk(pendingLaunch.planId, chunk as PlanChunk)
        if ((chunk as PlanChunk).type === "plan-complete") {
          setPendingLaunch(null)
          activePlansQuery.refetch()
        }
      },
      onError: (err) => {
        if (!pendingLaunch) return
        applyChunk(pendingLaunch.planId, {
          type: "error",
          message: err.message,
        })
        setPendingLaunch(null)
      },
    },
  )

  const handleLaunch = useCallback((plan: PlanComposerResult) => {
    setPlans((prev) => ({
      ...prev,
      [plan.planId]: {
        planId: plan.planId,
        branch: plan.branch,
        status: "running",
        startedAt: Date.now(),
        phase: "prep",
        prepStatus: undefined,
        tasks: plan.tasks.map((t) => ({
          id: t.id,
          title: t.title,
          status: "pending" as TaskStatus,
        })),
        logLines: [],
      },
    }))
    setExpanded((prev) => ({ ...prev, [plan.planId]: true }))
    setPendingLaunch(plan)
  }, [])

  const handleCancel = useCallback((planId: string) => {
    cancelPlanMutation.mutate({ planId })
  }, [cancelPlanMutation])

  const toggleExpand = useCallback((planId: string) => {
    setExpanded((prev) => ({ ...prev, [planId]: !prev[planId] }))
  }, [])

  if (mergedPlans.length === 0) {
    return (
      <div>
        <div className="flex h-7 items-center justify-between">
          <span className="text-meta text-muted-foreground">{t("shell.plans.empty")}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setComposerOpen(true)}
                className="h-5 w-5 p-0 hover:bg-foreground/10 text-muted-foreground hover:text-foreground rounded-md"
                aria-label={t("shell.plans.new")}
              >
                <Plus className="h-3 w-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">{t("shell.plans.new")}</TooltipContent>
          </Tooltip>
        </div>
        <PlanComposer
          open={composerOpen}
          onOpenChange={setComposerOpen}
          onLaunch={handleLaunch}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-end">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setComposerOpen(true)}
              className="h-5 w-5 p-0 hover:bg-foreground/10 text-muted-foreground hover:text-foreground rounded-md"
              aria-label={t("shell.plans.new")}
            >
              <Plus className="h-3 w-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="left">{t("shell.plans.new")}</TooltipContent>
        </Tooltip>
      </div>

      {mergedPlans.map((plan) => {
        const isOpen = expanded[plan.planId] ?? false
        const isRunning = plan.status === "running"
        return (
          <div
            key={plan.planId}
            className="rounded-md border border-hairline overflow-hidden"
          >
            <div
              className="flex items-center gap-2 px-2 py-1 hover:bg-foreground/[0.04] cursor-pointer select-none"
              onClick={() => toggleExpand(plan.planId)}
            >
              {isOpen ? (
                <ChevronDown className="h-3 w-3 text-muted-foreground shrink-0" />
              ) : (
                <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />
              )}
              <span
                className={cn(
                  "h-2 w-2 rounded-full shrink-0",
                  plan.status === "running"
                    ? "bg-primary"
                    : plan.status === "error"
                      ? "bg-negative"
                      : "bg-positive",
                )}
              />
              <span className="text-meta text-foreground truncate flex-1">
                {plan.branch || plan.planId.slice(0, 8)}
              </span>
              {plan.summary && (
                <span className="text-meta text-muted-foreground tabular-nums shrink-0">
                  {plan.summary.succeeded}/{plan.summary.total}
                </span>
              )}
              {isRunning && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={(e) => {
                        e.stopPropagation()
                        handleCancel(plan.planId)
                      }}
                      disabled={cancelPlanMutation.isPending}
                      className="h-5 w-5 p-0 hover:bg-foreground/10 text-muted-foreground hover:text-foreground rounded-md flex-shrink-0"
                      aria-label={t("shell.plans.cancel")}
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">{t("shell.plans.cancel")}</TooltipContent>
                </Tooltip>
              )}
            </div>

            {isOpen && (
              <div className="px-2 pb-1 pt-1 flex flex-col gap-1">
                {plan.commit && (
                  <div className="text-meta text-muted-foreground font-mono truncate">
                    {plan.branch}@{plan.commit.slice(0, 7)}
                  </div>
                )}

                <div className="grid grid-cols-[1fr_1.5fr_auto] gap-1 text-meta text-muted-foreground px-1">
                  <span>{t("shell.plans.agent")}</span>
                  <span>{t("shell.plans.task")}</span>
                  <span></span>
                </div>

                {plan.tasks.length === 0 && (
                  <div className="text-meta text-muted-foreground px-1 py-1">
                    {t("shell.plans.noTasks")}
                  </div>
                )}

                {plan.tasks.map((task) => (
                  <div
                    key={task.id}
                    className="grid grid-cols-[1fr_1.5fr_auto] gap-1 items-center text-meta px-1 py-1 rounded-md hover:bg-foreground/[0.04]"
                  >
                    <span className="text-muted-foreground truncate">
                      {providerLabel((pendingLaunch?.provider ?? "cursor") as PlanProvider)}
                    </span>
                    <span className="text-foreground truncate" title={task.title}>
                      {task.title}
                    </span>
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        taskDot(task.status),
                      )}
                      title={task.message ?? task.status}
                    />
                  </div>
                ))}

                {plan.prepStatus && (
                  <div className="flex items-center gap-2 text-meta px-1 py-1">
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        phaseDot(plan.prepStatus),
                      )}
                    />
                    <span className="text-muted-foreground">{t("shell.plans.prep")}</span>
                    {plan.prepCommit && (
                      <span className="text-meta font-mono text-muted-foreground truncate">
                        {plan.prepCommit.slice(0, 7)}
                      </span>
                    )}
                  </div>
                )}

                {plan.integrationStatus && (
                  <div className="flex items-center gap-2 text-meta px-1 py-1">
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        phaseDot(plan.integrationStatus),
                      )}
                    />
                    <span className="text-muted-foreground">{t("shell.plans.integration")}</span>
                    {plan.integrationError && (
                      <span className="text-meta text-negative truncate">
                        {plan.integrationError}
                      </span>
                    )}
                  </div>
                )}

                {plan.logLines.length > 0 && (
                  <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
                    {plan.logLines.map((line, i) => (
                      <div
                        key={i}
                        className="text-meta text-muted-foreground font-mono px-1"
                      >
                        {line}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}

      <PlanComposer
        open={composerOpen}
        onOpenChange={setComposerOpen}
        onLaunch={handleLaunch}
      />
    </div>
  )
})
