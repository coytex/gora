/**
 * Process-wide record of the active runtime target (server-runtime slice S9).
 *
 * Deliberately tiny and import-free so shared routers can ask
 * "does this process run on a server?" without pulling the connection, the
 * tRPC client or `ws` into their module graph (or into the server bundle).
 * `initServerConnection()` (./index.ts) registers the target at startup,
 * together with the local profile's transfer fence (5.2): a fenced local
 * profile has no database either (./startup-mode.ts "fenced").
 */
import type { TransferFence } from "../lib/transfer/fence"
import type { RuntimeTarget } from "./store"

let activeTarget: RuntimeTarget = { kind: "local" }
let profileFence: TransferFence | null = null

export function registerActiveRuntimeTarget(target: RuntimeTarget, fence: TransferFence | null = null): void {
  activeTarget = target
  profileFence = fence
}

/** The active target, or "local" before/without initialization. */
export function getActiveRuntimeTarget(): RuntimeTarget {
  return activeTarget
}

export function isServerRuntimeTarget(): boolean {
  return activeTarget.kind === "server"
}

/** The transfer fence of the local profile, when the desktop started on a fenced local target. */
export function getProfileFence(): TransferFence | null {
  return activeTarget.kind === "local" ? profileFence : null
}

/** Local target whose profile was moved to a server by a verified transfer: no local database. */
export function isProfileFenced(): boolean {
  return activeTarget.kind === "local" && profileFence !== null
}

/** True only on an unfenced local target: the one mode that opens agents.db and runs local runners. */
export function isLocalDatabaseAvailable(): boolean {
  return activeTarget.kind === "local" && profileFence === null
}

/** Refuse desktop operations that only make sense with the local database. */
export function assertLocalRuntimeTarget(what: string): void {
  if (isServerRuntimeTarget()) {
    throw new Error(`${what} is unavailable while Gora runs on a server. Disconnect from the server first.`)
  }
  if (profileFence) {
    throw new Error(
      `${what} is unavailable: this profile was moved to a server by transfer ${profileFence.transferId} ` +
        "(data/transfer-fence.json). Connect to the server to continue.",
    )
  }
}
