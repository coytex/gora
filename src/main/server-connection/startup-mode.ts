/**
 * The desktop's startup decision (server-runtime 5.2, post-cutover startup).
 *
 * Two inputs decide what this process may touch:
 *
 *   runtime-target.json   (./store.ts)             where the domain runs
 *   data/transfer-fence.json (lib/transfer/fence)  the local profile was moved
 *                                                  to a server by a verified
 *                                                  transfer
 *
 *   server target            → "server": local database, control plane
 *                              and runners are skipped; the fence (if
 *                              any) is informational, the server owns the data.
 *   local target, fenced     → "fenced": the profile belongs to the transfer
 *                              (or already to the server). The local database
 *                              is NOT opened and no runner starts, but the app
 *                              does not exit either: the renderer shows the
 *                              "connect to your server" screen so the owner
 *                              can register this Mac (the device token can only
 *                              be issued here, through safeStorage). Only
 *                              desktop-local procedures are served.
 *   local target, no fence   → "local": unchanged.
 *
 * Pure: no file system, no Electron, so src/main/index.ts and the unit test
 * share exactly one decision.
 */
import type { TransferFence } from "../lib/transfer/fence"
import type { RuntimeTarget, ServerRuntimeTarget } from "./store"

export type StartupMode =
  | { kind: "local"; target: { kind: "local" }; fence: null }
  | { kind: "server"; target: ServerRuntimeTarget; fence: TransferFence | null }
  | { kind: "fenced"; target: { kind: "local" }; fence: TransferFence }

export function decideStartupMode(target: RuntimeTarget, fence: TransferFence | null): StartupMode {
  if (target.kind === "server") return { kind: "server", target, fence }
  if (fence) return { kind: "fenced", target: { kind: "local" }, fence }
  return { kind: "local", target: { kind: "local" }, fence: null }
}

/** True when this process may open the local database and start local runners. */
export function startupModeHasLocalDatabase(mode: StartupMode): boolean {
  return mode.kind === "local"
}
