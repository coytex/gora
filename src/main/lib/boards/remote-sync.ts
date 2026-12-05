import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import {
  boardColumns,
  boardMembers,
  boardSyncConflicts,
  boardSyncOutbox,
  boardTasks,
  boards,
} from "../db/schema"
import { assertServiceUrlAllowed } from "../network-policy"
import type { BoardRemoteCredential, BoardRemoteCredentialStore } from "./remote-credentials"

const REQUEST_TIMEOUT_MS = 15_000
const MAX_ERROR_LENGTH = 500
const MAX_RETRY_DELAY_MS = 15 * 60 * 1000

export type RemoteSyncOutcomeStatus =
  | "success"
  | "conflict"
  | "unauthorized"
  | "forbidden"
  | "notFound"
  | "gone"
  | "validation"
  | "rateLimited"
  | "unavailable"
  | "network"
  | "timeout"
  | "invalidResponse"
  | "blocked"
  | "unsupported"

export interface RemoteSyncOutcome<T = Record<string, unknown>> {
  status: RemoteSyncOutcomeStatus
  httpStatus?: number
  data?: T
  error?: string
  retryAfterMs?: number
}

export interface RemoteBoardReference {
  origin: string
  boardId: string
}

type FetchLike = typeof fetch

function endpoint(reference: RemoteBoardReference, suffix = ""): string {
  const url = new URL(
    `/boards/v1/boards/${encodeURIComponent(reference.boardId)}${suffix}`,
    reference.origin,
  )
  assertServiceUrlAllowed(url.toString())
  return url.toString()
}

function errorMessage(body: unknown, fallback: string): string {
  if (
    body
    && typeof body === "object"
    && "error" in body
    && body.error
    && typeof body.error === "object"
    && "message" in body.error
    && typeof body.error.message === "string"
  ) {
    return body.error.message.slice(0, MAX_ERROR_LENGTH)
  }
  return fallback
}

function statusForResponse(status: number): RemoteSyncOutcomeStatus {
  if (status === 401) return "unauthorized"
  if (status === 403) return "forbidden"
  if (status === 404) return "notFound"
  if (status === 410) return "gone"
  if (status === 409 || status === 412) return "conflict"
  if (status === 429) return "rateLimited"
  if (status === 400) return "validation"
  if (status >= 500) return "unavailable"
  return "invalidResponse"
}

function parseJson(text: string): Record<string, unknown> | null {
  if (!text) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function redactCredentialSecrets(
  value: unknown,
  credential: BoardRemoteCredential | null,
): unknown {
  const secrets = [credential?.bearerToken, credential?.accessToken]
    .filter((secret): secret is string => Boolean(secret))
  if (secrets.length === 0) return value
  if (typeof value === "string") {
    return secrets.reduce(
      (redacted, secret) => redacted.replaceAll(secret, "[REDACTED]"),
      value,
    )
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactCredentialSecrets(item, credential))
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        redactCredentialSecrets(item, credential),
      ]),
    )
  }
  return value
}

function hasSyncMeta(value: unknown): value is Record<string, unknown> {
  return Boolean(
    value
    && typeof value === "object"
    && typeof (value as Record<string, unknown>).id === "string"
    && Number.isInteger((value as Record<string, unknown>).revision)
    && typeof (value as Record<string, unknown>).updatedAt === "string",
  )
}

function hasDeletedAt(value: Record<string, unknown>): boolean {
  return value.deletedAt === null || typeof value.deletedAt === "string"
}

function isRemoteColumn(value: unknown): boolean {
  return hasSyncMeta(value)
    && hasDeletedAt(value)
    && typeof value.title === "string"
    && typeof value.position === "number"
    && typeof value.boardId === "string"
}

function isRemoteTask(value: unknown): boolean {
  return hasSyncMeta(value)
    && hasDeletedAt(value)
    && typeof value.title === "string"
    && typeof value.description === "string"
    && typeof value.position === "number"
    && typeof value.completed === "boolean"
    && (value.dueAt === null || typeof value.dueAt === "string")
    && (value.assigneeId === null || typeof value.assigneeId === "string")
    && Array.isArray(value.participantIds)
    && value.participantIds.every((id) => typeof id === "string")
    && typeof value.boardId === "string"
    && typeof value.columnId === "string"
}

function isRemoteMember(value: unknown): boolean {
  return Boolean(
    value
    && typeof value === "object"
    && typeof (value as Record<string, unknown>).id === "string"
    && typeof (value as Record<string, unknown>).displayName === "string"
    && typeof (value as Record<string, unknown>).isMe === "boolean"
    && ["owner", "member", "guest"].includes(String((value as Record<string, unknown>).role)),
  )
}

