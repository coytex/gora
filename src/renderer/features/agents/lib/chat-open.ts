import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import superjson from "superjson"
import { normalizeChatDetail, parseSubChatMessagesShared, useChatDetail, type ChatRow, type SubChatRow } from "./chat-detail"
import {
  bridgeChatMetaInvalidation,
  chatMetaQueryKey,
  fetchChatMeta,
  getChatMetaSupport,
  isMissingProcedureError,
  setChatMetaSupport,
  subscribeChatMetaSupport,
  type ChatMetaRow,
} from "./chat-meta"
import { createTranscriptClient, getTranscriptDisk } from "./transcript-lifecycle"
import {
  isTranscriptDownloading,
  peekTranscript,
  subscribeTranscripts,
  type SeededFrom,
  syncTranscript,
  transcriptsVersion,
  type TranscriptEntry,
} from "./transcript-store"

/**
 * How the chat view reads a chat: the row (names, tabs, modes) from `chats.getMeta`, each sub-chat's transcript
 * from the transcript store (memory, then disk, then only what changed over the network), instead of one
 * `chats.get` that ships every sub-chat's whole transcript before anything can be drawn.
 *
 * Against a server without `chats.getMeta` / `getSubChatMessages` the first call fails with "no such procedure";
 * the window then remembers that and reads `chats.get` as before (`legacy`).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>

/** A chat row stays in memory this long after its view closed (reopening is then instant). */
export const OPEN_GC_MS = 30 * 60_000
/** The row is re-read on open when older than this. */
export const OPEN_META_STALE_MS = 2_000
/** A row fetched less than this long before the view opened still counts as current for starting a Chat. */
export const META_TRUST_MS = 30_000
/** The refresh indicator appears only when the refresh takes longer than this (no flicker). */
export const REFRESH_INDICATOR_DELAY_MS = 450

export type SubChatOpenDetail = ReturnType<typeof composeSubChat>
export type ChatOpenDetail = Omit<NonNullable<ReturnType<typeof normalizeChatDetail>>, "subChats"> & { subChats: SubChatOpenDetail[] }

type RowLike = Omit<SubChatRow, "messages"> & { messages?: SubChatRow["messages"]; messagesBytes?: number }

/**
 * One sub-chat as the chat view reads it. `transcriptReady` says its messages are really there (a stored copy, or
 * rows that carry them, like an optimistic new tab): a Chat is created only from a ready sub-chat, never from an
 * empty list that is merely not loaded yet.
 */
export function composeSubChat(sc: RowLike, entry: TranscriptEntry | undefined) {
  const inline = typeof sc.messages === "string" || Array.isArray(sc.messages)
  const messages: AnyObj[] = entry
    ? entry.messages
    : inline
      ? parseSubChatMessagesShared(sc as Pick<SubChatRow, "id" | "messages" | "messageRevision">)
      : []
  return {
    ...sc,
    created_at: sc.createdAt,
    updated_at: sc.updatedAt,
    messages,
    stream_id: typeof sc.streamId === "string" && sc.streamId.length > 0 ? sc.streamId : null,
    transcriptReady: Boolean(entry) || inline,
    /** The messages come from the transcript store (not from inline rows): only those may seed a swap later. */
    transcriptFromStore: Boolean(entry),
    /** Index of the first loaded message in the whole transcript (0 unless only the last page is loaded). */
    transcriptStart: entry?.start ?? 0,
    transcriptTotal: entry?.total ?? messages.length,
    transcriptRevision: entry?.revision ?? sc.messageRevision ?? null,
  }
}

/** The chat as the view reads it, from a metadata row and the stored transcripts. Unchanged parts keep their identity. */
export function composeChatDetail(
  meta: ChatMetaRow | null | undefined,
  lookup: (subChatId: string) => TranscriptEntry | undefined,
  memo: Map<string, { sc: object; entry: TranscriptEntry | undefined; out: SubChatOpenDetail }>,
): ChatOpenDetail | null {
  if (!meta) return null
  const seen = new Set<string>()
  const subChats = (meta.subChats ?? []).map((sc) => {
    seen.add(sc.id)
    const entry = lookup(sc.id)
    const hit = memo.get(sc.id)
    if (hit && hit.sc === sc && hit.entry === entry) return hit.out
    const out = composeSubChat(sc as RowLike, entry)
    memo.set(sc.id, { sc, entry, out })
    return out
  })
  for (const id of memo.keys()) if (!seen.has(id)) memo.delete(id)
  return { ...(meta as unknown as ChatRow), meta: null, subChats } as unknown as ChatOpenDetail
}

/** The sub-chats whose transcripts a chat view needs now: the shown tab, split panes, pinned and the recent tabs. */
export function wantedSubChatIds(view: {
  activeSubChatId: string | null
  splitPaneIds: readonly string[]
  pinnedSubChatIds: readonly string[]
  openSubChatIds: readonly string[]
}, maxMounted = 3): string[] {
  const ids: string[] = []
  const add = (id: string | null | undefined) => {
    if (id && !ids.includes(id)) ids.push(id)
  }
  add(view.activeSubChatId)
  for (const id of view.splitPaneIds) add(id)
  // A chat with many pinned tabs must not download them all on open: the rest load when they are shown.
  for (const id of view.pinnedSubChatIds.slice(0, maxMounted)) add(id)
  for (const id of view.openSubChatIds.slice(-maxMounted)) add(id)
  return ids
}

