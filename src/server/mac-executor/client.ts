import { randomBytes } from 'node:crypto'
import {
  MAX_COMMAND_TTL_MS, RejectionCode, accessRequestSchema, commandEnvelopeSchema,
  delegationSchema, identifierSchema, isCanonicalBase64Url, isStandingGrant, verifyRecord, type AccessRequest, type CommandEnvelope, type Delegation,
} from '../../shared/executor-protocol'
import {
  accessDecisionSchema, commandEventSchema, commandResultSchema, delegationResultSchema, grantEndedSchema, screenFrameSchema,
  grantStateSchema, executorModeSchema, EXECUTOR_SERVER_FEATURES, EXECUTOR_SERVER_CAPABILITIES, type AccessDecision, type CommandResult, type DelegationResultMessage,
  type GrantStateMessage, type ExecutorCommandEvent, type ExecutorModeMessage, type ExecutorScreenFrame,
} from '../../shared/executor-protocol/wire'
import type { ExecutorLedger } from './ledger'

export type { ExecutorCommandEvent, ExecutorScreenFrame } from '../../shared/executor-protocol/wire'

export interface ExecutorClientOptions {
  ledger: ExecutorLedger
  now?: () => number
  onEvent?(event: ExecutorCommandEvent): void
  onScreenFrame?(frame: ExecutorScreenFrame): void
  onGrantEnded?(grantId: string): void
  onTaskCompleted?(grantId: string): void
  /** Each executor.mode the connected Mac reports. */
  onMode?(mode: ExecutorModeMessage): void
}

export type ExecutorCommandInput = {
  [Op in CommandEnvelope['op']]: Pick<Extract<CommandEnvelope, { op: Op }>, 'op' | 'args' | 'scope'> & {
    grantId: string; agentPath?: string[]; delegationId?: string
    /** The calling run; used only for standing grants (any run of the owner may use them), so the Mac audit names the real caller. */
    taskId?: string; runId?: string
  }
}[CommandEnvelope['op']]

interface Pending<T> {
  resolve(value: T): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}
interface ScreenCommand { grantId: string; stream: boolean; active: boolean; streamId?: string }
interface PendingCommand extends Pending<CommandResult> { grantId: string; events: unknown[]; bytes: number; truncated: boolean }
const MAX_SCREEN_COMMANDS_PER_GRANT = 32
const MAX_SCREEN_COMMANDS_PER_SESSION = 128

interface Link {
  sessionId: string
  macPublicKey: string
  send(message: unknown): void
}

/** A facade survives reconnects, but pending calls and command sequences do not. */
export class ExecutorClient {
  readonly #ledger: ExecutorLedger
  readonly #now: () => number
  readonly #options: ExecutorClientOptions
  #link?: Link
  #sequence = 0
  readonly #access = new Map<string, Pending<AccessDecision>>()
  readonly #commands = new Map<string, PendingCommand>()
  readonly #delegationDeadlines = new Map<string, { grantId: string; deadlineAt: number }>()
  #eventBytes = 0
  readonly #resumes = new Map<string, Pending<GrantStateMessage>>()
  readonly #delegations = new Map<string, Pending<DelegationResultMessage>>()
  readonly #screenCommands = new Map<string, ScreenCommand>()
  #mode?: ExecutorModeMessage & { receivedAt: number }

