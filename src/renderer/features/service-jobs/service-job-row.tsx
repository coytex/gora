"use client"

import { memo } from "react"
import { BackgroundTasks } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { serviceJobStatusOfRun, type ServiceJobNote, type ServiceJobStatus } from "../../../shared/service-jobs"
import { ToolRowShell, type ToolRowStatus } from "../agents/ui/agent-tool-row"
import { useDock } from "../dock/use-dock"

const ROW_STATUS: Record<ServiceJobStatus, ToolRowStatus> = { running: "pending", done: "done", failed: "error", stopped: "interrupted" }

/**
 * The note a background job leaves in the chat (a message of Gora, not the owner's and not the main agent's):
 * «Фоновая задача: <название>» with its status and a one-line reason, drawn like the «Субагент закончил» row. A click
 * opens the helper in «Фоновые задачи». While the note says "running" the live state of the helper is read, so the
 * row follows it before the stored note catches up.
 */
export const ServiceJobRow = memo(function ServiceJobRow({ note, chatId }: { note: ServiceJobNote; chatId: string }) {
  const t = useT()
  const { openPanel } = useDock()
  const live = trpc.subagents.backgroundRuns.useQuery(
    { chatIds: [chatId], limit: 100 },
    { enabled: note.status === "running", staleTime: 2_000, refetchInterval: 4_000 },
  )
  const run = note.status === "running" ? live.data?.find((item) => item.runId === note.runId) : undefined
  const status: ServiceJobStatus = run ? serviceJobStatusOfRun(run.status) : note.status
  const reason = (run?.statusReason ?? note.reason ?? "").split("\n")[0]!.trim()
  const open = () => { openPanel("tasks", { reveal: { kind: "task", taskId: `run:${note.runId}` } }) }
  return (
    <div data-service-job-note data-job-kind={note.kind} data-job-status={status} className="min-w-0 max-w-full">
      <ToolRowShell
        icon={BackgroundTasks}
        status={ROW_STATUS[status]}
        verb={t("chatTools.serviceJob.verb")}
        target={status === "failed" && reason ? `${note.title} · ${reason}` : note.title}
        statusLabel={t(`chatTools.serviceJob.status.${status}`)}
        open={false}
        onToggle={open}
        expandLabel={t("chatTools.serviceJob.open")}
        partType="service-job"
      />
    </div>
  )
})
