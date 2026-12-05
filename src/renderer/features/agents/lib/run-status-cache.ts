import { getQueryClient } from "../../../contexts/TRPCProvider"
import { agentChatStore } from "../stores/agent-chat-store"
import { chatMetaQueryKey, fetchChatMeta, getChatMetaSupport, type ChatMetaRow } from "./chat-meta"
import { updateChatDetailRow } from "./sub-chat-state"
import type { ChatRow } from "./chat-detail"

/** The slice of the tRPC utils this handler touches. */
export interface RunStatusUtils {
  chats: {
    get: { invalidate(input: { id: string }): unknown }
    list: { invalidate(): unknown }
    getFileStats: { invalidate(): unknown }
    getPendingPlanApprovals: { invalidate(): unknown }
  }
}

/** A Chat object of this window is mounted for one of the chat's sub-chats: it owns the transcript. */
export function hasLiveChat(chatId: string): boolean {
  return agentChatStore.keys().some((subChatId) => agentChatStore.getParentChatId(subChatId) === chatId)
}

/**
 * The event's own sub-chat has a Chat object here. Only then is that transcript owned by the Chat; a sibling
 * tab that was never opened reads its transcript and stream id from the cached `chats.get` row, which only a
 * refetch can bring up to date (a run driven from a phone or the PWA changed it).
 */
function ownsTranscript(subChatId: string | undefined): boolean {
  return subChatId !== undefined && agentChatStore.keys().includes(subChatId)
}

const SUB_CHAT_FIELDS = ["name", "mode", "provider", "model", "updatedAt", "workingDir"] as const

const same = (a: unknown, b: unknown) => (a instanceof Date || b instanceof Date ? String(a) === String(b) : a === b)

/**
 * Copy fresh metadata into the cached `chats.get` entry without touching any
 * transcript. Returns false when the sets of sub-chats differ (one appeared or
 * went away): then only a full refetch can bring the row.
 */
export function mergeMetaIntoChatRow(chatId: string, meta: ChatMetaRow | null): boolean {
  if (!meta) return false
  let complete = true
  updateChatDetailRow(chatId, (chat) => {
    const known = new Map((chat.subChats ?? []).map((sc) => [sc.id, sc]))
    if (known.size !== meta.subChats.length || meta.subChats.some((sc) => !known.has(sc.id))) {
      complete = false
      return chat
    }
    let changed = false
    const subChats = chat.subChats.map((row) => {
      const fresh = meta.subChats.find((sc) => sc.id === row.id) as Record<string, unknown>
      const patch: Record<string, unknown> = {}
      for (const field of SUB_CHAT_FIELDS) {
        if (field in fresh && !same(fresh[field], (row as Record<string, unknown>)[field])) patch[field] = fresh[field]
      }
      if (Object.keys(patch).length === 0) return row
      changed = true
      return { ...row, ...patch } as typeof row
    })
    return changed ? ({ ...chat, subChats } as ChatRow) : chat
  })
  return complete
}

/** Run events arrive in bursts (start, tool steps, finish, several chats); the sidebar reads follow at most once per second. */
export const RUN_REFRESH_MIN_MS = 1_000

interface Gate { last: number; timer: ReturnType<typeof setTimeout> | null; run: () => void }
const gates = new Map<string, Gate>()

/** Leading + trailing throttle per key: the first call runs now, calls inside the window collapse into one run at its end. */
function throttled(key: string, run: () => void): void {
  const gate = gates.get(key) ?? { last: 0, timer: null, run }
  gates.set(key, gate)
  gate.run = run
  const wait = gate.last + RUN_REFRESH_MIN_MS - Date.now()
  if (wait <= 0 && !gate.timer) {
    gate.last = Date.now()
    run()
    return
  }
  if (gate.timer) return
  gate.timer = setTimeout(() => {
    gate.timer = null
    gate.last = Date.now()
    gate.run()
  }, Math.max(0, wait))
}

/** Drop pending throttled refreshes (tests, sign-out). */
export function resetRunRefreshThrottle(): void {
  for (const gate of gates.values()) if (gate.timer) clearTimeout(gate.timer)
  gates.clear()
}

/**
 * A run started, finished or changed state. Refresh what the screen shows from
 * it, but not by downloading every transcript of the chat:
 *  - the sidebar's list/file/plan reads run at most once per second (leading and trailing, the last event always lands);
 *  - a sub-chat whose Chat object is mounted keeps its transcript (the Chat is the
 *    truth); only its chat's metadata is refetched and merged into the cached row;
 *  - anything else (no Chat for the event's sub-chat, even if a sibling has one) is marked stale, as before.
 * Against a server without `chats.getMeta` a chat cannot be refreshed
 * metadata-only, so `chats.get` is invalidated as it was.
 */
export function handleRunStatusChanged(event: { chatId: string; subChatId?: string; target?: string }, utils: RunStatusUtils): void {
  if (event.target === "subagent") return
  const { chatId } = event
  throttled("chats.list", () => void utils.chats.list.invalidate())
  throttled("chats.getFileStats", () => void utils.chats.getFileStats.invalidate())
  throttled("chats.getPendingPlanApprovals", () => void utils.chats.getPendingPlanApprovals.invalidate())

  const client = getQueryClient()
  if (client && getChatMetaSupport() === "yes" && hasLiveChat(chatId) && ownsTranscript(event.subChatId)) {
    void client
      .fetchQuery({ queryKey: chatMetaQueryKey(chatId), queryFn: () => fetchChatMeta(chatId), staleTime: 0 })
      .then((meta) => {
        if (!mergeMetaIntoChatRow(chatId, meta)) void utils.chats.get.invalidate({ id: chatId })
      })
      .catch(() => void utils.chats.get.invalidate({ id: chatId }))
    return
  }
  void utils.chats.get.invalidate({ id: chatId })
  if (client) void client.invalidateQueries({ queryKey: chatMetaQueryKey(chatId) })
}
