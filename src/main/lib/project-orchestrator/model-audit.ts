import { inArray } from "drizzle-orm"
import { getDatabase, subChats } from "../db"
import { PROVIDER_LABELS, isAgentProviderId } from "../../../shared/provider-policy"
import { isModelUnavailableError } from "../../../shared/task-attention"
import { checkModelAgainstCatalog, defaultCatalogLoader, modelUnavailableMessage, type CatalogLoader } from "./model-catalog"
import { listTasksWithStatus, updateTask } from "./repository"
import { projectOrchestratorEvents } from "./runner"
import { isProjectTaskProvider } from "./types"
import type { ProjectTaskStatus } from "../db/schema"

/**
 * Parked tasks the startup pass inspects. `running`/`stalled`/`queued` are
 * left to the runner: its restart recovery re-queues them and every turn
 * validates (and if needed substitutes) the model before it starts.
 */
const AUDITED_STATUSES: ProjectTaskStatus[] = ["needs_input", "failed"]

export interface ModelAuditResult {
  checked: number
  marked: string[]
  /** Providers whose catalog could not be read (nothing was changed for them). */
  skippedProviders: string[]
}

/**
 * Startup pass (idempotent, no schema change): a parked task pinned to a model
 * the provider no longer offers becomes `failed` with a model-unavailable
 * error, so it shows «Ошибка: модель недоступна» with «Повторить» instead of
 * waiting forever. A provider whose catalog cannot be loaded (offline,
 * disconnected) is skipped entirely.
 */
export async function markTasksWithUnavailableModels(
  options: { loadCatalog?: CatalogLoader; now?: () => Date } = {},
): Promise<ModelAuditResult> {
  const loadCatalog = options.loadCatalog ?? defaultCatalogLoader
  const now = options.now ?? (() => new Date())
  const db = getDatabase()
  const tasks = listTasksWithStatus(AUDITED_STATUSES, db)
  const result: ModelAuditResult = { checked: 0, marked: [], skippedProviders: [] }
  if (!tasks.length) return result

  const subChatIds = tasks.map((task) => task.taskSubChatId).filter((id): id is string => Boolean(id))
  const engines = new Map(
    (subChatIds.length
      ? db.select({ id: subChats.id, provider: subChats.provider, model: subChats.model })
          .from(subChats).where(inArray(subChats.id, subChatIds)).all()
      : []).map((row) => [row.id, row]),
  )
  const catalogs = new Map<string, Awaited<ReturnType<CatalogLoader>> | null>()
  for (const task of tasks) {
    const engine = task.taskSubChatId ? engines.get(task.taskSubChatId) : undefined
    const provider = isProjectTaskProvider(engine?.provider) ? engine!.provider : task.provider
    const model = (engine ? engine.model : task.model) ?? task.model
    if (!model) continue
    if (task.status === "failed" && isModelUnavailableError(task.lastError)) continue
    if (!catalogs.has(provider)) {
      try {
        catalogs.set(provider, await loadCatalog({ provider }))
      } catch {
        catalogs.set(provider, null)
      }
    }
    const catalog = catalogs.get(provider)
    if (!catalog) {
      if (!result.skippedProviders.includes(provider)) result.skippedProviders.push(provider)
      continue
    }
    result.checked += 1
    const check = checkModelAgainstCatalog(model, catalog.providers.find((entry) => entry.id === provider))
    if (check.status === "unchecked") {
      if (!result.skippedProviders.includes(provider)) result.skippedProviders.push(provider)
      continue
    }
    if (check.status === "ok") continue
    const label = isAgentProviderId(provider) ? PROVIDER_LABELS[provider] : provider
    const updated = updateTask(task.id, {
      status: "failed",
      lastError: modelUnavailableMessage(model, label),
      finishedAt: now(),
    }, undefined, db)
    result.marked.push(task.id)
    projectOrchestratorEvents.emit("event", {
      type: "tasks-changed", orchestratorChatId: updated.orchestratorChatId, projectId: updated.projectId, taskId: updated.id,
    })
  }
  return result
}
