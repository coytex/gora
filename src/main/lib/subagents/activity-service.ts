import { randomUUID } from "node:crypto"
import {
  isTerminalSubagentStatus,
  type SubagentRestartDescriptor,
  type SubagentRunSnapshot,
  type SubagentStopReason,
} from "../../../shared/subagent-activity"
import {
  createSubagentActivityRegistry,
  subagentActivityRegistry,
  type CreateRunInput,
  type SubagentRunScope,
} from "./activity-registry"

export type OrchestratorChunk =
  | {
      type: "start"
      runId: string
      agentName: string | undefined
      provider: SubagentRestartDescriptor["provider"]
    }
  | { type: "text-delta"; text: string }
  | { type: "thinking-delta"; text: string }
  | {
      type: "tool-start"
      toolName: string
      toolCallId?: string
      input?: unknown
    }
  | {
      type: "tool-end"
      toolName: string
      toolCallId?: string
      output?: unknown
      isError?: boolean
    }
  | { type: "finish"; runId: string; success: boolean }
  | { type: "error"; message: string }

export type RunDescriptor = SubagentRestartDescriptor & {
  runId: string
  previousRunId?: string
  parentRunId?: string
  parentChatId?: string
  planId?: string
  taskId?: string
  taskTitle?: string
}

export type ProviderRunner = (context: {
  controller: AbortController
  signal: AbortSignal
  emit: (chunk: OrchestratorChunk) => void
}) => Promise<void>

type ActivityRegistry = ReturnType<typeof createSubagentActivityRegistry>

function metadataFrom(
  input: RunDescriptor,
): Omit<CreateRunInput, "controller" | "descriptor"> {
  return {
    runId: input.runId,
    previousRunId: input.previousRunId,
    parentRunId: input.parentRunId,
    parentChatId: input.parentChatId,
    planId: input.planId,
    taskId: input.taskId,
    agentName: input.agentName ?? "subagent",
    taskTitle: input.taskTitle,
    provider: input.provider,
    model: input.model,
  }
}

function toRestartDescriptor(input: RunDescriptor): SubagentRestartDescriptor {
  return {
    provider: input.provider,
    model: input.model,
    prompt: input.prompt,
    cwd: input.cwd,
    agentName: input.agentName,
    mode: input.mode,
    openRouterKey: input.openRouterKey,
    cursorApiKey: input.cursorApiKey,
  }
}

function appendOrchestratorChunk(
  registry: ActivityRegistry,
  runId: string,
  controller: AbortController,
  chunk: OrchestratorChunk,
  toolCallIds: Map<string, string>,
): void {
  if (!registry.isOwner(runId, controller)) return
  const snapshot = registry.get(runId)
  if (!snapshot || isTerminalSubagentStatus(snapshot.status)) return

  switch (chunk.type) {
    case "text-delta":
      registry.appendOwned(runId, controller, {
        type: "text-delta",
        text: chunk.text,
      })
      return
    case "thinking-delta":
      registry.appendOwned(runId, controller, {
        type: "thinking-delta",
        text: chunk.text,
      })
      return
    case "tool-start": {
      const toolCallId = chunk.toolCallId ?? randomUUID()
      toolCallIds.set(chunk.toolName, toolCallId)
      registry.appendOwned(runId, controller, {
        type: "tool-start",
        toolCallId,
        toolName: chunk.toolName,
        ...(chunk.input !== undefined ? { input: chunk.input } : {}),
      })
      return
    }
    case "tool-end": {
      const toolCallId =
        chunk.toolCallId ?? toolCallIds.get(chunk.toolName) ?? randomUUID()
      registry.appendOwned(runId, controller, {
        type: "tool-end",
        toolCallId,
        toolName: chunk.toolName,
        ...(chunk.output !== undefined ? { output: chunk.output } : {}),
        ...(chunk.isError !== undefined ? { isError: chunk.isError } : {}),
      })
      return
    }
    case "error":
      registry.appendOwned(runId, controller, {
        type: "warning",
        message: chunk.message,
      })
      return
    case "start":
    case "finish":
      return
  }
}

function markStopped(
  registry: ActivityRegistry,
  runId: string,
  controller: AbortController,
): void {
  if (!registry.isOwner(runId, controller)) return
  const snapshot = registry.get(runId)
  if (!snapshot || isTerminalSubagentStatus(snapshot.status)) return
  // finish() maps an aborted controller to stopped, never succeeded.
  registry.finishOwned(runId, controller)
}

export function createSubagentActivityService(registry: ActivityRegistry) {
  const isOwner = (runId: string, controller: AbortController): boolean => {
    return registry.isOwner(runId, controller)
  }

  const run = async (
    input: RunDescriptor,
    providerRunner: ProviderRunner,
  ): Promise<SubagentRunSnapshot> => {
    const existing = registry.get(input.runId)
    if (existing) {
      if (!isTerminalSubagentStatus(existing.status)) {
        registry.cancel(input.runId, "user")
      }
      registry.evict(input.runId)
    }

    const controller = new AbortController()
    const descriptor = toRestartDescriptor(input)
    registry.createRun({
      ...metadataFrom(input),
      controller,
      descriptor,
    })
    registry.start(input.runId)

    const toolCallIds = new Map<string, string>()
    try {
      await providerRunner({
        controller,
        signal: controller.signal,
        emit: (chunk) =>
          appendOrchestratorChunk(
            registry,
            input.runId,
            controller,
            chunk,
            toolCallIds,
          ),
      })
      if (controller.signal.aborted) {
        markStopped(registry, input.runId, controller)
      } else {
        registry.finishOwned(input.runId, controller)
      }
    } catch (error) {
      if (controller.signal.aborted) {
        markStopped(registry, input.runId, controller)
      } else {
        registry.failOwned(input.runId, controller, error)
      }
    }
    return registry.get(input.runId)!
  }

  const cancel = (runId: string, reason: SubagentStopReason): boolean => {
    return registry.cancel(runId, reason)
  }

  const cancelOwned = (
    runId: string,
    controller: AbortController,
    reason: SubagentStopReason,
  ): boolean => {
    return registry.cancelOwned(runId, controller, reason)
  }

  const cancelScope = (
    scope: SubagentRunScope,
    reason: SubagentStopReason,
  ): string[] => {
    return registry.cancelScope(scope, reason)
  }

  const restartRun = async (
    runId: string,
    providerRunner: ProviderRunner,
  ): Promise<SubagentRunSnapshot> => {
    const descriptor = registry.getRestartDescriptor(runId)
    const previous = registry.get(runId)
    if (!descriptor || !previous) {
      throw new Error(`Unknown subagent run: ${runId}`)
    }
    if (!isTerminalSubagentStatus(previous.status)) {
      throw new Error(`Cannot restart non-terminal subagent run: ${runId}`)
    }
    return run(
      {
        ...descriptor,
        runId: randomUUID(),
        previousRunId: runId,
        parentRunId: previous.parentRunId,
        parentChatId: previous.parentChatId,
        planId: previous.planId,
        taskId: previous.taskId,
        taskTitle: previous.taskTitle,
        agentName: previous.agentName,
      },
      providerRunner,
    )
  }

  return {
    run,
    isOwner,
    cancel,
    cancelOwned,
    cancelScope,
    restartRun,
    /** Alias used by higher-level orchestration. */
    runRegisteredSubagent: run,
    cancelRun: cancel,
  }
}

export const subagentActivityService = createSubagentActivityService(
  subagentActivityRegistry,
)
