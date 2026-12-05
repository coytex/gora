import { useEffect, useSyncExternalStore } from "react"
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { trpc, trpcClient } from "../../../lib/trpc"
import type { ChatRow, SubChatRow } from "./chat-detail"

/**
 * Chat metadata without transcripts.
 *
 * `chats.get` ships every sub-chat's whole transcript (megabytes, over a link
 * that carries about 0.4 MB/s). Observers that need only names, modes, the
 * project or the branch read `chats.getMeta` instead, when the server has it.
 * Against an older server the first call fails with "no such procedure"; the
 * desktop then remembers that for the session and reads `chats.get` as before.
 */
export type ChatMetaRow = Omit<ChatRow, "subChats"> & {
  subChats: Array<Omit<SubChatRow, "messages"> & { messages?: SubChatRow["messages"]; messagesBytes?: number }>
}

/** Metadata changes only through events that invalidate it, so it can stay fresh for a minute. */
export const CHAT_META_STALE_MS = 60_000

export const chatMetaQueryKey = (chatId: string) => ["chatMeta", chatId] as const

// ── server support, detected once ────────────────────────────────────────────

export type ChatMetaSupport = "unknown" | "yes" | "no"
let support: ChatMetaSupport = "unknown"
const listeners = new Set<() => void>()

export const getChatMetaSupport = (): ChatMetaSupport => support
export function setChatMetaSupport(next: ChatMetaSupport): void {
  if (support === next) return
  support = next
  for (const listener of listeners) listener()
}
export const subscribeChatMetaSupport = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The server answered "no such procedure" (an older gora-server). */
export function isMissingProcedureError(error: unknown): boolean {
  const e = error as { message?: unknown; data?: { code?: unknown } } | null
  const message = typeof e?.message === "string" ? e.message : ""
  return /no\s+"?(query|mutation|subscription)"?-?\s*procedure|procedure on path|no procedure/i.test(message)
}

type MetaClient = { chats: { getMeta: { query: (input: { chatId: string }) => Promise<ChatMetaRow | null> } } }

/** One `chats.getMeta` call; learns whether the server has the procedure. */
export async function fetchChatMeta(chatId: string): Promise<ChatMetaRow | null> {
  try {
    const row = await (trpcClient as unknown as MetaClient).chats.getMeta.query({ chatId })
    setChatMetaSupport("yes")
    return row
  } catch (error) {
    if (isMissingProcedureError(error)) setChatMetaSupport("no")
    throw error
  }
}

// ── keep the metadata cache in step with `chats.get` ─────────────────────────

const bridged = new WeakSet<QueryClient>()

/**
 * Whatever invalidates a chat's `chats.get` entry (a new sub-chat, a rename, a
 * mode change, a fork) also invalidates its metadata: the two describe the same row.
 */
export function bridgeChatMetaInvalidation(client: QueryClient): void {
  if (bridged.has(client)) return
  bridged.add(client)
  // The chat view no longer keeps a `chats.get` entry (it reads the row and the transcripts separately), and
  // invalidating a query that is not cached raises no event. So the request itself is watched: an invalidation of
  // `chats.get` (of one chat, of all, or of everything under `chats`) also invalidates the matching metadata.
  const invalidate = client.invalidateQueries.bind(client)
  client.invalidateQueries = ((filters?: Parameters<QueryClient["invalidateQueries"]>[0], options?: Parameters<QueryClient["invalidateQueries"]>[1]) => {
    const key = (filters as { queryKey?: unknown[] } | undefined)?.queryKey
    const path = Array.isArray(key) ? key[0] : undefined
    const target = ["chats", "get"]
    if (Array.isArray(path) && path.length <= 2 && path.every((part, i) => part === target[i])) {
      const id = path.length === 2 ? (key?.[1] as { input?: { id?: unknown } } | undefined)?.input?.id : undefined
      void invalidate({ queryKey: typeof id === "string" ? chatMetaQueryKey(id) : ["chatMeta"] })
    }
    return invalidate(filters, options)
  }) as QueryClient["invalidateQueries"]
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "invalidate") return
    const key = event.query.queryKey as unknown[]
    const path = key[0]
    if (!Array.isArray(path) || path[0] !== "chats" || path[1] !== "get") return
    const id = (key[1] as { input?: { id?: unknown } } | undefined)?.input?.id
    if (typeof id === "string") void client.invalidateQueries({ queryKey: chatMetaQueryKey(id) })
  })
}

// ── hook ─────────────────────────────────────────────────────────────────────

/**
 * The chat row for observers that do not read transcripts: `chats.getMeta` when
 * the server has it, else the shared `chats.get` entry (which then carries transcripts, as before).
 */
export function useChatMeta(
  chatId: string | null | undefined,
  options: { enabled?: boolean; staleTime?: number } = {},
): { data: ChatMetaRow | null | undefined; isLoading: boolean } {
  const queryClient = useQueryClient()
  useEffect(() => bridgeChatMetaInvalidation(queryClient), [queryClient])
  const supported = useSyncExternalStore(subscribeChatMetaSupport, getChatMetaSupport, getChatMetaSupport)
  const enabled = !!chatId && options.enabled !== false
  const staleTime = options.staleTime ?? CHAT_META_STALE_MS

  const meta = useQuery({
    queryKey: chatMetaQueryKey(chatId ?? ""),
    enabled: enabled && supported !== "no",
    staleTime,
    retry: (count, error) => !isMissingProcedureError(error) && count < 2,
    queryFn: () => fetchChatMeta(chatId!),
  })
  const full = trpc.chats.get.useQuery({ id: chatId! }, { enabled: enabled && supported === "no", staleTime })
  const source = supported === "no" ? full : meta
  return { data: source.data as ChatMetaRow | null | undefined, isLoading: source.isLoading }
}
