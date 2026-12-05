/**
 * The projects browser: the picker of the new-chat form. Compact tiles (glyph, name, one quiet line) in sections
 * «Закреплённые / Недавние / Все», a search over projects and their chats, state chips, a sort, a roving keyboard
 * cursor over one flat list. No borders, no paths (the path is a tooltip and a menu item), a fill only for hover.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { ChevronDown, ChevronRight, ListFilter, MessageSquare, Lock, Pin, Plus, ProjectsIcon, Search } from "../../icons/gora"
import { openNewProjectDialog } from "../../components/new-project-dialog"
import { Button } from "../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../../components/ui/dropdown-menu"
import { ProjectIcon } from "../../components/ui/project-icon"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { EntityActionsButton, EntityContextMenu } from "../dashboard/entity-actions"
import type { OverviewProject } from "../project-orchestrator/project-rows"
import { useProjectActions } from "./use-project-actions"
import { useWorkProjectsData } from "./use-work-projects-data"
import {
  browserSections, filterCounts, formatAgo, gridCursorMove, listedChats, searchProjects, splitAroundMatch,
  type BrowserFilter, type ProjectHit, type ProjectSort, type WpProject,
} from "./work-projects-model"

const SORT_KEY = "gora.projectsBrowser.sort"
const CHIPS: { id: BrowserFilter; key: string }[] = [
  { id: "all", key: "macDock.workProjects.filterAll" },
  { id: "wait", key: "macDock.workProjects.filterWaiting" },
  { id: "work", key: "macDock.workProjects.filterWorking" },
]

function readSort(): ProjectSort {
  try { return window.localStorage.getItem(SORT_KEY) === "name" ? "name" : "activity" } catch { return "activity" }
}

interface Group { key: string; label: string | null; fold?: { open: boolean; toggle: () => void; icon: ReactNode }; hidden?: boolean; hits: ProjectHit[] }

export interface ProjectsBrowserProps {
  title: string
  onPick: (project: OverviewProject) => void
  autoFocusSearch?: boolean
  /** Extra header buttons, before «Новый проект». */
  headerActions?: ReactNode
  /** The start of the header row (the unfold-sidebar button). */
  headerLead?: ReactNode
}

function Highlight({ text, query }: { text: string; query: string }) {
  const [before, match, after] = splitAroundMatch(text, query)
  if (!match) return <>{text}</>
  return <>{before}<mark className="rounded-[3px] bg-primary/15 text-inherit">{match}</mark>{after}</>
}

