import type { ManagedSubagentProviderId } from "./subagent-selection"

export const SUBAGENT_STATUSES = [
  "queued",
  "starting",
  "running",
  "stalled",
  "stopping",
  "stopped",
  "succeeded",
  "failed",
] as const

export type SubagentStatus = (typeof SUBAGENT_STATUSES)[number]
export type SubagentStopReason =
  | "user"
  | "parent"
  | "plan"
  | "stall-timeout"
  | "app-shutdown"

export type SubagentActivityEvent =
  | { seq: number; at: number; type: "text-delta"; text: string }
  | { seq: number; at: number; type: "thinking-delta"; text: string }
  | {
      seq: number
      at: number
      type: "tool-start"
      toolCallId: string
      toolName: string
      input?: unknown
    }
  | {
      seq: number
      at: number
      type: "tool-end"
      toolCallId: string
      toolName: string
      output?: unknown
      isError?: boolean
    }
  | {
      seq: number
      at: number
      type: "status"
      status: SubagentStatus
      reason?: string
    }
  | { seq: number; at: number; type: "warning"; message: string }

export interface SubagentRestartDescriptor {
  provider: ManagedSubagentProviderId
  model?: string
  prompt: string
  cwd: string
  agentName?: string
  mode: "plan" | "agent"
  openRouterKey?: string
  cursorApiKey?: string
}

export interface SubagentRunSnapshot {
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
  status: SubagentStatus
  statusReason?: string
  createdAt: number
  startedAt?: number
  lastActivityAt: number
  finishedAt?: number
  currentTool?: string
  events: SubagentActivityEvent[]
}

export function isTerminalSubagentStatus(status: SubagentStatus): boolean {
  return status === "stopped" || status === "succeeded" || status === "failed"
}
