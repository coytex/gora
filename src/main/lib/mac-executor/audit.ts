import { createHash, randomUUID } from "node:crypto"
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { basename, dirname } from "node:path"
import { z } from "zod"
import {
  canonicalJson,
  rejectionCodeSchema,
  scopeSchema,
} from "../../../shared/executor-protocol"

export const EXECUTOR_AUDIT_EVENTS = [
  "pairing.created", "pairing.revoked", "request.received", "request.denied",
  "grant.issued", "grant.resumed", "grant.suspended", "grant.ended",
  "delegation.accepted", "delegation.rejected", "cmd.admitted", "cmd.rejected",
  "cmd.completed", "cmd.failed", "cmd.cancelled", "cmd.uncancellable",
  "handoff.started", "handoff.finished", "screen.session", "policy.hit",
  "service.started", "service.stopped", "service.exited", "service.leftover", "service.leftover.dismissed",
] as const

const SUMMARY: Record<(typeof EXECUTOR_AUDIT_EVENTS)[number], string> = {
  "pairing.created": "Pairing created.",
  "pairing.revoked": "Pairing revoked.",
  "request.received": "Access request received.",
  "request.denied": "Access request denied.",
  "grant.issued": "Grant issued.",
  "grant.resumed": "Grant resumed.",
  "grant.suspended": "Grant suspended.",
  "grant.ended": "Grant ended.",
  "delegation.accepted": "Delegation accepted.",
  "delegation.rejected": "Delegation rejected.",
  "cmd.admitted": "Command admitted.",
  "cmd.rejected": "Command rejected.",
  "cmd.completed": "Command completed.",
  "cmd.failed": "Command failed.",
  "cmd.cancelled": "Command cancelled.",
  "cmd.uncancellable": "Command effect cannot be cancelled.",
  "handoff.started": "Owner handoff started.",
  "handoff.finished": "Owner handoff finished.",
  "screen.session": "Screen session recorded.",
  "policy.hit": "Persistence policy matched.",
  "service.started": "Managed service started.",
  "service.stopped": "Managed service stopped.",
  "service.exited": "Managed service exited by itself.",
  "service.leftover": "Processes of a service from a previous launch are still running (shown to the owner, not stopped).",
  "service.leftover.dismissed": "The owner removed a leftover service row from the list (nothing was stopped).",
}

const idSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/)
const countSchema = z.number().int().safe().nonnegative()
const installIdentitySchema = z.object({
  kind: z.enum(["brew-cask", "brew-formula", "pkg", "dmg", "mas"]),
  identifier: idSchema,
  teamId: idSchema.optional(),
}).strict()

export const executorAuditRecordSchema = z.object({
  id: z.string().uuid(),
  ts: countSchema,
  mono: z.union([countSchema, z.bigint().nonnegative()]),
  event: z.enum(EXECUTOR_AUDIT_EVENTS),
  serverId: idSchema,
  deviceId: idSchema,
  profileId: idSchema,
  requestId: idSchema.optional(),
  grantId: idSchema.optional(),
  approvalId: idSchema.optional(),
  delegationId: idSchema.optional(),
  commandId: idSchema.optional(),
  taskId: idSchema.optional(),
  runId: idSchema.optional(),
  chatId: idSchema.optional(),
  agentPath: z.array(idSchema).optional(),
  scope: scopeSchema.optional(),
  commandClass: z.string().max(128).regex(/^[a-z][a-z0-9]*(?:[.-][a-z][a-z0-9]*)+$/).optional(),
  decision: z.enum(["admitted", "rejected"]).optional(),
  reasonCode: rejectionCodeSchema.optional(),
  outcome: z.enum(["success", "error", "cancelled", "unknown"]).optional(),
  exitCode: z.number().int().safe().optional(),
  argumentDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  pathSummary: z.string().max(200).optional(),
  installIdentity: installIdentitySchema.optional(),
  durationMs: z.number().finite().nonnegative().optional(),
  bytesIn: countSchema.optional(),
  bytesOut: countSchema.optional(),
  frames: countSchema.optional(),
  summary: z.string().max(500),
  endReason: z.enum(["EXPIRED", "REVOKED", "COMPLETED", "DISCONNECTED", "RESTART", "CLOCK_INCONSISTENT"]).optional(),
}).strict().superRefine((record, context) => {
  if (record.summary !== SUMMARY[record.event]) {
    context.addIssue({ code: "custom", path: ["summary"], message: "Audit summaries must use a fixed template" })
  }
  if (isScreenOperation(record) && record.argumentDigest !== undefined) {
    context.addIssue({ code: "custom", path: ["argumentDigest"], message: "Screen data must not be hashed into audit records" })
  }
  if (record.pathSummary !== undefined && safePathSummary(record) !== record.pathSummary) {
    context.addIssue({ code: "custom", path: ["pathSummary"], message: "Audit paths must be root-relative files or program basenames" })
  }
})

