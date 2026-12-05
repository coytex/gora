"use client"

import { engineLabel } from "../../background-tasks/engine-label"
import { trpc } from "../../../lib/trpc"
import { useT } from "../../../lib/i18n"
import { useAgentSubChatStore } from "../stores/sub-chat-store"
import { pickTaskRun } from "./task-engine-run"

/**
 * « · Claude · Fable 5.2»: the engine a Task's subagent runs on, muted, at the end of its row. Mounted only for a
 * Task call that carries an idempotency key (the Gora Task tool); nothing until the run is found.
 */
export function TaskEngineSuffix({ taskKey, startedAt, pending }: { taskKey: string; startedAt: number | null; pending: boolean }) {
  const t = useT()
  const chatId = useAgentSubChatStore((state) => state.chatId)
  const subChatId = useAgentSubChatStore((state) => state.activeSubChatId)
  const runs = trpc.subagents.taskRuns.useQuery(
    { chatId: chatId ?? "", subChatId: subChatId ?? "" },
    { enabled: !!chatId && !!subChatId, staleTime: 30_000, refetchInterval: (query) => (pending && !pickTaskRun(query.state.data, taskKey, startedAt) ? 2_000 : false) },
  )
  const run = pickTaskRun(runs.data, taskKey, startedAt)
  if (!run) return null
  const label = engineLabel(run)
  // The model the engine itself reported; when it is not the one asked for, the tooltip says what was asked.
  const asked = run.askedModel ? t("settings.routing.askedModel", { model: run.askedModel }) : null
  // The engine that really runs it; a child routing moved says so, with the reason on hover.
  return run.moved
    ? <span title={[label, run.moved, asked].filter(Boolean).join(". ")}> · {label} · {t("settings.routing.moved")}</span>
    : <span title={asked ? `${label}. ${asked}` : label}> · {label}</span>
}
