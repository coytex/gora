import type { Runtime } from "./types"
export type { SecretStore } from "./secret-store"
export type { EventSink, RuntimeEvent } from "./events"
export type { Lifecycle, LifecycleController, ShutdownStep } from "./lifecycle"
export { CapabilityError, isCapabilityError } from "./native"
export type { CapabilityCode, FileFilter, NativeOps } from "./native"

export type {
  Runtime,
  RuntimeHost,
  RuntimePaths,
  RuntimeResources,
} from "./types"

let installed: Runtime | null = null

/**
 * Install the process-wide runtime. Must run before any code that resolves
 * paths. Re-installing the same kind replaces the instance (tests re-point the
 * profile root between cases); installing a different kind throws.
 */
export function installRuntime(runtime: Runtime): void {
  if (installed && installed.host.kind !== runtime.host.kind) {
    throw new Error(
      `Runtime already installed as "${installed.host.kind}"; cannot install "${runtime.host.kind}"`,
    )
  }
  installed = runtime
}

/**
 * Resolve the installed runtime. Call this at use time, never at module
 * import time, so the composition root can install the runtime first.
 */
export function getRuntime(): Runtime {
  if (!installed) {
    throw new Error("Runtime not installed")
  }
  return installed
}
