import { useEffect, useState } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog"
import { Checkbox } from "../../components/ui/checkbox"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"

export interface DeleteDialogProject {
  id: string
  name: string
  path: string
}

type FolderPlan =
  | { state: "trash" | "outside" | "missing" | "within"; path: string }
  | { state: "refused"; path: string; reason: "root" | "parent" | "symlink" | "not_directory" }

interface PlanLike {
  id: string
  folder: FolderPlan
  worktrees: FolderPlan[]
  busy: { tasks: string[]; chats: string[] }
}

const REFUSAL_KEY = {
  root: "macDock.projects.deleteDialog.note.root",
  parent: "macDock.projects.deleteDialog.note.parent",
  symlink: "macDock.projects.deleteDialog.note.symlink",
  not_directory: "macDock.projects.deleteDialog.note.notDirectory",
} as const

/**
 * The one delete dialog of the Projects sidebar, for one project or a selection: it lists what goes, and
 * «Также удалить папки проектов с диска» (off by default). With the box on it asks the server what would happen
 * to each folder (`projects.deletePlan`, side-effect free) and says it per project: to the Files trash, staying on
 * disk (outside Files, refused), or not deleted at all (tasks or runs going).
 */
export function DeleteProjectsDialog({ projects, onCancel, onConfirm }: {
  /** null: closed */
  projects: DeleteDialogProject[] | null
  onCancel: () => void
  onConfirm: (deleteFolders: boolean) => void
}) {
  const t = useT()
  const open = projects !== null && projects.length > 0
  const [deleteFolders, setDeleteFolders] = useState(false)
  // Every opening starts with the box off
  useEffect(() => { if (open) setDeleteFolders(false) }, [open, projects])
  const ids = (projects ?? []).map((project) => project.id)
  const plan = trpc.projects.deletePlan.useQuery({ ids }, { enabled: open && deleteFolders && ids.length > 0, staleTime: 0, retry: false })
  const plans = new Map(((plan.data ?? []) as PlanLike[]).map((item) => [item.id, item]))

  const notesOf = (id: string): { text: string; warn?: boolean }[] => {
    const item = plans.get(id)
    if (!deleteFolders || !item) return []
    if (item.busy.tasks.length > 0 || item.busy.chats.length > 0) {
      return [{ text: t("macDock.projects.deleteDialog.note.busy", { items: [...item.busy.tasks, ...item.busy.chats].join(", ") }), warn: true }]
    }
    const folder = item.folder
    const notes: { text: string; warn?: boolean }[] = [
      folder.state === "refused"
        ? { text: t(REFUSAL_KEY[folder.reason]), warn: true }
        : folder.state === "outside" ? { text: t("macDock.projects.deleteDialog.note.outside"), warn: true }
        : folder.state === "missing" ? { text: t("macDock.projects.deleteDialog.note.missing") }
        : { text: t("macDock.projects.deleteDialog.note.trash") },
    ]
    const trashed = item.worktrees.filter((worktree) => worktree.state === "trash" || (worktree.state === "within" && folder.state === "trash")).length
    const kept = item.worktrees.filter((worktree) => worktree.state === "outside" || worktree.state === "refused" || (worktree.state === "within" && folder.state !== "trash" && folder.state !== "missing")).length
    if (trashed > 0) notes.push({ text: t("macDock.projects.deleteDialog.note.worktreesTrash", { count: trashed }) })
    if (kept > 0) notes.push({ text: t("macDock.projects.deleteDialog.note.worktreesKept", { count: kept }), warn: true })
    return notes
  }

  const count = projects?.length ?? 0
  const title = count === 1
    ? t("macDock.projects.deleteTitle", { name: projects![0]!.name })
    : t("macDock.projects.deleteDialog.titleMany", { count })

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="mt-2">{t("macDock.projects.deleteDialog.description")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogBody className="space-y-3">
          <ul className="max-h-56 space-y-1.5 overflow-y-auto rounded-md border border-hairline p-2" aria-label={title} data-testid="delete-projects-list">
            {(projects ?? []).map((project) => (
              <li key={project.id} data-project={project.id} className="min-w-0 text-caption">
                <div className="truncate font-medium text-foreground">{project.name}</div>
                <div className="truncate text-meta text-muted-foreground" title={project.path}>{project.path}</div>
                {notesOf(project.id).map((note) => (
                  <div key={note.text} data-note className={cn("text-meta", note.warn ? "text-warning" : "text-muted-foreground")}>{note.text}</div>
                ))}
              </li>
            ))}
          </ul>
          <label className="flex items-start gap-2 rounded-md border border-hairline bg-muted/30 p-2">
            <Checkbox checked={deleteFolders} onCheckedChange={(checked) => setDeleteFolders(checked === true)} className="mt-0.5" aria-label={t("macDock.projects.deleteDialog.folders")} />
            <span className="min-w-0">
              <span className="block text-caption text-foreground">{t("macDock.projects.deleteDialog.folders")}</span>
              <span className="block text-meta text-muted-foreground">
                {deleteFolders ? t("macDock.projects.deleteDialog.foldersOn") : t("macDock.projects.deleteDialog.foldersOff")}
              </span>
              {deleteFolders && plan.isLoading && <span className="block text-meta text-muted-foreground" role="status">{t("macDock.projects.deleteDialog.checking")}</span>}
              {deleteFolders && plan.error && <span className="block text-meta text-negative" role="alert">{t("macDock.projects.deleteDialog.checkFailed", { message: plan.error.message })}</span>}
            </span>
          </label>
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            autoFocus
            // With the box on, the folders go only once the server said what happens to each one
            disabled={deleteFolders && !plan.data}
            onClick={() => onConfirm(deleteFolders)}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90 shadow-none"
          >
            {deleteFolders ? t("macDock.projects.deleteDialog.confirmWithFolders") : t("macDock.projects.deleteDialog.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