export function isRemoteBoardSnapshot(
  value: unknown,
  expectedBoardId: string,
): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false
  const snapshot = value as Record<string, unknown>
  const board = snapshot.board as Record<string, unknown>
  return snapshot.protocol === 1
    && hasSyncMeta(board)
    && hasDeletedAt(board)
    && board.id === expectedBoardId
    && typeof board.title === "string"
    && typeof board.shareUrl === "string"
    && Array.isArray(snapshot.columns)
    && Array.isArray(snapshot.tasks)
    && Array.isArray(snapshot.members)
    && snapshot.columns.every(isRemoteColumn)
    && snapshot.tasks.every(isRemoteTask)
    && snapshot.members.every(isRemoteMember)
    && typeof snapshot.serverTime === "string"
}

/** Main-process HTTP client for the documented /boards/v1 wire contract. */
export class BoardRemoteAdapter {
  readonly #fetch: FetchLike
  readonly #timeoutMs: number

  constructor(options?: { fetch?: FetchLike; timeoutMs?: number }) {
    this.#fetch = options?.fetch ?? fetch
    this.#timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS
  }

  async pullSnapshot(
    reference: RemoteBoardReference,
    credential: BoardRemoteCredential | null,
  ): Promise<RemoteSyncOutcome> {
    const result = await this.#request(reference, credential, "GET")
    if (result.status !== "success") return result
    if (!isRemoteBoardSnapshot(result.data, reference.boardId)) {
      return { status: "invalidResponse", error: "CRM returned an invalid board snapshot" }
    }
    return result
  }

  async deliver(
    reference: RemoteBoardReference,
    credential: BoardRemoteCredential | null,
    item: {
      entityType: string
      entityId: string
      operation: string
      baseRevision: number
      payload: string
    },
  ): Promise<RemoteSyncOutcome> {
    if (item.entityType === "board") {
      return {
        status: "unsupported",
        error: "The /boards/v1 contract does not support board mutations",
      }
    }
    if (!["task", "column"].includes(item.entityType) || !["create", "update", "delete"].includes(item.operation)) {
      return { status: "unsupported", error: "Unsupported CRM outbox operation" }
    }

    const plural = item.entityType === "task" ? "tasks" : "columns"
    const suffix = item.operation === "create"
      ? `/${plural}`
      : `/${plural}/${encodeURIComponent(item.entityId)}`
    const method = item.operation === "create" ? "POST" : item.operation === "update" ? "PATCH" : "DELETE"
    const payload = item.operation === "delete" ? undefined : contractPayload(item.entityType, item.operation, item.payload)
    if (payload instanceof Error) return { status: "invalidResponse", error: payload.message }

    const result = await this.#request(
      reference,
      credential,
      method,
      suffix,
      payload,
      item.operation === "create" ? undefined : item.baseRevision,
    )
    if (result.status === "success" && !hasSyncMeta(result.data?.[item.entityType])) {
      return { status: "invalidResponse", error: "CRM did not return the mutated entity" }
    }
    if (
      result.status === "success"
      && (result.data?.[item.entityType] as Record<string, unknown>).id !== item.entityId
    ) {
      return { status: "invalidResponse", error: "CRM changed the mutated entity ID" }
    }
    return result
  }

  async #request(
    reference: RemoteBoardReference,
    credential: BoardRemoteCredential | null,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    suffix = "",
    body?: Record<string, unknown>,
    revision?: number,
  ): Promise<RemoteSyncOutcome> {
    let url: string
    try {
      url = endpoint(reference, suffix)
    } catch (error) {
      return { status: "blocked", error: error instanceof Error ? error.message : "Remote URL is blocked" }
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Boards-Protocol": "1",
    }
    if (body !== undefined) headers["Content-Type"] = "application/json"
    if (credential?.bearerToken) headers.Authorization = `Bearer ${credential.bearerToken}`
    if (credential?.accessToken) headers["X-Board-Access"] = credential.accessToken
    if (revision !== undefined) headers["If-Match-Revision"] = String(revision)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs)
    try {
      const response = await this.#fetch(url, {
        method,
        headers,
        redirect: "error",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      })
      const rawParsed = parseJson(await response.text())
      if (!rawParsed) return { status: "invalidResponse", httpStatus: response.status, error: "CRM returned non-JSON response" }
      const parsed = redactCredentialSecrets(
        rawParsed,
        credential,
      ) as Record<string, unknown>
      if (response.ok) return { status: "success", httpStatus: response.status, data: parsed }
      const retryAfter = response.headers.get("Retry-After")
      const retryAfterSeconds = retryAfter && /^\d+$/u.test(retryAfter)
        ? Number(retryAfter)
        : undefined
      const retryAfterMs = retryAfterSeconds !== undefined
        && Number.isSafeInteger(retryAfterSeconds)
        ? Math.min(retryAfterSeconds * 1000, MAX_RETRY_DELAY_MS)
        : undefined
      return {
        status: statusForResponse(response.status),
        httpStatus: response.status,
        error: errorMessage(parsed, `CRM request failed (${response.status})`),
        retryAfterMs,
        data: parsed,
      }
    } catch (error) {
      if (controller.signal.aborted) return { status: "timeout", error: "CRM request timed out" }
      return { status: "network", error: "CRM network request failed" }
    } finally {
      clearTimeout(timer)
    }
  }
}

