/**
 * Wire-level constants shared by the headless server (src/server) and the
 * desktop that connects to it (later slices). Bumping the protocol version
 * makes an older desktop refuse to talk to a newer server and vice versa.
 */
export const SERVER_PROTOCOL_VERSION = 1

/** Loopback only; the owner forwards the port over SSH (`-L 4820:127.0.0.1:4820`). */
export const DEFAULT_SERVER_LISTEN = "127.0.0.1:4820"

export const DEFAULT_SERVER_PROFILE = "/var/lib/gora/profile"

/** The unauthenticated liveness document; nothing else is exposed without auth. */
export interface ServerHealth {
  serverId: string
  profileId: string
  protocolVersion: number
  leaseEpoch: number
}

/** Process exit codes of src/server/main.ts. */
export const SERVER_EXIT_CODES = {
  ok: 0,
  startupFailed: 1,
  usage: 2,
  /** Another instance owns the profile (LeaseHeldError). */
  leaseHeld: 3,
  /** Our lease was taken over while running (LeaseLostError); writes stopped. */
  leaseLost: 4,
} as const
