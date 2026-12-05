/**
 * The desktop's ServerConnection (server-runtime slice S9, plan §6.2).
 *
 * Owns the persisted target (`./store.ts`), the managed SSH tunnel
 * (`./tunnel.ts`), the tRPC client (`./client.ts`) and the events bridge
 * (`./events-bridge.ts`), and exposes the status the `runtimeTarget.*`
 * procedures publish. The device token lives only in this module's closure.
 *
 * Switching semantics: the target that is *active* for the running process is
 * decided once at startup (`src/main/index.ts` skips the local database and
 * runners for a server target). `connect()` / `disconnect()` verify and
 * persist the new target and report `restartRequired`; the app applies it on
 * the next launch (`restart()`), exactly like the "server only" database mode.
 */
import { hostname } from "node:os"
import { getRuntime } from "../runtime"
import type { Runtime } from "../runtime/types"
import { readTransferFence, type TransferFence } from "../lib/transfer/fence"
import { SERVER_PROTOCOL_VERSION } from "../../shared/server-protocol"
import { createServerClient, PROTOCOL_VERSION_HEADER, type ServerClient, type ServerConnectionState } from "./client"
import { ServerEndpointWriter, serverEndpointPath } from "./endpoint-file"
import { EventsBridge } from "./events-bridge"
import { decideStartupMode, type StartupMode } from "./startup-mode"
import {
  LOCAL_TARGET,
  RuntimeTargetStore,
  type RuntimeTarget,
  type ServerRuntimeTarget,
  type TransferredFrom,
} from "./store"
import {
  DEFAULT_TUNNEL_REMOTE_PORT,
  DEFAULT_TUNNEL_USER,
  SshTunnel,
  TunnelError,
  defaultIdentityFile,
  expandHomePath,
  type SshTunnelOptions,
  type TunnelState,
} from "./tunnel"
import { sshBackoffDelayMs } from "../lib/ssh/supervisor"

export const BOOTSTRAP_TIMEOUT_MS = 15_000
/** An outage of a server we were connected to, with the SSH path up, reads as a restart this long. */
export const RESTART_WINDOW_MS = 3 * 60_000
/** After a wake the server must answer through the forward within this long, or ssh is replaced. */
export const WAKE_PROBE_TIMEOUT_MS = 3_000
/** While a window is visible the automatic re-probe never waits longer than this. */
export const VISIBLE_MAX_RECONNECT_DELAY_MS = 10_000
/** A window focus re-checks a healthy connection at most this often. */
export const FOCUS_CHECK_MIN_INTERVAL_MS = 10_000
/** A stalled call asks the forward again at most this often. */
export const STALL_CHECK_MIN_INTERVAL_MS = 15_000
/** A stalled call needs this many consecutive silent /health probes before ssh is judged dead. */
export const STALL_PROBE_ATTEMPTS = 2
/** Each stall probe waits this many times the wake probe timeout: a busy server or a loaded forward is slow, not dead. */
export const STALL_PROBE_TIMEOUT_FACTOR = 2

/** Automatic re-probe delay after `attempt` failed probes: the shared SSH backoff (1 s, 2 s, 4 s … capped at 30 s). */
export function defaultReconnectDelayMs(attempt: number): number {
  return sshBackoffDelayMs(attempt + 1)
}

/** Automatic reconnection while the server is offline (never for auth/version errors). */
export interface ReconnectStatus {
  /** Failed automatic probes since the server was last reachable. */
  attempt: number
  /** Epoch ms of the next automatic probe; null while one is running or none is planned. */
  nextAttemptAt: number | null
  /** Epoch ms when the server became unreachable. */
  offlineSince: number
  /**
   * The server is (most likely) restarting: it announced a restart, or it went
   * away recently while the SSH path to its host is still up.
   */
  restarting: boolean
}

/** What the renderer may learn about the target: never the token. */
export interface RuntimeTargetStatus {
  /** The target this process runs on. */
  kind: RuntimeTarget["kind"]
  serverId: string | null
  profileId: string | null
  deviceId: string | null
  /** Loopback URL the client talks to (tunnel port or direct), when active. */
  baseUrl: string | null
  sshHost: string | null
  protocolVersion: number
  /** "local" for the local runtime, else the client's state. */
  status: "local" | ServerConnectionState
  lastError: string | null
  tunnel: TunnelState | null
  /** The persisted target differs from the active one: relaunch to apply. */
  restartRequired: boolean
  /** Present while an offline server target is being re-probed automatically. */
  reconnect?: ReconnectStatus | null
  configured: RuntimeTarget
  /**
   * Set when this server profile was created by a verified profile transfer
   * from the local profile; the renderer carries its UI state over once.
   */
  transferredFrom?: TransferredFrom | null
  /**
   * The local profile's transfer fence (`data/transfer-fence.json`, non-secret).
   * With `kind: "local"` it means this process has NO local database: the
   * renderer shows the "connect to your server" screen (5.2 post-cutover).
   */
  fence?: TransferFence | null
}

