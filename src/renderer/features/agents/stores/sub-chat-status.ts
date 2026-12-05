import { atom } from "jotai"
import { atomFamily } from "jotai/utils"
import { appStore } from "../../../lib/jotai-store"

/**
 * The one place "is this sub-chat streaming" lives.
 *
 * Each sub-chat with a live Chat (agentChatStore) has one record here, written
 * from the Chat's own status callback, so the value is derived from the run the
 * transport is viewing rather than synced by hand from `useChat`. Everything
 * that needs it reads it: the queue processor, message rows, tab and sidebar
 * loading indicators, idle-pruning.
 */
export type StreamingStatus = "ready" | "streaming" | "submitted" | "error"

interface SubChatStatusEntry {
  status: StreamingStatus
  /** The chat the sub-chat belongs to (for parent-level loading indicators). */
  parentChatId: string | null
}

const subChatStatusesAtom = atom<Record<string, SubChatStatusEntry>>({})

export const isStreamingStatus = (status: string | undefined): boolean =>
  status === "streaming" || status === "submitted"

/** Status of one sub-chat; "ready" when it has no live Chat. */
export const subChatStatusAtomFamily = atomFamily((subChatId: string) =>
  atom((get) => get(subChatStatusesAtom)[subChatId]?.status ?? "ready"),
)

/** True while the sub-chat's Chat is submitted or streaming. */
export const subChatStreamingAtomFamily = atomFamily((subChatId: string) =>
  atom((get) => isStreamingStatus(get(subChatStatusAtomFamily(subChatId)))),
)

/**
 * Map<subChatId, parentChatId> of the sub-chats currently generating — the
 * shape the tab, sidebar, kanban and quick-switch indicators always read.
 * Derived; the same Map instance is returned while its contents are unchanged.
 */
let lastLoadingMap = new Map<string, string>()
export const loadingSubChatsAtom = atom((get) => {
  const entries = get(subChatStatusesAtom)
  const next = new Map<string, string>()
  for (const [subChatId, entry] of Object.entries(entries)) {
    if (isStreamingStatus(entry.status) && entry.parentChatId) next.set(subChatId, entry.parentChatId)
  }
  const unchanged =
    next.size === lastLoadingMap.size && [...next].every(([id, parent]) => lastLoadingMap.get(id) === parent)
  if (unchanged) return lastLoadingMap
  lastLoadingMap = next
  return next
})

// ── imperative access (stores, transports, non-React code) ──────────────────

export function getSubChatStatus(subChatId: string): StreamingStatus {
  return appStore.get(subChatStatusAtomFamily(subChatId))
}

export function isSubChatStreaming(subChatId: string): boolean {
  return isStreamingStatus(getSubChatStatus(subChatId))
}

export function setSubChatStatus(subChatId: string, status: StreamingStatus, parentChatId?: string): void {
  const current = appStore.get(subChatStatusesAtom)
  const previous = current[subChatId]
  const nextParent = parentChatId ?? previous?.parentChatId ?? null
  if (previous && previous.status === status && previous.parentChatId === nextParent) return
  appStore.set(subChatStatusesAtom, { ...current, [subChatId]: { status, parentChatId: nextParent } })
}

export function clearSubChatStatus(subChatId: string): void {
  const current = appStore.get(subChatStatusesAtom)
  if (!(subChatId in current)) return
  const { [subChatId]: _removed, ...rest } = current
  appStore.set(subChatStatusesAtom, rest)
}

export function resetSubChatStatuses(): void {
  appStore.set(subChatStatusesAtom, {})
}

/** Run `callback` whenever this sub-chat's status changes. Returns the unsubscribe. */
export function subscribeSubChatStatus(subChatId: string, callback: (status: StreamingStatus) => void): () => void {
  const statusAtom = subChatStatusAtomFamily(subChatId)
  return appStore.sub(statusAtom, () => callback(appStore.get(statusAtom)))
}

/** Run `callback` whenever any sub-chat's status changes. Returns the unsubscribe. */
export function subscribeSubChatStatuses(callback: () => void): () => void {
  return appStore.sub(subChatStatusesAtom, callback)
}

/** Resolve when the sub-chat stops streaming (at once if it is idle). */
export function waitForSubChatIdle(subChatId: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (!isSubChatStreaming(subChatId)) {
      resolve()
      return
    }
    const timeout = setTimeout(() => {
      console.warn(
        `[waitForSubChatIdle] Timed out after ${timeoutMs}ms for subChat ${subChatId.slice(-8)}, proceeding anyway`,
      )
      unsubscribe()
      resolve()
    }, timeoutMs)
    const unsubscribe = subscribeSubChatStatus(subChatId, (status) => {
      if (isStreamingStatus(status)) return
      clearTimeout(timeout)
      unsubscribe()
      resolve()
    })
  })
}
