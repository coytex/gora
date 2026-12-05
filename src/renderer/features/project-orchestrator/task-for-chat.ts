import { useQuery } from "@tanstack/react-query"
import { getQueryKey } from "@trpc/react-query"
import { trpc, trpcClient } from "../../lib/trpc"
import { createTaskForChatBatcher } from "./task-for-chat-batcher"

export type TaskForChat = Awaited<ReturnType<typeof trpcClient.projectOrchestrator.taskForChat.query>>

const batcher = createTaskForChatBatcher((chatIds) => trpcClient.projectOrchestrator.taskForChats.query({ chatIds }))

/**
 * `projectOrchestrator.taskForChat` for one chat, fetched through the shared batch. It keeps the procedure's
 * query key, so `utils.projectOrchestrator.taskForChat.invalidate()` and `setData` reach it as before.
 */
export function useTaskForChat(
  chatId: string | null | undefined,
  options: { enabled?: boolean; staleTime?: number; refetchInterval?: number | false } = {},
) {
  const id = chatId ?? ""
  return useQuery({
    queryKey: getQueryKey(trpc.projectOrchestrator.taskForChat, { chatId: id }, "query"),
    queryFn: () => batcher.load(id) as Promise<TaskForChat>,
    enabled: Boolean(chatId) && (options.enabled ?? true),
    staleTime: options.staleTime ?? 30_000,
    refetchInterval: options.refetchInterval ?? false,
  })
}