export interface ConnectInput {
  /** Exactly one of `sshHost` / `baseUrl`. */
  sshHost?: string
  sshUser?: string
  identityFile?: string
  sshPort?: number
  /** Gora's own known_hosts file (server installer); default: the user's ssh files. */
  knownHostsFile?: string
  /** Direct loopback URL (tests, or a port the owner forwards by hand). */
  baseUrl?: string
  /** Remote server listen port behind the tunnel (default 4820). */
  remotePort?: number
  bootstrapCode: string
  deviceLabel?: string
}

export interface ConnectResult {
  target: ServerRuntimeTarget
  restartRequired: boolean
}

export interface ServerConnectionOptions {
  runtime?: Runtime
  store?: RuntimeTargetStore
  /** Injected in tests: build a tunnel (defaults to the real ssh spawn). */
  createTunnel?: (options: SshTunnelOptions) => SshTunnel
  fetch?: typeof fetch
  log?: (message: string) => void
  /** Platform reported at bootstrap (default process.platform). */
  platform?: string
  /** Delay before automatic re-probe number `attempt` (default {@link defaultReconnectDelayMs}). */
  reconnectDelayMs?: (attempt: number) => number
  /** How long `wake()` waits for an answer through the forward (default {@link WAKE_PROBE_TIMEOUT_MS}). */
  wakeProbeTimeoutMs?: number
  /** How long a light call may wait before it makes the connection check the forward (tests shorten it). */
  callStallMs?: number
  now?: () => number
  /** The local profile's transfer fence (default: read `data/transfer-fence.json` of the runtime). */
  readFence?: () => TransferFence | null
  /**
   * Where to publish the agent discovery file (`server-endpoint.json`,
   * `./endpoint-file.ts`); default `<data>/server-endpoint.json`, null = off.
   */
  endpointFile?: string | null
}

export class ServerConnectionError extends Error {
  constructor(
    /** Stable machine-readable reason (e.g. HOST_KEY_NOT_TRUSTED). */
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "ServerConnectionError"
  }
}

function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol !== "http:") return false
    return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname)
  } catch {
    return false
  }
}

function portOf(baseUrl: string): number {
  const url = new URL(baseUrl)
  return url.port ? Number(url.port) : 80
}

export class ServerConnection {
  private readonly runtime: Runtime
  private readonly store: RuntimeTargetStore
  private readonly createTunnel: (options: SshTunnelOptions) => SshTunnel
  private readonly fetchImpl: typeof fetch | undefined
  private readonly log: (message: string) => void
  private readonly platform: string
  private readonly readFence: () => TransferFence | null
  private readonly listeners = new Set<(status: RuntimeTargetStatus) => void>()

  private readonly activeTarget: RuntimeTarget
  /** The fence read at startup (re-read by `connect()`); never cleared by the desktop. */
  private fence: TransferFence | null
  private configuredTarget: RuntimeTarget
  private token: string | null = null
  private tunnel: SshTunnel | null = null
  private client: ServerClient | null = null
  private bridge: EventsBridge | null = null
  private started = false
  private startup: Promise<void> | null = null
  private unregisterShutdown: (() => void) | null = null
  private readonly endpointWriter: ServerEndpointWriter | null
  private readonly reconnectDelayMs: (attempt: number) => number
  private readonly now: () => number
  private everConnected = false
  private offlineSince: number | null = null
  private retryAttempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private nextRetryAt: number | null = null
  private retrying = false
  private stopped = false
  private readonly wakeProbeTimeoutMs: number
  private readonly callStallMs: number | undefined
  private waking: Promise<void> | null = null
  private visible = false
  private lastRefreshAt = 0
  private lastStallCheckAt = 0
  private stallCheck: Promise<void> | null = null

