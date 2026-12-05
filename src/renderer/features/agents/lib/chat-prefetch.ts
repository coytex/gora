import { useEffect, useMemo, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { chatMetaQueryKey, fetchChatMeta, getChatMetaSupport, isMissingProcedureError, setChatMetaSupport, type ChatMetaRow } from "./chat-meta"
import { OPEN_GC_MS, saveMetaToDisk } from "./chat-open"
import { createTranscriptClient, getTranscriptDisk } from "./transcript-lifecycle"
import { peekTranscript, syncTranscript } from "./transcript-store"
import { readActiveSubChatId } from "../stores/sub-chat-store"

/**
 * Hover (or keyboard focus) on a chat in the sidebar warms the cache for the click that probably follows: the
 * chat's row and the transcript of the sub-chat it would open on.
 *
 * Why this was switched off before: it prefetched `chats.get`, every sub-chat's whole transcript, megabytes per
 * row the mouse crossed, held in memory and queued behind every other call. Now:
 *   - only after the pointer rests on the row for `HOVER_PREFETCH_DELAY_MS`; leaving cancels what has not started;
 *   - the row (`chats.getMeta`, a few KB) always; one transcript, and only when it is small
 *     (`PREFETCH_MAX_BYTES`) and not already stored; larger ones wait for the click;
 *   - one prefetch at a time, a few per minute, never for the chat already open;
 *   - heavy calls travel in their own request, so a prefetch in flight cannot delay a cheap call.
 */
export const HOVER_PREFETCH_DELAY_MS = 150
/** A transcript larger than this is not fetched on hover (it would hold the link for seconds). */
export const PREFETCH_MAX_BYTES = 768 * 1024
/** At most this many transcripts per window of `PREFETCH_BUDGET_WINDOW_MS`. */
export const PREFETCH_BUDGET = 4
export const PREFETCH_BUDGET_WINDOW_MS = 60_000
/** A chat prefetched this recently is not prefetched again. */
export const PREFETCH_COOLDOWN_MS = 20_000

export interface ChatPrefetcherDeps {
  delayMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  /** The chat that is open (never prefetched). */
  isOpen: (chatId: string) => boolean
  loadMeta: (chatId: string) => Promise<ChatMetaRow | null>
  /** Which sub-chat the chat opens on. */
  pickSubChat: (chatId: string, meta: ChatMetaRow) => string | null
  /** True when the transcript is already in memory at this revision. */
  hasTranscript: (subChatId: string, revision: number | undefined) => boolean
  loadTranscript: (input: { chatId: string; subChatId: string; revision: number | undefined; bytes: number | undefined }) => Promise<unknown>
}

export interface ChatPrefetcher {
  /** The pointer or focus is on a chat row. */
  intent(chatId: string): void
  /** The pointer or focus left (a chat id, or any when omitted): what has not started is dropped. */
  cancel(chatId?: string): void
  dispose(): void
  /** Transcripts requested so far (tests). */
  readonly started: number
}

export function createChatPrefetcher(deps: ChatPrefetcherDeps): ChatPrefetcher {
  const delay = deps.delayMs ?? HOVER_PREFETCH_DELAY_MS
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let pending: { chatId: string; timer: unknown; token: { cancelled: boolean } } | null = null
  let running: { chatId: string; token: { cancelled: boolean } } | null = null
  const lastDone = new Map<string, number>()
  const budget: number[] = []
  let started = 0

  const run = async (chatId: string, token: { cancelled: boolean }) => {
    if (running || deps.isOpen(chatId)) return
    const last = lastDone.get(chatId)
    if (last !== undefined && now() - last < PREFETCH_COOLDOWN_MS) return
    running = { chatId, token }
    try {
      const meta = await deps.loadMeta(chatId)
      lastDone.set(chatId, now())
      if (!meta || token.cancelled || deps.isOpen(chatId)) return
      const subChatId = deps.pickSubChat(chatId, meta)
      const row = subChatId ? meta.subChats.find((sc) => sc.id === subChatId) : undefined
      if (!subChatId || !row) return
      if (deps.hasTranscript(subChatId, row.messageRevision)) return
      if (row.messagesBytes === undefined || row.messagesBytes > PREFETCH_MAX_BYTES) return
      const cutoff = now() - PREFETCH_BUDGET_WINDOW_MS
      while (budget.length > 0 && budget[0] < cutoff) budget.shift()
      if (budget.length >= PREFETCH_BUDGET) return
      budget.push(now())
      started += 1
      await deps.loadTranscript({ chatId, subChatId, revision: row.messageRevision, bytes: row.messagesBytes })
    } catch {
      /* a prefetch that fails is only a click that is not faster */
    } finally {
      running = null
    }
  }

  return {
    intent(chatId) {
      if (pending?.chatId === chatId) return
      this.cancel()
      const token = { cancelled: false }
      pending = {
        chatId,
        token,
        timer: setTimer(() => {
          if (pending?.token === token) pending = null
          void run(chatId, token)
        }, delay),
      }
    },
    cancel(chatId) {
      // What already started its row call cannot be taken back, but it will not start the heavy transcript call.
      if (running && (chatId === undefined || running.chatId === chatId)) running.token.cancelled = true
      if (!pending || (chatId !== undefined && pending.chatId !== chatId)) return
      clearTimer(pending.timer)
      pending.token.cancelled = true
      pending = null
    },
    dispose() {
      this.cancel()
    },
    get started() {
      return started
    },
  }
}

/** The sidebar's prefetcher, wired to the query cache, the transcript store and the open chat. */
export function useChatHoverPrefetch(isOpen: (chatId: string) => boolean): ChatPrefetcher {
  const queryClient = useQueryClient()
  const isOpenRef = useRef(isOpen)
  isOpenRef.current = isOpen
  const prefetcher = useMemo(
    () =>
      createChatPrefetcher({
        isOpen: (chatId) => isOpenRef.current(chatId),
        loadMeta: async (chatId) => {
          if (getChatMetaSupport() === "no") return null
          try {
            const row = await queryClient.fetchQuery({
              queryKey: chatMetaQueryKey(chatId),
              queryFn: () => fetchChatMeta(chatId),
              staleTime: 30_000,
              gcTime: OPEN_GC_MS,
            })
            saveMetaToDisk(chatId, row)
            return row
          } catch (error) {
            if (isMissingProcedureError(error)) setChatMetaSupport("no")
            return null
          }
        },
        pickSubChat: (chatId, meta) => {
          const saved = readActiveSubChatId(chatId)
          if (saved && meta.subChats.some((sc) => sc.id === saved)) return saved
          const newest = [...meta.subChats].sort((a, b) => +new Date(b.updatedAt ?? 0) - +new Date(a.updatedAt ?? 0))[0]
          return newest?.id ?? null
        },
        hasTranscript: (subChatId, revision) => revision !== undefined && peekTranscript(subChatId)?.revision === revision,
        loadTranscript: ({ chatId, subChatId, revision, bytes }) =>
          syncTranscript({ subChatId, chatId, revision, bytes, client: createTranscriptClient(), disk: getTranscriptDisk() }),
      }),
    [queryClient],
  )
  useEffect(() => () => prefetcher.dispose(), [prefetcher])
  return prefetcher
}
