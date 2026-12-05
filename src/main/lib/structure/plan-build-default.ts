/** The task creation behind «Поручить агенту построить недостающее»: the project's main chat gets one task per part. */
import { resolvePurpose } from "../models/config"
import { createProjectTask, ensureProjectChat, getOrchestratorSubChat } from "../project-orchestrator/repository"
import { projectTaskRunner } from "../project-orchestrator/runner"
import { isProjectTaskProvider, type ProjectTaskProvider } from "../project-orchestrator/types"
import type { BuildDeps } from "./plan-build"

/** Settings → Models → «Новые задачи в проектах», else the main chat's own engine, else Claude. The task's model stays the engine's default unless one is configured. */
export async function engineFor(chatId: string): Promise<{ provider: ProjectTaskProvider; model: string | null }> {
  const configured = await resolvePurpose("tasks").catch(() => null)
  if (configured && isProjectTaskProvider(configured.provider)) return { provider: configured.provider, model: configured.modelId ?? null }
  const own = getOrchestratorSubChat(chatId)
  if (isProjectTaskProvider(own?.provider)) return { provider: own!.provider, model: own?.model ?? null }
  return { provider: "claude-code", model: null }
}

export function defaultBuildDeps(projectId: string): BuildDeps {
  return {
    async createTask(spec) {
      const { chat } = ensureProjectChat(projectId)
      const engine = await engineFor(chat.id)
      const result = await createProjectTask({
        orchestratorChatId: chat.id,
        title: spec.title,
        brief: { objective: spec.objective, context: spec.context, inputFiles: [], constraints: spec.constraints, successCriteria: spec.successCriteria },
        provider: engine.provider,
        model: engine.model,
        effort: null,
        mode: "agent",
        useWorktree: true,
        idempotencyKey: spec.idempotencyKey,
      })
      return { taskId: result.task.id, created: result.created }
    },
    start: (taskId) => projectTaskRunner.enqueue(taskId),
  }
}
