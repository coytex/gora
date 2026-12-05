import { isDemoMode } from "../demo"
import { registerWorkspaceEngineContextContributor } from "../workspace-intelligence/engine-runtime"
import { buildRunGuideContext } from "../project-run-guide"
import { buildProjectOrchestrationContext } from "./context"
import { projectTaskRunner } from "./runner"

export * from "./brief"
export * from "./repository"
export * from "./runner"
export * from "./tools"
export * from "./types"

let started = false

/** Register the orchestrator context and start the background task runner. */
export function startProjectOrchestrator(): void {
  if (started) return
  started = true
  registerWorkspaceEngineContextContributor(({ workspaceId }) =>
    buildProjectOrchestrationContext(workspaceId),
  )
  registerWorkspaceEngineContextContributor(({ workspaceId }) => buildRunGuideContext(workspaceId))
  projectTaskRunner.start()
  // Demo mode: no startup model audit (it runs model discovery and may mark seeded tasks failed).
  if (isDemoMode()) return
  // Parked tasks pinned to a model the provider dropped: show them as failed
  // («модель недоступна») with retry. Offline catalogs leave everything as is.
  void import("./model-audit")
    .then(({ markTasksWithUnavailableModels }) => markTasksWithUnavailableModels())
    .then((result) => {
      if (result.marked.length) {
        console.log(`[project-orchestrator] ${result.marked.length} task(s) pinned to an unavailable model marked failed`)
      }
    })
    .catch((error) => console.warn("[project-orchestrator] model audit skipped:", error))
}
