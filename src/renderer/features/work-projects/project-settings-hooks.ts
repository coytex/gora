/**
 * The per-project switches that more than one place shows: the full project settings, the «Результаты» tab and the
 * quick settings panel. One hook each, so every place reads and writes them the same way.
 */
import { useCallback } from "react"
import { toast } from "sonner"
import { confirmDialog } from "../../components/ui/confirm-dialog"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import type { ProjectVisibility } from "../project-orchestrator/project-visibility"
import type { AgentProjectMode } from "../../../shared/gora-agents"

export interface ProjectSwitch {
  on: boolean
  /** Loading or saving: the switch waits. */
  busy: boolean
  set: (on: boolean) => void
}

/** «Структура бэкенда»: the project gets the «Структура» tab and agents draft the plan before backend code. */
export function useStructureMode(projectId: string): ProjectSwitch {
  const utils = trpc.useUtils()
  const mode = trpc.structure.getMode.useQuery({ projectId }, { retry: false })
  const setMode = trpc.structure.setMode.useMutation({ onSettled: () => void utils.structure.getMode.invalidate({ projectId }) })
  return { on: !!mode.data?.enabled, busy: mode.isLoading || setMode.isPending, set: (enabled) => setMode.mutate({ projectId, enabled }) }
}

/** «Системные агенты»: off / auto (the main agent picks one) / manual (only when the owner names one). Off until the answer is here. */
export function useSystemAgentsMode(projectId: string): { mode: AgentProjectMode; busy: boolean; set: (mode: AgentProjectMode) => void } {
  const utils = trpc.useUtils()
  const query = trpc.goraAgents.getProjectMode.useQuery({ projectId }, { retry: false })
  const mutation = trpc.goraAgents.setProjectMode.useMutation({ onSettled: () => void utils.goraAgents.getProjectMode.invalidate({ projectId }) })
  return { mode: mutation.isPending ? mutation.variables.mode : query.data?.mode ?? "off", busy: query.isLoading, set: (mode) => mutation.mutate({ projectId, mode }) }
}

/** Finished work goes into the site by itself (`results.autoApply`). `on` is undefined until the answer is here. */
export function useAutoApply(projectId: string | null): { on: boolean | undefined; busy: boolean; set: (on: boolean) => Promise<void> } {
  const t = useT()
  const utils = trpc.useUtils()
  const id = projectId ?? ""
  const query = trpc.results.autoApply.useQuery({ projectId: id }, { enabled: projectId !== null, retry: false })
  const mutation = trpc.results.setAutoApply.useMutation()
  const set = async (on: boolean) => {
    try {
      await mutation.mutateAsync({ projectId: id, on })
    } catch {
      toast.error(t("chat.preview.results.autoApplyFailed"))
    }
    void utils.results.autoApply.invalidate({ projectId: id })
    void utils.results.list.invalidate({ projectId: id })
    void utils.previewVersion.status.invalidate()
  }
  return { on: query.data?.on, busy: mutation.isPending || query.isLoading, set }
}

/** Private / normal, asked first (the same question wherever it is switched). Resolves true when it changed. */
export function useChangeProjectVisibility(): (project: { id: string; name: string }, visibility: ProjectVisibility) => Promise<boolean> {
  const t = useT()
  const utils = trpc.useUtils()
  return useCallback(async (project, visibility) => {
    const toPrivate = visibility === "private"
    const ok = await confirmDialog({
      title: t(toPrivate ? "macDock.projects.private.makePrivateTitle" : "macDock.projects.private.makeNormalTitle", { name: project.name }),
      description: t(toPrivate ? "macDock.projects.private.makePrivateBody" : "macDock.projects.private.makeNormalBody"),
      confirmText: t(toPrivate ? "macDock.projects.private.makePrivateAction" : "macDock.projects.private.makeNormalAction"),
    })
    if (!ok) return false
    try {
      await utils.client.projects.setVisibility.mutate({ id: project.id, visibility })
      await Promise.all([
        utils.projects.list.invalidate(), utils.projects.get.invalidate({ id: project.id }), utils.projectOrchestrator.overview.invalidate(),
        utils.chats.list.invalidate(), utils.chats.listArchived.invalidate(), utils.projects.missingPaths.invalidate(),
      ])
      toast.success(t(toPrivate ? "macDock.projects.private.madePrivate" : "macDock.projects.private.madeNormal", { name: project.name }))
      return true
    } catch (error) {
      toast.error(t("macDock.projects.private.failed"), { description: error instanceof Error ? error.message : String(error) })
      return false
    }
  }, [utils, t])
}