export function ProjectsBrowser({ title, onPick, autoFocusSearch, headerActions, headerLead }: ProjectsBrowserProps) {
  const t = useT()
  const data = useWorkProjectsData()
  const actions = useProjectActions()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<BrowserFilter>("all")
  const [sort, setSort] = useState<ProjectSort>(readSort)
  const [privateOpen, setPrivateOpen] = useState(false)
  const [cursorId, setCursorId] = useState<string | null>(null)
  const [searchFocused, setSearchFocused] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const searching = query.trim().length > 0

  const visible = useMemo(() => data.projects.filter((wp) => !actions.hiddenProjectIds.has(wp.project.id)), [data.projects, actions.hiddenProjectIds])
  const sections = useMemo(
    () => browserSections(visible, { filter: filter === "archive" ? "all" : filter, pinnedIds: actions.pinnedProjectIds, archivedIds: actions.archivedProjectIds, sort }),
    [visible, filter, actions.pinnedProjectIds, actions.archivedProjectIds, sort],
  )
  const counts = useMemo(() => filterCounts(visible.filter((wp) => !actions.archivedProjectIds.has(wp.project.id))), [visible, actions.archivedProjectIds])
  const archivedCount = useMemo(() => visible.filter((wp) => actions.archivedProjectIds.has(wp.project.id)).length, [visible, actions.archivedProjectIds])
  // The chip's latch must not outlive its count
  useEffect(() => { if (filter === "archive" && archivedCount === 0) setFilter("all") }, [filter, archivedCount])

  const searchHits = useMemo(() => searchProjects(visible, query), [visible, query])
  const plain = (list: WpProject[]): ProjectHit[] => list.map((wp) => ({ wp, nameMatch: false, hit: null }))

  const groups: Group[] = useMemo(() => {
    if (searching) return [{ key: "found", label: null, hits: searchHits }]
    if (filter === "archive") return [{ key: "archive", label: null, hits: plain(sections.archived) }]
    const foldPrivate: Group = {
      key: "private", label: t("macDock.projects.private.sectionLabel"), hits: plain(sections.private), hidden: !privateOpen,
      fold: { open: privateOpen, toggle: () => setPrivateOpen((value) => !value), icon: <Lock className="h-3.5 w-3.5" /> },
    }
    if (filter !== "all") return [{ key: "flat", label: null, hits: plain([...sections.pinned, ...sections.recent, ...sections.rest]) }, foldPrivate]
    return [
      { key: "pinned", label: t("macDock.projectsBrowser.sectionPinned"), hits: plain(sections.pinned) },
      { key: "recent", label: t("macDock.projectsBrowser.sectionRecent"), hits: plain(sections.recent) },
      { key: "rest", label: t("macDock.projectsBrowser.sectionAll"), hits: plain(sections.rest) },
      foldPrivate,
    ]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, searchHits, filter, sections, privateOpen, t])

  const tiles = useMemo(() => groups.filter((group) => !group.hidden).flatMap((group) => group.hits), [groups])
  const cursorIndex = Math.max(0, tiles.findIndex((hit) => hit.wp.project.id === cursorId))

  const focusTile = (index: number) => {
    const hit = tiles[index]
    if (!hit) return
    setCursorId(hit.wp.project.id)
    bodyRef.current?.querySelector<HTMLElement>(`[data-pb-tile="${CSS.escape(hit.wp.project.id)}"]`)?.focus()
  }
  const columns = () => {
    const grid = bodyRef.current?.querySelector<HTMLElement>("[data-pb-grid]")
    if (!grid) return 1
    const template = window.getComputedStyle(grid).gridTemplateColumns
    const count = template && template !== "none" ? template.trim().split(/\s+/).length : 1
    return count
  }
  const onGridKeyDown = (event: ReactKeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const next = gridCursorMove(event.key, cursorIndex, tiles.length, columns())
    if (next === null) {
      // Up from the first row goes back to the search
      if (event.key === "ArrowUp") { event.preventDefault(); searchRef.current?.focus() }
      return
    }
    event.preventDefault()
    focusTile(next)
  }
  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && tiles.length > 0) { event.preventDefault(); focusTile(0) }
    else if (event.key === "Enter" && tiles[0]) { event.preventDefault(); onPick(tiles[0].wp.project) }
    else if (event.key === "Escape") {
      event.preventDefault()
      if (query) setQuery(""); else event.currentTarget.blur()
    }
  }

  // The search takes the focus once the grid is there (it is not mounted while the projects load)
  const ready = !data.isLoading && !data.error && data.projects.length > 0
  useEffect(() => {
    if (!autoFocusSearch || !ready) return
    // The page can stay mounted while hidden (another view in front). Each time it becomes visible the button that opened it (a
    // sidebar item, the Code toggle) takes the focus back while the route settles, so for about a second and a half the search
    // takes it back, unless the person has pressed anything meanwhile
    let touched = false
    const touch = () => { touched = true }
    window.addEventListener("pointerdown", touch, true)
    window.addEventListener("keydown", touch, true)
    let wasVisible = false
    let until = 0
    const timer = window.setInterval(() => {
      const input = searchRef.current
      const visible = !!input && input.getClientRects().length > 0 && window.getComputedStyle(input).visibility !== "hidden"
      if (visible && !wasVisible) { until = Date.now() + 1500; touched = false }
      wasVisible = visible
      if (!visible || touched || Date.now() > until || !input) return
      if (document.activeElement !== input) input.focus({ preventScroll: true })
    }, 80)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("pointerdown", touch, true)
      window.removeEventListener("keydown", touch, true)
    }
  }, [autoFocusSearch, ready])

  // «/» and Cmd+F focus the search from anywhere outside a text field
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      if ((event.key === "/" && !typing && !event.metaKey && !event.ctrlKey) || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f")) {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const chooseSort = (value: string) => {
    const next: ProjectSort = value === "name" ? "name" : "activity"
    setSort(next)
    try { window.localStorage.setItem(SORT_KEY, next) } catch { /* the sort just is not remembered */ }
  }

  const header = (
    <div className="gora-drag-region flex h-[52px] flex-none items-center gap-1 pl-3 pr-3">
      {headerLead}
      <h1 className="min-w-0 flex-1 truncate pl-2 text-lead font-medium text-foreground">{title}</h1>
      {headerActions}
      <Button variant="ghost" className="h-7 gap-1.5 rounded-full px-3 text-caption font-normal text-muted-foreground hover:bg-foreground/5 hover:text-foreground" onClick={() => openNewProjectDialog()}>
        <Plus className="h-4 w-4" />{t("macDock.projects.newProject")}
      </Button>
    </div>
  )

  if (data.isLoading) {
    return (
      <section className="flex h-full min-h-0 w-full flex-col" aria-label={title} aria-busy="true">
        {header}
        <div className="grid gap-x-2 gap-y-1 px-5 pt-12" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }} data-testid="projects-browser-skeleton">
          {Array.from({ length: 12 }, (_, index) => (
            <div key={index} className="flex h-[52px] items-center gap-[11px] pl-2 pr-2.5">
              <div className="h-8 w-8 flex-none rounded-md bg-foreground/[.07]" />
              <div className="flex flex-1 flex-col gap-1.5"><div className="h-2.5 w-3/4 rounded bg-foreground/[.07]" /><div className="h-2 w-1/2 rounded bg-foreground/5" /></div>
            </div>
          ))}
        </div>
      </section>
    )
  }
  if (data.error) {
    return (
      <section className="flex h-full min-h-0 w-full flex-col" aria-label={title}>
        {header}
        <div className="px-5 py-4 text-caption text-muted-foreground" role="alert">
          {t("macDock.projects.loadFailed")} <Button variant="link" size="sm" onClick={data.refetch}>{t("common.retry")}</Button>
        </div>
      </section>
    )
  }
  if (data.projects.length === 0) {
    return (
      <section className="flex h-full min-h-0 w-full flex-col" aria-label={title}>
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 pb-16 text-center">
          <ProjectsIcon className="h-6 w-6 text-muted-foreground" />
          <h2 className="text-body font-medium">{t("macDock.projects.emptyTitle")}</h2>
          <p className="max-w-sm text-caption text-muted-foreground">{t("macDock.projects.emptyDescription")}</p>
          <Button className="mt-2 h-7 rounded-full px-3 text-caption font-medium" onClick={() => openNewProjectDialog()}>{t("macDock.projects.newProject")}</Button>
        </div>
        {actions.dialogs}
      </section>
    )
  }

  const tile = ({ wp, hit }: ProjectHit, index: number) => {
    const { project } = wp
    const pinned = actions.pinnedProjectIds.includes(project.id)
    const isCursor = index === cursorIndex
    const ago = formatAgo(wp.lastActivity, t)
    const chats = listedChats(wp.chats).length
    const menu = actions.projectActions(wp)
    const pinAction = menu.find((action) => action.id === "pin")
    return (
      <EntityContextMenu key={project.id} actions={menu}>
        <div role="listitem" aria-current={isCursor ? "true" : undefined} className="group relative">
          <button
            type="button"
            data-pb-tile={project.id}
            tabIndex={isCursor ? 0 : -1}
            title={project.path}
            onClick={() => onPick(project)}
            onFocus={() => setCursorId(project.id)}
            className="flex h-[52px] w-full items-center gap-[11px] rounded-lg pl-2 pr-2.5 text-left transition-colors duration-150 hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1.5px_hsl(var(--ring)/.55)]"
          >
            <span className="relative flex h-8 w-8 flex-none">
              <ProjectIcon project={project} className="h-8 w-8" />
              {wp.state !== "idle" && <i aria-hidden className={cn("absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-panel", wp.state === "wait" ? "bg-wait" : "bg-primary")} />}
            </span>
            <span className="flex min-w-0 flex-1 flex-col group-focus-within:[mask-image:linear-gradient(to_right,#000_calc(100%_-_84px),transparent_calc(100%_-_62px))] group-hover:[mask-image:linear-gradient(to_right,#000_calc(100%_-_84px),transparent_calc(100%_-_62px))]">
              <span className="flex min-w-0 items-center gap-1 text-caption font-medium text-foreground">
                <span className="truncate"><Highlight text={project.name} query={searching ? query : ""} /></span>
                {pinned && <Pin className="h-3 w-3 flex-none text-muted-foreground" aria-label={t("shell.mainSidebar.pinned")} />}
                {project.visibility === "private" && <Lock className="h-3 w-3 flex-none text-muted-foreground" />}
                {actions.missingProjectIds.has(project.id) && <span className="flex-none text-meta font-normal text-muted-foreground">{actions.missingLabel}</span>}
              </span>
              <span className="flex min-w-0 items-center whitespace-nowrap text-meta tabular-nums text-muted-foreground">
                {hit ? (
                  <span className="flex min-w-0 items-center gap-1"><MessageSquare aria-label={t("macDock.projectsBrowser.chatHit")} className="h-3 w-3 flex-none" /><span className="truncate"><Highlight text={hit} query={query} /></span></span>
                ) : wp.state === "wait" ? (
                  <><span className="flex-none text-warning">{t("macDock.workProjects.stateWaiting")}</span>{ago && <span className="flex-none">{" · "}{ago}</span>}</>
                ) : wp.state === "work" ? (
                  <><span className="flex-none">{t("macDock.projectsBrowser.stateWorkingShort")}</span>{ago && <span className="flex-none">{" · "}{ago}</span>}</>
                ) : (
                  <><span className="truncate">{t("macDock.projectsBrowser.chatsCount", { count: chats })}</span>{ago && <span className="flex-none">{" · "}{ago}</span>}</>
                )}
              </span>
            </span>
          </button>
          <div className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-md bg-raised p-0.5 group-hover:flex group-focus-within:flex">
            {pinAction && (
              <button
                type="button"
                tabIndex={-1}
                aria-pressed={pinned}
                aria-label={pinAction.label as string}
                title={pinAction.label as string}
                onClick={() => pinAction.onSelect?.()}
                className={cn("inline-flex size-6 items-center justify-center rounded-md transition-colors duration-150 hover:bg-foreground/[.08] hover:text-foreground", pinned ? "text-foreground" : "text-muted-foreground")}
              >
                <Pin className="h-4 w-4" />
              </button>
            )}
            <EntityActionsButton actions={menu} label={t("macDock.projects.projectActions", { name: project.name })} className="size-6" />
          </div>
        </div>
      </EntityContextMenu>
    )
  }

  let offset = 0
  const emptyFilterText = filter === "wait" ? t("macDock.projectsBrowser.noneWaiting") : filter === "work" ? t("macDock.projectsBrowser.noneWorking") : t("macDock.workProjects.noMatches")
  const nothing = tiles.length === 0 && !groups.some((group) => group.fold && group.hits.length > 0)

  return (
    <section className="flex h-full min-h-0 w-full flex-col" aria-label={title}>
      {header}
      <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 px-5 pb-3">
        <div className="relative w-[280px] max-w-full">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus={autoFocusSearch}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder={t("macDock.workProjects.searchPlaceholder")}
            aria-label={t("macDock.workProjects.searchPlaceholder")}
            className="h-8 w-full rounded-lg border-0 bg-foreground/5 py-0 pl-8 pr-9 text-caption text-foreground outline-none placeholder:text-muted-foreground hover:bg-foreground/[.07] focus:bg-panel focus:ring-[1.5px] focus:ring-ring/70"
          />
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded bg-foreground/[.07] px-1 text-meta text-muted-foreground">{searchFocused ? "esc" : "/"}</kbd>
        </div>
        <div className="flex gap-0.5" role="group" aria-label={t("macDock.workProjects.filtersLabel")}>
          {CHIPS.map(({ id, key }) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cn("inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-caption transition-colors duration-150", filter === id ? "bg-foreground/[.09] text-foreground" : "text-ink-secondary hover:text-foreground")}
            >
              {t(key)} {(() => { const n = id === "all" ? counts.all : id === "wait" ? counts.wait : counts.work; return <span className={cn("tabular-nums", n === 0 ? "text-muted-foreground/50" : "text-muted-foreground")}>{n}</span> })()}
            </button>
          ))}
          {archivedCount > 0 && (
            <button
              type="button"
              aria-pressed={filter === "archive"}
              onClick={() => setFilter((value) => (value === "archive" ? "all" : "archive"))}
              className={cn("inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-caption transition-colors duration-150", filter === "archive" ? "bg-foreground/[.09] text-foreground" : "text-ink-secondary hover:text-foreground")}
            >
              {t("macDock.workProjects.filterArchive")} <span className="tabular-nums text-muted-foreground">{archivedCount}</span>
            </button>
          )}
        </div>
        <span className="min-w-0 flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="h-7 gap-1.5 rounded-full px-2.5 text-caption font-normal text-muted-foreground hover:bg-foreground/5 hover:text-foreground" aria-label={t("macDock.projectsBrowser.sortLabel")}>
              <ListFilter className="h-4 w-4" />{t(sort === "name" ? "macDock.projectsBrowser.sortName" : "macDock.projectsBrowser.sortActivity")}<ChevronDown className="-ml-0.5 h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup value={sort} onValueChange={chooseSort}>
              <DropdownMenuRadioItem value="activity">{t("macDock.projectsBrowser.sortActivity")}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="name">{t("macDock.projectsBrowser.sortName")}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div ref={bodyRef} onKeyDown={onGridKeyDown} className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 scrollbar-thin scrollbar-thumb-muted-foreground/20 scrollbar-track-transparent" data-testid="new-chat-project-choices">
        {searching && searchHits.length === 0 ? (
          <div className="flex flex-col items-center gap-1 pt-16 text-center">
            <Search className="mb-1 h-5 w-5 text-muted-foreground" />
            <p className="text-body font-medium">{t("macDock.workProjects.noMatches")}</p>
            <p className="text-caption text-muted-foreground">{t("macDock.projectsBrowser.noMatchFor", { query: query.trim() })}</p>
            <Button variant="link" size="sm" onClick={() => openNewProjectDialog()}>{t("macDock.projectsBrowser.createNamed", { name: query.trim() })}</Button>
          </div>
        ) : nothing ? (
          <p className="pt-2 text-caption text-muted-foreground">{emptyFilterText}</p>
        ) : groups.map((group) => {
          if (group.hits.length === 0) return null
          const start = offset
          if (!group.hidden) offset += group.hits.length
          const label = searching
            ? (
              <div className="mt-0.5 flex h-7 items-center text-meta text-muted-foreground">
                <span className="tabular-nums">{t("macDock.projectsBrowser.found", { count: group.hits.length })}</span>
                <span className="ml-auto">{t("macDock.projectsBrowser.keysHint")}</span>
              </div>
            )
            : group.fold
              ? (
                <button type="button" aria-expanded={group.fold.open} onClick={group.fold.toggle} className="mt-2.5 flex h-7 items-center gap-1.5 text-left text-meta text-muted-foreground transition-colors duration-150 hover:text-foreground">
                  <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", group.fold.open && "rotate-90")} />{group.fold.icon}<span>{group.label}</span><span className="tabular-nums">{group.hits.length}</span>
                </button>
              )
              : group.label && <div className="mt-2.5 flex h-7 items-center text-meta text-muted-foreground">{group.label} <span className="ml-1.5 tabular-nums">{group.hits.length}</span></div>
          return (
            <div key={group.key}>
              {label}
              {!group.hidden && (
                <div role="list" data-pb-grid className="grid gap-x-2 gap-y-1" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
                  {group.hits.map((hit, index) => tile(hit, start + index))}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {actions.dialogs}
    </section>
  )
}