  constructor(readonly deviceId: string, options: ExecutorClientOptions) {
    this.#options = { ...options }
    this.#ledger = options.ledger
    this.#now = options.now ?? Date.now
  }
  get connected(): boolean { return this.#link !== undefined }
  get sessionId(): string | undefined { return this.#link?.sessionId }
  /** The owner-selected mode last reported by the connected Mac (newer Macs only). */
  get mode(): (ExecutorModeMessage & { receivedAt: number }) | undefined { return this.#link ? this.#mode : undefined }
  /** Forget the reported mode (after «Стоп»): nothing may treat the Mac as
   * standing until it reports its mode again. */
  clearMode(): void { this.#mode = undefined }

  /** Sent once right after session.ready. Older Macs ignore unknown kinds. */
  hello(): void {
    const link = this.#requireLink()
    link.send({ kind: 'executor.hello', features: [...EXECUTOR_SERVER_FEATURES] })
    link.send({ kind: 'executor.capabilities', capabilities: [...EXECUTOR_SERVER_CAPABILITIES] })
  }

  /** «Стоп» from another device: the Mac revokes every grant and switches
   * standing mode off. Never grants anything. */
  ownerStop(source: 'phone' | 'desktop' | 'server'): boolean {
    if (!this.#link) return false
    try { this.#link.send({ kind: 'owner.stop', source }); return true } catch { this.detach(); return false }
  }

  /** Server-side half of «Стоп»: close admission here at once, before the Mac
   * confirms. Pending commands of the grant resolve as UNKNOWN_OUTCOME. */
  revokeLocally(grantId: string): boolean {
    const entry = this.#ledger.getGrant(grantId)
    if (!entry || entry.grant.deviceId !== this.deviceId || entry.state === 'ended') return false
    this.#ledger.markEnded(grantId, 'REVOKED')
    this.#grantEnded(grantId)
    return true
  }

  /** Output collected so far for a running command (for polling after a tool timeout). */
  output(commandId: string): { stdout?: string; stderr?: string; truncated?: boolean } | undefined {
    const pending = this.#commands.get(commandId)
    if (!pending) return undefined
    const data = this.#withEvents(pending, { kind: 'cmd.result', commandId, grantId: pending.grantId, outcome: 'UNKNOWN_OUTCOME' }).data as { stdout?: string; stderr?: string; outputTruncated?: boolean } | undefined
    return { ...(data?.stdout ? { stdout: data.stdout } : {}), ...(data?.stderr ? { stderr: data.stderr } : {}), ...(data?.outputTruncated ? { truncated: true } : {}) }
  }

  /** Transport-only entry point, after executor.auth was accepted and the session named. */
  attach(link: Link): void {
    this.detach()
    this.#link = link
    this.#sequence = 0
  }

  detach(): void {
    this.#link = undefined
    this.#mode = undefined
    this.#screenCommands.clear()
    this.#delegationDeadlines.clear()
    try { this.#ledger.suspendDevice(this.deviceId) } finally {
      for (const [commandId, pending] of this.#commands) {
        clearTimeout(pending.timer)
        pending.resolve(this.#withEvents(pending, { kind: 'cmd.result', commandId, grantId: pending.grantId, outcome: 'UNKNOWN_OUTCOME' }))
      }
      this.#commands.clear()
      this.#eventBytes = 0
      for (const [requestId, pending] of this.#access) {
        clearTimeout(pending.timer)
        pending.resolve({ kind: 'access.decision', requestId, decision: 'denied', reasonCode: 'DISCONNECTED' })
      }
      this.#access.clear()
      for (const map of [this.#resumes, this.#delegations]) {
        for (const pending of map.values()) { clearTimeout(pending.timer); pending.reject(new Error('Executor disconnected')) }
        map.clear()
      }
    }
  }

  requestAccess(input: AccessRequest): Promise<AccessDecision> {
    const request = accessRequestSchema.parse(input)
    if (request.deviceId !== this.deviceId) return Promise.reject(new Error(RejectionCode.WRONG_DEVICE))
    const link = this.#requireLink()
    this.#ledger.recordRequest(request)
    if (request.expiresAt <= this.#now()) return Promise.resolve({ kind: 'access.decision', requestId: request.requestId, decision: 'denied', reasonCode: 'DENIED_TIMEOUT' })
    return this.#request(this.#access, request.requestId, request, request.expiresAt - this.#now(), () => ({
      kind: 'access.decision', requestId: request.requestId, decision: 'denied', reasonCode: 'DENIED_TIMEOUT',
    }), link)
  }

  runCommand(input: ExecutorCommandInput, hooks: { onCommandId?(commandId: string): void } = {}): Promise<CommandResult> {
    const link = this.#requireLink()
    const entry = this.#ledger.getGrant(input.grantId)
    const commandId = `cmd-${randomBytes(16).toString('base64url')}`
    this.#observe(() => hooks.onCommandId?.(commandId))
    if (this.#commands.size >= 256) return Promise.resolve({ kind: 'cmd.result', commandId, grantId: input.grantId, outcome: 'rejected', code: 'COMMAND_LIMIT' })
    if (!entry || entry.grant.deviceId !== this.deviceId || entry.state !== 'active') {
      const code = entry?.state === 'suspended' ? RejectionCode.GRANT_SUSPENDED
        : entry?.endReason === 'EXPIRED' ? RejectionCode.GRANT_EXPIRED
        : entry?.endReason === 'REVOKED' ? RejectionCode.GRANT_REVOKED : RejectionCode.NO_GRANT
      return Promise.resolve({ kind: 'cmd.result', commandId, grantId: input.grantId, outcome: 'rejected', code })
    }
    const issuedAt = this.#now()
    const command = commandEnvelopeSchema.parse({
      version: 1, kind: 'cmd', commandId, sessionId: link.sessionId, sequence: ++this.#sequence,
      issuedAt, expiresAt: issuedAt + MAX_COMMAND_TTL_MS,
      grantId: entry.grant.grantId,
      ...(isStandingGrant(entry.grant) && input.taskId && input.runId ? { taskId: input.taskId, runId: input.runId } : { taskId: entry.grant.taskId, runId: entry.grant.runId }),
      agentPath: input.agentPath ?? entry.grant.lineageRoot,
      ...(input.delegationId ? { delegationId: input.delegationId } : {}),
      scope: input.scope, op: input.op, args: input.args,
    })
    if (command.op === 'ui.screenshot' || command.op === 'ui.stream.start') {
      const grantCount = [...this.#screenCommands.values()].filter(screen => screen.grantId === command.grantId).length
      if (grantCount >= MAX_SCREEN_COMMANDS_PER_GRANT || this.#screenCommands.size >= MAX_SCREEN_COMMANDS_PER_SESSION) {
        return Promise.resolve({ kind: 'cmd.result', commandId, grantId: command.grantId, outcome: 'rejected', code: 'SCREEN_STREAM_LIMIT' })
      }
      this.#screenCommands.set(commandId, { grantId: command.grantId, stream: command.op === 'ui.stream.start', active: false })
    } else if (command.op === 'ui.stream.stop') {
      for (const [id, screen] of this.#screenCommands) {
        if (screen.grantId === command.grantId && screen.stream && (!screen.streamId || screen.streamId === command.args.streamId)) {
          this.#screenCommands.delete(id)
        }
      }
    }
    // expiresAt bounds admission only. Once admitted, correlation lives until
    // the grant/delegation execution deadline, final result or local cancel.
    const delegation = input.delegationId ? this.#delegationDeadlines.get(input.delegationId) : undefined
    const lifetime = Math.max(1, Math.min(entry.remainingMs, delegation?.grantId === input.grantId ? delegation.deadlineAt - issuedAt : Infinity))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#screenCommands.delete(commandId)
        this.#finishCommand(commandId, { kind: 'cmd.result', commandId, grantId: command.grantId, outcome: 'UNKNOWN_OUTCOME', code: 'EXECUTION_DEADLINE' })
      }, lifetime)
      timer.unref?.()
      this.#commands.set(commandId, { resolve, reject, timer, grantId: command.grantId, events: [], bytes: 0, truncated: false })
      try { link.send(command) } catch {
        // A synchronous transport error can follow a write; execution is unknown.
        this.detach()
      }
    })
  }

  /** Trusted task caller only; cancellation never replays on a later session. */
  cancelCommand(commandId: string): boolean {
    const pending = this.#commands.get(commandId)
    if (!pending || !this.#link) return false
    try { this.#link.send({ kind: 'cmd.cancel', commandId }) } catch { this.detach(); return false }
    this.#screenCommands.delete(commandId)
    // Sending cancellation does not prove an OS/external effect has stopped.
    this.#finishCommand(commandId, { kind: 'cmd.result', commandId, grantId: pending.grantId, outcome: 'UNKNOWN_OUTCOME', code: 'CANCEL_REQUESTED' })
    return true
  }

  resumeGrant(grantId: string): Promise<GrantStateMessage> {
    const entry = this.#ledger.getGrant(grantId)
    if (!entry || entry.grant.deviceId !== this.deviceId) return Promise.reject(new Error(RejectionCode.NO_GRANT))
    return this.#request(this.#resumes, grantId, { kind: 'grant.resume', grantId }, 20_000)
  }

  sendDelegation(input: Delegation): Promise<DelegationResultMessage> {
    const record = delegationSchema.parse(input)
    const entry = this.#ledger.getGrant(record.grantId)
    if (!entry || entry.grant.deviceId !== this.deviceId || entry.state !== 'active') return Promise.reject(new Error(RejectionCode.NO_GRANT))
    return this.#request(this.#delegations, record.delegationId, record, 20_000).then(result => { if (result.ok && this.#link) this.#delegationDeadlines.set(record.delegationId, { grantId: record.grantId, deadlineAt: record.deadlineAt }); return result })
  }

  taskCompleted(grantId: string): void {
    const entry = this.#ledger.getGrant(grantId)
    if (!entry || entry.grant.deviceId !== this.deviceId) throw new Error(RejectionCode.NO_GRANT)
    this.#requireLink().send({ kind: 'task.completed', grantId, runId: entry.grant.runId })
    this.#clearScreens(grantId)
    this.#observe(() => this.#options.onTaskCompleted?.(grantId))
    if (entry.grant.endsWithTask) this.#grantEnded(grantId)
  }

  /** Only called for a frame authenticated by the current transport session. */
  receive(message: unknown): void {
    const link = this.#requireLink()
    const kind = (message as { kind?: unknown })?.kind
    if (kind === 'access.decision') {
      const decision = accessDecisionSchema.parse(message)
      const pending = this.#access.get(decision.requestId)
      if (!pending) return // Never accept unsolicited/replayed approval records.
      if (decision.grant) {
        if (decision.grant.deviceId !== this.deviceId || decision.grant.requestId !== decision.requestId ||
          !verifyRecord(decision.grant, link.macPublicKey, this.deviceId)) throw new Error(RejectionCode.NO_GRANT)
        this.#ledger.receiveGrant(decision.grant, link.macPublicKey)
      }
      this.#settle(this.#access, decision.requestId, decision)
    } else if (kind === 'cmd.event') {
      const event = commandEventSchema.parse(message)
      if (this.#matchesOutput(event.commandId, event.grantId)) {
        const pending = this.#commands.get(event.commandId)!, size = Buffer.byteLength(JSON.stringify(event.data) ?? "null")
        if (pending.bytes + size <= 32 * 1024 * 1024 && this.#eventBytes + size <= 64 * 1024 * 1024 && pending.events.length < 4096) { pending.events.push(structuredClone(event.data)); pending.bytes += size; this.#eventBytes += size; this.#observe(() => this.#options.onEvent?.(event)) }
        else pending.truncated = true
      }
    } else if (kind === 'screen.frame') {
      const frame = screenFrameSchema.parse(message)
      if (this.#matchesScreen(frame.commandId, frame.grantId)) this.#observe(() => this.#options.onScreenFrame?.(frame))
    } else if (kind === 'cmd.result') {
      const result = commandResultSchema.parse(message)
      const pending = this.#commands.get(result.commandId)
      if (pending?.grantId !== result.grantId) return
      const screen = this.#screenCommands.get(result.commandId)
      if (screen && result.outcome === 'success' && screen.stream) {
        screen.active = true
        const streamId = identifierSchema.safeParse((result.data as { streamId?: unknown } | undefined)?.streamId)
        if (streamId.success) screen.streamId = streamId.data
      } else this.#screenCommands.delete(result.commandId)
      this.#finishCommand(result.commandId, result)
    } else if (kind === 'grant.state') {
      const state = grantStateSchema.parse(message)
      const entry = this.#ledger.getGrant(state.grantId)
      if (!entry || entry.grant.deviceId !== this.deviceId) throw new Error(RejectionCode.NO_GRANT)
      // Only an explicit resume on this fresh session can reopen admission.
      if (state.state !== 'active' || this.#resumes.has(state.grantId)) {
        this.#ledger.setGrantState(state.grantId, state.state, state.endReason)
      }
      if (state.state === 'ended') this.#grantEnded(state.grantId)
      else if (state.state === 'suspended') this.#clearScreens(state.grantId)
      this.#settle(this.#resumes, state.grantId, state)
    } else if (kind === 'grant.ended') {
      const end = grantEndedSchema.parse(message)
      const entry = this.#ledger.getGrant(end.grantId)
      if (!entry || entry.grant.deviceId !== this.deviceId) throw new Error(RejectionCode.NO_GRANT)
      this.#ledger.markEnded(end.grantId, end.endReason)
      this.#grantEnded(end.grantId)
    } else if (kind === 'executor.mode') {
      const mode = executorModeSchema.parse(message)
      this.#mode = { ...mode, receivedAt: this.#now() }
      this.#observe(() => this.#options.onMode?.(mode))
    } else if (kind === 'delegation.result') {
      const result = delegationResultSchema.parse(message)
      this.#settle(this.#delegations, result.delegationId, result)
    } else throw new Error('Unexpected Mac executor message')
  }

  #clearScreens(grantId: string): void {
    for (const [id, screen] of this.#screenCommands) if (screen.grantId === grantId) this.#screenCommands.delete(id)
  }
  #grantEnded(grantId: string): void {
    this.#clearScreens(grantId)
    for (const [id, pending] of this.#commands) if (pending.grantId === grantId) this.#finishCommand(id, { kind: 'cmd.result', commandId: id, grantId, outcome: 'UNKNOWN_OUTCOME' })
    for (const [id, delegation] of this.#delegationDeadlines) if (delegation.grantId === grantId) this.#delegationDeadlines.delete(id)
    this.#observe(() => this.#options.onGrantEnded?.(grantId))
  }

  #withEvents(pending: PendingCommand, result: CommandResult): CommandResult {
    if (!pending.events.length && !pending.truncated) return result
    const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data as Record<string, unknown> : result.data === undefined ? {} : { result: result.data }
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    for (const event of pending.events) {
      const output = event as { type?: string; stream?: string; encoding?: string; data?: unknown } | null
      if (output?.type === 'output' && output.encoding === 'base64url' && typeof output.data === 'string' && isCanonicalBase64Url(output.data)) {
        if (output.stream === 'stdout') stdout.push(Buffer.from(output.data, 'base64url'))
        else if (output.stream === 'stderr') stderr.push(Buffer.from(output.data, 'base64url'))
      }
    }
    return { ...result, data: { ...data, ...(stdout.length ? { stdout: Buffer.concat(stdout).toString('utf8') } : {}), ...(stderr.length ? { stderr: Buffer.concat(stderr).toString('utf8') } : {}), events: pending.events, ...(pending.truncated ? { outputTruncated: true } : {}) } }
  }
  #finishCommand(id: string, result: CommandResult): void {
    const pending = this.#commands.get(id); if (!pending) return
    clearTimeout(pending.timer); this.#commands.delete(id); this.#eventBytes -= pending.bytes
    pending.resolve(this.#withEvents(pending, result))
  }
  #matchesScreen(commandId: string, grantId: string): boolean {
    const screen = this.#screenCommands.get(commandId)
    if (!screen || screen.grantId !== grantId || (!screen.active && this.#commands.get(commandId)?.grantId !== grantId)) return false
    const entry = this.#ledger.getGrant(grantId)
    return entry?.state === 'active' && entry.grant.deviceId === this.deviceId
  }

  #matchesOutput(commandId: string, grantId: string): boolean {
    const pending = this.#commands.get(commandId)
    if (!pending || pending.grantId !== grantId) return false
    const entry = this.#ledger.getGrant(grantId)
    return entry?.state === 'active' && entry.grant.deviceId === this.deviceId
  }

  #observe(callback: () => unknown): void {
    try {
      const result = callback()
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void Promise.resolve(result).catch(() => {})
      }
    } catch { /* Result observers cannot affect authentication or command state. */ }
  }

  #requireLink(): Link {
    if (!this.#link) throw new Error('Executor disconnected')
    return this.#link
  }
  #settle<T>(map: Map<string, Pending<T>>, id: string, value: T): void {
    const pending = map.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    map.delete(id)
    pending.resolve(value)
  }
  #request<T>(map: Map<string, Pending<T>>, id: string, message: unknown, timeoutMs: number,
    timeoutValue?: () => T, link = this.#requireLink()): Promise<T> {
    if (map.has(id)) return Promise.reject(new Error('Executor request already pending'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        map.delete(id)
        if (timeoutValue) resolve(timeoutValue())
        else reject(new Error('Executor request timed out'))
      }, timeoutMs)
      timer.unref?.()
      map.set(id, { resolve, reject, timer })
      try { link.send(message) } catch (error) {
        clearTimeout(timer); map.delete(id); reject(error instanceof Error ? error : new Error('Executor send failed'))
      }
    })
  }
}
