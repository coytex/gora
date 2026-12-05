import WebSocket from "ws"
import {
  HEARTBEAT_INTERVAL_MS, LIVENESS_GRACE_MS, MAX_CLOCK_SKEW_MS, MAX_EXECUTOR_FRAME_BYTES,
  RejectionCode, accessRequestSchema, canonicalHash, canonicalJson, commandIdSchema,
  commandEnvelopeSchema, grantIdSchema, identifierSchema, operationArgsSchemas, verifyRecord, type AccessRequest, type CommandEnvelope,
  type Grant,
} from "../../../shared/executor-protocol"
import {
  ExecutorMessageReader, encodeExecutorMessage, executorCapabilitiesSchema, executorHelloSchema, executorModeSchema, heartbeatSchema, ownerStopSchema, sessionReadySchema,
  type CommandResult, type ExecutorModeMessage, type ExecutorScreenFrame, screenFrameSchema,
} from "../../../shared/executor-protocol/wire"
import { admit, type PermissionProbe } from "./admission"
import type { ExecutorAuditSink } from "./audit"
import { checkGrantDeadline, createExecutorClock, elapsedExecutorMs, sampleExecutorClock, type ExecutorClock, type ExecutorClockSample } from "./clock"
import type { EffectiveScope, LocalDelegationVerifier } from "./delegation"
import type { GrantStore } from "./grant-store"
import type { ExecutorIdentity } from "./identity"
import type { PairedServer, PairingStore } from "./pairing-store"
import type { VaultGate } from "./vault-gate"

/** The small ws surface keeps tests independent of a network or Electron. */
export interface ExecutorSocket {
  readonly readyState: number
  on(event: string, listener: (...args: any[]) => void): this
  send(data: string): void
  close(code?: number, reason?: string): void
  terminate?(): void
}
export interface ExecutorConnectionScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(timer: unknown): void
}
export type ExecutorConnectionState = "stopped" | "connecting" | "handshaking" | "connected" | "reconnecting"
export type ExecutorApprovalDecision = { decision: "approved"; grant: Grant } | { decision: "denied"; reasonCode?: string }
export interface ExecutorCapabilityContext {
  signal: AbortSignal
  /** Streaming events are sent only on this command's original live session. */
  emit(data: unknown): void
  /** Native screen bytes stay on the encrypted channel, never in renderer IPC. */
  emitScreen?(frame: ExecutorScreenFrame): void
}
export interface ExecutorCapabilityHandler {
  execute(command: CommandEnvelope, scope: EffectiveScope, context?: ExecutorCapabilityContext): Promise<{ ok: boolean; [key: string]: unknown }>
}
export interface MacExecutorConnectionOptions {
  baseUrl: string
  deviceToken: string
  /** Trusted owner identity selected when connecting/pairing, never wire input. */
  ownerId: string
  pairings: PairingStore
  grants: GrantStore
  homeDirectory: string
  delegations: LocalDelegationVerifier
  audit: Pick<ExecutorAuditSink, "record">
  permissions: PermissionProbe
  vaultGate: VaultGate
  /** Only a trusted local broker may call GrantStore.approve(). */
  approvalBroker(request: AccessRequest, context: { sessionId: string; signal: AbortSignal }): Promise<ExecutorApprovalDecision>
  capabilities: Partial<Record<"files" | "terminal" | "install" | "browser" | "preview" | "ios" | "ui", ExecutorCapabilityHandler>>
  clock?: ExecutorClock
  socketFactory?(url: string): ExecutorSocket
  scheduler?: ExecutorConnectionScheduler
  random?(): number
  onState?(state: ExecutorConnectionState, sessionId?: string): void
  onCommandOutcome?(result: CommandResult): void
  onError?(error: unknown): void
  /** The server announced protocol features on this session (executor.hello). */
  onServerFeatures?(features: readonly string[]): void
  /** The server announced what its mode parser accepts (executor.capabilities); empty again when the session ends. */
  onServerCapabilities?(capabilities: readonly string[]): void
  /** The owner pressed «Стоп» on another device. Revocation only. */
  onOwnerStop?(source: string): void
  /** The current owner-selected mode, sent to a server that understands it. */
  mode?(): Omit<ExecutorModeMessage, "kind"> | null
}