// ── what a Chat was created from ────────────────────────────────────────────

const seeds = new Map<string, SeededFrom>()
export const rememberSeed = (subChatId: string, seed: SeededFrom): void => { seeds.set(subChatId, seed) }
export const getSeed = (subChatId: string): SeededFrom | undefined => seeds.get(subChatId)
export const forgetSeed = (subChatId: string): void => { seeds.delete(subChatId) }

// ── the meta row on disk ─────────────────────────────────────────────────────

/** A failed call: the server lacks the procedure (read `chats.get` from now on) or it simply failed (show or retry). */
export function classifySyncError(error: unknown): "legacy" | "failed" {
  return isMissingProcedureError(error) ? "legacy" : "failed"
}

/** Put the chat row saved by an earlier run into the query cache, unless it already has one. Resolves true when it did. */
export async function restoreMetaFromDisk(client: QueryClient, chatId: string): Promise<boolean> {
  const key = chatMetaQueryKey(chatId)
  if (client.getQueryData(key) !== undefined) return false
  const disk = getTranscriptDisk()
  if (!disk) return false
  try {
    const record = await disk.getMeta(chatId)
    if (!record || client.getQueryData(key) !== undefined) return false
    client.setQueryData(key, superjson.parse<ChatMetaRow | null>(record.text), { updatedAt: record.savedAt })
    return true
  } catch {
    return false
  }
}

export function saveMetaToDisk(chatId: string, row: ChatMetaRow | null | undefined): void {
  const disk = getTranscriptDisk()
  if (!disk || !row) return
  try {
    // The inline transcripts of a legacy row must never be written under a "meta" record.
    const slim = { ...row, subChats: row.subChats.map(({ messages: _messages, ...rest }) => rest) }
    void disk.putMeta(chatId, superjson.stringify(slim)).catch(() => {})
  } catch {
    /* an unserialisable row is simply not cached */
  }
}

// ── hook ─────────────────────────────────────────────────────────────────────

export interface ChatOpenState {
  data: ChatOpenDetail | null | undefined
  /** Nothing to show yet: no row, or (when `needsTranscript`) not even a stored transcript for it. */
  isLoading: boolean
  /** Content is shown while the row or a transcript is still being checked against the server. */
  refreshing: boolean
  /** The server could not be asked and nothing is stored for what the view needs. */
  error: unknown
  retry: () => void
  /**
   * The row was read from the server (or the server could not be asked) since this view opened. Until then the
   * row, and a stream id in it, may be from the last run.
   */
  metaCurrent: boolean
  /** This window reads `chats.get` (the server lacks the new procedures). */
  legacy: boolean
}

/**
 * What the view shows, from what it has. Cached content never waits for the network: the skeleton is for the case
 * where there is no row at all, or nothing stored for the tab that is shown (and no error to report instead).
 */
export function deriveOpenStatus(input: {
  rowMissing: boolean
  /** The shown tab's transcript is not available (null: no shown tab or it is not in the row). */
  shownMissing: boolean
  syncError: unknown
  rowError: unknown
  fetching: boolean
  syncing: number
}): { isLoading: boolean; refreshing: boolean; error: unknown } {
  const isLoading = input.rowMissing ? input.rowError == null : input.shownMissing && input.syncError == null
  const error = input.rowMissing ? input.rowError : input.shownMissing ? input.syncError : null
  return {
    isLoading,
    refreshing: !isLoading && !error && (input.fetching || input.syncing > 0),
    error: isLoading ? null : error ?? null,
  }
}

