/**
 * The web build's "runtime target": the answer of `runtimeTarget.getTarget` / `onTargetChanged`, which the renderer's
 * `loadRuntimeTarget()` (src/renderer/lib/runtime-target.ts, run first in main.tsx) turns into the profile key that
 * namespaces every persisted key. A browser has no SSH tunnel and no main process: the target is the gora-server it
 * logged in to (serverId / profileId from the login), and its status comes from the transport (a probe of an
 * authenticated call every few seconds, plus failures the link reports).
 */
import type { RuntimeTargetStatus } from "../main/server-connection/connection"
import type { ServerConnectionState } from "../main/server-connection/client"
import { authHeaders, type WebLogin } from "./session"

export interface WebTarget {
  getStatus(): RuntimeTargetStatus
  subscribe(listener: (status: RuntimeTargetStatus) => void): () => void
  /** The transport saw a failure or a success. */
  report(state: ServerConnectionState, error?: string | null): void
  /** Probe now (the renderer's "reconnect"). */
  probe(): Promise<void>
  start(): void
  stop(): void
}

export interface WebTargetOptions {
  login: WebLogin
  baseUrl?: string
  fetchImpl?: typeof fetch
  intervalMs?: number
  /** Probe interval while the server is not reachable. */
  retryMs?: number
  /** The server no longer accepts this session (owner revoked it): the web goes back to the login screen instead of the desktop dialog. Returns true when it took over. */
  onRevoked?: () => boolean
}

export function createWebTarget(options: WebTargetOptions): WebTarget {
  const { login } = options
  const baseUrl = options.baseUrl ?? ""
  const fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const intervalMs = options.intervalMs ?? 10_000
  const retryMs = options.retryMs ?? 3_000
  const listeners = new Set<(status: RuntimeTargetStatus) => void>()
  let state: ServerConnectionState = "connecting"
  let lastError: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false

  const build = (): RuntimeTargetStatus => {
    const origin = baseUrl || (typeof location !== "undefined" ? location.origin : "")
    return {
      kind: "server",
      serverId: login.serverId,
      profileId: login.profileId,
      deviceId: login.deviceId,
      baseUrl: origin,
      sshHost: null,
      protocolVersion: login.protocolVersion,
      status: state,
      lastError,
      tunnel: null,
      restartRequired: false,
      configured: { kind: "server", serverId: login.serverId, profileId: login.profileId, deviceId: login.deviceId ?? "", baseUrl: origin, protocolVersion: login.protocolVersion } as never,
    }
  }

  const publish = () => {
    const status = build()
    for (const listener of [...listeners]) listener(status)
  }

  const report: WebTarget["report"] = (next, error = null) => {
    if (next === "unauthenticated" && options.onRevoked?.()) return
    if (state === next && lastError === (error ?? null)) return
    state = next
    lastError = next === "connected" ? null : error ?? null
    publish()
  }

  const schedule = () => {
    if (!running) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void probe().finally(schedule), state === "connected" ? intervalMs : retryMs)
  }

  async function probe(): Promise<void> {
    try {
      const response = await fetchImpl(`${baseUrl}/trpc/runtime.whoami`, { headers: authHeaders(login), cache: "no-store" })
      if (response.status === 401) return report("unauthenticated", "token rejected")
      if (response.status === 426) return report("version-mismatch", "protocol version mismatch")
      if (!response.ok) return report("offline", `server answered ${response.status}`)
      report("connected")
    } catch (error) {
      report("offline", error instanceof Error ? error.message : String(error))
    }
  }

  return {
    getStatus: build,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    report,
    probe,
    start() {
      if (running) return
      running = true
      void probe().finally(schedule)
    },
    stop() {
      running = false
      if (timer) clearTimeout(timer)
      timer = null
    },
  }
}
