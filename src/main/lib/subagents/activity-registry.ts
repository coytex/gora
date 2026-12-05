import {
  isTerminalSubagentStatus,
  type SubagentActivityEvent,
  type SubagentRestartDescriptor,
  type SubagentRunSnapshot,
  type SubagentStatus,
  type SubagentStopReason,
} from "../../../shared/subagent-activity"

const ALLOWED: Record<SubagentStatus, readonly SubagentStatus[]> = {
  queued: ["starting", "stopping", "stopped", "failed"],
  starting: ["running", "stopping", "stopped", "failed"],
  running: ["stalled", "stopping", "stopped", "succeeded", "failed"],
  stalled: ["running", "stopping", "stopped", "failed"],
  stopping: ["stopped", "failed"],
  stopped: [],
  succeeded: [],
  failed: [],
}

export type NewSubagentActivityEvent =
  | { type: "text-delta"; text: string }
  | { type: "thinking-delta"; text: string }
  | {
      type: "tool-start"
      toolCallId: string
      toolName: string
      input?: unknown
    }
  | {
      type: "tool-end"
      toolCallId: string
      toolName: string
      output?: unknown
      isError?: boolean
    }
  | { type: "status"; status: SubagentStatus; reason?: string }
  | { type: "warning"; message: string }

export interface CreateRunInput {
  runId: string
  previousRunId?: string
  parentRunId?: string
  parentChatId?: string
  planId?: string
  taskId?: string
  agentName: string
  taskTitle?: string
  provider: SubagentRestartDescriptor["provider"]
  model?: string
  controller: AbortController
  descriptor: SubagentRestartDescriptor
}

export interface SubagentRunScope {
  parentChatId?: string
  planId?: string
  parentRunId?: string
}

interface RegistryConfig {
  stallAfterMs: number
  stopAfterMs: number
  maxEvents: number
  maxEncodedBytes: number
  sweepEveryMs: number
}

interface RunRecord {
  snapshot: SubagentRunSnapshot
  controller: AbortController
  descriptor: SubagentRestartDescriptor
  nextSeq: number
  encodedBytes: number
}

type Listener = (event: SubagentActivityEvent) => void

function cloneSnapshot(snapshot: SubagentRunSnapshot): SubagentRunSnapshot {
  return deepClone(snapshot)
}

function deepCloneFallback<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value
  if (seen.has(value)) return seen.get(value) as T
  if (value instanceof Date) return new Date(value.getTime()) as T
  if (value instanceof Map) {
    const clone = new Map()
    seen.set(value, clone)
    for (const [key, item] of value) {
      clone.set(deepCloneFallback(key, seen), deepCloneFallback(item, seen))
    }
    return clone as T
  }
  if (value instanceof Set) {
    const clone = new Set()
    seen.set(value, clone)
    for (const item of value) {
      clone.add(deepCloneFallback(item, seen))
    }
    return clone as T
  }
  if (Array.isArray(value)) {
    const clone: unknown[] = []
    seen.set(value, clone)
    for (const item of value) {
      clone.push(deepCloneFallback(item, seen))
    }
    return clone as T
  }
  const clone = Object.create(Object.getPrototypeOf(value)) as Record<
    PropertyKey,
    unknown
  >
  seen.set(value, clone)
  for (const key of Reflect.ownKeys(value)) {
    clone[key] = deepCloneFallback(
      (value as Record<PropertyKey, unknown>)[key],
      seen,
    )
  }
  return clone as T
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value)
    } catch {
      // Tool payloads may contain values unsupported by structured clone.
    }
  }
  return deepCloneFallback(value)
}

function eventEncodedBytes(event: SubagentActivityEvent): number {
  return Buffer.byteLength(JSON.stringify(event), "utf8")
}

function matchesScope(run: RunRecord, scope?: SubagentRunScope): boolean {
  if (!scope) return true
  if (
    scope.parentChatId !== undefined &&
    run.snapshot.parentChatId !== scope.parentChatId
  ) {
    return false
  }
  if (scope.planId !== undefined && run.snapshot.planId !== scope.planId) {
    return false
  }
  if (
    scope.parentRunId !== undefined &&
    run.snapshot.parentRunId !== scope.parentRunId
  ) {
    return false
  }
  return true
}

class SubagentActivityRegistry {
  private readonly runs = new Map<string, RunRecord>()
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly sweepTimer: ReturnType<typeof setInterval>

  constructor(private readonly config: RegistryConfig) {
    this.sweepTimer = setInterval(() => this.sweep(), config.sweepEveryMs)
    if (typeof this.sweepTimer.unref === "function") {
      this.sweepTimer.unref()
    }
  }

