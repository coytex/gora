import { afterEach, describe, expect, it } from "vitest"
import type { SafeStorageLike } from "../safe-storage"
import { BoardRemoteCredentialStore } from "./remote-credentials"
import {
  getBoardRemoteCredentialStoreFromRuntime,
  notifyBoardChangedThroughRuntime,
  registerBoardSyncRuntime,
  syncBoardNowThroughRuntime,
  type BoardSyncRuntimeCallbacks,
} from "./remote-sync-runtime-bridge"

class FakeSafeStorage implements SafeStorageLike {
  isEncryptionAvailable(): boolean {
    return true
  }

  encryptString(value: string): Buffer {
    return Buffer.from(value)
  }

  decryptString(value: Buffer): string {
    return value.toString()
  }
}

function runtimeCallbacks(
  label: string,
  notifications: string[],
): BoardSyncRuntimeCallbacks {
  const credentialStore = new BoardRemoteCredentialStore({
    filePath: `/tmp/gora-board-runtime-bridge-${crypto.randomUUID()}.bin`,
    safeStorage: new FakeSafeStorage(),
  })
  return {
    getCredentialStore: () => credentialStore,
    syncNow: async (boardId) => ({
      status: `${label}-synced`,
      retryable: false,
      push: {
        delivered: 0,
        queued: 0,
        conflicts: 0,
        blocked: 0,
        status: "idle",
      },
      pull: { status: "success" },
    }),
    notifyBoardChanged: (boardId, reason, options) => {
      notifications.push(
        `${label}:${boardId}:${reason}:${options?.wakeSync === true}`,
      )
    },
  }
}

describe("board sync runtime bridge", () => {
  let unregister: (() => void) | undefined

  afterEach(() => {
    unregister?.()
    unregister = undefined
  })

  it("fails clearly before initialization and after cleanup", () => {
    expect(() => getBoardRemoteCredentialStoreFromRuntime())
      .toThrow("Board sync runtime is not initialized")
    expect(() => syncBoardNowThroughRuntime("board-a"))
      .toThrow("Board sync runtime is not initialized")
    expect(() => notifyBoardChangedThroughRuntime("board-a", "local-mutation"))
      .toThrow("Board sync runtime is not initialized")

    unregister = registerBoardSyncRuntime(runtimeCallbacks("active", []))
    unregister()
    unregister = undefined

    expect(() => notifyBoardChangedThroughRuntime("board-a", "local-mutation"))
      .toThrow("Board sync runtime is not initialized")
  })

  it("routes every service and protects restarted callbacks from stale cleanup", async () => {
    const notifications: string[] = []
    const firstCallbacks = runtimeCallbacks("first", notifications)
    const staleCleanup = registerBoardSyncRuntime(firstCallbacks)
    const secondCallbacks = runtimeCallbacks("second", notifications)
    unregister = registerBoardSyncRuntime(secondCallbacks)

    staleCleanup()
    expect(getBoardRemoteCredentialStoreFromRuntime())
      .toBe(secondCallbacks.getCredentialStore())
    await expect(syncBoardNowThroughRuntime("board-b")).resolves.toMatchObject({
      status: "second-synced",
    })
    notifyBoardChangedThroughRuntime(
      "board-b",
      "local-mutation",
      { wakeSync: true },
    )
    expect(notifications).toEqual([
      "second:board-b:local-mutation:true",
    ])
  })
})
