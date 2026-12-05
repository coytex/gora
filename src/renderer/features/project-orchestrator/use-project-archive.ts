/**
 * Archiving a project, the one implementation: «Рабочие проекты» and the main sidebar both call it. Archive is a
 * per-profile preference (project-prefs.ts), so the undo is exact: one toast with «Отменить» and one ⌘Z entry
 * (they expire together after 10 s). No confirmation is asked: nothing is stopped or deleted, the project only
 * moves under «Архив».
 */
import { useSetAtom } from "jotai"
import { useCallback } from "react"
import { toast } from "sonner"
import { useT } from "../../lib/i18n"
import { undoStackAtom } from "../agents/atoms"
import { archiveProjectsInBulk, restoreProjectsInBulk } from "./bulk-project-actions"
import { ARCHIVED_PROJECTS_KEY, readIdSet, useIdSet } from "./project-prefs"

export interface ProjectArchive {
  archivedProjectIds: ReadonlySet<string>
  setProjectArchived: (id: string, archived: boolean) => void
  archiveProjects: (ids: readonly string[]) => void
  restoreProjects: (ids: readonly string[]) => void
}

export function useProjectArchive(): ProjectArchive {
  const t = useT()
  const setUndoStack = useSetAtom(undoStackAtom)
  const [archivedProjectIds, setProjectArchived] = useIdSet(ARCHIVED_PROJECTS_KEY)

  const archiveProjects = useCallback((ids: readonly string[]) => {
    archiveProjectsInBulk(ids, {
      isArchived: (id) => readIdSet(ARCHIVED_PROJECTS_KEY).has(id),
      setArchived: setProjectArchived,
      pushUndo: (batch) => {
        const timeoutId = setTimeout(() => {
          setUndoStack((previous) => previous.filter((item) => !(item.type === "projects" && item.timeoutId === timeoutId)))
        }, 10_000)
        setUndoStack((previous) => [...previous, { type: "projects", projectIds: batch, timeoutId }])
        return () => {
          clearTimeout(timeoutId)
          setUndoStack((previous) => previous.filter((item) => !(item.type === "projects" && item.timeoutId === timeoutId)))
        }
      },
      showUndoToast: (count, undo) => {
        toast(count === 1 ? t("macDock.projects.menu.archived") : t("macDock.projects.projectSelection.archived", { count }), {
          duration: 10_000,
          action: { label: t("macDock.projects.menu.undo"), onClick: undo },
        })
      },
    })
  }, [setProjectArchived, setUndoStack, t])

  const restoreProjects = useCallback((ids: readonly string[]) => {
    const restored = restoreProjectsInBulk(ids, { isArchived: (id) => readIdSet(ARCHIVED_PROJECTS_KEY).has(id), setArchived: setProjectArchived })
    if (restored.length > 0) toast.success(t("macDock.projects.projectSelection.restored", { count: restored.length }))
  }, [setProjectArchived, t])

  return { archivedProjectIds, setProjectArchived, archiveProjects, restoreProjects }
}
