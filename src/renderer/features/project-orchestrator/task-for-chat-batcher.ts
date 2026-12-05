// Batching of `projectOrchestrator.taskForChat`: pure, so it needs no tRPC client.

export type TaskForChats = Record<string, any>
export type TaskForChat = TaskForChats[string]

/** Chats asking within this window share one request. */
export const TASK_FOR_CHAT_BATCH_MS = 16

type Waiter = { resolve: (task: TaskForChat) => void; reject: (error: unknown) => void }

/**
 * Collects `taskForChat` asks made close together and answers them with one `taskForChats` call:
 * every mounted composer wants its chat's task, and an event refreshes all of them at once.
 */
export function createTaskForChatBatcher(
  fetchMany: (chatIds: string[]) => Promise<TaskForChats>,
  windowMs = TASK_FOR_CHAT_BATCH_MS,
) {
  let queue = new Map<string, Waiter[]>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    timer = null
    const batch = queue
    queue = new Map()
    fetchMany([...batch.keys()]).then(
      (rows) => {
        for (const [chatId, waiters] of batch) for (const waiter of waiters) waiter.resolve(rows[chatId] ?? null)
      },
      (error) => {
        for (const waiters of batch.values()) for (const waiter of waiters) waiter.reject(error)
      },
    )
  }
  return {
    load(chatId: string): Promise<TaskForChat> {
      return new Promise((resolve, reject) => {
        const waiters = queue.get(chatId) ?? []
        waiters.push({ resolve, reject })
        queue.set(chatId, waiters)
        if (!timer) timer = setTimeout(flush, windowMs)
      })
    },
  }
}
