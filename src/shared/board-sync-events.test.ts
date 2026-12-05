import { describe, expect, it } from "vitest"
import {
  BOARD_CHANGED_CHANNEL,
  broadcastBoardChangedToWindows,
  type BoardChangedPayload,
  type BoardEventWindow,
} from "./board-sync-events"

describe("board sync cross-window events", () => {
  it("notifies every live window and skips destroyed windows", () => {
    const sent: Array<{ window: string; channel: string; payload: BoardChangedPayload }> = []
    const window = (id: string, destroyed = false): BoardEventWindow => ({
      isDestroyed: () => destroyed,
      webContents: {
        send: (channel, payload) => sent.push({ window: id, channel, payload }),
      },
    })
    const payload: BoardChangedPayload = {
      boardId: "board-a",
      reason: "sync-finished",
      syncStatus: "synced",
      at: 123,
    }

    broadcastBoardChangedToWindows(
      [window("first"), window("closed", true), window("second")],
      payload,
    )

    expect(sent).toEqual([
      { window: "first", channel: BOARD_CHANGED_CHANNEL, payload },
      { window: "second", channel: BOARD_CHANGED_CHANNEL, payload },
    ])
  })

  it("continues broadcasting when a window closes during send", () => {
    const sent: string[] = []
    const payload: BoardChangedPayload = {
      boardId: "board-a",
      reason: "sync-finished",
      at: 123,
    }
    const closingWindow: BoardEventWindow = {
      isDestroyed: () => false,
      webContents: {
        send: () => {
          throw new Error("Object has been destroyed")
        },
      },
    }
    const liveWindow: BoardEventWindow = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: () => sent.push("live"),
      },
    }

    expect(() => broadcastBoardChangedToWindows(
      [closingWindow, liveWindow],
      payload,
    )).not.toThrow()
    expect(sent).toEqual(["live"])
  })
})
