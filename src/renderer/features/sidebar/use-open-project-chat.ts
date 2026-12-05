import { useCallback, useRef } from "react"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { useDefaultOrchestratorEngine } from "../project-orchestrator/hooks"
import type { WpProject } from "../work-projects/work-projects-model"
import { useOpenChat } from "./use-open-chat"

/**
 * Opens a project: its main chat, in Code. A project is not a page of its own, the main chat is what «open the project»
 * means. A known main chat opens at once (also from another chat of the same project); a project that has none yet gets
 * one first. The sidebar's project rows and the global search both call it.
 */
export function useOpenProjectChat(projects: readonly WpProject[]): (projectId: string) => void {
  const t = useT()
  const utils = trpc.useUtils()
  const ensure = trpc.projectOrchestrator.ensure.useMutation()
  const engine = useDefaultOrchestratorEngine()
  const openChat = useOpenChat()
  const opening = useRef(false)
  return useCallback((projectId: string) => {
    const known = projects.find((wp) => wp.project.id === projectId)?.project.projectChatId
    if (known) { void openChat(known); return }
    if (opening.current) return
    opening.current = true
    void (async () => {
      try {
        const result = await ensure.mutateAsync({ projectId, provider: engine.provider, model: engine.model })
        if (result.created) await utils.projectOrchestrator.overview.invalidate()
        void openChat(result.chatId)
      } catch (error) {
        toast.error(t("macDock.projects.openMainFailed"), { description: error instanceof Error ? error.message : String(error) })
      } finally { opening.current = false }
    })()
  }, [projects, ensure, engine.provider, engine.model, utils, openChat, t])
}
