import { createId } from "../db/utils"
import type {
  WorkspaceActivityActor,
  WorkspaceSourceRef,
} from "./types"

export interface WorkspaceDatabaseRunResult {
  changes: number | bigint
}

export interface WorkspaceDatabaseStatement {
  run(...values: unknown[]): WorkspaceDatabaseRunResult
  get(...values: unknown[]): unknown
  all(...values: unknown[]): unknown[]
}

export interface WorkspaceIntelligenceDatabase {
  prepare?(sql: string): WorkspaceDatabaseStatement
  query?(sql: string): WorkspaceDatabaseStatement
  transaction?<T>(operation: () => T): () => T
  exec?(sql: string): void
}

export interface WorkspaceActivityEntry {
  id: string
  workspaceId: string
  action: string
  actor: WorkspaceActivityActor
  objectId?: string
  suggestionId?: string
  source?: WorkspaceSourceRef
  objectRevision?: number
  detail: Record<string, unknown>
  createdAt: Date
}

type ActivityRow = {
  id: string
  workspace_id: string
  action: string
  actor: WorkspaceActivityActor
  object_id: string | null
  suggestion_id: string | null
  source_sub_chat_id: string | null
  source_turn_id: string | null
  source_tool_result_id: string | null
  object_revision: number | null
  detail: string
  created_at: number
}

export function workspaceStatement(
  database: WorkspaceIntelligenceDatabase,
  sql: string,
): WorkspaceDatabaseStatement {
  if (database.prepare) return database.prepare(sql)
  if (database.query) return database.query(sql)
  throw new Error("SQLite connection does not support prepared statements")
}

export function workspaceTransaction<T>(
  database: WorkspaceIntelligenceDatabase,
  operation: () => T,
): T {
  if (database.transaction) return database.transaction(operation)()
  if (!database.exec) return operation()

  database.exec("BEGIN IMMEDIATE")
  try {
    const result = operation()
    database.exec("COMMIT")
    return result
  } catch (error) {
    database.exec("ROLLBACK")
    throw error
  }
}

export function parseWorkspaceJson<T>(
  value: string | null | undefined,
  fallback: T,
): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function mapActivity(row: ActivityRow): WorkspaceActivityEntry {
  const source = row.source_sub_chat_id
    ? {
        subChatId: row.source_sub_chat_id,
        ...(row.source_turn_id ? { turnId: row.source_turn_id } : {}),
        ...(row.source_tool_result_id
          ? { toolResultId: row.source_tool_result_id }
          : {}),
      }
    : undefined

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    action: row.action,
    actor: row.actor,
    ...(row.object_id ? { objectId: row.object_id } : {}),
    ...(row.suggestion_id ? { suggestionId: row.suggestion_id } : {}),
    ...(source ? { source } : {}),
    ...(row.object_revision !== null
      ? { objectRevision: row.object_revision }
      : {}),
    detail: parseWorkspaceJson(row.detail, {}),
    createdAt: new Date(row.created_at),
  }
}

export function createWorkspaceActivityService(
  database: WorkspaceIntelligenceDatabase,
) {
  return {
    record(input: {
      workspaceId: string
      action: string
      actor?: WorkspaceActivityActor
      objectId?: string
      suggestionId?: string
      source?: WorkspaceSourceRef
      objectRevision?: number
      detail?: Record<string, unknown>
      createdAt?: Date
    }): WorkspaceActivityEntry {
      const id = createId()
      const createdAt = input.createdAt ?? new Date()
      workspaceStatement(
        database,
        `INSERT INTO workspace_activity (
          id, workspace_id, action, actor, object_id, suggestion_id,
          source_sub_chat_id, source_turn_id, source_tool_result_id,
          object_revision, detail, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.workspaceId,
        input.action,
        input.actor ?? "user",
        input.objectId ?? null,
        input.suggestionId ?? null,
        input.source?.subChatId ?? null,
        input.source?.turnId ?? null,
        input.source?.toolResultId ?? null,
        input.objectRevision ?? null,
        JSON.stringify(input.detail ?? {}),
        createdAt.getTime(),
      )

      return {
        id,
        workspaceId: input.workspaceId,
        action: input.action,
        actor: input.actor ?? "user",
        ...(input.objectId ? { objectId: input.objectId } : {}),
        ...(input.suggestionId ? { suggestionId: input.suggestionId } : {}),
        ...(input.source ? { source: input.source } : {}),
        ...(input.objectRevision !== undefined
          ? { objectRevision: input.objectRevision }
          : {}),
        detail: input.detail ?? {},
        createdAt,
      }
    },

    list(input: {
      workspaceId: string
      action?: string
      limit?: number
      before?: Date
    }): WorkspaceActivityEntry[] {
      const clauses = ["workspace_id = ?"]
      const values: unknown[] = [input.workspaceId]
      if (input.action) {
        clauses.push("action = ?")
        values.push(input.action)
      }
      if (input.before) {
        clauses.push("created_at < ?")
        values.push(input.before.getTime())
      }
      const limit = Math.max(1, Math.min(input.limit ?? 100, 500))
      values.push(limit)

      return workspaceStatement(
        database,
        `SELECT * FROM workspace_activity
         WHERE ${clauses.join(" AND ")}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
        .all(...values)
        .map((row) => mapActivity(row as ActivityRow))
    },
  }
}

export type WorkspaceActivityService = ReturnType<
  typeof createWorkspaceActivityService
>
