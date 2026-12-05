"use client"

import { memo } from "react"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { activityVerb, liveActivity } from "./live-activity"
import { formatElapsed, type BackgroundItem } from "./model"

/** How many of the newest steps the row's expanded view lists. */
const ROW_STEPS = 6

/**
 * The live view of a running project task in its row: what it does now, when anything last happened, the newest
 * steps and the end of what it wrote, read from the events of its current run. The saved messages only hold finished
 * turns, so before this a task with hundreds of events said «Вывода пока нет».
 */
export const TaskLiveBlock = memo(function TaskLiveBlock({ item, now }: { item: BackgroundItem; now: number }) {
  const t = useT()
  const taskId = item.task?.id ?? ""
  const query = trpc.projectOrchestrator.taskLiveSteps.useQuery(
    { taskId },
    { enabled: !!taskId, refetchInterval: 2_000, placeholderData: (previous) => previous },
  )
  const live = query.data ?? null
  const activity = liveActivity(live, item.waiting ?? item.task?.waiting, now, formatElapsed)
  const steps = live?.steps.slice(-ROW_STEPS) ?? []
  return (
    <div className="space-y-1" data-task-live>
      {activity && (
        <div className={cn("text-meta", activity.kind === "hung" ? "text-negative" : "text-muted-foreground")} data-live-kind={activity.kind}>
          {activity.text}
        </div>
      )}
      {steps.length > 0 ? (
        <ul className="space-y-0.5">
          {steps.map((step) => (
            <li key={step.id} className="flex min-w-0 items-baseline gap-2 text-meta">
              <span className={cn("shrink-0", step.done ? "text-muted-foreground" : "text-foreground")}>{activityVerb(step.tool, step.label)}</span>
              {step.label && <span className={cn("min-w-0 truncate", step.isError ? "text-negative" : "text-muted-foreground")} title={step.label}>{step.label}</span>}
            </li>
          ))}
        </ul>
      ) : (
        !query.isLoading && <div className="text-meta text-muted-foreground">{t("shell.background.helper.liveEmpty")}</div>
      )}
      {live?.textTail && (
        <div className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted/40 px-2 py-1 text-meta text-muted-foreground">{live.textTail}</div>
      )}
    </div>
  )
})
