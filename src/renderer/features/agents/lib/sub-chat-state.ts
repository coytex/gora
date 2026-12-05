import { useCallback, useMemo } from "react"
import { getQueryKey } from "@trpc/react-query"
import { getQueryClient } from "../../../contexts/TRPCProvider"
import { trpc } from "../../../lib/trpc"
import { agentChatStore } from "../stores/agent-chat-store"
import { useAgentSubChatStore } from "../stores/sub-chat-store"
import type { ChatRow, SubChatRow } from "./chat-detail"
import { chatMetaQueryKey, useChatMeta, type ChatMetaRow } from "./chat-meta"

/**
 * Sub-chat name, mode and timestamps have one source: the `chats.get` entry in
 * the React Query cache (the SQLite row, refetched after every mutation).
 * Writes are optimistic `setData` patches reverted on error. The Zustand
 * sub-chat store keeps only per-window UI state (open tabs, active tab, pins,
 * split), and Jotai keeps per-viewer preferences.
 */
export type AgentMode = "plan" | "agent"

export interface SubChatMeta {
  id: string
  name: string
  created_at?: string
  updated_at?: string
  mode?: AgentMode
}

const EMPTY_METAS: SubChatMeta[] = []
const EMPTY_IDS: string[] = []

// ── cache access ─────────────────────────────────────────────────────────────

export const chatDetailQueryKey = (chatId: string) => getQueryKey(trpc.chats.get, { id: chatId }, "query")

/** The cached chat: the full `chats.get` entry, else the metadata-only one (no transcripts). */
export function readChatRow(chatId: string): ChatRow | null | undefined {
  const client = getQueryClient()
  if (!client) return undefined
  const full = client.getQueryData<ChatRow | null>(chatDetailQueryKey(chatId))
  if (full !== undefined) return full
  return client.getQueryData<ChatMetaRow | null>(chatMetaQueryKey(chatId)) as ChatRow | null | undefined
}

export function readSubChatRow(chatId: string, subChatId: string): SubChatRow | undefined {
  return readChatRow(chatId)?.subChats?.find((sc) => sc.id === subChatId)
}

/** Update the cached `chats.get` entry only (what the chat view reads); a no-op when it is not cached. */
export function updateChatDetailRow(chatId: string, updater: (chat: ChatRow) => ChatRow): void {
  const client = getQueryClient()
  if (!client) return
  client.setQueryData<ChatRow | null>(chatDetailQueryKey(chatId), (old) => (old ? updater(old) : old))
}

/**
 * Update the cached chat in place, in both entries that describe it (the full
 * one and the metadata-only one); a no-op where the chat is not cached.
 */
export function updateChatRow(chatId: string, updater: (chat: ChatRow) => ChatRow): void {
  updateChatDetailRow(chatId, updater)
  const client = getQueryClient()
  if (!client) return
  client.setQueryData<ChatMetaRow | null>(chatMetaQueryKey(chatId), (old) =>
    old ? (updater(old as unknown as ChatRow) as unknown as ChatMetaRow) : old,
  )
}

export function patchSubChatRow(chatId: string, subChatId: string, patch: Partial<SubChatRow>): void {
  updateChatRow(chatId, (chat) => {
    if (!chat.subChats?.some((sc) => sc.id === subChatId)) return chat
    return { ...chat, subChats: chat.subChats.map((sc) => (sc.id === subChatId ? { ...sc, ...patch } : sc)) }
  })
}

/** Add a row the server has (or will have); keeps an existing row as it is. */
export function insertSubChatRow(chatId: string, row: SubChatRow): void {
  updateChatRow(chatId, (chat) => {
    if (chat.subChats?.some((sc) => sc.id === row.id)) return chat
    return { ...chat, subChats: [...(chat.subChats ?? []), row] }
  })
}