  createRun(input: CreateRunInput): SubagentRunSnapshot {
    if (this.runs.has(input.runId)) {
      throw new Error(`Subagent run already exists: ${input.runId}`)
    }
    const now = Date.now()
    const snapshot: SubagentRunSnapshot = {
      runId: input.runId,
      previousRunId: input.previousRunId,
      parentRunId: input.parentRunId,
      parentChatId: input.parentChatId,
      planId: input.planId,
      taskId: input.taskId,
      agentName: input.agentName,
      taskTitle: input.taskTitle,
      provider: input.provider,
      model: input.model,
      status: "queued",
      createdAt: now,
      lastActivityAt: now,
      events: [],
    }
    const record: RunRecord = {
      snapshot,
      controller: input.controller,
      descriptor: { ...input.descriptor },
      nextSeq: 1,
      encodedBytes: 0,
    }
    this.runs.set(input.runId, record)
    return this.toPublicSnapshot(record)
  }

  start(runId: string): SubagentRunSnapshot {
    const record = this.requireRun(runId)
    const now = Date.now()
    this.transition(record, "starting")
    record.snapshot.startedAt = now
    record.snapshot.lastActivityAt = now
    this.transition(record, "running")
    record.snapshot.lastActivityAt = now
    return this.toPublicSnapshot(record)
  }

  append(runId: string, event: NewSubagentActivityEvent): SubagentRunSnapshot {
    const record = this.requireRun(runId)
    if (isTerminalSubagentStatus(record.snapshot.status)) {
      throw new Error(`Cannot append to terminal run: ${runId}`)
    }
    if (event.type === "status") {
      throw new Error("Status events are registry-managed")
    }

    const now = Date.now()
    record.snapshot.lastActivityAt = now

    if (record.snapshot.status === "stalled") {
      this.transition(record, "running")
    }

    if (event.type === "tool-start") {
      record.snapshot.currentTool = event.toolName
    } else if (event.type === "tool-end") {
      if (record.snapshot.currentTool === event.toolName) {
        record.snapshot.currentTool = undefined
      }
    }

    const last = record.snapshot.events[record.snapshot.events.length - 1]
    if (
      last &&
      ((event.type === "text-delta" && last.type === "text-delta") ||
        (event.type === "thinking-delta" && last.type === "thinking-delta"))
    ) {
      const previousBytes = eventEncodedBytes(last)
      last.text += event.text
      last.at = now
      record.encodedBytes += eventEncodedBytes(last) - previousBytes
      this.notify(runId, { ...last })
      this.enforceBounds(record)
      return this.toPublicSnapshot(record)
    }

    const full = this.toFullEvent(record, event, now)
    this.pushEvent(record, full)
    return this.toPublicSnapshot(record)
  }

  isOwner(runId: string, controller: AbortController): boolean {
    return this.runs.get(runId)?.controller === controller
  }

  appendOwned(
    runId: string,
    controller: AbortController,
    event: NewSubagentActivityEvent,
  ): SubagentRunSnapshot | undefined {
    if (!this.isOwner(runId, controller)) return undefined
    return this.append(runId, event)
  }

  finish(runId: string): SubagentRunSnapshot {
    const record = this.requireRun(runId)
    if (isTerminalSubagentStatus(record.snapshot.status)) {
      return this.toPublicSnapshot(record)
    }
    if (
      record.controller.signal.aborted ||
      record.snapshot.status === "stopping" ||
      record.snapshot.status === "stopped"
    ) {
      if (record.snapshot.status !== "stopped") {
        if (record.snapshot.status !== "stopping") {
          this.transition(record, "stopping", record.snapshot.statusReason)
        }
        this.transition(
          record,
          "stopped",
          record.snapshot.statusReason ?? "user",
        )
      }
      record.snapshot.finishedAt = Date.now()
      return this.toPublicSnapshot(record)
    }
    if (record.snapshot.status === "stalled") {
      this.transition(record, "running")
    }
    this.transition(record, "succeeded")
    record.snapshot.finishedAt = Date.now()
    return this.toPublicSnapshot(record)
  }

  finishOwned(
    runId: string,
    controller: AbortController,
  ): SubagentRunSnapshot | undefined {
    if (!this.isOwner(runId, controller)) return undefined
    return this.finish(runId)
  }

  fail(runId: string, error: unknown): SubagentRunSnapshot {
    const record = this.requireRun(runId)
    if (isTerminalSubagentStatus(record.snapshot.status)) {
      return this.toPublicSnapshot(record)
    }
    const reason =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "unknown error"
    if (record.snapshot.status === "stopping") {
      this.transition(record, "failed", reason)
    } else if (ALLOWED[record.snapshot.status].includes("failed")) {
      this.transition(record, "failed", reason)
    } else {
      throw new Error(
        `Invalid transition ${record.snapshot.status} -> failed for ${runId}`,
      )
    }
    record.snapshot.finishedAt = Date.now()
    return this.toPublicSnapshot(record)
  }