interface InFlight {
  command: CommandEnvelope
  sessionId: string
  controller: AbortController
  unregister(): void
}
const REQUEST_REPLAY_TTL_MS = 24 * 60 * 60_000
const MAX_REQUEST_REPLAY_ENTRIES = 65_536
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 60_000]

/** The executor channel is confined to an owner's loopback SSH forward. */
export function executorWebSocketUrl(baseUrl: string): string {
  const url = new URL(baseUrl)
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol) ||
      !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) {
    throw new Error("Executor base URL must be a loopback origin without credentials or query")
  }
  url.protocol = ["https:", "wss:"].includes(url.protocol) ? "wss:" : "ws:"
  url.pathname = "/executor-ws"
  return url.toString()
}

/**
 * Main-process outbound channel over the owner's SSH tunnel: the first frame
 * carries the device token, the server answers with a fresh session id and
 * its pairing identity (checked against the encrypted pairing record), then
 * plain JSON messages flow. No outgoing command queue exists: every frame,
 * approval and handler result is tied to one authenticated socket generation.
 * Local grants and their original deadlines remain owned by GrantStore.
 */
export class MacExecutorConnection {
  readonly #options: MacExecutorConnectionOptions
  readonly #url: string
  readonly #clock: ExecutorClock
  readonly #scheduler: ExecutorConnectionScheduler
  readonly #timers = new Map<string, unknown>()
  readonly #inFlight = new Map<string, InFlight>()
  readonly #approvals = new Map<string, AbortController>()
  readonly #requestIds = new Map<string, number>()
  readonly #requestNonces = new Map<string, number>()
  readonly #trackedGrants = new Map<string, string>()
  #features = new Set<string>()
  #state: ExecutorConnectionState = "stopped"
  #running = false
  #generation = 0
  #attempt = 0
  #socket?: ExecutorSocket
  #identity?: ExecutorIdentity
  #pairing?: PairedServer
  #session?: { readonly sessionId: string }
  #reader?: ExecutorMessageReader
  #lastAuthenticated?: ExecutorClockSample
  #receiveQueue: Promise<void> = Promise.resolve()

