export interface WorkspaceSourceRef {
  subChatId: string
  turnId?: string
  toolResultId?: string
  excerpt?: string
}

export type WorkspaceActivityActor = "user" | "agent" | "system" | "remote"