export type ExecutorAuditRecord = z.infer<typeof executorAuditRecordSchema>
/** Args are hashed here; a caller-supplied digest or summary is never accepted. */
export type ExecutorAuditInput = Omit<ExecutorAuditRecord, "id" | "ts" | "mono" | "summary" | "argumentDigest"> & {
  args?: unknown
}

export interface ExecutorAuditSink {
  record(input: ExecutorAuditInput): Promise<ExecutorAuditRecord>
  list(input?: { grantId?: string; taskId?: string; limit?: number }): Promise<ExecutorAuditRecord[]>
}

const OPTIONAL_FIELDS = [
  "requestId", "grantId", "approvalId", "delegationId", "commandId", "taskId", "runId", "chatId",
  "agentPath", "scope", "commandClass", "decision", "reasonCode", "outcome", "exitCode",
  "durationMs", "bytesIn", "bytesOut", "frames", "endReason",
] as const

function isScreenOperation(input: { event: string; commandClass?: string; frames?: number }): boolean {
  return input.event === "screen.session" || input.frames !== undefined || /screen|frame|capture/i.test(input.commandClass ?? "")
}

/** Conservatively exclude all binary/image-shaped arguments, even if misclassified. */
function hasScreenData(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value !== "object") return false
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || seen.has(value) || seen.size >= 1_000) return true
  seen.add(value)
  return Object.entries(value).some(([key, child]) => /screen|frame|image/i.test(key) || hasScreenData(child, seen))
}

function argumentDigest(input: ExecutorAuditInput): string | undefined {
  if (input.args === undefined || isScreenOperation(input)) return undefined
  try {
    if (hasScreenData(input.args)) return undefined
    return createHash("sha256").update(canonicalJson(input.args)).digest("hex")
  } catch {
    // Cyclic/non-JSON arguments must not prevent recording an admission decision.
    return undefined
  }
}

function safePathSummary(input: ExecutorAuditInput): string | undefined {
  const path = input.pathSummary
  if (typeof path !== "string" || path.length === 0 || path.length > 200 || /[\x00-\x1f\x7f]/.test(path)) return undefined
  if (input.scope === "terminal" || input.commandClass?.startsWith("terminal.") || input.commandClass?.startsWith("service.")) {
    const program = basename(path)
    // Whitespace is deliberately excluded: this field can never turn into argv.
    return /^[\p{L}\p{N}._+@-]+$/u.test(program) ? program : undefined
  }
  if (input.scope !== "files.rw" && !input.commandClass?.startsWith("files.")) return undefined
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.includes("\\") || path.split("/").includes("..")) return undefined
  return path
}

function monotonicNanoseconds(value: bigint | number): bigint | number {
  if (typeof value === "bigint") {
    if (value < 0n) throw new RangeError("Audit monotonic nanoseconds must be nonnegative")
    return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value
  }
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Audit monotonic nanoseconds must be an exact integer")
  return value
}

/** JSON numeric tokens preserve hrtime precision without changing the wire schema. */
function serializeRecord(record: ExecutorAuditRecord): string {
  if (typeof record.mono !== "bigint") return JSON.stringify(record)
  // mono is the only bigint field; escaped string values cannot match this token.
  return JSON.stringify({ ...record, mono: null }).replace('"mono":null', `"mono":${record.mono}`)
}

function parseRecord(line: string): ExecutorAuditRecord {
  // Extract before JSON.parse can round nanoseconds beyond Number.MAX_SAFE_INTEGER.
  // Our schema has no nested mono field. Duplicated literal tokens are rejected.
  const tokens = [...line.matchAll(/"mono"\s*:\s*(0|[1-9][0-9]*)(?=\s*[,}])/g)]
  if (tokens.length !== 1) throw new Error("Audit record must contain one integer mono token")
  const token = tokens[0]
  const decimal = token[1]
  const candidate = JSON.parse(line.slice(0, token.index) + token[0].replace(decimal, `"${decimal}"`) + line.slice(token.index! + token[0].length))
  if (candidate === null || typeof candidate !== "object" || candidate.mono !== decimal) throw new Error("Invalid audit mono token")
  candidate.mono = monotonicNanoseconds(BigInt(decimal))
  return executorAuditRecordSchema.parse(candidate)
}

/** Independent JSONL log; no Electron runtime or persistent grant authority. */
export class LocalExecutorAuditLog implements ExecutorAuditSink {
  readonly #filePath: string
  readonly #now: () => number
  readonly #monotonicNow: () => bigint | number
  readonly #idFactory: () => string
  readonly #maxFileBytes: number
  readonly #retainedRecords: number
  #writeQueue: Promise<void> = Promise.resolve()
  #knownSize: number | null = null
  #knownRecords = 0
  #needsSeparator = false

