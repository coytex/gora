import { CapabilityError } from "../native"
import { createShutdownRegistry, type LifecycleController } from "../lifecycle"

export interface NodeLifecycleOptions {
  /** Reported in CapabilityError; "test" for vitest, default "node-server". */
  runtimeKind?: "node-server" | "test"
}

/** Node lifecycle plus the hook the server entry uses to run its SIGTERM path. */
export interface NodeLifecycleController extends LifecycleController {
  /**
   * Called when domain code asks for a shutdown (`requestShutdown`). The
   * server entry registers its teardown here; without a handler the request
   * is only logged. Returns the unregister function.
   */
  onShutdownRequested(fn: (reason: string) => void): () => void
}

/**
 * Headless Lifecycle: no windows, no power events, always online. Shutdown is
 * delegated to whoever registered `onShutdownRequested` (the server entry's
 * signal handler path); relaunch is not a capability of a service process.
 */
export function createNodeLifecycle(options: NodeLifecycleOptions = {}): NodeLifecycleController {
  const runtimeKind = options.runtimeKind ?? "node-server"
  const registry = createShutdownRegistry()
  const shutdownHandlers = new Set<(reason: string) => void>()

  return {
    ...registry,

    requestShutdown(reason) {
      if (shutdownHandlers.size === 0) {
        console.warn(`[runtime] Shutdown requested (${reason}) but no handler is registered`)
        return
      }
      for (const handler of [...shutdownHandlers]) {
        try {
          handler(reason)
        } catch (error) {
          console.error("[runtime] Shutdown handler failed:", error)
        }
      }
    },

    onShutdownRequested(fn) {
      shutdownHandlers.add(fn)
      return () => {
        shutdownHandlers.delete(fn)
      }
    },

    relaunch() {
      throw new CapabilityError("lifecycle.relaunch", runtimeKind)
    },

    onPowerResume() {
      return () => {}
    },

    onNetworkStateChanged() {
      return () => {}
    },

    isNetworkOnline() {
      return true
    },

    isDefaultProtocolClient() {
      return false
    },
  }
}
