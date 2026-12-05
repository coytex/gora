import { useCallback, useMemo } from "react"
import { useAtom, useSetAtom } from "jotai"
import { trpc } from "../../lib/trpc"
import { desktopViewAtom, rootViewAtom, selectedAgentChatIdAtom, selectedDraftIdAtom, selectedProjectAtom, showNewChatFormAtom } from "../agents/atoms"
import { toSelectedProject } from "./agents-sidebar"
import { useProjectArchive } from "../project-orchestrator/use-project-archive"
import { useWorkProjectsData } from "../work-projects/use-work-projects-data"
import { useProjectPins } from "../work-projects/project-pins"
import { buildSidebarModel, type SidebarModel } from "./sidebar-model"
import { useOpenChat } from "./use-open-chat"
import { useOpenProjectChat } from "./use-open-project-chat"

export interface SidebarProjects extends SidebarModel {
  openChat: (chatId: string) => void
  openProject: (projectId: string) => void
  newChat: (projectId: string) => void
  /** Pin or unpin a project (kept on the runtime, so every device follows). */
  pinProject: (projectId: string, pinned: boolean) => void
  /** Rename a project; rejects when the runtime refuses. */
  renameProject: (projectId: string, name: string) => Promise<void>
  /** «В архив»: the same action as on «Все проекты» (one toast with «Отменить», one ⌘Z entry). */
  archiveProject: (projectId: string) => void
  /** «Вернуть из архива». */
  restoreProject: (projectId: string) => void
}

/** The main sidebar's projects and the open project's chats, with the actions to open, pin and rename them. */
export function useSidebarProjects(): SidebarProjects {
  const data = useWorkProjectsData()
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const [selectedProject, setSelectedProject] = useAtom(selectedProjectAtom)
  const [selectedDraftId, setSelectedDraftId] = useAtom(selectedDraftIdAtom)
  const [showNewChatForm, setShowNewChatForm] = useAtom(showNewChatFormAtom)
  const setDesktopView = useSetAtom(desktopViewAtom)
  const setRootView = useSetAtom(rootViewAtom)
  const projectList = trpc.projects.list.useQuery()
  const { archivedProjectIds: archived, archiveProjects, restoreProjects } = useProjectArchive()
  const openChat = useOpenChat()
  const openProject = useOpenProjectChat(data.projects)
  const pins = useProjectPins()
  const utils = trpc.useUtils()
  const rename = trpc.projects.rename.useMutation()

  const model = useMemo(() => buildSidebarModel({
    workProjects: data.projects,
    archivedProjectIds: archived,
    selectedChatId,
    fallbackProjectId: selectedDraftId || showNewChatForm ? selectedProject?.id ?? null : null,
    pinnedProjectIds: pins.ids,
  }), [data.projects, archived, selectedChatId, selectedDraftId, showNewChatForm, selectedProject?.id, pins.ids])

  // «Новый чат» in a project: the new-chat form with that project picked (what the old column's project menu did)
  const newChat = useCallback((projectId: string) => {
    const project = projectList.data?.find((item) => item.id === projectId)
    if (project) setSelectedProject(toSelectedProject(project))
    setSelectedChatId(null)
    setSelectedDraftId(null)
    setShowNewChatForm(true)
    setDesktopView(null)
    setRootView("workspace")
  }, [projectList.data, setSelectedProject, setSelectedChatId, setSelectedDraftId, setShowNewChatForm, setDesktopView, setRootView])

  const { mutateAsync: renameAsync } = rename
  const renameProject = useCallback(async (projectId: string, name: string) => {
    await renameAsync({ id: projectId, name })
    await Promise.all([utils.projects.list.invalidate(), utils.projects.get.invalidate({ id: projectId }), utils.projectOrchestrator.overview.invalidate()])
  }, [renameAsync, utils])

  return { ...model, newChat, openChat: (chatId) => void openChat(chatId), openProject, pinProject: pins.setPinned, renameProject, archiveProject: (projectId) => archiveProjects([projectId]), restoreProject: (projectId) => restoreProjects([projectId]) }
}
