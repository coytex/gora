import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Lock } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Checkbox } from "../../components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog"
import { Input } from "../../components/ui/input"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { isPrivateProject } from "./project-visibility"

/** Above this many other projects the list gets a search field. */
const SEARCH_FROM = 6

/**
 * «Доступ к проектам»: which other projects the agents of one private project may read (default: none).
 * Self-contained: it takes the project id and talks to `projects.list`, `projects.accessGrants`
 * and `projects.setAccessGrants`.
 */
export function PrivateProjectAccessDialog({ projectId, projectName, open, onOpenChange }: {
  projectId: string
  projectName?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useT()
  const utils = trpc.useUtils()
  const list = trpc.projects.list.useQuery(undefined, { enabled: open })
  const grants = trpc.projects.accessGrants.useQuery({ id: projectId }, { enabled: open, staleTime: 0 })
  const save = trpc.projects.setAccessGrants.useMutation()
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [query, setQuery] = useState("")
  const loaded = grants.data !== undefined

  // Every opening starts from what is saved
  useEffect(() => {
    if (!open) return
    setQuery("")
    if (grants.data) setSelected(new Set(grants.data.grantedProjectIds))
  }, [open, grants.data])

  const others = useMemo(
    () => (list.data ?? []).filter(project => project.id !== projectId),
    [list.data, projectId],
  )
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? others.filter(project => project.name.toLowerCase().includes(needle)) : others
  }, [others, query])
  const toggle = (id: string) => setSelected(previous => {
    const next = new Set(previous)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  const submit = async () => {
    try {
      // Only ids that still exist are saved
      const known = new Set(others.map(project => project.id))
      await save.mutateAsync({ id: projectId, grantedProjectIds: [...selected].filter(id => known.has(id)) })
      await utils.projects.accessGrants.invalidate({ id: projectId })
      onOpenChange(false)
    } catch (error) {
      toast.error(t("macDock.projects.access.saveFailed"), { description: error instanceof Error ? error.message : String(error) })
    }
  }

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-sm gap-3">
      <DialogHeader>
        <DialogTitle>{t("macDock.projects.access.title")}</DialogTitle>
        <DialogDescription>{projectName ? `${projectName} · ` : ""}{t("macDock.projects.access.hint")}</DialogDescription>
      </DialogHeader>
      {others.length > SEARCH_FROM && <Input value={query} onChange={event => setQuery(event.target.value)} placeholder={t("macDock.projects.access.search")} aria-label={t("macDock.projects.access.search")} />}
      <div className="-mx-1 max-h-64 overflow-y-auto px-1" role="group" aria-label={t("macDock.projects.access.title")}>
        {!loaded || list.isLoading
          ? <p className="py-3 text-meta text-muted-foreground">{t("common.loading")}</p>
          : others.length === 0
            ? <p className="py-3 text-meta text-muted-foreground">{t("macDock.projects.access.none")}</p>
            : shown.length === 0
              ? <p className="py-3 text-meta text-muted-foreground">{t("macDock.projects.noMatches")}</p>
              : shown.map(project => {
                const checked = selected.has(project.id)
                return <label key={project.id} className={cn("flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-caption transition-colors hover:bg-foreground/5", checked ? "text-foreground" : "text-ink-secondary")}>
                  <Checkbox checked={checked} onCheckedChange={() => toggle(project.id)} className="size-3.5" />
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {isPrivateProject(project) && <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={t("macDock.projects.private.sectionLabel")} />}
                </label>
              })}
      </div>
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-meta tabular-nums text-muted-foreground">{t("macDock.projects.access.count", { count: selected.size })}</span>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button type="button" disabled={!loaded || save.isPending} onClick={() => void submit()}>{t("common.save")}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
}
