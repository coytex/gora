import { BrowserWindow } from "electron"
import type { EventSink, RuntimeEvent } from "../events"

/**
 * Electron implementation of EventSink: `webContents.send` to every live
 * window, or to the one addressed window. It reproduces the loops it replaces
 * (life/broadcast, workspace-creation, claude file-changed, boards, control
 * plane, mcp-auth): destroyed windows are skipped, a failing window never
 * blocks the others, and an undefined payload is sent with no argument so the
 * renderer sees the same IPC arity as before.
 */
export function createElectronEventSink(): EventSink {
  const handlers = new Set<(event: RuntimeEvent) => void>()

  function deliver(
    windows: readonly BrowserWindow[],
    channel: string,
    payload: unknown,
  ): void {
    for (const window of windows) {
      if (window.isDestroyed() || window.webContents.isDestroyed?.()) continue
      try {
        if (payload === undefined) {
          window.webContents.send(channel)
        } else {
          window.webContents.send(channel, payload)
        }
      } catch (error) {
        // A window can be destroyed between enumeration and send.
        console.error(`[events] failed to deliver "${channel}" to a window`, error)
      }
    }
  }

  return {
    publish(channel, payload, opts) {
      const windowId = opts?.windowId
      let targets: readonly BrowserWindow[] | null = null
      if (windowId !== undefined && windowId !== null) {
        const window = BrowserWindow.fromId(windowId)
        if (window && !window.isDestroyed()) targets = [window]
      }
      deliver(targets ?? BrowserWindow.getAllWindows(), channel, payload)

      if (handlers.size === 0) return
      const event: RuntimeEvent = { channel, payload, at: Date.now() }
      if (windowId !== undefined) event.windowId = windowId
      for (const handler of [...handlers]) {
        try {
          handler(event)
        } catch (error) {
          console.error(`[events] subscriber failed for "${channel}"`, error)
        }
      }
    },

    subscribe(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
  }
}
