import { useState } from "react"
import { modelVariantLabel } from "../../../shared/model-config"
import { toast } from "sonner"
import { Check, EyeOff, RotateCcw } from "../../icons/gora"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu"
import { IconAction } from "../../components/ui/icon-action"
import { cn } from "../../lib/utils"
import { trpc } from "../../lib/trpc"
import { translate, useT } from "../../lib/i18n"

/** Invalidate every task view the desktop shows (strip, list, sidebar). */
export function useRefreshTasks() {
  const utils = trpc.useUtils()
  return () => {
    void utils.projectOrchestrator.tasks.invalidate()
    void utils.projectOrchestrator.tasksSummary.invalidate()
    void utils.projectOrchestrator.overview.invalidate()
    void utils.projectOrchestrator.taskForChat.invalidate()
    void utils.chats.getPendingPlanApprovals.invalidate()
  }
}

function notifySubstitution(result: { modelSubstitution?: { notice: string } } | null | undefined) {
  if (result?.modelSubstitution) toast.info(translate("macDock.taskActions.modelReplaced"), { description: result.modelSubstitution.notice })
}

/**
 * «Повторить» with a model picker: the task's model by default, or the
 * closest available one when the provider dropped it.
 */
export function RetryTaskButton({ taskId }: { taskId: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const models = trpc.projectOrchestrator.taskModels.useQuery({ taskId }, { enabled: open, staleTime: 30_000 })
  const refresh = useRefreshTasks()
  const retry = trpc.projectOrchestrator.retryTask.useMutation({
    onSuccess: (result) => {
      notifySubstitution(result)
      refresh()
    },
    onError: (error) => toast.error(t("macDock.taskActions.retryFailed"), { description: error.message }),
  })
  const data = models.data
  const suggested = data?.suggestedModel ?? null
  const list = data ? [...new Set([...(suggested ? [suggested] : []), ...data.models])] : []
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <IconAction label={t("common.retry")} size="sm" disabled={retry.isPending}
          onClick={(event) => event.stopPropagation()}>
          <RotateCcw />
        </IconAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" onClick={(event) => event.stopPropagation()}>
        <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">
          {data?.model && data.modelAvailable === false
            ? t("macDock.taskActions.modelUnavailable", { model: modelVariantLabel(data.model, undefined, t) })
            : t("macDock.taskActions.retryOnModel")}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {models.isLoading && <DropdownMenuItem disabled>{t("macDock.taskActions.loadingModels")}</DropdownMenuItem>}
        {data && list.length === 0 && (
          <DropdownMenuItem onSelect={() => retry.mutate({ taskId })}>
            {data.model ? modelVariantLabel(data.model, undefined, t) : t("macDock.taskActions.defaultModel")}
          </DropdownMenuItem>
        )}
        {list.map((model) => (
          <DropdownMenuItem key={model} onSelect={() => retry.mutate({ taskId, model })}
            className={cn("justify-between", model === suggested && "font-medium")}>
            <span className="truncate">{modelVariantLabel(model, undefined, t)}</span>
            {model === suggested && <Check className="h-4 w-4 shrink-0" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function DismissTaskButton({ taskId }: { taskId: string }) {
  const t = useT()
  const refresh = useRefreshTasks()
  const dismiss = trpc.projectOrchestrator.dismissTask.useMutation({
    onSuccess: refresh,
    onError: (error) => toast.error(t("macDock.taskActions.dismissFailed"), { description: error.message }),
  })
  return (
    <IconAction label={t("macDock.taskActions.dismiss")} size="sm" disabled={dismiss.isPending}
      onClick={(event) => { event.stopPropagation(); dismiss.mutate({ taskId }) }}>
      <EyeOff />
    </IconAction>
  )
}

export function ResolveTaskButton({ taskId }: { taskId: string }) {
  const t = useT()
  const refresh = useRefreshTasks()
  const resolve = trpc.projectOrchestrator.resolveTask.useMutation({
    onSuccess: refresh,
    onError: (error) => toast.error(t("macDock.taskActions.resolveFailed"), { description: error.message }),
  })
  return (
    <IconAction label={t("macDock.taskActions.markResolved")} size="sm" disabled={resolve.isPending}
      onClick={(event) => { event.stopPropagation(); resolve.mutate({ taskId }) }}>
      <Check />
    </IconAction>
  )
}

/** The actions a task's state allows (failed: retry + dismiss; waiting: resolve), as icon buttons. */
export function TaskAttentionActions({ task }: { task: { id: string; status: string; dismissed?: boolean } }) {
  if (task.dismissed) return null
  if (task.status === "failed") {
    return <><RetryTaskButton taskId={task.id} /><DismissTaskButton taskId={task.id} /></>
  }
  if (task.status === "needs_input" || task.status === "stalled") return <ResolveTaskButton taskId={task.id} />
  return null
}