/** Remove a row from the cache; returns it so an undo can put it back. */
export function removeSubChatRow(chatId: string, subChatId: string): SubChatRow | undefined {
  const removed = readSubChatRow(chatId, subChatId)
  updateChatRow(chatId, (chat) => ({ ...chat, subChats: (chat.subChats ?? []).filter((sc) => sc.id !== subChatId) }))
  return removed
}

/** A sent message moves the sub-chat to the top of recency-sorted lists. */
export function bumpSubChatTimestamp(chatId: string, subChatId: string): void {
  patchSubChatRow(chatId, subChatId, { updatedAt: new Date() })
}

export function readSubChatMode(chatId: string, subChatId: string): AgentMode | undefined {
  const mode = readSubChatRow(chatId, subChatId)?.mode
  return mode === "plan" || mode === "agent" ? mode : undefined
}

/**
 * The chat a sub-chat belongs to: the Chat's recorded parent, else the chat the
 * navigation store is showing, else whichever cached chat lists it.
 */
export function findChatIdForSubChat(subChatId: string): string | undefined {
  const parent = agentChatStore.getParentChatId(subChatId)
  if (parent) return parent
  const storeChatId = useAgentSubChatStore.getState().chatId
  if (storeChatId && readSubChatRow(storeChatId, subChatId)) return storeChatId
  const client = getQueryClient()
  if (!client) return storeChatId ?? undefined
  for (const [, data] of client.getQueriesData<ChatRow | null>({ queryKey: getQueryKey(trpc.chats.get) })) {
    if (data?.subChats?.some((sc) => sc.id === subChatId)) return data.id
  }
  for (const [, data] of client.getQueriesData<ChatMetaRow | null>({ queryKey: ["chatMeta"] })) {
    if (data?.subChats?.some((sc) => sc.id === subChatId)) return data.id
  }
  return storeChatId ?? undefined
}

// ── derivation ───────────────────────────────────────────────────────────────

const toIso = (value: Date | string | null | undefined): string | undefined =>
  value instanceof Date ? value.toISOString() : typeof value === "string" ? value : undefined

export function toSubChatMeta(row: SubChatRow): SubChatMeta {
  return {
    id: row.id,
    name: row.name || "New Chat",
    created_at: toIso(row.createdAt) ?? new Date().toISOString(),
    updated_at: toIso(row.updatedAt),
    mode: row.mode === "plan" ? "plan" : "agent",
  }
}

const metasByChat = new WeakMap<object, SubChatMeta[]>()

/** Sub-chat metas of a cached chat (`chats.get` or metadata-only): stable per cached chat object. */
export function selectSubChatMetas(chat: ChatMetaRow | null | undefined): SubChatMeta[] {
  if (!chat) return EMPTY_METAS
  let metas = metasByChat.get(chat)
  if (!metas) {
    metas = (chat.subChats ?? []).map((row) => toSubChatMeta(row as SubChatRow))
    metasByChat.set(chat, metas)
  }
  return metas
}

// Open tabs the chat does not list (stale localStorage ids, a save still in
// flight) keep a stable placeholder so the tab is never lost mid-race.
const placeholders = new Map<string, SubChatMeta>()
function placeholderMeta(id: string): SubChatMeta {
  let meta = placeholders.get(id)
  if (!meta) {
    meta = { id, name: "New Chat", created_at: new Date().toISOString() }
    placeholders.set(id, meta)
  }
  return meta
}

export function withOpenPlaceholders(metas: SubChatMeta[], openSubChatIds: readonly string[]): SubChatMeta[] {
  const known = new Set(metas.map((m) => m.id))
  const missing = openSubChatIds.filter((id) => !known.has(id))
  if (missing.length === 0) return metas
  return [...metas, ...missing.map(placeholderMeta)]
}

/** Imperative twin of `useAllSubChats` (stores, snapshots). */
export function readAllSubChats(chatId: string | null | undefined): SubChatMeta[] {
  if (!chatId) return EMPTY_METAS
  const chat = readChatRow(chatId)
  if (!chat) return EMPTY_METAS
  const store = useAgentSubChatStore.getState()
  return withOpenPlaceholders(selectSubChatMetas(chat), store.chatId === chatId ? store.openSubChatIds : EMPTY_IDS)
}

