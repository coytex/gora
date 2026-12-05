import { useQuery } from "@tanstack/react-query"
import { trpcClient } from "../../lib/trpc"
import { useTaskForChat } from "./task-for-chat"

/** Who a task agent's question waits for: the project's main agent, or the owner (escalated or a question that is theirs). */
export type QuestionHolder = "main" | "owner"

/**
 * The holder of the question a tool call asked in a task chat; null outside a task chat or when the broker has no row
 * for it (an ordinary chat's question is always the owner's).
 */
export function useQuestionHolder(chatId: string | null | undefined, toolCallId: string | null | undefined, enabled = true): QuestionHolder | null {
  const task = useTaskForChat(chatId, { staleTime: 30_000, enabled }).data
  const taskId = task?.id
  const rows = useQuery({
    queryKey: ["task-questions", taskId],
    queryFn: () => trpcClient.projectOrchestrator.questions.query({ taskId: taskId!, history: true }),
    enabled: enabled && Boolean(taskId && toolCallId),
    staleTime: 10_000,
    refetchInterval: 15_000,
  })
  const row = rows.data?.find((item) => item.toolUseId === toolCallId)
  if (!row) return null
  return row.routedTo === "owner" ? "owner" : "main"
}
