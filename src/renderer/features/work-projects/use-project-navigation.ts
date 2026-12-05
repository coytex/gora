/**
 * Moving around from «Рабочие проекты» and the chat switcher: open a chat, open a draft, start a chat in a project.
 * The same steps the old sidebar took (handleChatClick, handleNewChatInProject), so a chat is claimed by one window
 * and the new-chat form starts in the right project.
 */
import { useAtom, useSetAtom } from "jotai"
import { useCallback } from "react"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import {
  desktopViewAtom,
  selectedAgentChatIdAtom,
  selectedDraftIdAtom,
  selectedProjectAtom,
  showNewChatFormAtom,
} from "../agents/atoms"

interface ProjectRef { id: string; name: string; path: string }

export function useProjectNavigation() {
  const t = useT()
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const setSelectedDraftId = useSetAtom(selectedDraftIdAtom)
  const setShowNewChatForm = useSetAtom(showNewChatFormAtom)
  const setDesktopView = useSetAtom(desktopViewAtom)
  const setSelectedProject = useSetAtom(selectedProjectAtom)
  const projects = trpc.projects.list.useQuery()

  /** Prevent opening the same chat in two windows: claim the new chat before releasing the old one. */
  const openChat = useCallback(async (chatId: string) => {
    if (window.desktopApi?.claimChat) {
      const result = await window.desktopApi.claimChat(chatId)
      if (!result.ok) {
        toast.info(t("shell.sidebar.openElsewhere"), { description: t("shell.sidebar.switching"), duration: 3000 })
        await window.desktopApi.focusChatOwner(chatId)
        return
      }
      if (selectedChatId && selectedChatId !== chatId) await window.desktopApi.releaseChat(selectedChatId)
    }
    setSelectedChatId(chatId)
    setShowNewChatForm(false)
    setDesktopView(null)
  }, [selectedChatId, setSelectedChatId, setShowNewChatForm, setDesktopView, t])

  const openDraft = useCallback((draftId: string) => {
    setSelectedChatId(null)
    setSelectedDraftId(draftId)
    setShowNewChatForm(false)
    setDesktopView(null)
  }, [setSelectedChatId, setSelectedDraftId, setShowNewChatForm, setDesktopView])

  const newChatIn = useCallback((project: ProjectRef) => {
    const row = projects.data?.find((item) => item.id === project.id)
    setSelectedProject({
      id: project.id,
      name: project.name,
      path: project.path,
      gitRemoteUrl: row?.gitRemoteUrl ?? null,
      gitProvider: (row?.gitProvider ?? null) as "github" | "gitlab" | "bitbucket" | null,
      gitOwner: row?.gitOwner ?? null,
      gitRepo: row?.gitRepo ?? null,
    })
    setSelectedChatId(null)
    setSelectedDraftId(null)
    setShowNewChatForm(true)
    setDesktopView(null)
  }, [projects.data, setSelectedProject, setSelectedChatId, setSelectedDraftId, setShowNewChatForm, setDesktopView])

  return { openChat, openDraft, newChatIn }
}