/** Every sub-chat of a chat (name, mode, timestamps) plus placeholders for open tabs it does not list yet. */
export function useAllSubChats(chatId: string | null | undefined): SubChatMeta[] {
  const query = useChatMeta(chatId)
  const openSubChatIds = useAgentSubChatStore((state) => (chatId && state.chatId === chatId ? state.openSubChatIds : EMPTY_IDS))
  const metas = query.data ? selectSubChatMetas(query.data) : undefined
  return useMemo(() => (metas ? withOpenPlaceholders(metas, openSubChatIds) : EMPTY_METAS), [metas, openSubChatIds])
}

export function useSubChatMeta(chatId: string | null | undefined, subChatId: string): SubChatMeta | undefined {
  const all = useAllSubChats(chatId)
  return useMemo(() => all.find((meta) => meta.id === subChatId), [all, subChatId])
}

// ── mutations with optimistic cache writes ───────────────────────────────────

/**
 * [mode, setMode] of a sub-chat. `setMode` patches the cache at once, persists,
 * and reverts the patch if the server rejects it (a sub-chat the server does
 * not know yet keeps the local mode).
 */
export function useSubChatMode(subChatId: string, chatId?: string | null): [AgentMode, (mode: AgentMode) => void] {
  const resolvedChatId = chatId ?? (subChatId ? findChatIdForSubChat(subChatId) : undefined) ?? null
  const meta = useSubChatMeta(resolvedChatId, subChatId)
  const utils = trpc.useUtils()
  const mutation = trpc.chats.updateSubChatMode.useMutation()
  const setMode = useCallback(
    (mode: AgentMode) => {
      if (!resolvedChatId || !subChatId) return
      const previous = readSubChatMode(resolvedChatId, subChatId)
      if (previous === mode) return
      patchSubChatRow(resolvedChatId, subChatId, { mode })
      mutation.mutate(
        { id: subChatId, mode },
        {
          onSuccess: () => {
            void utils.chats.get.invalidate({ id: resolvedChatId })
            void getQueryClient()?.invalidateQueries({ queryKey: chatMetaQueryKey(resolvedChatId) })
            // a plan answered or re-opened changes the sidebar's pending-approval badges
            void utils.chats.getPendingPlanApprovals.invalidate()
          },
          onError: (error) => {
            // Don't revert if sub-chat not found in DB - it may not be persisted yet
            if (error.message === "Sub-chat not found") {
              console.warn("Sub-chat not found in DB, keeping local mode state")
              return
            }
            if (previous) patchSubChatRow(resolvedChatId, subChatId, { mode: previous })
            console.error("Failed to update sub-chat mode:", error.message)
          },
        },
      )
    },
    [resolvedChatId, subChatId, mutation, utils],
  )
  return [meta?.mode ?? "agent", setMode]
}

/**
 * Rename a sub-chat: the cache shows the new name at once and goes back to the
 * old one if the server rejects it, in which case the error is rethrown for
 * the caller's toast / retry.
 */
export function useRenameSubChat(chatId: string | null | undefined) {
  const mutation = trpc.chats.renameSubChat.useMutation()
  const rename = useCallback(
    async (subChatId: string, name: string): Promise<void> => {
      const previous = chatId ? (readSubChatRow(chatId, subChatId)?.name ?? null) : null
      if (chatId) patchSubChatRow(chatId, subChatId, { name })
      try {
        await mutation.mutateAsync({ id: subChatId, name })
      } catch (error) {
        if (chatId) patchSubChatRow(chatId, subChatId, { name: previous || "New Chat" })
        throw error
      }
    },
    [chatId, mutation],
  )
  return { rename, isPending: mutation.isPending }
}
