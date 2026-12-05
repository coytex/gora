import {
  workspaceStatement,
  workspaceTransaction,
  type WorkspaceIntelligenceDatabase,
} from "./workspace-intelligence/activity"

export interface ReconcileHubChatInput {
  canonicalChatId: string
  homeProjectId: string
  homePath: string
  emptyDuplicateHubIds: readonly string[]
  now?: Date
}

/**
 * Repairs only Hub identity metadata and proven-empty duplicate rows. It never
 * updates or deletes sub-chat messages, so repeated startup reconciliation is
 * safe even if an older Hub row owns the user's transcript.
 */
export function reconcileHubChatRows(
  database: WorkspaceIntelligenceDatabase,
  input: ReconcileHubChatInput,
): { canonicalUpdated: boolean; archivedDuplicateIds: string[] } {
  return workspaceTransaction(database, () => {
    // chats.updated_at / archived_at are Drizzle "timestamp" (seconds) columns.
    const now = Math.floor((input.now ?? new Date()).getTime() / 1000)
    const canonical = workspaceStatement(
      database,
      `UPDATE chats
       SET kind = 'hub', name = 'Main', project_id = ?, worktree_path = ?,
           archived_at = NULL, updated_at = ?
       WHERE id = ?
         AND (
           kind <> 'hub'
           OR COALESCE(name, '') <> 'Main'
           OR project_id <> ?
           OR COALESCE(worktree_path, '') <> ?
           OR archived_at IS NOT NULL
         )`,
    ).run(
      input.homeProjectId,
      input.homePath,
      now,
      input.canonicalChatId,
      input.homeProjectId,
      input.homePath,
    )

    const archivedDuplicateIds: string[] = []
    for (const duplicateId of new Set(input.emptyDuplicateHubIds)) {
      if (duplicateId === input.canonicalChatId) continue
      const archived = workspaceStatement(
        database,
        `UPDATE chats
         SET kind = 'workspace', archived_at = ?, updated_at = ?
         WHERE id = ? AND kind = 'hub' AND archived_at IS NULL
           AND NOT EXISTS (
             SELECT 1
             FROM sub_chats
             WHERE chat_id = ?
               AND CASE
                 WHEN json_valid(messages) = 0 THEN 1
                 WHEN json_type(messages) <> 'array' THEN 1
                 WHEN json_array_length(messages) <> 0 THEN 1
                 ELSE 0
               END = 1
           )`,
      ).run(now, now, duplicateId, duplicateId)
      if (Number(archived.changes) === 1) {
        archivedDuplicateIds.push(duplicateId)
      }
    }

    return {
      canonicalUpdated: Number(canonical.changes) === 1,
      archivedDuplicateIds,
    }
  })
}