function contractPayload(
  entityType: string,
  operation: string,
  serialized: string,
): Record<string, unknown> | Error {
  try {
    const source = JSON.parse(serialized) as Record<string, unknown>
    const dueAt = source.dueAt ?? toIsoDate(source.dueDate)
    const fields = entityType === "task"
      ? ["id", "columnId", "title", "description", "position", "completed", "assigneeId", "participantIds"]
      : ["id", "title", "position"]
    const payload = Object.fromEntries(
      fields.filter((field) => source[field] !== undefined).map((field) => [
        field,
        field === "completed" ? Boolean(source[field]) : field === "participantIds" ? parseParticipants(source[field]) : source[field],
      ]),
    )
    if (entityType === "task" && dueAt !== undefined) payload.dueAt = dueAt
    if (operation === "update") delete payload.id
    return payload
  } catch {
    return new Error("Outbox payload is not valid JSON")
  }
}

function parseParticipants(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string")
  if (typeof value !== "string") return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

function toIsoDate(value: unknown): string | null | undefined {
  if (value === null) return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "number") return new Date(value).toISOString()
  return undefined
}

function retryDelayMs(
  attempts: number,
  retryAfterMs?: number,
  random: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined) return retryAfterMs
  const base = Math.min(15_000 * 2 ** Math.min(attempts, 8), 15 * 60 * 1000)
  const jitter = 0.8 + 0.4 * Math.min(1, Math.max(0, random()))
  return Math.round(base * jitter)
}

export interface BoardOutboxProcessResult {
  delivered: number
  queued: number
  conflicts: number
  blocked: number
  status: RemoteSyncOutcomeStatus | "idle" | "deferred"
  error?: string
  nextAttemptAt?: Date
}

function prepareDeliveryItem(
  db: any,
  boardId: string,
  item: any,
): typeof item {
  const table = item.entityType === "task"
    ? boardTasks
    : item.entityType === "column"
      ? boardColumns
      : undefined
  const entity = table
    ? db.select().from(table).where(and(
      eq(table.id, item.entityId),
      eq(table.boardId, boardId),
    )).get()
    : undefined
  const remoteEntityId = entity?.remoteId ?? item.entityId

  let source: Record<string, unknown>
  try {
    source = JSON.parse(item.payload) as Record<string, unknown>
  } catch {
    return item
  }
  if (item.entityType === "task") {
    if (typeof source.columnId === "string") {
      const column = db.select().from(boardColumns).where(and(
        eq(boardColumns.id, source.columnId),
        eq(boardColumns.boardId, boardId),
      )).get()
      if (column) source.columnId = column.remoteId ?? column.id
    }
    if (typeof source.assigneeId === "string") {
      const member = db.select().from(boardMembers).where(and(
        eq(boardMembers.id, source.assigneeId),
        eq(boardMembers.boardId, boardId),
      )).get()
      if (member) source.assigneeId = member.memberKey
    }
    if (source.participantIds !== undefined) {
      source.participantIds = parseParticipants(source.participantIds).map((id) => {
        const member = db.select().from(boardMembers).where(and(
          eq(boardMembers.id, id),
          eq(boardMembers.boardId, boardId),
        )).get()
        return member?.memberKey ?? id
      })
    }
  }
  if (item.operation === "create") source.id = remoteEntityId

  return {
    ...item,
    entityId: remoteEntityId,
    payload: JSON.stringify(source),
  }
}

