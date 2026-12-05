/**
 * Renderer view of the runtime target (server-runtime slice S10, plan §6.3).
 *
 * The main process decides where procedures run (S9 facade); the renderer only
 * needs to know *which* profile it is showing so that nothing profile-bound
 * (selected chat, tabs, drafts, caches, in-memory agents) can leak between a
 * local profile and a server profile that happen to share ids.
 *
 * Contract:
 *   - `loadRuntimeTarget()` runs in main.tsx BEFORE the app modules are
 *     imported: `atomWithStorage(…, { getOnInit: true })` reads storage at
 *     module evaluation, so the profile key must be known by then.
 *   - `getProfileKey()` is "local" for the local runtime and
 *     `${serverId}/${profileId}` for a server; every persisted key is prefixed
 *     with it (see profile-storage.ts / window-storage.ts).
 *   - The active target of a process never changes (switches apply after a
 *     relaunch, S9 `restartRequired`); status changes (connecting → connected →
 *     offline…) do. Profile-change listeners exist for completeness and are
 *     exercised by tests.
 *
 * No transport import here: main.tsx injects one built from the tRPC client,
 * and tests pass fakes.
 */
import { useSyncExternalStore } from "react"
import type { RuntimeTargetStatus } from "../../main/server-connection/connection"

export type { RuntimeTargetStatus }

export const LOCAL_PROFILE_KEY = "local"

export interface RuntimeTargetSnapshot {
  /** Null until `loadRuntimeTarget()` resolved once in this process. */
  target: RuntimeTargetStatus | null
  /** "local" | `${serverId}/${profileId}`; null while the target is unknown. */
  profileKey: string | null
  /** The server answered at least once in this process (gate → overlay). */
  connectedOnce: boolean
  /** Why the target could not be loaded (IPC failure); null otherwise. */
  loadError: string | null
}

export interface RuntimeTargetTransport {
  getTarget(): Promise<RuntimeTargetStatus>
  onTargetChanged(handlers: {
    onData: (status: RuntimeTargetStatus) => void
    onError: (error: unknown) => void
  }): () => void
}

export type ProfileKeyListener = (next: string, previous: string | null) => void

const INITIAL_SNAPSHOT: RuntimeTargetSnapshot = {
  target: null,
  profileKey: null,
  connectedOnce: false,
  loadError: null,
}

let snapshot: RuntimeTargetSnapshot = INITIAL_SNAPSHOT
const listeners = new Set<() => void>()
const profileListeners = new Set<ProfileKeyListener>()
let unsubscribe: (() => void) | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null

const RESUBSCRIBE_INITIAL_MS = 2_000
const RESUBSCRIBE_MAX_MS = 30_000

/** The profile key a status implies. */
export function profileKeyOf(status: RuntimeTargetStatus): string {
  if (status.kind !== "server") return LOCAL_PROFILE_KEY
  return `${status.serverId ?? ""}/${status.profileId ?? ""}`
}

/**
 * True when profile-dependent bootstrap (provider availability, ensureHome,
 * ensureMain, Spaces) must not run: a server target that is not connected.
 * The local runtime is never blocked.
 */
export function isServerTargetBlocked(status: RuntimeTargetStatus | null): boolean {
  if (!status) return true
  return status.kind === "server" && status.status !== "connected"
}

/**
 * Local target whose profile was moved to a server by a verified transfer
 * (`data/transfer-fence.json`, 5.2): this process has no local database, so
 * nothing profile-dependent may run; the renderer shows the connect screen.
 */
export function isProfileFenced(status: RuntimeTargetStatus | null): boolean {
  return !!status && status.kind === "local" && !!status.fence
}

export function getRuntimeTargetSnapshot(): RuntimeTargetSnapshot {
  return snapshot
}

export function getRuntimeTarget(): RuntimeTargetStatus | null {
  return snapshot.target
}

function isVitest(): boolean {
  return typeof process !== "undefined" && !!process.env?.VITEST
}

/**
 * The profile key every persisted renderer key is namespaced by.
 *
 * Throws when called before `loadRuntimeTarget()` resolved: reading storage
 * with a guessed profile is exactly the bug this module exists to prevent
 * (a server profile silently reading the local profile's selected chat).
 * Under vitest, modules that are imported without a loaded target fall back
 * to "local" so unrelated unit tests need no bootstrap.
 */
