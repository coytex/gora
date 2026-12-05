/**
 * Process lifecycle contract (server-runtime slice S5).
 *
 * Shared domain code must not import `app`, `powerMonitor`, `net` or `ipcMain`
 * from `electron` to learn about shutdown, relaunch, sleep/resume or network
 * state. It asks the installed runtime (`getRuntime().lifecycle`) and each
 * runtime decides what that means:
 *  - Electron: `app.quit()/relaunch()`, `powerMonitor` resume, the renderer's
 *    network-state IPC and `net.isOnline()` (see `./electron/lifecycle.ts`).
 *  - Node server: SIGTERM-style shutdown requested through the controller,
 *    no power events, always online, relaunch unsupported
 *    (see `./node/lifecycle.ts`).
 *  - Tests: the Node implementation with runtime kind "test".
 */

export interface ShutdownStep {
  name: string
  run: () => unknown
}

export interface Lifecycle {
  /**
   * Register a teardown step. Steps run in registration order when the
   * composition root drains them (`LifecycleController.runShutdownSteps`),
   * after the domain services stopped and before the database closes. Each
   * step is isolated: a failure is logged and the next step still runs.
   * Returns the unregister function.
   */
  onShutdown(step: ShutdownStep): () => void
  /** Electron: `app.quit()`; server: the SIGTERM path. */
  requestShutdown(reason: string): void
  /**
   * Electron: `app.relaunch()` then `app.quit()` and return (quit is
   * asynchronous). Server: throws `CapabilityError("lifecycle.relaunch")`.
   */
  relaunch(): void
  /** Electron: `powerMonitor` "resume". Server: never fires. */
  onPowerResume(fn: () => void): () => void
  /**
   * Electron: the renderer's reported `navigator.onLine` transitions. Server:
   * never fires (always online).
   */
  onNetworkStateChanged(fn: (online: boolean) => void): () => void
  /** Electron: `net.isOnline()` (may throw before the app is ready). Server: true. */
  isNetworkOnline(): boolean
  /**
   * Electron: `app.isDefaultProtocolClient(scheme[, execPath, args])`.
   * Server: false (a headless process registers no URL scheme).
   */
  isDefaultProtocolClient(scheme: string, execPath?: string, args?: string[]): boolean
}

/**
 * What a composition root (src/main/index.ts, src/server/main.ts) holds: the
 * shared contract plus the ability to drain the registered shutdown steps.
 */
export interface LifecycleController extends Lifecycle {
  /** Run every registered step in order (isolated), then clear the registry. */
  runShutdownSteps(): Promise<void>
}

/**
 * Shared implementation of the shutdown-step registry used by every runtime.
 */
export function createShutdownRegistry(): Pick<LifecycleController, "onShutdown" | "runShutdownSteps"> {
  const steps: ShutdownStep[] = []
  return {
    onShutdown(step) {
      steps.push(step)
      return () => {
        const index = steps.indexOf(step)
        if (index !== -1) steps.splice(index, 1)
      }
    },
    async runShutdownSteps() {
      const pending = steps.splice(0)
      for (const step of pending) {
        try {
          await step.run()
        } catch (error) {
          console.error(`[App] Shutdown step "${step.name}" failed:`, error)
        }
      }
    },
  }
}