  constructor(options: {
    filePath: string
    now?: () => number
    monotonicNow?: () => bigint | number
    idFactory?: () => string
    maxFileBytes?: number
    retainedRecords?: number
  }) {
    this.#filePath = options.filePath
    this.#now = options.now ?? Date.now
    this.#monotonicNow = options.monotonicNow ?? process.hrtime.bigint
    this.#idFactory = options.idFactory ?? randomUUID
    this.#maxFileBytes = options.maxFileBytes ?? 2 * 1024 * 1024
    this.#retainedRecords = options.retainedRecords ?? 10_000
    if (!Number.isSafeInteger(this.#maxFileBytes) || this.#maxFileBytes < 1 || !Number.isSafeInteger(this.#retainedRecords) || this.#retainedRecords < 1) {
      throw new RangeError("Audit retention bounds must be positive safe integers")
    }
  }

  async record(input: ExecutorAuditInput): Promise<ExecutorAuditRecord> {
    const candidate: Record<string, unknown> = {
      id: this.#idFactory(), ts: this.#now(), mono: monotonicNanoseconds(this.#monotonicNow()),
      event: input.event, serverId: input.serverId, deviceId: input.deviceId, profileId: input.profileId,
      summary: SUMMARY[input.event],
    }
    for (const key of OPTIONAL_FIELDS) if (input[key] !== undefined) candidate[key] = input[key]
    const pathSummary = safePathSummary(input)
    if (pathSummary !== undefined) candidate.pathSummary = pathSummary
    if (input.installIdentity !== undefined) {
      candidate.installIdentity = {
        kind: input.installIdentity.kind,
        identifier: input.installIdentity.identifier,
        ...(input.installIdentity.teamId === undefined ? {} : { teamId: input.installIdentity.teamId }),
      }
    }
    const digest = argumentDigest(input)
    if (digest !== undefined) candidate.argumentDigest = digest
    const record = executorAuditRecordSchema.parse(candidate)
    const line = `${serializeRecord(record)}\n`
    if (Buffer.byteLength(line) > this.#maxFileBytes) throw new RangeError("Audit record exceeds the size cap")
    const operation = this.#writeQueue.then(async () => {
      try {
        await this.#initializeSize()
        await mkdir(dirname(this.#filePath), { recursive: true, mode: 0o700 })
        const append = `${this.#needsSeparator ? "\n" : ""}${line}`
        await appendFile(this.#filePath, append, { encoding: "utf8", mode: 0o600 })
        this.#knownSize! += Buffer.byteLength(append)
        this.#knownRecords += 1
        this.#needsSeparator = false
        if (this.#knownSize! > this.#maxFileBytes || this.#knownRecords > this.#retainedRecords) await this.#compact()
      } catch (error) {
        // Re-read after a failed/partial write; subsequent records may still proceed.
        this.#knownSize = null
        throw error
      }
    })
    this.#writeQueue = operation.catch(() => undefined)
    await operation
    return record
  }

  async list(input: { grantId?: string; taskId?: string; limit?: number } = {}): Promise<ExecutorAuditRecord[]> {
    await this.#writeQueue
    const records = await this.#readRecords()
    const requested = input.limit ?? 100
    const limit = Number.isFinite(requested) ? Math.max(1, Math.min(Math.floor(requested), 10_000)) : 100
    return records.reverse().filter((record) =>
      (input.grantId === undefined || record.grantId === input.grantId) &&
      (input.taskId === undefined || record.taskId === input.taskId),
    ).slice(0, limit)
  }

  async #initializeSize(): Promise<void> {
    if (this.#knownSize !== null) return
    const serialized = await this.#readFile()
    this.#knownSize = Buffer.byteLength(serialized)
    this.#knownRecords = serialized.split("\n").filter((line) => line.trim()).length
    this.#needsSeparator = serialized.length > 0 && !serialized.endsWith("\n")
  }

  async #readFile(): Promise<string> {
    try {
      return await readFile(this.#filePath, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""
      throw error
    }
  }

  async #readRecords(): Promise<ExecutorAuditRecord[]> {
    const serialized = await this.#readFile()
    const records: ExecutorAuditRecord[] = []
    for (const line of serialized.split("\n")) {
      if (!line.trim()) continue
      try {
        records.push(parseRecord(line))
      } catch {
        // Interrupted trailing writes and malformed/unsafe records are not exposed.
      }
    }
    return records
  }

  async #compact(): Promise<void> {
    const records = (await this.#readRecords()).slice(-this.#retainedRecords)
    const lines: string[] = []
    let bytes = 0
    for (let index = records.length - 1; index >= 0; index -= 1) {
      const line = `${serializeRecord(records[index])}\n`
      const length = Buffer.byteLength(line)
      if (bytes + length > this.#maxFileBytes) break
      lines.push(line)
      bytes += length
    }
    const temporaryPath = `${this.#filePath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, lines.reverse().join(""), { encoding: "utf8", mode: 0o600 })
      await rename(temporaryPath, this.#filePath)
      this.#knownSize = bytes
      this.#knownRecords = lines.length
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