  constructor(options: ServerConnectionOptions = {}) {
    this.runtime = options.runtime ?? getRuntime()
    this.store =
      options.store ??
      new RuntimeTargetStore({ dataDir: this.runtime.host.paths.data, secrets: this.runtime.secrets })
    this.createTunnel = options.createTunnel ?? ((tunnelOptions) => new SshTunnel(tunnelOptions))
    this.fetchImpl = options.fetch
    this.log = options.log ?? ((message) => console.log(message))
    this.platform = options.platform ?? process.platform
    this.readFence = options.readFence ?? (() => readTransferFence(this.runtime.host.paths.data))
    this.reconnectDelayMs = options.reconnectDelayMs ?? defaultReconnectDelayMs
    this.now = options.now ?? (() => Date.now())
    this.wakeProbeTimeoutMs = options.wakeProbeTimeoutMs ?? WAKE_PROBE_TIMEOUT_MS
    this.callStallMs = options.callStallMs
    const endpointFile =
      options.endpointFile === undefined ? serverEndpointPath(this.runtime.host.paths.data) : options.endpointFile
    this.endpointWriter = endpointFile ? new ServerEndpointWriter(endpointFile, this.log) : null
    this.configuredTarget = this.store.load()
    this.activeTarget = this.configuredTarget
    this.fence = this.loadFence()
    if (this.activeTarget.kind === "server") {
      try {
        this.token = this.store.readToken()
      } catch (error) {
        this.log(
          `[server-connection] stored device token could not be unlocked: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        this.token = null
      }
    }
  }

  /** The target this process runs on (decided at startup). */
  getActiveTarget(): RuntimeTarget {
    return this.activeTarget
  }

  getConfiguredTarget(): RuntimeTarget {
    return this.configuredTarget
  }

  /** The local profile's transfer fence as read at startup (null: not fenced). */
  getProfileFence(): TransferFence | null {
    return this.fence
  }

  /**
   * What src/main/index.ts starts: "server", "fenced" (local target whose
   * profile was moved to a server: no database, connect screen) or "local".
   */
  getStartupMode(): StartupMode {
    return decideStartupMode(this.activeTarget, this.fence)
  }

  private loadFence(): TransferFence | null {
    try {
      return this.readFence()
    } catch (error) {
      // An unreadable marker must still fence (fence.ts does the same).
      this.log(`[server-connection] transfer fence could not be read: ${error instanceof Error ? error.message : String(error)}`)
      return { version: 1, transferId: "unknown", fencedAt: 0, reason: "transfer-fence.json is unreadable" }
    }
  }

  /** The live client when the active target is a server (tests use it too). */
  getClient(): ServerClient | null {
    return this.client
  }

  /** Main-process-only executor transport. Never include this value in a
   * runtimeTarget response: the renderer receives status, never the token. */
  getMacExecutorConnection(): { baseUrl: string; deviceToken: string; ownerId: string; profileId: string; label: string } | null {
    if (this.activeTarget.kind !== "server" || !this.token || this.client?.getState() !== "connected") return null
    return {
      baseUrl: this.client.baseUrl,
      deviceToken: this.token,
      ownerId: this.activeTarget.profileId,
      profileId: this.activeTarget.profileId,
      label: this.activeTarget.sshHost ?? "Gora server",
    }
  }

  /**
   * Main-process-only: where a raw HTTP/WebSocket client reaches the server's
   * authenticated paths, with the headers it must add (the dock preview's
   * local proxy, ./preview-proxy.ts, streams and upgrades, which `fetch`
   * cannot). Null unless a server target has a token. Never hand this to the
   * renderer: it carries the device token.
   */
  getResourceTransport(): { baseUrl: string; headers: Record<string, string> } | null {
    if (this.activeTarget.kind !== "server" || !this.token || !this.client) return null
    return {
      baseUrl: this.client.baseUrl,
      headers: {
        authorization: `Bearer ${this.token}`,
        [PROTOCOL_VERSION_HEADER]: String(this.activeTarget.protocolVersion),
      },
    }
  }

  getEventsBridge(): EventsBridge | null {
    return this.bridge
  }

  /**
   * Authenticated fetch of a non-tRPC server resource (`GET /assets/:id`,
   * server-runtime S15; `/uploads` for the desktop halves of split
   * procedures, S16). The bearer token and protocol header are added here,
   * inside the main process, so the caller (the `gora-asset://` protocol
   * handler, the upload client) never sees the token; request headers such
   * as `Range`, `If-None-Match` and `Content-Range` are forwarded as given.
   */
  async fetchServerResource(
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: BodyInit | null; signal?: AbortSignal } = {},
  ): Promise<Response> {
    if (this.activeTarget.kind !== "server") {
      throw new ServerConnectionError("NOT_SERVER", "This Gora runs on the local runtime")
    }
    const client = this.client
    if (!client) throw new ServerConnectionError("NOT_STARTED", "The server connection has not been started")
    if (!this.token) throw new ServerConnectionError("UNAUTHENTICATED", "No device token is stored for this server")
    if (!path.startsWith("/")) throw new ServerConnectionError("INVALID_INPUT", "Server resource paths are absolute")
    const fetchImpl = this.fetchImpl ?? fetch
    return fetchImpl(`${client.baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...init.headers,
        authorization: `Bearer ${this.token}`,
        [PROTOCOL_VERSION_HEADER]: String(this.activeTarget.protocolVersion),
      },
      body: init.body,
      signal: init.signal,
    })
  }

  getStatus(): RuntimeTargetStatus {
    const active = this.activeTarget
    const restartRequired = JSON.stringify(this.configuredTarget) !== JSON.stringify(active)
    if (active.kind === "local") {
      return {
        kind: "local",
        serverId: null,
        profileId: null,
        deviceId: null,
        baseUrl: null,
        sshHost: null,
        protocolVersion: SERVER_PROTOCOL_VERSION,
        status: "local",
        lastError: null,
        tunnel: null,
        restartRequired,
        configured: this.configuredTarget,
        transferredFrom: null,
        fence: this.fence,
      }
    }
    const client = this.client
    return {
      kind: "server",
      serverId: active.serverId,
      profileId: active.profileId,
      deviceId: active.deviceId,
      baseUrl: client?.baseUrl ?? null,
      sshHost: active.sshHost ?? null,
      protocolVersion: active.protocolVersion,
      status: client?.getState() ?? (this.token ? "connecting" : "unauthenticated"),
      lastError: client?.getLastError() ?? (this.token ? null : "No device token is stored for this server"),
      tunnel: this.tunnel?.getState() ?? null,
      restartRequired,
      reconnect: this.reconnectStatus(),
      configured: this.configuredTarget,
      transferredFrom: active.transferredFrom ?? null,
      fence: this.fence,
    }
  }

  onChange(listener: (status: RuntimeTargetStatus) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    const status = this.getStatus()
    this.publishEndpoint(status)
    for (const listener of [...this.listeners]) {
      try {
        listener(status)
      } catch (error) {
        console.error("[server-connection] status listener failed:", error)
      }
    }
  }

  /** Keep `server-endpoint.json` in step with the connection (server targets only). */
  private publishEndpoint(status: RuntimeTargetStatus, forceDown = false): void {
    if (!this.endpointWriter || status.kind !== "server" || !status.serverId || !status.profileId) return
    this.endpointWriter.publish({
      up: !forceDown && status.status === "connected",
      baseUrl: status.baseUrl,
      serverId: status.serverId,
      profileId: status.profileId,
      protocolVersion: status.protocolVersion,
      sshHost: status.sshHost,
    })
  }

  /**
   * Bring up the active server target. Fast part (awaited): allocate the
   * tunnel's local port and build the client, so the IPC facade can be
   * served right away. Slow part (background, `whenStarted()`): spawn the
   * tunnel, probe, attach the events bridge. No-op for the local target;
   * never throws — failures show up in the status and the tunnel retries.
   */
  async start(): Promise<RuntimeTargetStatus> {
    if (this.started || this.activeTarget.kind !== "server") return this.getStatus()
    this.started = true
    const target = this.activeTarget
    this.unregisterShutdown = this.runtime.lifecycle.onShutdown({
      name: "server-connection",
      run: () => this.shutdown(),
    })
    try {
      let baseUrl = target.baseUrl
      if (target.sshHost) {
        this.tunnel = this.createTunnel({ ...this.tunnelOptions(target), retryFirstAttempt: true })
        this.tunnel.setVisible?.(this.visible)
        this.tunnel.onStateChange((state) => this.onTunnelState(state))
        baseUrl = `http://127.0.0.1:${await this.tunnel.ensureLocalPort()}`
      }
      this.client = this.buildClient(baseUrl, target)
      this.client.onStateChange((state) => {
        this.onClientState(state)
        this.emit()
      })
      this.bridge = new EventsBridge({ client: this.client, sink: this.runtime.events, log: this.log })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`[server-connection] start failed: ${message}`)
      this.startup = Promise.resolve()
      this.emit()
      return this.getStatus()
    }
    this.startup = this.bringUp().catch((error) => {
      this.log(`[server-connection] bring-up failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    this.emit()
    return this.getStatus()
  }

  /** Resolves when the background part of `start()` has run once. */
  whenStarted(): Promise<void> {
    return this.startup ?? Promise.resolve()
  }

  private async bringUp(): Promise<void> {
    const client = this.client
    if (!client) return
    if (this.tunnel) {
      try {
        await this.tunnel.start()
      } catch (error) {
        client.markOffline(error instanceof Error ? error.message : String(error))
        this.bridge?.attach()
        return
      }
    }
    await client.probe()
    this.bridge?.attach()
  }

  private onTunnelState(state: TunnelState): void {
    const client = this.client
    if (client) {
      if (state.status === "up") void client.probe()
      else if (state.status === "failed") client.markOffline(state.message)
      else if (state.status === "reconnecting") client.markOffline(`SSH tunnel down${state.lastError ? ` (${state.lastError})` : ""}`)
    }
    this.emit()
  }

  // ── automatic reconnection ───────────────────────────────────────────────
  // A server restart behind a healthy SSH tunnel used to leave the app on
  // "Server unreachable: fetch failed" until the owner pressed Reconnect.
  // The SSH tunnel retries on its own (and probes when it is back up); this
  // covers the server side: re-probe with backoff while the path is up.

  private tunnelUp(): boolean {
    return !this.tunnel || this.tunnel.getState().status === "up"
  }

  private onClientState(state: ServerConnectionState): void {
    if (state === "connected") {
      this.everConnected = true
      this.offlineSince = null
      this.retryAttempt = 0
      this.cancelRetry()
      return
    }
    if (state === "offline") {
      this.offlineSince ??= this.now()
      this.scheduleRetry()
      return
    }
    if (state === "unauthenticated" || state === "version-mismatch") {
      // Needs the owner (new bootstrap code / app update): no automatic retry.
      this.offlineSince = null
      this.cancelRetry()
    }
  }

  private cancelRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.nextRetryAt = null
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer || this.retrying || !this.client) return
    // A tunnel that is down retries itself and probes once it is up again.
    if (!this.tunnelUp()) return
    const planned = this.reconnectDelayMs(this.retryAttempt)
    const delay = this.visible ? Math.min(planned, VISIBLE_MAX_RECONNECT_DELAY_MS) : planned
    this.nextRetryAt = this.now() + delay
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.nextRetryAt = null
      void this.retryNow()
    }, delay)
    this.retryTimer.unref?.()
  }

  private async retryNow(): Promise<void> {
    const client = this.client
    if (this.stopped || !client || client.getState() !== "offline" || !this.tunnelUp()) return
    this.retrying = true
    this.retryAttempt += 1
    try {
      await client.probe()
      if (client.getState() === "connected" && this.bridge && !this.bridge.isAttached()) this.bridge.attach()
    } catch (error) {
      this.log(`[server-connection] automatic reconnect failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.retrying = false
    }
    if (client.getState() === "offline") this.scheduleRetry()
    this.emit()
  }

  private reconnectStatus(): ReconnectStatus | null {
    const client = this.client
    if (!client || client.getState() !== "offline" || this.offlineSince === null) return null
    const now = this.now()
    const notice = client.getRestartNoticeAt()
    const announced = notice !== null && now - notice < RESTART_WINDOW_MS
    const recentOutage = this.everConnected && this.tunnelUp() && now - this.offlineSince < RESTART_WINDOW_MS
    return {
      attempt: this.retryAttempt,
      nextAttemptAt: this.nextRetryAt,
      offlineSince: this.offlineSince,
      restarting: announced || recentOutage,
    }
  }

  // ── sleep and wake ───────────────────────────────────────────────────────
  // ssh learns that its session died during sleep only from its keep-alives
  // (ServerAliveInterval 10 s x 3), so every wake used to cost ~30 s offline
  // plus the backoff. The desktop entry forwards the power events here.

  /** The Mac is going to sleep (powerMonitor "suspend"). */
  sleep(): void {
    this.tunnel?.sleep()
  }

  /**
   * The Mac woke up or was unlocked (powerMonitor "resume" / "unlock-screen"):
   * ask the server through the forward right away. No answer in
   * `wakeProbeTimeoutMs` means the ssh session is dead: replace it now. A
   * reconnect that was waiting out its delay starts at once.
   */
  wake(): Promise<void> {
    this.waking ??= this.wakeNow().finally(() => {
      this.waking = null
    })
    return this.waking
  }

  private async wakeNow(): Promise<void> {
    const client = this.client
    const tunnel = this.tunnel
    if (this.stopped || !this.started || !client) return
    if (tunnel) {
      tunnel.wake()
      // starting / reconnecting: an attempt is on its way and probes when it is up; failed: needs the owner.
      if (tunnel.getState().status !== "up") return
      if ((await this.askThroughForward(client.baseUrl)) === "silent") {
        if (!this.stopped && this.tunnel === tunnel) tunnel.replace("no answer through the forward after wake")
        return
      }
    }
    if (this.stopped || this.client !== client) return
    await client.probe()
    if (client.getState() === "connected" && this.bridge && !this.bridge.isAttached()) this.bridge.attach()
    this.emit()
  }

  /**
   * "silent": nothing came back in time (a dead ssh session accepts the local
   * connection and then hangs). "answered" also covers a quick refusal: the
   * forward works and the server itself is down, which the probe reports.
   */
  private async askThroughForward(baseUrl: string, timeoutMs = this.wakeProbeTimeoutMs): Promise<"answered" | "silent"> {
    const fetchImpl = this.fetchImpl ?? fetch
    try {
      await fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) })
      return "answered"
    } catch (error) {
      const name = (error as { name?: string } | null)?.name
      return name === "TimeoutError" || name === "AbortError" ? "silent" : "answered"
    }
  }

  /**
   * The Mac's network changed (interface, address or Wi-Fi switch) or a window got focus: an outage is
   * ended at once (backoff reset, ssh respawned), a seemingly healthy link is verified through the forward
   * and a dead one replaced. Focus checks of a healthy link are throttled.
   */
  refresh(reason: "network" | "focus"): Promise<void> {
    if (this.stopped || !this.started) return Promise.resolve()
    const healthy = this.client?.getState() === "connected" && this.tunnelUp()
    const now = this.now()
    if (reason === "focus" && healthy && now - this.lastRefreshAt < FOCUS_CHECK_MIN_INTERVAL_MS) return Promise.resolve()
    this.lastRefreshAt = now
    if (!healthy || reason === "network") this.log(`[server-connection] ${reason}: re-checking the server connection now`)
    return this.wake()
  }

  /** A window is (not) visible: sets how patient the automatic reconnects are (capped at 10 s while visible). */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    this.tunnel?.setVisible?.(visible)
    if (visible && this.retryTimer && this.nextRetryAt !== null && this.nextRetryAt - this.now() > VISIBLE_MAX_RECONNECT_DELAY_MS) {
      this.cancelRetry()
      this.scheduleRetry()
    }
  }

  /** A light call has been waiting too long: is the ssh forward dead? Replace it when /health is silent. */
  private onCallStall(): void {
    const tunnel = this.tunnel
    const client = this.client
    if (this.stopped || !this.started || !tunnel || !client || this.stallCheck) return
    if (tunnel.getState().status !== "up" || this.now() - this.lastStallCheckAt < STALL_CHECK_MIN_INTERVAL_MS) return
    // A heavy or long call in flight (a 50 MB chat load, a file transfer) is the likeliest reason a light call is
    // slow: the shared stream is busy, not dead. ssh's own keep-alives still end a really dead session.
    if ((client.activeLongCalls?.() ?? 0) > 0) return
    this.stallCheck = this.stallProbe(client, tunnel)
      .then((dead) => {
        if (dead && !this.stopped && this.tunnel === tunnel) {
          tunnel.replace("a call stalled and the forward does not answer")
        }
      })
      .finally(() => {
        this.lastStallCheckAt = this.now()
        this.stallCheck = null
      })
  }

  /**
   * True only when every one of several /health probes stays silent for longer than the wake probe, and no heavy
   * call started meanwhile. A single slow answer (server loop blocked by a scan, forward saturated) is not death.
   */
  private async stallProbe(client: ServerClient, tunnel: SshTunnel): Promise<boolean> {
    for (let attempt = 0; attempt < STALL_PROBE_ATTEMPTS; attempt += 1) {
      if (this.stopped || this.tunnel !== tunnel || tunnel.getState().status !== "up") return false
      if ((client.activeLongCalls?.() ?? 0) > 0) return false
      if ((await this.askThroughForward(client.baseUrl, this.wakeProbeTimeoutMs * STALL_PROBE_TIMEOUT_FACTOR)) === "answered") return false
    }
    return !this.stopped && this.tunnel === tunnel && (client.activeLongCalls?.() ?? 0) === 0
  }

  /** Re-probe (and restart a failed or stopped tunnel). */
  async reconnect(): Promise<RuntimeTargetStatus> {
    if (this.activeTarget.kind !== "server") return this.getStatus()
    if (!this.started) {
      await this.start()
      await this.whenStarted()
      return this.getStatus()
    }
    await this.whenStarted()
    try {
      // A reconnect waiting out its delay (also the long one used while asleep) goes now.
      this.tunnel?.wake()
      const tunnelState = this.tunnel?.getState()
      if (this.tunnel && (tunnelState?.status === "failed" || tunnelState?.status === "stopped")) {
        await this.tunnel.stop()
        await this.tunnel.start()
      }
      if (this.client) await this.client.probe()
      if (this.bridge && !this.bridge.isAttached()) this.bridge.attach()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`[server-connection] reconnect failed: ${message}`)
      this.client?.markOffline(message)
    }
    this.emit()
    return this.getStatus()
  }

  /**
   * Bootstrap a new device on a server and persist it as the configured
   * target. Verifies the token with `runtime.whoami` before anything is
   * written. Applies on the next launch.
   */
  async connect(input: ConnectInput): Promise<ConnectResult> {
    if (this.activeTarget.kind === "server") {
      throw new ServerConnectionError(
        "ALREADY_SERVER",
        "This Gora already runs on a server. Disconnect (and restart) before connecting to another one.",
      )
    }
    if (!this.store.canStoreToken()) {
      throw new ServerConnectionError(
        "SECURE_STORAGE_UNAVAILABLE",
        "Secure storage is unavailable on this computer, so the device token cannot be saved.",
      )
    }
    const code = input.bootstrapCode.trim()
    if (!code) throw new ServerConnectionError("INVALID_INPUT", "A bootstrap code is required")
    const hasSsh = typeof input.sshHost === "string" && input.sshHost.trim().length > 0
    const hasDirect = typeof input.baseUrl === "string" && input.baseUrl.trim().length > 0
    if (hasSsh === hasDirect) {
      throw new ServerConnectionError("INVALID_INPUT", "Provide either an SSH host or a loopback base URL")
    }
    if (hasDirect && !isLoopbackUrl(input.baseUrl!.trim())) {
      throw new ServerConnectionError(
        "INVALID_INPUT",
        "A direct base URL must be a loopback http URL (the token is never sent over the network in the clear)",
      )
    }

    const remotePort = input.remotePort ?? DEFAULT_TUNNEL_REMOTE_PORT
    const draft: ServerRuntimeTarget = {
      kind: "server",
      serverId: "",
      profileId: "",
      deviceId: "",
      baseUrl: hasSsh ? `http://127.0.0.1:${remotePort}` : input.baseUrl!.trim().replace(/\/+$/, ""),
      protocolVersion: SERVER_PROTOCOL_VERSION,
    }
    if (hasSsh) {
      draft.sshHost = input.sshHost!.trim()
      draft.sshUser = input.sshUser?.trim() || DEFAULT_TUNNEL_USER
      draft.sshIdentityFile =
        expandHomePath(input.identityFile?.trim(), this.runtime.host.paths.home) ||
        defaultIdentityFile(this.runtime.host.paths.home)
      if (input.sshPort !== undefined) draft.sshPort = input.sshPort
      if (input.knownHostsFile?.trim()) draft.sshKnownHostsFile = input.knownHostsFile.trim()
    }

    let tunnel: SshTunnel | null = null
    let client: ServerClient | null = null
    try {
      let baseUrl = draft.baseUrl
      if (hasSsh) {
        tunnel = this.createTunnel(this.tunnelOptions(draft))
        const { localPort } = await tunnel.start()
        baseUrl = `http://127.0.0.1:${localPort}`
      }
      const bootstrap = await this.bootstrap(baseUrl, code, input.deviceLabel)
      const target: ServerRuntimeTarget = {
        ...draft,
        serverId: bootstrap.serverId,
        profileId: bootstrap.profileId,
        deviceId: bootstrap.deviceId,
        protocolVersion: bootstrap.protocolVersion,
      }
      // Verify the credential before persisting anything.
      let probeToken: string | null = bootstrap.token
      client = createServerClient({
        baseUrl,
        protocolVersion: target.protocolVersion,
        getToken: () => probeToken,
        expected: { serverId: target.serverId, profileId: target.profileId },
        fetch: this.fetchImpl,
        log: this.log,
      })
      const state = await client.probe()
      if (state !== "connected") {
        throw new ServerConnectionError(
          "VERIFY_FAILED",
          `The new device credential could not be verified (${state}${client.getLastError() ? `: ${client.getLastError()}` : ""})`,
        )
      }
      // Post-cutover (5.2): when this local profile was moved to a server by a
      // verified transfer and THAT server reports the same transfer id, record
      // `transferredFrom` so the renderer carries drafts / tabs / selection over
      // once (profile-carryover). Differing or unknown ids never qualify.
      const transferredFrom = await this.transferredFromFence(client)
      if (transferredFrom) target.transferredFrom = transferredFrom
      this.store.saveToken(bootstrap.token)
      this.store.save(target)
      probeToken = null
      this.configuredTarget = target
      this.log(
        `[server-connection] device ${target.deviceId} registered with server ${target.serverId} (profile ${target.profileId}); restart to switch`,
      )
      this.emit()
      return { target, restartRequired: true }
    } catch (error) {
      if (error instanceof TunnelError) {
        throw new ServerConnectionError(
          error.reason === "host-key-not-trusted" ? "HOST_KEY_NOT_TRUSTED" : "TUNNEL_FAILED",
          error.message,
        )
      }
      throw error
    } finally {
      await client?.close()
      await tunnel?.stop()
    }
  }

  /** Forget the configured server (token removed). Applies on the next launch. */
  async disconnect(): Promise<RuntimeTargetStatus> {
    this.store.clear()
    this.configuredTarget = LOCAL_TARGET
    if (this.activeTarget.kind === "server") {
      // Nothing may keep forwarding to a server the owner just left.
      this.bridge?.detach()
      this.bridge = null
      await this.client?.close()
      this.client = null
      await this.tunnel?.stop()
      this.tunnel = null
      this.token = null
    }
    this.emit()
    return this.getStatus()
  }

  /** Kill the tunnel, close the client, detach the bridge (app quit). */
  async shutdown(): Promise<void> {
    this.stopped = true
    this.cancelRetry()
    this.publishEndpoint(this.getStatus(), true)
    this.unregisterShutdown?.()
    this.unregisterShutdown = null
    this.bridge?.detach()
    this.bridge = null
    const client = this.client
    this.client = null
    await client?.close()
    const tunnel = this.tunnel
    this.tunnel = null
    await tunnel?.stop()
  }

  /**
   * `{profileKey: "local", transferId}` when the local profile is fenced by a
   * transfer and the server's `runtime.whoami` names the same transfer id
   * (hub_runtime "transfer:id", written by the transfer plan); null otherwise.
   */
  private async transferredFromFence(client: ServerClient): Promise<TransferredFrom | null> {
    this.fence = this.loadFence()
    const fence = this.fence
    if (!fence || fence.transferId === "unknown") return null
    let serverTransferId: string | null = null
    try {
      const whoami = (await client.query("runtime.whoami")) as { transferId?: unknown } | null
      serverTransferId = typeof whoami?.transferId === "string" && whoami.transferId ? whoami.transferId : null
    } catch (error) {
      this.log(
        `[server-connection] runtime.whoami failed while checking the transfer id: ${error instanceof Error ? error.message : String(error)}`,
      )
      return null
    }
    if (serverTransferId !== fence.transferId) {
      this.log(
        `[server-connection] local profile is fenced by transfer ${fence.transferId}, the server reports ${
          serverTransferId ?? "no transfer"
        }; UI state is not carried over`,
      )
      return null
    }
    this.log(`[server-connection] server holds transfer ${fence.transferId}: UI state will be carried over once`)
    return { profileKey: "local", transferId: fence.transferId }
  }

  private tunnelOptions(target: ServerRuntimeTarget): SshTunnelOptions {
    return {
      host: target.sshHost!,
      user: target.sshUser ?? DEFAULT_TUNNEL_USER,
      identityFile: target.sshIdentityFile ?? defaultIdentityFile(this.runtime.host.paths.home),
      remotePort: portOf(target.baseUrl),
      sshPort: target.sshPort,
      knownHostsFile: target.sshKnownHostsFile,
      home: this.runtime.host.paths.home,
      log: this.log,
    }
  }

  private buildClient(baseUrl: string, target: ServerRuntimeTarget): ServerClient {
    return createServerClient({
      baseUrl,
      protocolVersion: target.protocolVersion,
      getToken: () => this.token,
      expected: { serverId: target.serverId, profileId: target.profileId },
      fetch: this.fetchImpl,
      log: this.log,
      onStall: () => this.onCallStall(),
      stallMs: this.callStallMs,
    })
  }

  private async bootstrap(
    baseUrl: string,
    code: string,
    deviceLabel: string | undefined,
  ): Promise<{ deviceId: string; token: string; serverId: string; profileId: string; protocolVersion: number }> {
    const fetchImpl = this.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))
    let response: Response
    try {
      response = await fetchImpl(`${baseUrl}/bootstrap`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          deviceLabel: deviceLabel?.trim() || `${hostname()} (Gora)`,
          platform: this.platform,
          protocolVersion: SERVER_PROTOCOL_VERSION,
        }),
        signal: AbortSignal.timeout(BOOTSTRAP_TIMEOUT_MS),
      })
    } catch (error) {
      throw new ServerConnectionError(
        "SERVER_UNREACHABLE",
        `The Gora server did not answer at ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    let body: Record<string, unknown> = {}
    try {
      body = (await response.json()) as Record<string, unknown>
    } catch {
      body = {}
    }
    if (response.status !== 201) {
      const reason = typeof body.error === "string" ? body.error : `HTTP ${response.status}`
      const hints: Record<string, string> = {
        invalid_bootstrap_code: "The bootstrap code is wrong.",
        no_bootstrap_code: "The server has no pending bootstrap code; restart it with --issue-bootstrap-code.",
        too_many_attempts: "Too many failed attempts; the server locked bootstrapping for a while.",
        protocol_version_mismatch: "The server speaks another protocol version than this Gora.",
      }
      throw new ServerConnectionError(
        reason.toUpperCase(),
        hints[reason] ?? `Device bootstrap failed (${reason})`,
      )
    }
    if (
      typeof body.deviceId !== "string" ||
      typeof body.token !== "string" ||
      typeof body.serverId !== "string" ||
      typeof body.profileId !== "string" ||
      typeof body.protocolVersion !== "number"
    ) {
      throw new ServerConnectionError("BOOTSTRAP_MALFORMED", "The server's bootstrap answer was malformed")
    }
    return {
      deviceId: body.deviceId,
      token: body.token,
      serverId: body.serverId,
      profileId: body.profileId,
      protocolVersion: body.protocolVersion,
    }
  }
}