export async function processBoardOutbox(options: {
  db: any
  credentialStore: BoardRemoteCredentialStore
  adapter: BoardRemoteAdapter
  boardId: string
  now?: Date
  random?: () => number
}): Promise<BoardOutboxProcessResult> {
  const { db, credentialStore, adapter, boardId } = options
  const now = options.now ?? new Date()
  const board = db.select().from(boards).where(eq(boards.id, boardId)).get()
  if (!board || board.kind !== "remote" || !board.remoteOrigin || !board.remoteBoardId) {
    return {
      delivered: 0,
      queued: 0,
      conflicts: 0,
      blocked: 1,
      status: "blocked",
      error: "Remote board is not configured",
    }
  }
  const credential = await credentialStore.get(board.id)
  const items = db.select().from(boardSyncOutbox)
    .where(eq(boardSyncOutbox.boardId, board.id))
    .orderBy(
      asc(boardSyncOutbox.enqueueOrder),
      asc(boardSyncOutbox.createdAt),
      asc(boardSyncOutbox.id),
    )
    .all()

  const totals: BoardOutboxProcessResult = {
    delivered: 0,
    queued: items.filter((item: any) => item.status === "pending").length,
    conflicts: 0,
    blocked: 0,
    status: items.length === 0 ? "idle" : "success",
  }
  for (const item of items) {
    if (item.status === "conflict") {
      totals.conflicts += 1
      totals.status = "conflict"
      totals.error = item.lastError ?? "CRM revision conflict"
      break
    }
    if (item.status === "blocked") {
      totals.blocked += 1
      totals.status = "blocked"
      totals.error = item.lastError ?? "CRM rejected the mutation"
      break
    }
    if (item.status !== "pending") {
      totals.blocked += 1
      totals.status = "unsupported"
      totals.error = "Unsupported CRM outbox status"
      break
    }
    if (item.nextAttemptAt && item.nextAttemptAt > now) {
      totals.status = "deferred"
      totals.nextAttemptAt = item.nextAttemptAt
      if (item.lastError) totals.error = item.lastError
      break
    }
    const outcome = await adapter.deliver(
      { origin: board.remoteOrigin, boardId: board.remoteBoardId },
      credential,
      prepareDeliveryItem(db, board.id, item),
    )
    if (outcome.status === "success" || (item.operation === "delete" && ["notFound", "gone"].includes(outcome.status))) {
      db.transaction((tx: any) => {
        const current = tx.select().from(boardSyncOutbox)
          .where(eq(boardSyncOutbox.id, item.id)).get()
        const entity = outcome.data?.[item.entityType] as Record<string, unknown> | undefined
        if (
          current
          && current.payload !== item.payload
          && item.operation !== "delete"
          && entity
          && Number.isInteger(entity.revision)
        ) {
          // A local edit was coalesced into this item while it was in flight:
          // keep the newer payload queued, rebased on the server's revision.
          tx.update(boardSyncOutbox).set({
            operation: current.operation === "create" ? "update" : current.operation,
            baseRevision: entity.revision,
            attempts: 0,
            lastError: null,
            nextAttemptAt: null,
          }).where(eq(boardSyncOutbox.id, item.id)).run()
        } else {
          tx.delete(boardSyncOutbox).where(eq(boardSyncOutbox.id, item.id)).run()
        }
        applyRemoteSuccess(
          tx,
          item,
          outcome.data,
          item.operation === "delete" && outcome.status !== "success",
        )
      })
      totals.delivered += 1
      totals.queued -= 1
      continue
    }
    if (outcome.status === "conflict") {
      db.transaction((tx: any) => {
        tx.update(boardSyncOutbox).set({
          status: "conflict", attempts: item.attempts + 1, lastError: outcome.error ?? "CRM revision conflict",
        }).where(eq(boardSyncOutbox.id, item.id)).run()
        if (item.entityType === "task") {
          tx.update(boardTasks).set({ conflict: 1 }).where(eq(boardTasks.id, item.entityId)).run()
        }
        const server = outcome.data?.error && typeof outcome.data.error === "object"
          ? (outcome.data.error as Record<string, unknown>).server
          : undefined
        recordConflict(tx, board.id, item, serializeEntity(tx, item), server)
        tx.update(boards).set({ syncStatus: "conflict" }).where(eq(boards.id, board.id)).run()
      })
      totals.conflicts += 1
      totals.status = "conflict"
      totals.error = outcome.error ?? "CRM revision conflict"
      break
    }
    if (["blocked", "unsupported", "validation"].includes(outcome.status)) {
      db.update(boardSyncOutbox).set({
        status: "blocked", attempts: item.attempts + 1, lastError: outcome.error ?? "CRM rejected the mutation",
      }).where(eq(boardSyncOutbox.id, item.id)).run()
      totals.blocked += 1
      totals.status = outcome.status
      totals.error = outcome.error ?? "CRM rejected the mutation"
      break
    }
    const nextAttemptAt = new Date(
      now.getTime() + Math.min(
        retryDelayMs(item.attempts, outcome.retryAfterMs, options.random),
        MAX_RETRY_DELAY_MS,
      ),
    )
    db.update(boardSyncOutbox).set({
      attempts: item.attempts + 1,
      lastError: outcome.error ?? "CRM delivery failed",
      nextAttemptAt,
    }).where(eq(boardSyncOutbox.id, item.id)).run()
    totals.status = outcome.status
    totals.error = outcome.error ?? "CRM delivery failed"
    totals.nextAttemptAt = nextAttemptAt
    break
  }
  return totals
}

