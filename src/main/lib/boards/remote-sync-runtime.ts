import { and, eq, isNull } from "drizzle-orm"
import { join } from "node:path"
import {
  BOARD_CHANGED_CHANNEL,
  type BoardChangedPayload,
  type BoardChangeReason,
} from "../../../shared/board-sync-events"
import { getDatabase } from "../db"
import { moduleOn } from "../modules/config"
import { getRuntime } from "../../runtime"
import { asSafeStorageLike } from "../../runtime/secret-store"
import { boards } from "../db/schema"
import { BoardRemoteCredentialStore } from "./remote-credentials"
import {
  BoardSyncCoordinator,
  type CoordinatedBoardSyncResult,
} from "./remote-sync-coordinator"
import {
  BoardRemoteAdapter,
  synchronizeRemoteBoard,
  type RemoteBoardSyncRunResult,
} from "./remote-sync"
import { registerBoardSyncRuntime } from "./remote-sync-runtime-bridge"

let coordinator: BoardSyncCoordinator | undefined
let credentialStore: BoardRemoteCredentialStore | undefined
let unregisterRuntimeBridge: (() => void) | undefined
let rendererNetworkOnline: boolean | undefined
let unsubscribeNetworkState: (() => void) | undefined
let unsubscribePowerResume: (() => void) | undefined

export function getBoardRemoteCredentialStore(): BoardRemoteCredentialStore {
  credentialStore ??= new BoardRemoteCredentialStore({
    filePath: join(getRuntime().host.paths.data, "board-remote-credentials.bin"),
    safeStorage: asSafeStorageLike(getRuntime().secrets),
  })
  return credentialStore
}

export function broadcastBoardChanged(payload: BoardChangedPayload): void {
  getRuntime().events.publish(BOARD_CHANGED_CHANNEL, payload)
}

function activeRemoteBoardIds(): string[] {
  return getDatabase()
    .select({ id: boards.id })
    .from(boards)
    .where(and(
      eq(boards.kind, "remote"),
      isNull(boards.deletedAt),
    ))
    .all()
    .map((board) => board.id)
}

function networkIsOnline(): boolean {
  try {
    return getRuntime().lifecycle.isNetworkOnline()
  } catch {
    // Renderer state is only a fallback hint; one window must not override the
    // process-wide state reported by Electron for every other window.
    return rendererNetworkOnline ?? true
  }
}

function emitCoordinatorChange(payload: BoardChangedPayload): void {
  if (payload.syncStatus) {
    const db = getDatabase()
    const current = db
      .select({ syncStatus: boards.syncStatus })
      .from(boards)
      .where(and(eq(boards.id, payload.boardId), eq(boards.kind, "remote")))
      .get()
    // Persist only real transitions; the coordinator already suppresses
    // unchanged background runs before they reach the renderer.
    if (current && current.syncStatus !== payload.syncStatus) {
      db.update(boards)
        .set({ syncStatus: payload.syncStatus })
        .where(and(eq(boards.id, payload.boardId), eq(boards.kind, "remote")))
        .run()
    }
  }
  broadcastBoardChanged(payload)
}

export function startBoardSyncRuntime(): BoardSyncCoordinator {
  if (coordinator?.started) return coordinator

  const adapter = new BoardRemoteAdapter()
  coordinator = new BoardSyncCoordinator({
    listBoardIds: activeRemoteBoardIds,
    syncBoard: (boardId): Promise<CoordinatedBoardSyncResult> =>
      synchronizeRemoteBoard({
        db: getDatabase(),
        credentialStore: getBoardRemoteCredentialStore(),
        adapter,
        boardId,
      }),
    emit: emitCoordinatorChange,
    isOnline: networkIsOnline,
    isEnabled: () => moduleOn("boards"),
  })

  const { lifecycle } = getRuntime()
  unsubscribeNetworkState = lifecycle.onNetworkStateChanged((online) => {
    rendererNetworkOnline = online
    if (rendererNetworkOnline) coordinator?.wakeAll("network-online")
    else void coordinator?.poll("periodic", true)
  })

  unsubscribePowerResume = lifecycle.onPowerResume(() => {
    rendererNetworkOnline = undefined
    if (networkIsOnline()) coordinator?.wakeAll("app-resume")
    else void coordinator?.poll("periodic", true)
  })

  coordinator.start()
  unregisterRuntimeBridge = registerBoardSyncRuntime({
    getCredentialStore: getBoardRemoteCredentialStore,
    syncNow: syncBoardNow,
    notifyBoardChanged,
  })
  return coordinator
}

export function getBoardSyncCoordinator(): BoardSyncCoordinator {
  if (!coordinator?.started) {
    throw new Error("Board sync coordinator is not running")
  }
  return coordinator
}

export async function syncBoardNow(boardId: string): Promise<RemoteBoardSyncRunResult> {
  return getBoardSyncCoordinator().syncNow(boardId) as Promise<RemoteBoardSyncRunResult>
}

export function notifyBoardChanged(
  boardId: string,
  reason: BoardChangeReason,
  options?: { wakeSync?: boolean; syncStatus?: string },
): void {
  broadcastBoardChanged({
    boardId,
    reason,
    ...(options?.syncStatus ? { syncStatus: options.syncStatus } : {}),
    at: Date.now(),
  })
  if (options?.wakeSync) {
    coordinator?.wake(boardId, "local-mutation")
  }
}

export async function stopBoardSyncRuntime(): Promise<void> {
  unregisterRuntimeBridge?.()
  unregisterRuntimeBridge = undefined
  unsubscribeNetworkState?.()
  unsubscribeNetworkState = undefined
  unsubscribePowerResume?.()
  unsubscribePowerResume = undefined
  const active = coordinator
  coordinator = undefined
  await active?.stop()
  rendererNetworkOnline = undefined
}
