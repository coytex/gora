import { useEffect } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { trpc } from "../../lib/trpc"
import { desktopViewAtom, rootViewAtom, selectedAgentChatIdAtom, undoStackAtom } from "../agents/atoms"
import { globalSearchOpenAtom } from "../search/global-search-state"
import { useAgentSubChatStore } from "../agents/stores/sub-chat-store"
import { ARCHIVED_PROJECTS_KEY, toggleId } from "../project-orchestrator/project-prefs"

/**
 * Keys the projects column used to own, now always mounted by the layout:
 * ⌘Z brings back the last archived chat / chats / projects / sub-chat tab (the archive actions of the work projects page
 * push to the same `undoStackAtom`), and ⌘K opens (or closes) the global search.
 */
export function useWorkspaceHotkeys() {
  const [undoStack, setUndoStack] = useAtom(undoStackAtom)
  const setSelectedChatId = useSetAtom(selectedAgentChatIdAtom)
  const utils = trpc.useUtils()
  const restore = trpc.chats.restore.useMutation()

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key !== "z" || undoStack.length === 0) return
      e.preventDefault()
      const last = undoStack[undoStack.length - 1]
      if (!last) return
      clearTimeout(last.timeoutId)
      setUndoStack((prev) => prev.slice(0, -1))
      const refresh = () => {
        void utils.chats.list.invalidate()
        void utils.chats.listArchived.invalidate()
        void utils.projects.list.invalidate()
      }
      if (last.type === "workspace") {
        restore.mutate({ id: last.chatId }, { onSuccess: () => { refresh(); setSelectedChatId(last.chatId) } })
      } else if (last.type === "workspaces") {
        void Promise.allSettled(last.chatIds.map((id) => restore.mutateAsync({ id }))).then(refresh)
      } else if (last.type === "projects") {
        for (const id of last.projectIds) toggleId(ARCHIVED_PROJECTS_KEY, id, false)
      } else if (last.type === "subchat") {
        const store = useAgentSubChatStore.getState()
        store.addToOpenSubChats(last.subChatId)
        store.setActiveSubChat(last.subChatId)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [undoStack, setUndoStack, restore, utils, setSelectedChatId])

  const setSearchOpen = useSetAtom(globalSearchOpenAtom)
  const rootView = useAtomValue(rootViewAtom)
  const desktopView = useAtomValue(desktopViewAtom)
  useEffect(() => {
    if (desktopView === "settings") return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.code !== "KeyK" || e.shiftKey || e.altKey) return
      // In Space the editors keep their own ⌘K (links); the sidebar's search button opens the search from there
      if (rootView === "dashboard" && (e.target as HTMLElement | null)?.closest?.(".cm-editor, [contenteditable=\"true\"]")) return
      e.preventDefault()
      e.stopPropagation()
      setSearchOpen((open) => !open)
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [rootView, desktopView, setSearchOpen])
}