export interface RemoteBoardSyncRunResult {
  status: string
  retryable: boolean
  error?: string
  /** Whether local board data changed (delivered mutations or pulled updates). */
  changed?: boolean
  /** Server-requested delay (429 Retry-After) that even forced wakes honor. */
  retryAfterMs?: number
  push: BoardOutboxProcessResult
  pull: RemoteSyncOutcome
}

const RETRYABLE_SYNC_STATUSES: RemoteSyncOutcomeStatus[] = [
  "network",
  "timeout",
  "rateLimited",
  "unavailable",
  "unauthorized",
  "forbidden",
]

/**
 * Pushes FIFO local mutations before pulling an authoritative snapshot. Pull
 * reconciliation never overwrites dirty entities and records revision races as
 * explicit conflicts.
 */
export async function synchronizeRemoteBoard(options: {
  db: any
  credentialStore: BoardRemoteCredentialStore
  adapter: BoardRemoteAdapter
  boardId: string
  now?: Date
  random?: () => number
}): Promise<RemoteBoardSyncRunResult> {
  const { db, credentialStore, adapter, boardId } = options
  const board = db.select().from(boards).where(eq(boards.id, boardId)).get()
  if (
    !board
    || board.deletedAt
    || board.kind !== "remote"
    || !board.remoteOrigin
    || !board.remoteBoardId
  ) {
    const push: BoardOutboxProcessResult = {
      delivered: 0,
      queued: 0,
      conflicts: 0,
      blocked: 1,
      status: "blocked",
      error: "Remote board is not configured",
    }
    return {
      status: "blocked",
      retryable: false,
      error: push.error,
      changed: false,
      push,
      pull: { status: "blocked", error: push.error },
    }
  }

  const push = await processBoardOutbox({
    db,
    credentialStore,
    adapter,
    boardId,
    now: options.now,
    random: options.random,
  })
  const pull = await adapter.pullSnapshot(
    { origin: board.remoteOrigin, boardId: board.remoteBoardId },
    await credentialStore.get(board.id),
  )

  let reconciliationError: string | undefined
  let pulledChanges = false
  if (pull.status === "success") {
    try {
      pulledChanges = reconcileRemoteSnapshot(db, board.id, pull.data!)
    } catch (error) {
      reconciliationError = error instanceof Error
        ? error.message
        : "CRM snapshot could not be reconciled"
    }
  }

  const unresolvedConflict = db.select({ id: boardSyncConflicts.id })
    .from(boardSyncConflicts)
    .where(and(
      eq(boardSyncConflicts.boardId, board.id),
      isNull(boardSyncConflicts.resolvedAt),
    ))
    .get()
  const blockedItem = db.select({ id: boardSyncOutbox.id, lastError: boardSyncOutbox.lastError })
    .from(boardSyncOutbox)
    .where(and(
      eq(boardSyncOutbox.boardId, board.id),
      eq(boardSyncOutbox.status, "blocked"),
    ))
    .orderBy(
      asc(boardSyncOutbox.enqueueOrder),
      asc(boardSyncOutbox.createdAt),
      asc(boardSyncOutbox.id),
    )
    .get()

  let status = "synced"
  let error: string | undefined
  let retryable = false
  if (reconciliationError) {
    status = "invalidResponse"
    error = reconciliationError
  } else if (unresolvedConflict || push.status === "conflict") {
    status = "conflict"
    error = push.status === "conflict" ? push.error : undefined
  } else if (blockedItem || push.blocked > 0) {
    status = "blocked"
    error = blockedItem?.lastError ?? push.error
  } else if (pull.status !== "success") {
    status = ["network", "timeout", "unavailable", "rateLimited"].includes(pull.status)
      ? "offline"
      : pull.status
    error = pull.error
    retryable = RETRYABLE_SYNC_STATUSES.includes(pull.status)
  } else if (
    push.status === "deferred"
    || (push.status !== "idle" && push.status !== "success")
  ) {
    status = "retrying"
    error = push.error
    retryable = RETRYABLE_SYNC_STATUSES.includes(
      push.status as RemoteSyncOutcomeStatus,
    )
  }

  const stored = db.select({ syncStatus: boards.syncStatus }).from(boards)
    .where(eq(boards.id, board.id)).get()
  if (stored?.syncStatus !== status) {
    db.update(boards)
      .set({ syncStatus: status })
      .where(and(eq(boards.id, board.id), eq(boards.kind, "remote")))
      .run()
  }

  const retryAfterMs = pull.status === "rateLimited"
    ? pull.retryAfterMs
    : push.status === "rateLimited" && push.nextAttemptAt
      ? Math.max(0, push.nextAttemptAt.getTime() - Date.now())
      : undefined
  return {
    status,
    retryable,
    ...(error ? { error } : {}),
    changed: pulledChanges || push.delivered > 0,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    push,
    pull,
  }
}