  constructor(options: MacExecutorConnectionOptions) {
    this.#url = executorWebSocketUrl(options.baseUrl)
    if (!options.deviceToken || !identifierSchema.safeParse(options.ownerId).success) throw new Error("Missing executor credential or owner")
    this.#options = { ...options, capabilities: { ...options.capabilities } }
    this.#clock = options.clock ?? createExecutorClock()
    this.#scheduler = options.scheduler ?? {
      setTimeout: (callback, delay) => { const timer = setTimeout(callback, delay); timer.unref?.(); return timer },
      clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    }
  }

  get state(): ExecutorConnectionState { return this.#state }
  get sessionId(): string | undefined { return this.#session?.sessionId }
  /** Features the server announced on the current session; empty for older servers. */
  get serverFeatures(): readonly string[] { return [...this.#features] }

  /** Re-send the mode after the owner changed it. Older servers never asked. */
  publishMode(): boolean {
    if (!this.#features.has("mode")) return false
    const mode = this.#options.mode?.()
    if (!mode) return false
    const parsed = executorModeSchema.safeParse({ kind: "executor.mode", ...mode })
    return parsed.success ? this.#send(parsed.data) : false
  }

  async start(): Promise<void> {
    if (this.#running) return
    this.#running = true
    const generation = ++this.#generation
    try {
      const [pairing, identity] = await Promise.all([this.#options.pairings.getPairing(), this.#options.pairings.loadOrCreateIdentity()])
      if (!this.#running || generation !== this.#generation) return
      if (!pairing) throw new Error("Mac executor is not paired")
      this.#pairing = pairing
      this.#identity = identity
      this.#connect()
      this.#lifecycleTick()
    } catch (error) {
      this.#running = false
      this.#stateChanged("stopped")
      throw error
    }
  }

  stop(): void {
    this.#running = false
    this.#lose(this.#generation, true)
    for (const timer of this.#timers.values()) this.#scheduler.clearTimeout(timer)
    this.#timers.clear()
    this.#stateChanged("stopped")
  }

  /** Useful for local Stop surfaces; notification never delays local revocation. */
  notifyGrantEnded(grantId: string): void {
    const snapshot = this.#options.grants.get(grantId)
    if (snapshot?.state === "ended" && snapshot.endReason && this.#send({ kind: "grant.ended", grantId, endReason: snapshot.endReason })) {
      this.#trackedGrants.set(grantId, "ended")
    }
  }

  /** Drain parsing/session work, without waiting for an unbounded OS command. */
  async whenIdle(): Promise<void> {
    let pending: Promise<void>
    do { pending = this.#receiveQueue; await pending } while (pending !== this.#receiveQueue)
  }

  #connect(): void {
    if (!this.#running) return
    this.#clearTimer("reconnect")
    const generation = ++this.#generation
    this.#stateChanged(this.#attempt ? "reconnecting" : "connecting")
    try {
      const socket = (this.#options.socketFactory ?? (url => new WebSocket(url, { maxPayload: MAX_EXECUTOR_FRAME_BYTES })))(this.#url)
      this.#socket = socket
      socket.on("open", () => {
        if (!this.#current(generation)) return
        this.#stateChanged("handshaking")
        try {
          socket.send(JSON.stringify({ version: 1, kind: "executor.auth", token: this.#options.deviceToken,
            deviceId: this.#identity!.deviceId, pairingId: this.#pairing!.pairingId }))
        } catch (error) { this.#error(error); this.#lose(generation) }
      })
      socket.on("message", (data: unknown) => {
        this.#receiveQueue = this.#receiveQueue.then(async () => {
          if (!this.#current(generation)) return
          try { await this.#receive(data, generation) } catch (error) { this.#error(error); this.#lose(generation) }
        })
      })
      socket.on("close", (code: number) => this.#lose(generation, code !== 1006))
      socket.on("error", () => this.#lose(generation))
      this.#setTimer("handshake", LIVENESS_GRACE_MS, () => this.#lose(generation))
    } catch (error) { this.#error(error); this.#lose(generation) }
  }

  async #receive(data: unknown, generation: number): Promise<void> {
    const raw = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : ""
    if (!raw || Buffer.byteLength(raw) > MAX_EXECUTOR_FRAME_BYTES) throw new Error("Invalid executor frame")
    const frame: unknown = JSON.parse(raw)
    if (!this.#session) {
      // The server names the session and its identity; the identity the Mac
      // trusts is the persisted pairing, re-read now so an unpair since start()
      // or a different server behind the tunnel never gets a session.
      const ready = sessionReadySchema.parse(frame)
      const { pairing, identity } = await this.#options.pairings.assertPaired()
      if (!this.#current(generation)) return
      if (ready.serverId !== pairing.serverId || ready.profileId !== pairing.profileId ||
        pairing.serverId !== this.#pairing!.serverId || pairing.profileId !== this.#pairing!.profileId ||
        pairing.serverSigningPublicKey !== this.#pairing!.serverSigningPublicKey || identity.deviceId !== this.#identity!.deviceId) {
        throw new Error("Unexpected server or profile for this pairing")
      }
      this.#session = Object.freeze({ sessionId: ready.sessionId })
      this.#reader = new ExecutorMessageReader(() => this.#clock.wallNow())
      this.#lastAuthenticated = sampleExecutorClock(this.#clock)
      this.#options.grants.authenticatedFrame(ready.sessionId)
      this.#clearTimer("handshake")
      this.#attempt = 0
      this.#stateChanged("connected")
      this.#heartbeat(generation)
      return
    }
    const message = this.#reader!.open(frame)
    const receivedAt = sampleExecutorClock(this.#clock)
    // A delayed event-loop delivery must not erase an already elapsed grace.
    // Resume still requires a new socket, even if this old frame authenticates.
    if (this.#lastAuthenticated && elapsedExecutorMs(this.#lastAuthenticated, receivedAt) >= LIVENESS_GRACE_MS) {
      this.#lose(generation)
      return
    }
    this.#lastAuthenticated = receivedAt
    this.#options.grants.authenticatedFrame(this.#session.sessionId)
    if (message === undefined) return
    if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("Invalid executor message")
    const value = message as Record<string, any>
    switch (value.kind) {
      case "hb": heartbeatSchema.parse(value); break
      case "executor.hello": {
        const hello = executorHelloSchema.parse(value)
        this.#features = new Set(hello.features)
        try { this.#options.onServerCapabilities?.([]) } catch (error) { this.#error(error) }
        try { this.#options.onServerFeatures?.(hello.features) } catch (error) { this.#error(error) }
        this.publishMode()
        break
      }
      case "executor.capabilities": {
        const caps = executorCapabilitiesSchema.parse(value)
        try { this.#options.onServerCapabilities?.(caps.capabilities) } catch (error) { this.#error(error) }
        this.publishMode()
        break
      }
      case "owner.stop": {
        // Server-initiated revocation is honoured without a dialog: it only
        // ever removes authority. It can never grant or extend anything.
        const stop = ownerStopSchema.parse(value)
        try { this.#options.onOwnerStop?.(stop.source) } catch (error) { this.#error(error) }
        break
      }
      case "access.request": this.#accessRequest(value, generation); break
      case "cmd": this.#command(value as CommandEnvelope); break
      case "grant.resume": {
        const grantId = grantIdSchema.parse(value.grantId)
        const result = this.#options.grants.resume(grantId, this.#session.sessionId)
        const snapshot = this.#options.grants.get(grantId)
        this.#trackedGrants.set(grantId, snapshot?.state ?? "ended")
        this.#send({ kind: "grant.state", grantId, state: snapshot?.state ?? "ended", remainingMs: snapshot?.remainingMs ?? 0,
          ...(snapshot?.endReason ? { endReason: snapshot.endReason } : {}), ...(!result.ok ? { code: result.code } : {}) })
        break
      }
      case "delegation": {
        const delegationId = identifierSchema.parse(value.delegationId)
        const snapshot = this.#options.grants.get(grantIdSchema.parse(value.grantId))
        const result = snapshot ? this.#options.delegations.verify(value, snapshot) : { ok: false as const, code: RejectionCode.NO_GRANT }
        this.#send({ kind: "delegation.result", delegationId, ok: result.ok, ...(!result.ok ? { code: result.code } : {}) })
        break
      }
      case "task.completed": {
        const grantId = grantIdSchema.parse(value.grantId)
        this.#options.grants.taskCompleted(grantId, identifierSchema.parse(value.runId))
        this.notifyGrantEnded(grantId)
        break
      }
      case "cmd.cancel": {
        const commandId = commandIdSchema.parse(value.commandId)
        const pending = this.#inFlight.get(commandId)
        if (pending) { pending.controller.abort(); this.#finish(pending, { kind: "cmd.result", commandId, grantId: pending.command.grantId, outcome: "UNKNOWN_OUTCOME" }) }
        break
      }
      case "close": this.#lose(generation, true); break
      // A server-supplied grant is never installed. Commands must find local authority.
      default: break
    }
  }

  #accessRequest(input: Record<string, unknown>, generation: number): void {
    const deny = (reasonCode: string) => {
      if (typeof input.requestId === "string" && this.#current(generation)) this.#send({ kind: "access.decision", requestId: input.requestId, decision: "denied", reasonCode })
    }
    if (!verifyRecord(input, this.#pairing!.serverSigningPublicKey, this.#pairing!.serverId)) { deny("INVALID_SIGNATURE"); return }
    const parsed = accessRequestSchema.safeParse(input)
    if (!parsed.success) { deny("INVALID_REQUEST"); return }
    const request = parsed.data
    const now = this.#clock.wallNow()
    if (request.serverId !== this.#pairing!.serverId || request.profileId !== this.#pairing!.profileId ||
      request.deviceId !== this.#identity!.deviceId || request.ownerId !== this.#options.ownerId ||
      request.issuedAt > now + MAX_CLOCK_SKEW_MS || request.expiresAt <= now ||
      request.fileRoots?.some(root => !(root.path === this.#options.homeDirectory || root.path.startsWith(`${this.#options.homeDirectory}/`) || /^\/Volumes\/[^/]+(?:\/|$)/.test(root.path)))) {
      deny("INVALID_REQUEST"); return
    }
    for (const records of [this.#requestIds, this.#requestNonces]) for (const [id, expiry] of records) if (expiry < now) records.delete(id)
    if (this.#requestIds.has(request.requestId) || this.#requestNonces.has(request.nonce)) { deny("REPLAY_REJECTED"); return }
    if (this.#requestIds.size >= MAX_REQUEST_REPLAY_ENTRIES || this.#requestNonces.size >= MAX_REQUEST_REPLAY_ENTRIES) { deny("REPLAY_CAPACITY"); return }
    this.#requestIds.set(request.requestId, now + REQUEST_REPLAY_TTL_MS)
    this.#requestNonces.set(request.nonce, now + REQUEST_REPLAY_TTL_MS)
    const sessionId = this.#session!.sessionId
    const controller = new AbortController()
    this.#approvals.set(request.requestId, controller)
    const timeoutKey = `approval:${request.requestId}`
    this.#setTimer(timeoutKey, Math.max(0, Math.min(600_000, request.expiresAt - now)), () => {
      controller.abort()
      this.#approvals.delete(request.requestId)
      deny("DENIED_TIMEOUT")
    })
    // Do not block heartbeats while the trusted UI awaits its human decision.
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted || !this.#current(generation)) return
      const decision = await this.#options.approvalBroker(request, { sessionId, signal: controller.signal })
      const decidedAt = this.#clock.wallNow()
      const expired = decidedAt >= request.expiresAt
      const invalidClock = !Number.isSafeInteger(decidedAt) || decidedAt < 0 || request.issuedAt > decidedAt + MAX_CLOCK_SKEW_MS
      if (controller.signal.aborted || !this.#current(generation) || this.#session?.sessionId !== sessionId || expired || invalidClock) {
        // A broker that was awaiting native UI may finish after disconnect.
        // Deadline checks are repeated here: a delayed event-loop timer must
        // not leave approval active after its request's validity has elapsed.
        if (decision.decision === "approved") {
          const local = this.#options.grants.peek(decision.grant.grantId)
          if (local?.sessionId === sessionId && local.grant.requestId === request.requestId) this.#options.grants.revoke(local.grant.grantId)
        }
        if (!controller.signal.aborted && (expired || invalidClock)) {
          controller.abort()
          deny(expired ? "DENIED_TIMEOUT" : "CLOCK_INCONSISTENT")
        }
        return
      }
      if (decision.decision === "approved") {
        const local = this.#options.grants.get(decision.grant.grantId)
        if (!local || local.state !== "active" || local.sessionId !== sessionId || local.grant.requestId !== request.requestId ||
          local.grant.requestHash !== canonicalHash(request) || canonicalJson(local.grant) !== canonicalJson(decision.grant) ||
          !verifyRecord(local.grant, this.#identity!.signingPublicKey, this.#identity!.deviceId)) { deny("NO_GRANT"); return }
        this.#trackedGrants.set(local.grant.grantId, "active")
        this.#send({ kind: "access.decision", requestId: request.requestId, decision: "approved", grant: local.grant })
      } else this.#send({ kind: "access.decision", requestId: request.requestId, decision: "denied", ...(decision.reasonCode ? { reasonCode: decision.reasonCode } : {}) })
    }).catch(error => { this.#error(error); if (!controller.signal.aborted) deny("APPROVAL_FAILED") }).finally(() => {
      this.#clearTimer(timeoutKey)
      this.#approvals.delete(request.requestId)
    })
  }

  #command(command: CommandEnvelope): void {
    const sessionId = this.#session!.sessionId
    const admission = admit(command, {
      session: { sessionId, serverId: this.#pairing!.serverId, profileId: this.#pairing!.profileId,
        deviceId: this.#identity!.deviceId, homeDirectory: this.#options.homeDirectory },
      clock: this.#clock, grantStore: this.#options.grants, delegations: this.#options.delegations,
      audit: this.#options.audit, permissions: this.#options.permissions, vaultGate: this.#options.vaultGate,
      onAuditError: error => this.#error(error),
    })
    if (!admission.ok) {
      this.#report({ kind: "cmd.result", commandId: command.commandId, grantId: command.grantId, outcome: "rejected", code: admission.code })
      return
    }
    // Parse a detached typed payload for handlers, as the admission contract
    // requires. Neither a handler nor another caller can edit wire args later.
    const parsed = commandEnvelopeSchema.parse(command)
    const checked = { ...parsed, args: operationArgsSchemas[command.op].parse(command.args) } as CommandEnvelope
    const freeze = (value: unknown): void => {
      if (!value || typeof value !== "object" || Object.isFrozen(value)) return
      Object.values(value).forEach(freeze)
      Object.freeze(value)
    }
    freeze(checked)
    // service.* (managed services) shares the terminal capability: same process-group ownership, policy and scope.
    const opFamily = command.op.split(".")[0]
    const family = (opFamily === "service" ? "terminal" : opFamily) as keyof MacExecutorConnectionOptions["capabilities"]
    const handler = this.#options.capabilities[family]
    if (!handler) { this.#report({ kind: "cmd.result", commandId: command.commandId, grantId: command.grantId, outcome: "rejected", code: RejectionCode.SCOPE_DENIED }); return }
    const controller = new AbortController()
    const pending: InFlight = { command, sessionId, controller, unregister: () => {} }
    try {
      pending.unregister = this.#options.grants.registerOwnedWork(command.grantId, {
        id: `channel:${command.commandId}`, kind: "transfer",
        stop: () => { controller.abort(); this.#finish(pending, { kind: "cmd.result", commandId: command.commandId, grantId: command.grantId, outcome: "UNKNOWN_OUTCOME" }); return { outcome: "UNKNOWN_OUTCOME" } },
      })
    } catch (error) {
      this.#error(error)
      const status = this.#options.grants.getStatus(command.grantId)
      this.#report({ kind: "cmd.result", commandId: command.commandId, grantId: command.grantId, outcome: "rejected", code: status.ok ? RejectionCode.SCOPE_DENIED : status.code })
      return
    }
    this.#trackedGrants.set(command.grantId, "active")
    this.#inFlight.set(command.commandId, pending)
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted || this.#inFlight.get(command.commandId) !== pending || this.#session?.sessionId !== sessionId) return
      const status = this.#options.grants.getStatus(command.grantId)
      const deadline = checkGrantDeadline(admission.deadline, this.#clock)
      const delegated = !command.delegationId || (status.ok && this.#options.delegations.get(status.grant, command.delegationId).ok)
      if (!status.ok || !deadline.ok || !delegated) {
        this.#finish(pending, { kind: "cmd.result", commandId: command.commandId, grantId: command.grantId, outcome: "rejected",
          code: !status.ok ? status.code : !deadline.ok ? command.delegationId ? RejectionCode.DELEGATION_INVALID : RejectionCode[deadline.code] : RejectionCode.DELEGATION_INVALID })
        return
      }
      const result = await handler.execute(checked, admission.effectiveScope, {
        signal: controller.signal,
        emitScreen: frame => {
          if (this.#session?.sessionId !== sessionId || !this.#options.grants.getStatus(command.grantId).ok || frame.commandId !== command.commandId || frame.grantId !== command.grantId) return
          this.#send(screenFrameSchema.parse(frame))
        },
        emit: data => { if (this.#inFlight.get(command.commandId) === pending && this.#session?.sessionId === sessionId) this.#send({ kind: "cmd.event", commandId: command.commandId, grantId: command.grantId, data }) },
      })
      // The reviewed terminal runtime returns a completion promise after spawn.
      // Await it here; promises/private handler fields must never cross the wire.
      const completion = result.completion instanceof Promise ? await result.completion : undefined
      const { completion: _completion, ...publicResult } = result
      this.#finish(pending, { kind: "cmd.result", commandId: command.commandId, grantId: command.grantId,
        outcome: result.ok && (!completion || completion.outcome === "success") ? "success" : "error",
        ...(typeof result.code === "string" ? { code: result.code } : {}), data: completion ?? result.data ?? publicResult })
    }).catch(error => {
      this.#error(error)
      this.#finish(pending, { kind: "cmd.result", commandId: command.commandId, grantId: command.grantId, outcome: "error", code: "EXECUTION_FAILED" })
    })
  }

  #finish(pending: InFlight, result: CommandResult): void {
    if (this.#inFlight.get(pending.command.commandId) !== pending) return
    this.#inFlight.delete(pending.command.commandId)
    pending.unregister()
    this.#report(result, pending.sessionId)
  }
  #report(result: CommandResult, sessionId = this.#session?.sessionId): void {
    if (sessionId && this.#session?.sessionId === sessionId) this.#send(result)
    try { this.#options.onCommandOutcome?.(result) } catch (error) { this.#error(error) }
  }

  #heartbeat(generation: number): void {
    this.#setTimer("heartbeat", HEARTBEAT_INTERVAL_MS, () => {
      if (!this.#current(generation) || this.#state !== "connected") return
      this.#send({ kind: "hb", sentAt: this.#clock.wallNow() })
      this.#heartbeat(generation)
    })
  }
  #lifecycleTick(): void {
    if (!this.#running) return
    this.#options.grants.tick()
    try {
      if (this.#state === "connected" && this.#lastAuthenticated && elapsedExecutorMs(this.#lastAuthenticated, sampleExecutorClock(this.#clock)) >= LIVENESS_GRACE_MS) this.#lose(this.#generation)
    } catch (error) { this.#error(error); this.#lose(this.#generation) }
    for (const [grantId, previous] of this.#trackedGrants) {
      const snapshot = this.#options.grants.get(grantId)
      if (snapshot?.state === "ended" && previous !== "ended") this.notifyGrantEnded(grantId)
    }
    this.#setTimer("lifecycle", 1_000, () => this.#lifecycleTick())
  }

  #lose(generation: number, serverInitiated = false): void {
    if (generation !== this.#generation) return
    ++this.#generation
    const socket = this.#socket
    const sessionId = this.#session?.sessionId
    this.#socket = undefined
    this.#session = undefined
    this.#reader?.clear()
    this.#reader = undefined
    this.#lastAuthenticated = undefined
    if (this.#features.size) {
      this.#features = new Set()
      try { this.#options.onServerFeatures?.([]) } catch (error) { this.#error(error) }
    }
    try { this.#options.onServerCapabilities?.([]) } catch (error) { this.#error(error) }
    this.#clearTimer("heartbeat")
    this.#clearTimer("handshake")
    for (const [requestId, controller] of this.#approvals) { controller.abort(); this.#clearTimer(`approval:${requestId}`) }
    this.#approvals.clear()
    // Loss closes command admission before any external callback can run.
    if (sessionId) this.#options.grants.socketClosed(sessionId, { serverInitiated })
    for (const pending of [...this.#inFlight.values()]) {
      if (pending.sessionId !== sessionId) continue
      this.#inFlight.delete(pending.command.commandId)
      // Keep GrantStore's cleanup callback until its <=20 s grace expires.
      this.#report({ kind: "cmd.result", commandId: pending.command.commandId, grantId: pending.command.grantId, outcome: "UNKNOWN_OUTCOME" }, sessionId)
    }
    try { if (socket && socket.readyState !== 3) socket.terminate ? socket.terminate() : socket.close() } catch { /* Already closed. */ }
    if (!this.#running) return
    this.#stateChanged("reconnecting")
    const attempt = this.#attempt++
    const base = attempt >= 12 ? 300_000 : BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]
    if (attempt >= 12) this.#attempt = 0
    const random = Math.min(1, Math.max(0, this.#options.random?.() ?? Math.random()))
    this.#setTimer("reconnect", Math.round(base * (attempt >= 12 ? 1 : 0.75 + random * 0.5)), () => this.#connect())
  }

  #send(message: unknown): boolean {
    if (this.#state !== "connected" || !this.#session || !this.#socket || this.#socket.readyState !== 1) return false
    try {
      const frames = encodeExecutorMessage(message)
      for (const frame of frames) this.#socket.send(JSON.stringify(frame))
      return true
    } catch (error) { this.#error(error); this.#lose(this.#generation); return false }
  }
  #current(generation: number): boolean { return this.#running && generation === this.#generation }
  #stateChanged(state: ExecutorConnectionState): void {
    this.#state = state
    try { this.#options.onState?.(state, this.#session?.sessionId) } catch (error) { this.#error(error) }
  }
  #setTimer(key: string, delay: number, callback: () => void): void {
    this.#clearTimer(key)
    this.#timers.set(key, this.#scheduler.setTimeout(() => { this.#timers.delete(key); callback() }, delay))
  }
  #clearTimer(key: string): void {
    const timer = this.#timers.get(key)
    if (timer !== undefined) { this.#scheduler.clearTimeout(timer); this.#timers.delete(key) }
  }
  #error(error: unknown): void { try { this.#options.onError?.(error) } catch { /* Observers cannot reopen authority. */ } }
}