  failOwned(
    runId: string,
    controller: AbortController,
    error: unknown,
  ): SubagentRunSnapshot | undefined {
    if (!this.isOwner(runId, controller)) return undefined
    return this.fail(runId, error)
  }

  cancel(runId: string, reason: SubagentStopReason): boolean {
    const record = this.runs.get(runId)
    if (!record || isTerminalSubagentStatus(record.snapshot.status)) {
      return false
    }
    if (record.snapshot.status !== "stopping") {
      this.transition(record, "stopping", reason)
    }
    if (!record.controller.signal.aborted) {
      record.controller.abort()
    }
    this.transition(record, "stopped", reason)
    record.snapshot.finishedAt = Date.now()
    return true
  }

  cancelOwned(
    runId: string,
    controller: AbortController,
    reason: SubagentStopReason,
  ): boolean {
    if (!this.isOwner(runId, controller)) return false
    return this.cancel(runId, reason)
  }

  cancelScope(scope: SubagentRunScope, reason: SubagentStopReason): string[] {
    const canceled: string[] = []
    for (const [runId, record] of this.runs) {
      if (!matchesScope(record, scope)) continue
      if (this.cancel(runId, reason)) {
        canceled.push(runId)
      }
    }
    return canceled
  }

  get(runId: string): SubagentRunSnapshot | undefined {
    const record = this.runs.get(runId)
    return record ? this.toPublicSnapshot(record) : undefined
  }

  list(scope?: SubagentRunScope): SubagentRunSnapshot[] {
    const snapshots: SubagentRunSnapshot[] = []
    for (const record of this.runs.values()) {
      if (!matchesScope(record, scope)) continue
      snapshots.push(this.toPublicSnapshot(record))
    }
    return snapshots
  }

  subscribe(runId: string, listener: Listener): () => void {
    let set = this.listeners.get(runId)
    if (!set) {
      set = new Set()
      this.listeners.set(runId, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) {
        this.listeners.delete(runId)
      }
    }
  }

  getRestartDescriptor(runId: string): SubagentRestartDescriptor | undefined {
    const record = this.runs.get(runId)
    if (!record) return undefined
    return { ...record.descriptor }
  }

  /** Remove a run record so the same runId can be reused (e.g. supersede). */
  evict(runId: string): void {
    this.runs.delete(runId)
    this.listeners.delete(runId)
  }

  evictOwned(runId: string, controller: AbortController): boolean {
    if (!this.isOwner(runId, controller)) return false
    this.evict(runId)
    return true
  }

  dispose(): void {
    clearInterval(this.sweepTimer)
    this.runs.clear()
    this.listeners.clear()
  }

  private liveChildren: ((runId: string) => boolean) | null = null

  /**
   * A subagent that waits for children of its own emits no events itself: while
   * `probe(runId)` says it has live children it is neither marked stalled nor
   * stopped by this sweep (its children are swept on their own activity).
   */
  setLiveChildrenProbe(probe: ((runId: string) => boolean) | null): void {
    this.liveChildren = probe
  }

  private sweep(): void {
    const now = Date.now()
    for (const record of this.runs.values()) {
      if (
        record.snapshot.status !== "running" &&
        record.snapshot.status !== "stalled"
      ) {
        continue
      }
      try {
        if (this.liveChildren?.(record.snapshot.runId)) continue
      } catch {
        // A probe failure never blocks the sweep.
      }
      const idleFor = now - record.snapshot.lastActivityAt
      if (
        record.snapshot.status === "running" &&
        idleFor >= this.config.stallAfterMs
      ) {
        this.transition(record, "stalled")
      }
      if (idleFor >= this.config.stopAfterMs) {
        this.transition(record, "stopping", "stall-timeout")
        if (!record.controller.signal.aborted) {
          record.controller.abort()
        }
        this.transition(record, "stopped", "stall-timeout")
        record.snapshot.finishedAt = now
      }
    }
  }

  private requireRun(runId: string): RunRecord {
    const record = this.runs.get(runId)
    if (!record) {
      throw new Error(`Unknown subagent run: ${runId}`)
    }
    return record
  }

