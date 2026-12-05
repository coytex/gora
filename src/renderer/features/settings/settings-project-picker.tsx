import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronDown, Plus, Search } from "../../icons/gora"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { ProjectIcon } from "../../components/ui/project-icon"
import { useT } from "../../lib/i18n"
import { CollectionEmpty, CollectionItem } from "./settings-collection"

export type PickerProject = {
  id: string
  name: string
  path?: string | null
  gitOwner?: string | null
  gitRepo?: string | null
  gitProvider?: string | null
  iconAssetId?: string | null
  iconPath?: string | null
  updatedAt?: string | Date | null
}

/**
 * The project switcher of the Projects page: a pill that names the current project and
 * opens a popover with search, the project list and «Новый проект». It replaces the
 * list column, so the project form gets the whole page column.
 *
 * It also serves as an «add a project» control (agent toolsets): no current project, its own label, no «Новый проект»
 * (leave `onCreate` out) and no "/" key (several of them may be on one page).
 */
export function ProjectPicker({ projects, selectedId, onSelect, onCreate, disabled = false, label, placeholder, hotkey = true }: {
  projects: readonly PickerProject[]
  selectedId: string | null
  onSelect: (id: string) => void
  /** Without it the list has no «Новый проект» row. */
  onCreate?: () => void
  disabled?: boolean
  /** The muted word before the name; «Проект» by default. */
  label?: string
  /** Shown when nothing is selected; «Выберите проект» by default, "" for none. */
  placeholder?: string
  /** "/" opens the picker (the Projects page). */
  hotkey?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const selected = projects.find((project) => project.id === selectedId)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return projects
    return projects.filter((p) => p.name.toLowerCase().includes(q) || p.path?.toLowerCase().includes(q) || p.gitRepo?.toLowerCase().includes(q))
  }, [projects, query])

  // Opening starts on the current project; typing starts from the top match.
  useEffect(() => {
    if (!open) { setQuery(""); return }
    setActive(Math.max(0, projects.findIndex((project) => project.id === selectedId)))
  }, [open])
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>("[data-active]")?.scrollIntoView({ block: "nearest" })
  }, [active, open])

  // "/" opens the picker, as it used to focus the list search.
  useEffect(() => {
    if (!hotkey) return
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
      if (!triggerRef.current?.getClientRects().length || triggerRef.current.disabled) return
      e.preventDefault()
      setOpen(true)
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [hotkey])

  const choose = (id: string) => { setOpen(false); onSelect(id) }
  const create = () => { setOpen(false); onCreate?.() }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button ref={triggerRef} type="button" className="settings-project-picker" disabled={disabled} data-testid="settings-project-picker">
          {selected && <ProjectIcon project={selected} className="h-4 w-4" />}
          <span className="settings-project-picker-label">{label ?? t("settingsSystem.worktree.project")}</span>
          {(selected || placeholder !== "") && <span className="settings-project-picker-name" title={selected?.name}>{selected?.name ?? placeholder ?? t("settingsSystem.worktree.selectProject")}</span>}
          <ChevronDown aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} forceDark={false} className="settings-project-popover">
        <label className="settings-collection-search">
          <Search aria-hidden="true" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActive(0) }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(index + 1, filtered.length - 1)) }
              else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(index - 1, 0)) }
              else if (event.key === "Enter") { event.preventDefault(); const hit = filtered[active]; if (hit) choose(hit.id) }
            }}
            placeholder={t("settingsSystem.worktree.searchPlaceholder")}
            aria-label={t("settingsSystem.worktree.search")}
          />
        </label>
        <div ref={listRef} className="settings-project-popover-items">
          {filtered.length === 0
            ? <CollectionEmpty title={t("settingsSystem.worktree.nothingFound")} description={t("settingsSystem.worktree.nothingFoundHint")} />
            : filtered.map((project, index) => (
              <CollectionItem
                key={project.id}
                id={project.id}
                selected={project.id === selectedId}
                data-active={index === active || undefined}
                onSelect={choose}
                onMouseMove={() => setActive(index)}
                leading={<ProjectIcon project={project} className="h-4 w-4" />}
                title={project.name}
                trailing={project.gitOwner && project.gitRepo ? <span className="settings-collection-clamp max-w-[120px] truncate">{project.gitRepo}</span> : undefined}
              />
            ))}
        </div>
        {onCreate && (
          <div className="settings-project-popover-footer">
            <CollectionItem id="new-project" onSelect={create} leading={<Plus aria-hidden="true" />} title={t("settingsSystem.worktree.newProject")} />
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
