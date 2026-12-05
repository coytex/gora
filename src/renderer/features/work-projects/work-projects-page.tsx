/**
 * «Рабочие проекты»: what the owner sees at the workspace root, after «Все проекты». Projects on the left, one
 * compact row each (mark, name, a quiet state, last activity); the picked project's chats on the right, grouped by
 * what they wait for. No strokes, no shadows: a fill only for hover; the picked row is in full colour with a short
 * bar beside it that slides from row to row on a spring.
 */
import { motion, useReducedMotion } from "motion/react"
import { useAtomValue } from "jotai"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { Archive, ChevronRight, Lock, Pin, Plus, ProjectsIcon, Search } from "../../icons/gora"
import { openNewProjectDialog } from "../../components/new-project-dialog"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { ProjectIcon } from "../../components/ui/project-icon"
import { TrashIcon } from "../../components/ui/icons"
import { cn } from "../../lib/utils"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { selectedProjectAtom } from "../agents/atoms"
import { ArchivePopover } from "../agents/ui/archive-popover"
import { ListRowsSkeleton } from "../agents/ui/chat-messages-skeleton"
import { deleteNewChatDraft, useNewChatDrafts } from "../agents/lib/drafts"
import { EntityActionsButton, EntityContextMenu } from "../dashboard/entity-actions"
import { isPrivateProject } from "../project-orchestrator/project-visibility"
import { UnfoldSidebarButton } from "../sidebar/unfold-sidebar-button"
import { StateLabel } from "./state-label"
import { useProjectActions } from "./use-project-actions"
import { useProjectNavigation } from "./use-project-navigation"
import { useWorkProjectsData } from "./use-work-projects-data"
import { filterCounts, filterProjects, formatAgo, groupChats, listedChats, type ChatState, type ProjectFilter, type WpChat, type WpProject } from "./work-projects-model"

const FILTERS: ProjectFilter[] = ["all", "wait", "work"]
const FILTER_KEY: Record<ProjectFilter, string> = { all: "macDock.workProjects.filterAll", wait: "macDock.workProjects.filterWaiting", work: "macDock.workProjects.filterWorking" }
const GROUPS: { state: ChatState; key: string }[] = [
  { state: "wait", key: "macDock.workProjects.groupWaiting" },
  { state: "work", key: "macDock.workProjects.groupWorking" },
  { state: "idle", key: "macDock.workProjects.groupRest" },
]

const pillSecondary = "h-7 rounded-full border-0 bg-foreground/[.09] px-3 text-caption font-medium text-foreground shadow-none hover:bg-foreground/[.14]"
const pillPrimary = "h-7 rounded-full px-3 text-caption font-medium"