export function getProfileKey(): string {
  if (snapshot.profileKey) return snapshot.profileKey
  if (isVitest()) return LOCAL_PROFILE_KEY
  throw new Error(
    "[runtime-target] profile key requested before loadRuntimeTarget() resolved; import app modules after the target is known",
  )
}

export function isLocalProfile(): boolean {
  return getProfileKey() === LOCAL_PROFILE_KEY
}

export function subscribeRuntimeTarget(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Called with (next, previous) whenever the profile key changes. */
export function onProfileKeyChanged(listener: ProfileKeyListener): () => void {
  profileListeners.add(listener)
  return () => {
    profileListeners.delete(listener)
  }
}

function publish(next: RuntimeTargetSnapshot): void {
  const previousProfile = snapshot.profileKey
  snapshot = next
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.error("[runtime-target] listener failed:", error)
    }
  }
  if (next.profileKey && next.profileKey !== previousProfile && previousProfile !== null) {
    for (const listener of [...profileListeners]) {
      try {
        listener(next.profileKey, previousProfile)
      } catch (error) {
        console.error("[runtime-target] profile listener failed:", error)
      }
    }
  }
}

/** Record a status from `runtimeTarget.getTarget` / `onTargetChanged`. */
export function applyRuntimeTargetStatus(status: RuntimeTargetStatus): void {
  const connected = status.kind === "local" || status.status === "connected"
  publish({
    target: status,
    profileKey: profileKeyOf(status),
    connectedOnce: snapshot.connectedOnce || connected,
    loadError: null,
  })
}

function scheduleResubscribe(transport: RuntimeTargetTransport, attempt: number): void {
  if (retryTimer) clearTimeout(retryTimer)
  const delay = Math.min(RESUBSCRIBE_INITIAL_MS * 2 ** attempt, RESUBSCRIBE_MAX_MS)
  retryTimer = setTimeout(() => {
    retryTimer = null
    subscribe(transport, attempt + 1)
  }, delay)
}

function subscribe(transport: RuntimeTargetTransport, attempt = 0): void {
  unsubscribe?.()
  unsubscribe = transport.onTargetChanged({
    onData: (status) => {
      attempt = 0
      applyRuntimeTargetStatus(status)
    },
    onError: (error) => {
      console.warn(
        "[runtime-target] onTargetChanged subscription failed:",
        error instanceof Error ? error.message : String(error),
      )
      unsubscribe = null
      scheduleResubscribe(transport, attempt)
    },
  })
}

/**
 * Resolve the target once (query), then follow changes (subscription). Must
 * finish before any module that persists profile-bound state is evaluated.
 * Rejects when the main process cannot be asked; the caller shows a retry
 * screen and never assumes "local".
 */
export async function loadRuntimeTarget(transport: RuntimeTargetTransport): Promise<RuntimeTargetStatus> {
  let status: RuntimeTargetStatus
  try {
    status = await transport.getTarget()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    publish({ ...snapshot, loadError: message })
    throw error
  }
  applyRuntimeTargetStatus(status)
  if (!unsubscribe && !retryTimer) subscribe(transport)
  return status
}

/** Build the default transport from the renderer's vanilla tRPC client. */
export function createRuntimeTargetTransport(client: {
  runtimeTarget: {
    getTarget: { query: () => Promise<RuntimeTargetStatus> }
    onTargetChanged: {
      subscribe: (
        input: undefined,
        handlers: { onData: (status: RuntimeTargetStatus) => void; onError: (error: unknown) => void },
      ) => { unsubscribe: () => void }
    }
  }
}): RuntimeTargetTransport {
  return {
    getTarget: () => client.runtimeTarget.getTarget.query(),
    onTargetChanged: (handlers) => {
      const subscription = client.runtimeTarget.onTargetChanged.subscribe(undefined, handlers)
      return () => subscription.unsubscribe()
    },
  }
}

/** React view of the snapshot. */
export function useRuntimeTarget(): RuntimeTargetSnapshot {
  return useSyncExternalStore(subscribeRuntimeTarget, getRuntimeTargetSnapshot, getRuntimeTargetSnapshot)
}

/** Drop subscription and state (tests). */
export function resetRuntimeTargetForTests(): void {
  unsubscribe?.()
  unsubscribe = null
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
  snapshot = INITIAL_SNAPSHOT
  listeners.clear()
  profileListeners.clear()
}