  private transition(
    record: RunRecord,
    next: SubagentStatus,
    reason?: string,
    options: { emit?: boolean } = {},
  ): void {
    const current = record.snapshot.status
    if (current === next) {
      if (reason !== undefined) {
        record.snapshot.statusReason = reason
      }
      return
    }
    if (!ALLOWED[current].includes(next)) {
      throw new Error(
        `Invalid transition ${current} -> ${next} for ${record.snapshot.runId}`,
      )
    }
    record.snapshot.status = next
    if (reason !== undefined) {
      record.snapshot.statusReason = reason
    } else if (next === "running" || next === "starting") {
      record.snapshot.statusReason = undefined
    }
    if (options.emit !== false) {
      this.pushStatus(record, next, reason)
    }
  }

  private pushStatus(
    record: RunRecord,
    status: SubagentStatus,
    reason?: string,
  ): void {
    const event: NewSubagentActivityEvent =
      reason === undefined
        ? { type: "status", status }
        : { type: "status", status, reason }
    this.pushEvent(record, this.toFullEvent(record, event, Date.now()))
  }

  private toFullEvent(
    record: RunRecord,
    event: NewSubagentActivityEvent,
    at: number,
  ): SubagentActivityEvent {
    const seq = record.nextSeq++
    switch (event.type) {
      case "text-delta":
        return { seq, at, type: "text-delta", text: event.text }
      case "thinking-delta":
        return { seq, at, type: "thinking-delta", text: event.text }
      case "tool-start":
        return {
          seq,
          at,
          type: "tool-start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          ...(event.input !== undefined ? { input: deepClone(event.input) } : {}),
        }
      case "tool-end":
        return {
          seq,
          at,
          type: "tool-end",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          ...(event.output !== undefined
            ? { output: deepClone(event.output) }
            : {}),
          ...(event.isError !== undefined ? { isError: event.isError } : {}),
        }
      case "status":
        return {
          seq,
          at,
          type: "status",
          status: event.status,
          ...(event.reason !== undefined ? { reason: event.reason } : {}),
        }
      case "warning":
        return { seq, at, type: "warning", message: event.message }
    }
  }

  private pushEvent(record: RunRecord, event: SubagentActivityEvent): void {
    record.snapshot.events.push(event)
    record.encodedBytes += eventEncodedBytes(event)
    this.notify(record.snapshot.runId, event)
    this.enforceBounds(record)
  }

  private enforceBounds(record: RunRecord): void {
    while (
      record.snapshot.events.length > this.config.maxEvents ||
      record.encodedBytes > this.config.maxEncodedBytes
    ) {
      if (record.snapshot.events.length === 0) break
      const index = this.findEvictionIndex(record.snapshot.events)
      const [removed] = record.snapshot.events.splice(index, 1)
      if (!removed) break
      record.encodedBytes -= eventEncodedBytes(removed)
      if (record.encodedBytes < 0) record.encodedBytes = 0
    }
  }

  private findEvictionIndex(events: SubagentActivityEvent[]): number {
    const latestStatusIndex = events.findLastIndex(
      (event) => event.type === "status",
    )

    const ordinaryIndex = events.findIndex(
      (event) =>
        event.type === "text-delta" || event.type === "thinking-delta",
    )
    if (ordinaryIndex !== -1) return ordinaryIndex

    const olderStatusIndex = events.findIndex(
      (event, index) => event.type === "status" && index !== latestStatusIndex,
    )
    if (olderStatusIndex !== -1) return olderStatusIndex

    const warningIndex = events.findIndex((event) => event.type === "warning")
    if (warningIndex !== -1) return warningIndex

    const toolIndex = events.findIndex(
      (event) => event.type === "tool-start" || event.type === "tool-end",
    )
    if (toolIndex !== -1) return toolIndex

    return latestStatusIndex === -1 ? 0 : latestStatusIndex
  }

  private notify(runId: string, event: SubagentActivityEvent): void {
    const set = this.listeners.get(runId)
    if (!set) return
    for (const listener of set) {
      listener(deepClone(event))
    }
  }

  private toPublicSnapshot(record: RunRecord): SubagentRunSnapshot {
    return cloneSnapshot(record.snapshot)
  }
}

export function createSubagentActivityRegistry(
  options: {
    stallAfterMs?: number
    stopAfterMs?: number
    maxEvents?: number
    maxEncodedBytes?: number
    sweepEveryMs?: number
  } = {},
) {
  const config = {
    stallAfterMs: options.stallAfterMs ?? 5 * 60_000,
    stopAfterMs: options.stopAfterMs ?? 10 * 60_000,
    maxEvents: options.maxEvents ?? 2_000,
    maxEncodedBytes: options.maxEncodedBytes ?? 5 * 1024 * 1024,
    sweepEveryMs: options.sweepEveryMs ?? 1_000,
  }
  return new SubagentActivityRegistry(config)
}

export const subagentActivityRegistry = createSubagentActivityRegistry()