export function WorkProjectsPage() {
  const t = useT()
  const reducedMotion = useReducedMotion()
  const data = useWorkProjectsData()
  const actions = useProjectActions()
  const { openChat, openDraft, newChatIn } = useProjectNavigation()
  const drafts = useNewChatDrafts()
  const lastProject = useAtomValue(selectedProjectAtom)
  const archived = trpc.chats.listArchived.useQuery({})
  const archivedChatCount = archived.data?.length ?? 0
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<ProjectFilter>("all")
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  // The «Архив N» chip: only the archived projects, in a plain list
  const [archiveOnly, setArchiveOnly] = useState(false)
  const [privateOpen, setPrivateOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const searching = query.trim().length > 0

  const visible = useMemo(() => data.projects.filter((wp) => !actions.hiddenProjectIds.has(wp.project.id)), [data.projects, actions.hiddenProjectIds])
  // Searching looks through archived projects too; otherwise they sit under «Архив проектов». Private ones are apart.
  const groups = useMemo(() => {
    const normal = visible.filter((wp) => !isPrivateProject(wp.project))
    return {
      active: searching ? normal : normal.filter((wp) => !actions.archivedProjectIds.has(wp.project.id)),
      archived: searching ? [] : normal.filter((wp) => actions.archivedProjectIds.has(wp.project.id)),
      private: visible.filter((wp) => isPrivateProject(wp.project)),
    }
  }, [visible, searching, actions.archivedProjectIds])
  // Archived normal projects, searching or not (the chip and its count do not depend on the search)
  const archivedAll = useMemo(() => visible.filter((wp) => !isPrivateProject(wp.project) && actions.archivedProjectIds.has(wp.project.id)), [visible, actions.archivedProjectIds])
  const onlyArchived = archiveOnly && archivedAll.length > 0
  // The chip's latch must not outlive its count: once the last archived project is restored, the next archive starts unpressed
  useEffect(() => { if (archivedAll.length === 0 && archiveOnly) setArchiveOnly(false) }, [archivedAll.length, archiveOnly])
  const counts = useMemo(() => filterCounts(groups.active), [groups.active])
  // Pinned projects lead the list (in pin order), as in the sidebar
  const rows = useMemo(() => onlyArchived ? [] : filterProjects(groups.active, filter, query, actions.pinnedProjectIds), [onlyArchived, groups.active, filter, query, actions.pinnedProjectIds])
  const archivedRows = useMemo(() => onlyArchived ? filterProjects(archivedAll, "all", query) : filterProjects(groups.archived, filter, query), [onlyArchived, archivedAll, groups.archived, filter, query])
  const privateRows = useMemo(() => onlyArchived ? [] : filterProjects(groups.private, filter, query), [onlyArchived, groups.private, filter, query])
  const showArchived = (archiveOpen || onlyArchived) && archivedRows.length > 0
  const showPrivate = (privateOpen || searching) && privateRows.length > 0
  const shown = useMemo(() => [...rows, ...(showArchived ? archivedRows : []), ...(showPrivate ? privateRows : [])], [rows, archivedRows, privateRows, showArchived, showPrivate])

  const picked = shown.find((wp) => wp.project.id === pickedId)
    ?? shown.find((wp) => wp.project.id === lastProject?.id)
    ?? shown[0]
    ?? null

  const onListKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const index = shown.findIndex((wp) => wp.project.id === picked?.project.id)
    const next = shown[index + (event.key === "ArrowDown" ? 1 : -1)]
    if (!next) return
    event.preventDefault()
    setPickedId(next.project.id)
    listRef.current?.querySelector<HTMLElement>(`[data-wp-project="${next.project.id}"]`)?.focus()
  }

  if (data.isLoading) return <div className="px-6 py-4"><ListRowsSkeleton rows={6} /></div>
  if (data.error) {
    return (
      <div className="px-6 py-4 text-caption text-muted-foreground" role="alert">
        {t("macDock.projects.loadFailed")} <Button variant="link" size="sm" onClick={data.refetch}>{t("common.retry")}</Button>
      </div>
    )
  }

  const header = (
    <div className="flex h-[52px] flex-none items-center gap-1 pl-[18px] pr-3">
      <UnfoldSidebarButton />
      <h1 className="truncate text-lead font-medium text-foreground">{t("macDock.workProjects.title")}</h1>
      <span className="min-w-0 flex-1" />
      {archivedChatCount > 0 && (
        <ArchivePopover trigger={<Button variant="ghost" className="h-7 gap-1.5 rounded-full px-3 text-caption font-normal text-muted-foreground hover:bg-foreground/5 hover:text-foreground"><Archive className="h-4 w-4" />{t("macDock.workProjects.archive")}</Button>} />
      )}
      <Button variant="ghost" className="h-7 gap-1.5 rounded-full px-3 text-caption font-normal text-muted-foreground hover:bg-foreground/5 hover:text-foreground" onClick={() => openNewProjectDialog()}>
        <Plus className="h-4 w-4" />{t("macDock.projects.newProject")}
      </Button>
    </div>
  )

  if (data.projects.length === 0) {
    return (
      <section className="flex h-full min-h-0 flex-col" aria-label={t("macDock.workProjects.title")}>
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 pb-16 text-center">
          <ProjectsIcon className="h-6 w-6 text-muted-foreground" />
          <h2 className="text-body font-medium">{t("macDock.projects.emptyTitle")}</h2>
          <p className="max-w-sm text-caption text-muted-foreground">{t("macDock.projects.emptyDescription")}</p>
          <Button className={cn(pillPrimary, "mt-2")} onClick={() => openNewProjectDialog()}>{t("macDock.projects.newProject")}</Button>
        </div>
        {actions.dialogs}
      </section>
    )
  }

  const markTransition = reducedMotion ? { duration: 0 } : { type: "spring" as const, stiffness: 380, damping: 28 }
  const projectRow = (wp: WpProject) => {
    const { project } = wp
    const on = project.id === picked?.project.id
    const ago = formatAgo(wp.lastActivity, t)
    return (
      <EntityContextMenu key={project.id} actions={actions.projectActions(wp)}>
        <div className="group relative flex h-[30px] items-center">
          {on && <motion.span layoutId="work-projects-mark" aria-hidden transition={markTransition} className="absolute -left-2.5 top-[9px] h-3 w-0.5 rounded-[1px] bg-foreground" />}
          <button
            type="button"
            data-wp-project={project.id}
            aria-current={on ? "true" : undefined}
            title={project.path}
            onClick={() => setPickedId(project.id)}
            onDoubleClick={() => void actions.openProject(project.id)}
            className={cn("flex h-full min-w-0 flex-1 items-center gap-2.5 text-left text-caption transition-colors duration-150", on ? "text-foreground" : "text-ink-secondary hover:text-foreground")}
          >
            <ProjectIcon project={project} className="h-4 w-4" />
            <span className="min-w-0 truncate">{project.name}</span>
            {actions.pinnedProjectIds.includes(project.id) && <Pin data-wp-pinned="" className="h-3 w-3 shrink-0 text-muted-foreground" aria-label={t("shell.mainSidebar.pinned")} />}
            {actions.missingProjectIds.has(project.id) && <span className="shrink-0 text-meta text-muted-foreground">{actions.missingLabel}</span>}
            <StateLabel state={wp.state} />
            <span className="ml-auto shrink-0 whitespace-nowrap text-meta tabular-nums text-muted-foreground group-hover:hidden group-focus-within:hidden">{ago}</span>
          </button>
          <EntityActionsButton actions={actions.projectActions(wp)} label={t("macDock.projects.projectActions", { name: project.name })} className="hidden size-5 group-hover:inline-flex group-focus-within:inline-flex data-[state=open]:inline-flex" />
        </div>
      </EntityContextMenu>
    )
  }

  const fold = (open: boolean, label: string, count: number, toggle: () => void, icon?: ReactNode) => (
    <button type="button" aria-expanded={open} onClick={toggle} className="mt-3 flex h-7 w-full items-center gap-2 text-left text-meta text-muted-foreground transition-colors duration-150 hover:text-foreground">
      <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-90")} />{icon}<span>{label}</span><span className="ml-auto tabular-nums">{count}</span>
    </button>
  )

  const projectDrafts = picked ? drafts.filter((draft) => draft.project?.id === picked.project.id) : []
  const chatGroups = picked ? groupChats(picked.chats, actions.pinnedChatIds) : null
  const chatRow = (chat: WpChat, wp: WpProject) => {
    const name = chat.name || t("macDock.chatRow.newChat")
    return (
      <EntityContextMenu key={chat.id} actions={actions.chatActions(chat, wp)}>
        <div className="group flex h-[30px] items-center">
          <button type="button" data-wp-chat={chat.id} onClick={() => void openChat(chat.id)} className="flex h-full min-w-0 flex-1 items-center gap-2.5 text-left text-caption text-ink-secondary transition-colors duration-150 hover:text-foreground">
            <span className="min-w-0 truncate">{name}</span>
            <span className="ml-auto shrink-0 whitespace-nowrap text-meta tabular-nums text-muted-foreground group-hover:hidden group-focus-within:hidden">{formatAgo(chat.updatedAt, t)}</span>
          </button>
          <EntityActionsButton actions={actions.chatActions(chat, wp)} label={t("macDock.chatRow.chatActions", { name })} className="hidden size-5 group-hover:inline-flex group-focus-within:inline-flex data-[state=open]:inline-flex" />
        </div>
      </EntityContextMenu>
    )
  }

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={t("macDock.workProjects.title")}>
      {header}
      <div className="gora-wp-split flex min-h-0 flex-1 gap-10 pb-6 pl-[18px] pr-6 pt-1">
        <div className="gora-wp-list flex min-h-0 w-[400px] flex-none flex-col">
          <div className="relative mb-2.5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("macDock.workProjects.searchPlaceholder")}
              aria-label={t("macDock.workProjects.searchPlaceholder")}
              className="h-8 w-full rounded-lg border-0 bg-foreground/5 py-0 pl-8 pr-2 text-caption placeholder:text-muted-foreground hover:bg-foreground/[.07]"
            />
          </div>
          <div className="-ml-2.5 mb-3.5 flex gap-0.5" role="group" aria-label={t("macDock.workProjects.filtersLabel")}>
            {FILTERS.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={!onlyArchived && filter === id}
                onClick={() => { setFilter(id); setArchiveOnly(false) }}
                className={cn("inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-caption transition-colors duration-150", !onlyArchived && filter === id ? "bg-foreground/[.09] text-foreground" : "text-ink-secondary hover:text-foreground")}
              >
                {t(FILTER_KEY[id])} <span className="text-muted-foreground">{id === "all" ? counts.all : counts[id]}</span>
              </button>
            ))}
            {archivedAll.length > 0 && (
              <button
                type="button"
                data-wp-filter="archive"
                aria-pressed={onlyArchived}
                onClick={() => setArchiveOnly((value) => !value)}
                className={cn("inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-caption transition-colors duration-150", onlyArchived ? "bg-foreground/[.09] text-foreground" : "text-ink-secondary hover:text-foreground")}
              >
                {t("macDock.workProjects.filterArchive")} <span className="text-muted-foreground">{archivedAll.length}</span>
              </button>
            )}
          </div>
          <div ref={listRef} onKeyDown={onListKeyDown} className="relative min-h-0 flex-1 overflow-y-auto pl-2.5 scrollbar-thin scrollbar-thumb-muted-foreground/20 scrollbar-track-transparent" role="list" aria-label={t("macDock.workProjects.listLabel")}>
            {rows.length === 0 && archivedRows.length === 0 && privateRows.length === 0
              ? <p className="py-1.5 text-caption text-muted-foreground">{t("macDock.workProjects.noMatches")}</p>
              : rows.length > 0 && <div className="flex flex-col gap-0.5">{rows.map(projectRow)}</div>}
            {archivedRows.length > 0 && !onlyArchived && fold(archiveOpen, t("macDock.projects.archiveToggle"), archivedRows.length, () => setArchiveOpen((value) => !value), <Archive className="h-3.5 w-3.5" />)}
            {showArchived && <div className={cn("flex flex-col gap-0.5", onlyArchived && "mt-0")}>{archivedRows.map(projectRow)}</div>}
            {privateRows.length > 0 && fold(privateOpen || searching, t("macDock.projects.private.sectionLabel"), privateRows.length, () => setPrivateOpen((value) => !value), <Lock className="h-3.5 w-3.5" />)}
            {showPrivate && <div className="flex flex-col gap-0.5">{privateRows.map(projectRow)}</div>}
          </div>
        </div>

        <div className="gora-wp-detail flex min-h-0 min-w-0 max-w-[560px] flex-1 flex-col" aria-live="polite">
          {picked && chatGroups && (
            <>
              <div className="mb-2.5 flex h-8 flex-none items-center gap-2.5">
                <h2 className="min-w-0 truncate text-lead font-medium text-foreground">{picked.project.name}</h2>
                <span className="min-w-0 flex-1" />
                <Button variant="secondary" className={pillSecondary} disabled={actions.opening} onClick={() => void actions.openProject(picked.project.id)}>{t("macDock.workProjects.openProject")}</Button>
                <Button className={pillPrimary} onClick={() => newChatIn(picked.project)}>{t("macDock.workProjects.newChat")}</Button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin scrollbar-thumb-muted-foreground/20 scrollbar-track-transparent">
                {listedChats(picked.chats).length === 0 && projectDrafts.length === 0 && <p className="py-1.5 text-caption text-muted-foreground">{t("macDock.workProjects.noChats")}</p>}
                {GROUPS.map(({ state, key }) => {
                  const chats = chatGroups[state]
                  const own = state === "idle" ? projectDrafts : []
                  if (chats.length === 0 && own.length === 0) return null
                  const first = GROUPS.findIndex((group) => chatGroups[group.state].length > 0 || (group.state === "idle" && projectDrafts.length > 0)) === GROUPS.findIndex((group) => group.state === state)
                  return (
                    <div key={state}>
                      <h3 className={cn("mb-1 flex h-[18px] items-center text-meta font-normal text-muted-foreground", first ? "mt-0" : "mt-4")}>{t(key)}</h3>
                      {chats.map((chat) => chatRow(chat, picked))}
                      {own.map((draft) => (
                        <div key={draft.id} className="group flex h-[30px] items-center">
                          <button type="button" onClick={() => openDraft(draft.id)} className="flex h-full min-w-0 flex-1 items-center text-left text-caption text-ink-secondary transition-colors duration-150 hover:text-foreground">
                            <span className="min-w-0 truncate">{draft.text.trim() ? t("macDock.projects.draftWithText", { text: draft.text.trim().slice(0, 120) }) : t("macDock.projects.draft")}</span>
                          </button>
                          <button type="button" aria-label={t("macDock.projects.deleteDraft")} onClick={() => deleteNewChatDraft(draft.id)} className="hidden size-5 items-center justify-center text-muted-foreground hover:text-foreground group-hover:inline-flex group-focus-within:inline-flex">
                            <TrashIcon className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </div>
      {actions.dialogs}
    </section>
  )
}
