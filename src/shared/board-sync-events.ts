export const BOARD_CHANGED_CHANNEL = "boards:changed"
export const BOARD_NETWORK_STATE_CHANNEL = "boards:network-state"

export type BoardChangeReason =
  | "local-mutation"
  | "remote-connected"
  | "remote-disconnected"
  | "conflict-resolved"
  | "sync-started"
  | "sync-finished"
  | "sync-failed"

export interface BoardChangedPayload {
  boardId: string
  reason: BoardChangeReason
  syncStatus?: string
  error?: string
  at: number
}

export interface BoardEventWindow {
  isDestroyed: () => boolean
  webContents: {
    isDestroyed?: () => boolean
    send: (channel: string, payload: BoardChangedPayload) => void
  }
}

export function broadcastBoardChangedToWindows(
  windows: BoardEventWindow[],
  payload: BoardChangedPayload,
): void {
  for (const window of windows) {
    if (
      window.isDestroyed()
      || window.webContents.isDestroyed?.()
    ) {
      continue
    }
    try {
      window.webContents.send(BOARD_CHANGED_CHANNEL, payload)
    } catch {
      // A window can be destroyed between enumeration and send.
    }
  }
}
