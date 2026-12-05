import type { BoardChangeReason } from "../../../shared/board-sync-events"
import type { BoardRemoteCredentialStore } from "./remote-credentials"
import type { RemoteBoardSyncRunResult } from "./remote-sync"

export interface BoardSyncRuntimeCallbacks {
  getCredentialStore: () => BoardRemoteCredentialStore
  syncNow: (boardId: string) => Promise<RemoteBoardSyncRunResult>
  notifyBoardChanged: (
    boardId: string,
    reason: BoardChangeReason,
    options?: { wakeSync?: boolean; syncStatus?: string },
  ) => void
}

interface BoardSyncRuntimeRegistration {
  callbacks: BoardSyncRuntimeCallbacks
}

let activeRegistration: BoardSyncRuntimeRegistration | undefined

function requireCallbacks(): BoardSyncRuntimeCallbacks {
  if (!activeRegistration) {
    throw new Error(
      "Board sync runtime is not initialized; startBoardSyncRuntime() must run before board operations",
    )
  }
  return activeRegistration.callbacks
}

/**
 * Connects Electron-owned board services to code that is also loaded in
 * Electron-free router tests. The returned disposer only clears its own
 * registration, so a late cleanup cannot remove callbacks from a restart.
 */
export function registerBoardSyncRuntime(
  callbacks: BoardSyncRuntimeCallbacks,
): () => void {
  const registration = { callbacks }
  activeRegistration = registration
  return () => {
    if (activeRegistration === registration) {
      activeRegistration = undefined
    }
  }
}

export function getBoardRemoteCredentialStoreFromRuntime(): BoardRemoteCredentialStore {
  return requireCallbacks().getCredentialStore()
}

export function syncBoardNowThroughRuntime(
  boardId: string,
): Promise<RemoteBoardSyncRunResult> {
  return requireCallbacks().syncNow(boardId)
}

export function notifyBoardChangedThroughRuntime(
  boardId: string,
  reason: BoardChangeReason,
  options?: { wakeSync?: boolean; syncStatus?: string },
): void {
  requireCallbacks().notifyBoardChanged(boardId, reason, options)
}
