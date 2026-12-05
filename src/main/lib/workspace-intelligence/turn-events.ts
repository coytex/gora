import { createHash } from "node:crypto"

export const WORKSPACE_TURN_COMPLETED_EVENT = "workspaceTurnCompleted" as const

export type WorkspaceTurnEngine = "claude" | "acp" | "codex"

export interface WorkspaceTurnToolResult {
  id: string
  name: string
  content: string
}

export interface WorkspaceTurnCompletedInput {
  workspaceId: string
  subChatId: string
  turnId: string
  engine: WorkspaceTurnEngine
  userText?: string
  assistantText: string
  toolResults?: WorkspaceTurnToolResult[]
  completedAt?: Date
}

export interface WorkspaceTurnCompletedEvent
  extends Omit<WorkspaceTurnCompletedInput, "completedAt"> {
  event: typeof WORKSPACE_TURN_COMPLETED_EVENT
  idempotencyKey: string
  completedAt: Date
}

type WorkspaceTurnListener = (
  event: WorkspaceTurnCompletedEvent,
) => void | Promise<void>

const listeners = new Set<WorkspaceTurnListener>()

export function workspaceTurnIdempotencyKey(input: {
  workspaceId: string
  subChatId: string
  turnId: string
}): string {
  const digest = createHash("sha256")
    .update(`${input.workspaceId}\0${input.subChatId}\0${input.turnId}`)
    .digest("hex")
    .slice(0, 32)
  return `workspace-turn-v1:${digest}`
}

export function normalizeWorkspaceTurnCompleted(
  input: WorkspaceTurnCompletedInput,
): WorkspaceTurnCompletedEvent {
  if (!input.workspaceId.trim()) throw new Error("workspaceId is required")
  if (!input.subChatId.trim()) throw new Error("subChatId is required")
  if (!input.turnId.trim()) throw new Error("turnId is required")

  return {
    event: WORKSPACE_TURN_COMPLETED_EVENT,
    workspaceId: input.workspaceId,
    subChatId: input.subChatId,
    turnId: input.turnId,
    engine: input.engine,
    userText: input.userText ?? "",
    assistantText: input.assistantText ?? "",
    toolResults: input.toolResults ?? [],
    idempotencyKey: workspaceTurnIdempotencyKey(input),
    completedAt: input.completedAt ?? new Date(),
  }
}

export function onWorkspaceTurnCompleted(
  listener: WorkspaceTurnListener,
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Dispatch after the assistant message has been persisted. Listener work is
 * moved to a microtask and all failures are contained so chat completion never
 * waits for extraction.
 */
export function workspaceTurnCompleted(
  input: WorkspaceTurnCompletedInput,
): WorkspaceTurnCompletedEvent {
  const event = normalizeWorkspaceTurnCompleted(input)
  queueMicrotask(() => {
    for (const listener of [...listeners]) {
      Promise.resolve()
        .then(() => listener(event))
        .catch((error) => {
          console.warn("[workspace-intelligence] turn listener failed:", error)
        })
    }
  })
  return event
}

function stringifyToolResult(value: unknown): string {
  if (typeof value === "string") return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function extractPersistedAssistantTurn(message: unknown): {
  turnId: string
  assistantText: string
  toolResults: WorkspaceTurnToolResult[]
} {
  if (!message || typeof message !== "object") {
    throw new Error("Persisted assistant message is required")
  }
  const candidate = message as {
    id?: unknown
    role?: unknown
    parts?: unknown
  }
  if (typeof candidate.id !== "string" || !candidate.id) {
    throw new Error("Persisted assistant message ID is required")
  }
  if (candidate.role !== "assistant" || !Array.isArray(candidate.parts)) {
    return {
      turnId: candidate.id,
      assistantText: "",
      toolResults: [],
    }
  }

  const text: string[] = []
  const toolResults: WorkspaceTurnToolResult[] = []
  const seenToolResults = new Set<string>()
  for (const rawPart of candidate.parts) {
    if (!rawPart || typeof rawPart !== "object") continue
    const part = rawPart as Record<string, unknown>
    if (part.type === "text" && typeof part.text === "string") {
      if (part.text.trim()) text.push(part.text.trim())
      continue
    }
    if (typeof part.type !== "string" || !part.type.startsWith("tool-")) {
      continue
    }

    const id =
      typeof part.toolCallId === "string"
        ? part.toolCallId
        : typeof part.toolResultId === "string"
          ? part.toolResultId
          : typeof part.id === "string"
            ? part.id
            : ""
    const output =
      part.output !== undefined
        ? part.output
        : part.result !== undefined
          ? part.result
          : undefined
    if (!id || output === undefined || seenToolResults.has(id)) continue
    seenToolResults.add(id)
    toolResults.push({
      id,
      name:
        typeof part.toolName === "string"
          ? part.toolName
          : part.type.slice("tool-".length),
      content: stringifyToolResult(output),
    })
  }

  return {
    turnId: candidate.id,
    assistantText: text.join("\n\n"),
    toolResults,
  }
}