export function useChatOpen(
  chatId: string | null | undefined,
  wanted: readonly string[],
  options: { enabled?: boolean } = {},
): ChatOpenState {
  const queryClient = useQueryClient()
  useEffect(() => bridgeChatMetaInvalidation(queryClient), [queryClient])
  const supported = useSyncExternalStore(subscribeChatMetaSupport, getChatMetaSupport, getChatMetaSupport)
  const enabled = !!chatId && options.enabled !== false
  const legacy = supported === "no"

  // Fallback: `chats.get` with everything in it.
  const full = useChatDetail(chatId, { enabled: enabled && legacy })

  // Per chat: when this view opened, whether the disk was asked, how long we waited.
  const openedAt = useRef({ chatId, at: Date.now() })
  if (openedAt.current.chatId !== chatId) openedAt.current = { chatId, at: Date.now() }
  const [retryTick, setRetryTick] = useState(0)

  const metaQuery = useQuery({
    queryKey: chatMetaQueryKey(chatId ?? ""),
    enabled: enabled && !legacy,
    staleTime: OPEN_META_STALE_MS,
    gcTime: OPEN_GC_MS,
    retry: (count, error) => !isMissingProcedureError(error) && count < 2,
    queryFn: () => fetchChatMeta(chatId!),
  })

  useEffect(() => {
    if (!enabled || legacy || !chatId) return
    void restoreMetaFromDisk(queryClient, chatId)
  }, [enabled, legacy, chatId, queryClient])

  // The row the network just returned is what the next launch opens from.
  const fetchedAt = metaQuery.dataUpdatedAt
  useEffect(() => {
    if (!enabled || legacy || !chatId || !metaQuery.isSuccess || metaQuery.isFetching) return
    if (fetchedAt < openedAt.current.at) return
    saveMetaToDisk(chatId, metaQuery.data)
  }, [enabled, legacy, chatId, metaQuery.isSuccess, metaQuery.isFetching, metaQuery.data, fetchedAt])

  const rows = metaQuery.data?.subChats

  // Transcripts of what the view needs: stored copy first, then only what changed.
  const [syncing, setSyncing] = useState(0)
  const [syncError, setSyncError] = useState<{ key: string; error: unknown } | null>(null)
  const wantedKey = wanted.join("|")
  const revisionKey = wanted
    .map((id) => {
      const row = rows?.find((r) => r.id === id)
      return `${id}:${row?.messageRevision ?? "?"}:${row?.messagesBytes ?? "?"}`
    })
    .join("|")
  useEffect(() => {
    if (!enabled || legacy || !chatId) return
    const client = createTranscriptClient()
    const disk = getTranscriptDisk()
    let cancelled = false
    for (const id of wanted) {
      const row = rows?.find((r) => r.id === id)
      if (rows && !row) continue
      setSyncing((n) => n + 1)
      syncTranscript({ subChatId: id, chatId, revision: row?.messageRevision, bytes: row?.messagesBytes, client, disk })
        .then(() => {
          if (!cancelled) setSyncError((current) => (current?.key === `${chatId}:${id}` ? null : current))
        })
        .catch((error) => {
          if (classifySyncError(error) === "legacy") setChatMetaSupport("no")
          else if (!cancelled) setSyncError({ key: `${chatId}:${id}`, error })
        })
        .finally(() => setSyncing((n) => Math.max(0, n - 1)))
    }
    return () => {
      cancelled = true
    }
    // `rows` is represented by `revisionKey`: a new row object with the same revisions needs no new call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, legacy, chatId, wantedKey, revisionKey, retryTick])

  const version = useSyncExternalStore(subscribeTranscripts, transcriptsVersion, transcriptsVersion)
  const memo = useRef(new Map<string, { sc: object; entry: TranscriptEntry | undefined; out: SubChatOpenDetail }>())
  const composed = useMemo(
    () => (legacy ? null : composeChatDetail(metaQuery.data as ChatMetaRow | null | undefined, peekTranscript, memo.current)),
    // `version` stands for the transcript store: the entries are read from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [legacy, metaQuery.data, version],
  )

  if (legacy) {
    return {
      data: full.data as unknown as ChatOpenDetail | null | undefined,
      isLoading: full.isLoading,
      refreshing: full.isFetching && !full.isLoading,
      error: full.error,
      retry: () => void full.refetch(),
      metaCurrent: true,
      legacy: true,
    }
  }

  const rowMissing = metaQuery.data === undefined
  const metaCurrent = metaQuery.data !== undefined && (fetchedAt >= openedAt.current.at - META_TRUST_MS || metaQuery.isError)
  // Only the shown tab gates the view; the others mount when their transcripts are there.
  const shown = wanted.length > 0 ? composed?.subChats.find((sc) => sc.id === wanted[0]) : undefined
  const status = deriveOpenStatus({
    rowMissing,
    shownMissing: shown ? !shown.transcriptReady : false,
    syncError: syncError?.error,
    rowError: metaQuery.error,
    fetching: metaQuery.isFetching,
    syncing,
  })
  return {
    data: composed,
    ...status,
    retry: () => {
      setSyncError(null)
      setRetryTick((n) => n + 1)
      void metaQuery.refetch()
    },
    metaCurrent,
    legacy: false,
  }
}

/** True once `active` has been true for `delayMs` without a break: a refresh indicator that never flickers. */
export function useDelayedFlag(active: boolean, delayMs = REFRESH_INDICATOR_DELAY_MS): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    const timer = setTimeout(() => setShown(true), delayMs)
    return () => clearTimeout(timer)
  }, [active, delayMs])
  return shown
}

/** The loaded window of a sub-chat's transcript, for the «earlier messages» row. */
export function useTranscriptWindow(subChatId: string): { start: number; total: number; firstId: string | undefined } | null {
  useSyncExternalStore(subscribeTranscripts, transcriptsVersion, transcriptsVersion)
  const entry = peekTranscript(subChatId)
  return entry ? { start: entry.start, total: entry.total, firstId: entry.messages[0]?.id } : null
}

/** A newer transcript is being downloaded over the one on screen (the composer waits for it). */
export function useTranscriptDownloading(subChatId: string): boolean {
  return useSyncExternalStore(
    subscribeTranscripts,
    () => isTranscriptDownloading(subChatId),
    () => false,
  )
}
