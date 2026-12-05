import {
  workspaceStatement,
  type WorkspaceIntelligenceDatabase,
} from "./activity"

export type WorkspaceGuardFailure =
  | "not_found"
  | "not_workspace"
  | "archived"
  | "foreign_source"

export class ActiveWorkspaceRequiredError extends Error {
  constructor(
    readonly workspaceId: string,
    readonly reason: WorkspaceGuardFailure,
  ) {
    super(`Active workspace required: ${workspaceId} (${reason})`)
    this.name = "ActiveWorkspaceRequiredError"
  }
}

export interface ActiveWorkspace {
  id: string
  kind: "workspace"
  archivedAt: null
}

export function requireActiveWorkspace(
  database: WorkspaceIntelligenceDatabase,
  input: {
    workspaceId: string
    sourceSubChatId?: string
  },
): ActiveWorkspace {
  const workspaceId = input.workspaceId.trim()
  if (!workspaceId) {
    throw new ActiveWorkspaceRequiredError(input.workspaceId, "not_found")
  }
  const row = workspaceStatement(
    database,
    `SELECT id, kind, archived_at AS archivedAt
     FROM chats
     WHERE id = ?`,
  ).get(workspaceId) as
    | { id: string; kind: string; archivedAt: number | null }
    | null
  if (!row) {
    throw new ActiveWorkspaceRequiredError(workspaceId, "not_found")
  }
  if (row.kind !== "workspace") {
    throw new ActiveWorkspaceRequiredError(workspaceId, "not_workspace")
  }
  if (row.archivedAt !== null) {
    throw new ActiveWorkspaceRequiredError(workspaceId, "archived")
  }
  if (input.sourceSubChatId) {
    const source = workspaceStatement(
      database,
      `SELECT id
       FROM sub_chats
       WHERE id = ? AND chat_id = ?`,
    ).get(input.sourceSubChatId, workspaceId)
    if (!source) {
      throw new ActiveWorkspaceRequiredError(workspaceId, "foreign_source")
    }
  }
  return { id: row.id, kind: "workspace", archivedAt: null }
}