type RemoteEntity = Record<string, unknown>

function remoteIsNewer(remote: RemoteEntity, local: any): boolean {
  const remoteRevision = remote.revision
  if (Number.isInteger(remoteRevision) && Number.isInteger(local.revision)) {
    return Number(remoteRevision) > local.revision
  }
  const remoteUpdatedAt = Date.parse(String(remote.updatedAt))
  const localUpdatedAt = local.remoteUpdatedAt instanceof Date
    ? local.remoteUpdatedAt.getTime()
    : Date.parse(String(local.remoteUpdatedAt ?? local.updatedAt))
  return Number.isFinite(remoteUpdatedAt) && (!Number.isFinite(localUpdatedAt) || remoteUpdatedAt > localUpdatedAt)
}

function dateOrNull(value: unknown): Date | null {
  if (typeof value !== "string") return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function hasPendingEntityMutation(tx: any, boardId: string, entityType: string, entityId: string): boolean {
  return Boolean(tx.select({ id: boardSyncOutbox.id }).from(boardSyncOutbox).where(and(
    eq(boardSyncOutbox.boardId, boardId),
    eq(boardSyncOutbox.entityType, entityType),
    eq(boardSyncOutbox.entityId, entityId),
    inArray(boardSyncOutbox.status, ["pending", "conflict", "blocked"]),
  )).get())
}

function remoteBoardValues(remote: RemoteEntity) {
  return {
    title: String(remote.title),
    revision: Number(remote.revision),
    remoteUpdatedAt: dateOrNull(remote.updatedAt),
    deletedAt: dateOrNull(remote.deletedAt),
    dirty: 0,
    syncStatus: remote.deletedAt ? "gone" : "synced",
    updatedAt: new Date(),
  }
}

function remoteColumnValues(remote: RemoteEntity) {
  return {
    remoteId: String(remote.id),
    title: String(remote.title),
    position: Number(remote.position),
    revision: Number(remote.revision),
    remoteUpdatedAt: dateOrNull(remote.updatedAt),
    deletedAt: dateOrNull(remote.deletedAt),
    dirty: 0,
    updatedAt: new Date(),
  }
}

function remoteTaskValues(
  remote: RemoteEntity,
  localColumnId: string,
  localAssigneeId: string | null,
  localParticipantIds: string[],
) {
  return {
    remoteId: String(remote.id),
    columnId: localColumnId,
    title: String(remote.title),
    description: String(remote.description),
    position: Number(remote.position),
    completed: remote.completed ? 1 : 0,
    dueDate: dateOrNull(remote.dueAt),
    assigneeId: localAssigneeId,
    participantIds: JSON.stringify([...new Set(localParticipantIds)]),
    revision: Number(remote.revision),
    remoteUpdatedAt: dateOrNull(remote.updatedAt),
    deletedAt: dateOrNull(remote.deletedAt),
    dirty: 0,
    conflict: 0,
    updatedAt: new Date(),
  }
}

/**
 * Atomically caches a successful remote snapshot. Local dirty entities always
 * win until the user resolves their explicitly-recorded conflict.
 */
export function reconcileRemoteSnapshot(db: any, localBoardId: string, snapshot: RemoteEntity): boolean {
  const remoteBoard = snapshot.board as RemoteEntity
  const remoteColumns = snapshot.columns as RemoteEntity[]
  const remoteTasks = snapshot.tasks as RemoteEntity[]
  const remoteMembers = snapshot.members as RemoteEntity[]
  let changed = false
  db.transaction((tx: any) => {
    const board = tx.select().from(boards).where(eq(boards.id, localBoardId)).get()
    if (!board || board.kind !== "remote" || board.remoteBoardId !== remoteBoard.id) {
      throw new Error("Remote board no longer matches its configured board ID")
    }
    const boardDirty = board.dirty || hasPendingEntityMutation(tx, board.id, "board", board.id)
    if (boardDirty && remoteIsNewer(remoteBoard, board)) {
      changed = recordConflict(tx, board.id, { entityType: "board", entityId: board.id }, JSON.stringify(board), remoteBoard) || changed
    } else if (!boardDirty && (!board.remoteUpdatedAt || remoteIsNewer(remoteBoard, board))) {
      tx.update(boards).set(remoteBoardValues(remoteBoard)).where(eq(boards.id, board.id)).run()
      changed = true
    }

    // Members are authoritative in snapshots and must exist before task FKs.
    for (const member of remoteMembers) {
      const memberKey = String(member.id)
      const existing = tx.select().from(boardMembers).where(and(
        eq(boardMembers.boardId, board.id),
        eq(boardMembers.memberKey, memberKey),
      )).get()
      const values = {
        boardId: board.id,
        memberKey,
        displayName: String(member.displayName),
        isMe: member.isMe ? 1 : 0,
        role: String(member.role),
        archived: member.archived ? 1 : 0,
      }
      if (!existing) {
        tx.insert(boardMembers).values(values).run()
        changed = true
      } else if (
        existing.displayName !== values.displayName
        || existing.isMe !== values.isMe
        || existing.role !== values.role
        || existing.archived !== values.archived
      ) {
        tx.update(boardMembers).set(values).where(eq(boardMembers.id, existing.id)).run()
        changed = true
      }
    }

    for (const remote of remoteColumns) {
      if (remote.boardId !== board.remoteBoardId) throw new Error("CRM column belongs to a different board")
      const existing = tx.select().from(boardColumns).where(and(
        eq(boardColumns.boardId, board.id),
        eq(boardColumns.remoteId, String(remote.id)),
      )).get()
      const dirty = existing && (existing.dirty || hasPendingEntityMutation(tx, board.id, "column", existing.id))
      if (existing && dirty && remoteIsNewer(remote, existing)) {
        changed = recordConflict(tx, board.id, { entityType: "column", entityId: existing.id }, JSON.stringify(existing), remote) || changed
      } else if (!existing) {
        tx.insert(boardColumns).values({
          boardId: board.id,
          ...remoteColumnValues(remote),
        }).run()
        changed = true
      } else if (remoteIsNewer(remote, existing)) {
        tx.update(boardColumns).set(remoteColumnValues(remote)).where(eq(boardColumns.id, existing.id)).run()
        changed = true
      }
    }

    for (const remote of remoteTasks) {
      if (remote.boardId !== board.remoteBoardId) throw new Error("CRM task belongs to a different board")
      const column = tx.select().from(boardColumns).where(and(
        eq(boardColumns.remoteId, String(remote.columnId)),
        eq(boardColumns.boardId, board.id),
      )).get()
      if (!column) throw new Error("CRM task references an unknown board column")
      const remoteMemberIds = [remote.assigneeId, ...(remote.participantIds as unknown[])]
        .filter((id): id is string => typeof id === "string")
      const localMemberIds = new Map<string, string>()
      for (const memberId of remoteMemberIds) {
        const member = tx.select({ id: boardMembers.id }).from(boardMembers).where(and(
          eq(boardMembers.boardId, board.id),
          eq(boardMembers.memberKey, memberId),
        )).get()
        if (!member) throw new Error("CRM task references an unknown board member")
        localMemberIds.set(memberId, member.id)
      }
      const localAssigneeId = typeof remote.assigneeId === "string"
        ? localMemberIds.get(remote.assigneeId) ?? null
        : null
      const localParticipantIds = (remote.participantIds as string[])
        .map((memberId) => localMemberIds.get(memberId))
        .filter((memberId): memberId is string => Boolean(memberId))
      const existing = tx.select().from(boardTasks).where(and(
        eq(boardTasks.boardId, board.id),
        eq(boardTasks.remoteId, String(remote.id)),
      )).get()
      const dirty = existing && (existing.dirty || existing.conflict || hasPendingEntityMutation(tx, board.id, "task", existing.id))
      if (existing && dirty && remoteIsNewer(remote, existing)) {
        tx.update(boardTasks).set({ conflict: 1 }).where(eq(boardTasks.id, existing.id)).run()
        changed = recordConflict(tx, board.id, { entityType: "task", entityId: existing.id }, JSON.stringify(existing), remote) || changed
      } else if (!existing) {
        tx.insert(boardTasks).values({
          boardId: board.id,
          ...remoteTaskValues(
            remote,
            column.id,
            localAssigneeId,
            localParticipantIds,
          ),
        }).run()
        changed = true
      } else if (remoteIsNewer(remote, existing)) {
        tx.update(boardTasks).set(
          remoteTaskValues(
            remote,
            column.id,
            localAssigneeId,
            localParticipantIds,
          ),
        ).where(eq(boardTasks.id, existing.id)).run()
        changed = true
      }
    }
    const hasConflicts = tx.select({ id: boardSyncConflicts.id }).from(boardSyncConflicts)
      .where(and(eq(boardSyncConflicts.boardId, board.id), isNull(boardSyncConflicts.resolvedAt))).get()
    tx.update(boards).set({
      syncStatus: hasConflicts ? "conflict" : remoteBoard.deletedAt ? "gone" : "synced",
      lastSyncedAt: new Date(),
    }).where(eq(boards.id, board.id)).run()
  })
  return changed
}

function serializeEntity(tx: any, item: { entityType: string; entityId: string }): string {
  const table = item.entityType === "task" ? boardTasks : item.entityType === "column" ? boardColumns : boards
  return JSON.stringify(tx.select().from(table).where(eq(table.id, item.entityId)).get() ?? {})
}

function recordConflict(
  tx: any,
  boardId: string,
  item: { entityType: string; entityId: string },
  localVersion: string,
  serverVersion: unknown,
): boolean {
  if (serverVersion === undefined) return false
  const existing = tx.select({ id: boardSyncConflicts.id }).from(boardSyncConflicts).where(and(
    eq(boardSyncConflicts.boardId, boardId),
    eq(boardSyncConflicts.entityType, item.entityType),
    eq(boardSyncConflicts.entityId, item.entityId),
    isNull(boardSyncConflicts.resolvedAt),
  )).get()
  if (existing) return false
  tx.insert(boardSyncConflicts).values({
    boardId,
    entityType: item.entityType,
    entityId: item.entityId,
    ...(item.entityType === "task" ? { taskId: item.entityId } : {}),
    ...(item.entityType === "column" ? { columnId: item.entityId } : {}),
    localVersion,
    serverVersion: JSON.stringify(serverVersion),
  }).run()
  return true
}

/**
 * Applies a delivered mutation's server result. When no further local change
 * is queued for the entity, the server revision is adopted and the entity
 * becomes clean (this also settles a "keep local" conflict resolution, whose
 * local revision equals the item's base revision). While later changes are
 * still queued the entity stays dirty and keeps its local revision chain.
 */
function applyRemoteSuccess(
  tx: any,
  item: any,
  data: Record<string, unknown> | undefined,
  acceptedMissingDelete: boolean,
): void {
  const entity = data?.[item.entityType] as Record<string, unknown> | undefined
  const table = item.entityType === "task"
    ? boardTasks
    : item.entityType === "column"
      ? boardColumns
      : undefined
  if (!table) return
  const local = tx.select().from(table).where(eq(table.id, item.entityId)).get()
  if (!local) return
  const morePending = hasPendingEntityMutation(
    tx,
    item.boardId,
    item.entityType,
    item.entityId,
  )
  const cleanFlags = item.entityType === "task"
    ? { dirty: 0, conflict: 0 }
    : { dirty: 0 }
  if (acceptedMissingDelete) {
    if (!morePending) {
      tx.update(table).set(cleanFlags).where(eq(table.id, item.entityId)).run()
    }
    return
  }
  if (!entity || !Number.isInteger(entity.revision) || typeof entity.updatedAt !== "string") return
  if (morePending) {
    tx.update(table).set({ remoteId: String(entity.id) })
      .where(eq(table.id, item.entityId)).run()
    return
  }
  tx.update(table).set({
    remoteId: String(entity.id),
    revision: entity.revision,
    remoteUpdatedAt: new Date(entity.updatedAt),
    ...cleanFlags,
  }).where(eq(table.id, item.entityId)).run()
}
