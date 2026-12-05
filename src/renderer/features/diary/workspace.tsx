import "./workspace.css"
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { useGuardedSetSection, useSectionOn } from "../modules/modules-state"
import { Sparkles, FileVideo, History, PanelRightClose, Pin, BookOpen, ChevronLeft, ChevronRight, Code, Download, FileText, FolderOpen, FolderPlus, Plus, Search, Star, Trash2, Upload, X, MoreHorizontal, FolderInput, Pencil, EyeOff, ArrowLeft } from "../../icons/gora"
import { toast } from "sonner"
import { SpacesExplorer } from "../../icons/gora"
import { UnfoldSidebarButton } from "../sidebar/unfold-sidebar-button"
import { NavigationButtons } from "../layout/dashboard-navigation"
import { Button } from "../../components/ui/button"
import { IconAction } from "../../components/ui/icon-action"
import { Input } from "../../components/ui/input"
import { Kbd } from "../../components/ui/kbd"
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuCheckboxItem } from "../../components/ui/dropdown-menu"
import { resolveWorkspaceDestination, tabCloseTargets, tabsAfterClose, createTabCloseBatch, type TabCloseMode } from "./workspace-navigation"
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "../../components/ui/context-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select"
import { Switch } from "../../components/ui/switch"
import { confirmDialog, usePrompt } from "../../components/ui/confirm-dialog"
import { deleteWithUndo } from "../../components/ui/undo-toast"
import { EntityActionsButton, EntityContextMenu, type EntityAction } from "../dashboard/entity-actions"
import { restoreEntryFromTrash } from "./trash-restore"
import { documentExplorerOpenAtom, documentLocationAtom, documentNavigationRequestAtom, documentLocationView, readDocumentLocation, sameDocumentLocation, type DocumentLocation } from "./navigation-state"
import { trpc, trpcClient } from "../../lib/trpc"
import { profileStorage } from "../../lib/profile-storage"
import { getProfileKey } from "../../lib/runtime-target"
import { cn } from "../../lib/utils"
import { translate, useT } from "../../lib/i18n"
import { useLifeChanged } from "../life/use-life-changed"
import { usePhoneShell } from "../mobile-shell/viewport"
import { phoneNav } from "../mobile-shell/phone/phone-nav"
import { phonePageActionsAtom } from "./phone-page-actions"
import { MoodWidget } from "../life/components/mood-widget"
import { YouTubePlayer, findYouTubeLinks } from "../life/components/youtube-player"
import { MediaAttachments, parseDiaryAttachments } from "../life/components/media-attachments"
import { DocumentController, type DocumentValue, type DocumentState } from "./document-controller"
import { MarkdownEditor, type EditorMode } from "./markdown-editor"
import { markdownHeadings, markdownLinks } from "./markdown-navigation"
import { Modal, SpaceSettings, FolderSettings, Trash, undoFolderDeletion, undoSpaceDeletion } from "./space-management"
import { DocumentChat, DOCK_DEFAULT_WIDTH, DOCK_MAX_WIDTH, DOCK_MIN_WIDTH } from "./document-chat"
import { documentChatSessions } from "./document-chat-session"
import { SpacesIcon } from "./spaces-icons"
import { FolderMark, SpaceGlyph } from "./space-glyph"
import { DeleteSpaceDialog, NewSpaceDialog } from "./space-dialogs"
import { SpaceHome } from "./space-home"
import { PageComments } from "./page-comments"
import { PageHierarchy } from "./page-hierarchy"
import { HistoryPreview } from "./history-preview"
import { VideoDiaryRecorder } from "./video-diary-recorder"
import type { MarkdownSelection } from "./editor-commands"
import type { DocumentContext } from "../../../shared/document-context"

type Entry = NonNullable<Awaited<ReturnType<typeof trpcClient.diary.entriesGet.query>>>
type Folder = Awaited<ReturnType<typeof trpcClient.diary.foldersList.query>>[number]
type EntrySummary = Awaited<ReturnType<typeof trpcClient.diary.entriesList.query>>[number]
import { documentControllers as controllers, registerDocumentController, unregisterDocumentController } from "./document-lifecycle"
const documentScroll = new Map<string, number>()
// Controllers are keyed by runtime profile + draft scope + entry: a server
// profile's document never reuses the local profile's controller (S10).
const controllerKey = (scope: string, id: string) => `${getProfileKey()}:${scope}:${id}`
const cachedControllerFor = (scope: string | undefined, id: string) => scope ? controllers.get(controllerKey(scope, id)) : undefined
const values = (entry: Entry): DocumentValue => ({ id: entry.id, title: entry.title, contentMarkdown: entry.contentMarkdown ?? entry.content, revision: entry.revision, legacyConflict: entry.legacyConflict, alternativeContent: entry.alternativeContent })

async function controllerFor(entry: Entry) {
  const scope = await trpcClient.diary.draftScope.query()
  const key = controllerKey(scope, entry.id)
  const guard = async () => { if (await trpcClient.diary.draftScope.query() !== scope) throw new Error(translate("notesSpaces.workspace.profileChangedDraft")) }
  let controller = controllers.get(key)
  if (!controller) {
    let draftVersion = Date.now()
    controller = new DocumentController(values(entry), {
      save: async input => {
        await guard()
        const row = await trpcClient.diary.entriesUpdate.mutate(input).catch(async error => { if (String(error).includes("CONFLICT")) { const fresh = await trpcClient.diary.entriesGet.query({ id: entry.id }); if (fresh) controller?.receive(values(fresh)) } throw error })
        if (!row) throw new Error(translate("notesSpaces.workspace.entryNotFound"))
        return row
      },
      recover: async () => { const draft = await trpcClient.diary.draftGet.query({ entryId: entry.id }); return draft ? { ...draft, title: draft.title ?? entry.title } : null },
      persistDraft: async draft => { await guard(); return trpcClient.diary.draftSave.mutate({ ...draft, entryId: entry.id, version: ++draftVersion }) },
      clearDraft: async () => { await guard(); return trpcClient.diary.draftDelete.mutate({ entryId: entry.id, version: draftVersion }) },
    })
    registerDocumentController(key, controller)
    await controller.hydrate()
  } else controller.receive(values(entry))
  return controller
}

// Tabs, active page, view, space and folder are persisted per runtime profile
// through profileStorage (server-runtime S10); legacy `diary:*` keys migrate once.
function readTabs(): string[] { try { const a = JSON.parse(profileStorage.getItem("diary:tabs") ?? "[]"); return Array.isArray(a) ? a.filter(x => typeof x === "string").slice(0, 20) : [] } catch { return [] } }
export function DiaryWorkspace() {
  const t = useT()
  // On a phone the page tree is the Пространства tab and the page is a full screen of its own: this workspace shows the page only
  const phone = usePhoneShell()
  const phonePageActions = useAtomValue(phonePageActionsAtom)
  useLifeChanged(["diary"])
  const utils = trpc.useUtils()
  const profile = trpc.diary.draftScope.useQuery(undefined, { staleTime: 30000 })
  const cachedController = (id: string) => cachedControllerFor(profile.data, id)
  const workspaceRoot = useRef<HTMLDivElement>(null)
  const dockFullRef = useRef(false)
  const [spaceId, setSpaceId] = useState(() => profileStorage.getItem("diary:space") ?? "diary-default")
  const [folderId, setFolderId] = useState<string | null>(() => readDocumentLocation().folderId)
  const [tabs, setTabs] = useState<string[]>(readTabs)
  const [activeId, setActiveId] = useState<string | null>(() => readDocumentLocation().entryId)
  const tabState = useRef({ tabs, activeId, scope: profile.data })
  tabState.current = { tabs, activeId, scope: profile.data }
  const closeBatch = useRef(createTabCloseBatch())
  const [closingTabs, setClosingTabs] = useState(false)
  const [workspaceView, setWorkspaceView] = useState<NonNullable<DocumentLocation["view"]>>(() => documentLocationView(readDocumentLocation()))
  const [browsePending, setBrowsePending] = useState(false)
  const [navigationPending, setNavigationPending] = useState(false)
  const publishLocation = useSetAtom(documentLocationAtom)
  const setDashboardSection = useGuardedSetSection()
  const filesOn = useSectionOn("files")
  const [navigationRequest, setNavigationRequest] = useAtom(documentNavigationRequestAtom)
  const restoringLocation = useRef<DocumentLocation | null>(null)
  const [focusTitleId, setFocusTitleId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [moveEntry, setMoveEntry] = useState<EntrySummary | null>(null)
  const prompt = usePrompt()
  const navigationGeneration = useRef(0)
  const [search, setSearch] = useState("")
  const searchInput = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [offset, setOffset] = useState(0)
  const [navWidth, setNavWidth] = useState(() => storedWidth("diary:navWidth", 212, 184, 300))
  const [pagesWidth, setPagesWidth] = useState(() => storedWidth("diary:pagesWidth", 248, 210, 360))
  const [explorerOpen, setSidebar] = useAtom(documentExplorerOpenAtom)
  const sidebar = explorerOpen && !phone
  const [outline, setOutline] = useState(false), [chat, setChat] = useState(workspaceView === "editor" && !phone)
  const [requestedChatId, setRequestedChatId] = useState<string | null>(null)
  const [visibleChatId, setVisibleChatId] = useState<string | undefined>()
  // The chat dock sits beside the page. Its width is the owner's (stored per profile); on a narrow canvas it takes the whole canvas
  // and the page is one click away without the dock ever closing.
  const [dockWidth, setDockWidth] = useState(() => { const v = Number(profileStorage.getItem("diary:dockWidth")); return v ? Math.max(DOCK_MIN_WIDTH, Math.min(DOCK_MAX_WIDTH, v)) : DOCK_DEFAULT_WIDTH })
  const [size, setSize] = useState({ root: 0, body: 0 })
  const bodyRef = useRef<HTMLDivElement>(null)
  const [dockPage, setDockPage] = useState(false)
  const [pageAttached, setPageAttached] = useState(true)
  const [overviewSpace, setOverviewSpace] = useState<string | null>(() => profileStorage.getItem("diary:chat-space"))
  const [newSpaceOpen, setNewSpaceOpen] = useState(false)
  const [deleteSpaceFor, setDeleteSpaceFor] = useState<{ id: string; name: string } | null>(null)
  const [chatDraftRequest, setChatDraftRequest] = useState<{ id: string; text: string } | null>(null)
  const [mode, setMode] = useState<EditorMode>("live"), [wide, setWide] = useState(false)
  const [dialog, setDialog] = useState<{ title: string; value?: string; submit: (text: string) => Promise<unknown> } | null>(null)
  const [quickOpen, setQuickOpen] = useState(false)
  const [spaceSettings, setSpaceSettings] = useState(false), [trash, setTrash] = useState(false)
  const [settingsSpaceId, setSettingsSpaceId] = useState<string | null>(null)
  const [videoDiarySpace, setVideoDiarySpace] = useState<string | null>(null)
  const [folderSettings, setFolderSettings] = useState<Folder | null>(null)
  const [proposal, setProposal] = useState<{ entryId: string; proposedMarkdown: string; comparisonOnly?: boolean } | null>(null)
  const [controller, setController] = useState<DocumentController | null>(null)
  const activeController = useRef<DocumentController | null>(null); activeController.current = controller
  const spaces = trpc.diary.spacesList.useQuery()
  const folders = trpc.diary.foldersList.useQuery()
  const list = trpc.diary.entriesList.useQuery({ spaceId: query || spaceId === "*" ? undefined : spaceId, folderId: query ? null : folderId, search: query, includeHidden: spaceId === "*" || !!query, offset, limit: 100 }, { enabled: workspaceView === "editor" })
  const entryQuery = trpc.diary.entriesGet.useQuery({ id: activeId ?? "" }, { enabled: !!activeId })
  const entry = entryQuery.data?.id === activeId ? entryQuery.data : null
  const destination = resolveWorkspaceDestination({ spaceId, folderId: workspaceView === "editor" ? folderId : null, folders: folders.data ?? [] })
  const currentSpace = spaces.data?.find(s => s.id === destination.spaceId)
  // The chat belongs to the selected space; in «Обзор» (no space) it writes to the space the owner picked on its chip.
  const overview = spaceId === "*"
  const dockSpaceId = overview ? (spaces.data?.some(s => s.id === overviewSpace) ? overviewSpace! : entry?.spaceId ?? destination.spaceId) : destination.spaceId
  const chatSpace = spaces.data?.find(s => s.id === dockSpaceId)
  useEffect(() => { setPageAttached(true) }, [activeId])
  useEffect(() => {
    const root = workspaceRoot.current, body = bodyRef.current
    if (!root || !body) return
    const measure = () => setSize(previous => previous.root === root.clientWidth && previous.body === body.clientWidth ? previous : { root: root.clientWidth, body: body.clientWidth })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root); observer.observe(body)
    return () => observer.disconnect()
  }, [])
  useSyncExternalStore(documentChatSessions.subscribe, documentChatSessions.getSnapshot, documentChatSessions.getSnapshot)
  useEffect(() => { const t = setTimeout(() => { setQuery(search); setOffset(0) }, 200); return () => clearTimeout(t) }, [search])
  useEffect(() => { profileStorage.setItem("diary:tabs", JSON.stringify(tabs)); profileStorage.setItem("diary:active", activeId ?? "") }, [tabs, activeId])
  useEffect(() => { profileStorage.setItem("diary:view", workspaceView) }, [workspaceView])
  useEffect(() => {
    if (!activeId || !profile.data || workspaceView !== "editor") return
    void trpcClient.spaceLibrary.visit.mutate({ entryId: activeId }).then(() => utils.spaceLibrary.overview.invalidate()).catch(() => {})
  }, [activeId, profile.data, workspaceView, utils])
  useEffect(() => { profileStorage.setItem("diary:space", spaceId); profileStorage.setItem("diary:folder", folderId ?? ""); setOffset(0) }, [spaceId, folderId])
  useEffect(() => {
    if (!entry || entry.id !== activeId) { setController(null); return }
    let cancelled = false
    void controllerFor(entry).then(c => { if (!cancelled) setController(c) }).catch(e => toast.error(String(e)))
    return () => { cancelled = true }
  }, [entry, activeId])
  const open = useCallback((id: string, reveal = true) => {
    const generation = ++navigationGeneration.current
    restoringLocation.current = null
    setNavigationPending(reveal)
    setRequestedChatId(null); setChatDraftRequest(null)
    void activeController.current?.flush().catch(() => {})
    tabState.current = { ...tabState.current, tabs: tabState.current.tabs.includes(id) ? tabState.current.tabs : [...tabState.current.tabs, id], activeId: id }
    setWorkspaceView("editor"); setTabs(v => v.includes(id) ? v : [...v, id]); setActiveId(id); setQuickOpen(false); setBrowsePending(false)
    if (reveal) void trpcClient.diary.entriesGet.query({ id }).then(row => {
      if (!row || generation !== navigationGeneration.current) return
      setSpaceId(row.spaceId); setFolderId(row.folderId); setSearch(""); setQuery(""); setOffset(0)
    }).catch(e => toast.error(String(e))).finally(() => { if (generation === navigationGeneration.current) setNavigationPending(false) })
  }, [])
  useEffect(() => {
    if (!navigationRequest) return
    navigationGeneration.current++
    restoringLocation.current = navigationRequest
    void activeController.current?.flush().catch(() => {})
    setSpaceId(navigationRequest.spaceId); setFolderId(navigationRequest.folderId); setActiveId(navigationRequest.entryId)
    setRequestedChatId(null); setChatDraftRequest(null)
    setWorkspaceView(documentLocationView(navigationRequest))
    if (navigationRequest.entryId) setTabs(v => v.includes(navigationRequest.entryId!) ? v : [...v, navigationRequest.entryId!])
    setSearch(""); setQuery(""); setOffset(0); setQuickOpen(false)
    setBrowsePending(false); setNavigationPending(false); setNavigationRequest(null)
  }, [navigationRequest, setNavigationRequest])
  useEffect(() => {
    if (navigationPending || browsePending) return
    const location = { spaceId, folderId: workspaceView === "editor" ? folderId : null, entryId: workspaceView === "editor" ? activeId : null, view: workspaceView }
    if (restoringLocation.current && !sameDocumentLocation(restoringLocation.current, location)) return
    restoringLocation.current = null
    publishLocation(previous => sameDocumentLocation(previous, location) ? previous : location)
  }, [spaceId, folderId, activeId, workspaceView, navigationPending, browsePending, publishLocation])
  const revealDocument = useCallback((id: string, reveal = true) => {
    open(id, reveal)
    // Opening a page never closes the dock; on a narrow canvas it shows the page instead.
    if (dockFullRef.current) setDockPage(true)
  }, [open])
  useEffect(() => {
    if (!browsePending || !list.isSuccess) return
    setBrowsePending(false)
    if (list.data[0]) open(list.data[0].id, false)
  }, [browsePending, list.data, list.isSuccess, open])
  const browse = (nextSpace: string, nextFolder: string | null) => {
    navigationGeneration.current++
    restoringLocation.current = null; setNavigationPending(false)
    void activeController.current?.flush().catch(() => {})
    setActiveId(null); setController(null); setSpaceId(nextSpace); setFolderId(nextFolder)
    setRequestedChatId(null); setChatDraftRequest(null)
    setWorkspaceView("editor")
    setSearch(""); setQuery(""); setOffset(0); setBrowsePending(true)
  }
  useEffect(() => {
    if (!folders.isSuccess || !spaces.isSuccess) return
    if (spaceId !== "*" && !spaces.data.some(s => s.id === spaceId)) { browse("diary-default", null); return }
    const selectedFolder = folders.data.find(f => f.id === folderId)
    if (folderId && !selectedFolder) browse(spaceId, null)
    else if (selectedFolder && spaceId !== "*" && selectedFolder.spaceId !== spaceId) browse(selectedFolder.spaceId, selectedFolder.id)
  }, [folders.data, spaces.data, folderId, spaceId])
  const closeTabs = async (ids: readonly string[], activateId?: string | null) => {
    if (closeBatch.current.pending || !ids.length) return
    const scope = profile.data
    if (!scope) throw new Error(t("notesSpaces.workspace.profileLoading"))
    setClosingTabs(true)
    try {
      await closeBatch.current.run(ids, async id => {
        await cachedControllerFor(scope, id)?.flush()
      }, closed => {
        const current = tabState.current
        if (current.scope !== scope) return
        const next = tabsAfterClose(current.tabs, closed, current.activeId)
        if (activateId && next.tabs.includes(activateId)) next.activeId = activateId
        tabState.current = { ...current, ...next }
        setTabs(next.tabs)
        if (next.activeId === current.activeId) return
        if (next.activeId) open(next.activeId)
        else {
          navigationGeneration.current++; restoringLocation.current = null
          setNavigationPending(false); setBrowsePending(false)
          setActiveId(null); setController(null); setWorkspaceView("all"); setFolderId(null)
        }
      }, id => tabState.current.scope === scope && !!cachedControllerFor(scope, id)?.getSnapshot().dirty)
    } finally { setClosingTabs(false) }
  }
  const closeByMode = (anchor: string | null, mode: TabCloseMode) => {
    const ids = tabCloseTargets(tabState.current.tabs, anchor, mode)
    void closeTabs(ids, mode === "others" ? anchor : undefined).catch(error => toast.error(t("notesSpaces.workspace.closeTabsFailed", { error: String(error) })))
  }
  const closeTab = (id: string) => closeTabs([id])
  const exportTab = async (id: string) => {
    const scope = profile.data
    await cachedController(id)?.flush()
    if (!scope || tabState.current.scope !== scope) throw new Error(t("notesSpaces.workspace.profileChanged"))
    await trpcClient.diary.markdownExport.mutate({ entryId: id })
  }
  useEffect(() => {
    const handler = (e: Event) => { const id = (e as CustomEvent<string>).detail; if (id) revealDocument(id) }
    const keys = (e: KeyboardEvent) => {
      if (!workspaceRoot.current?.getClientRects().length || e.defaultPrevented || (e.target as HTMLElement)?.closest('[role="dialog"], [role="alertdialog"]')) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") { e.preventDefault(); e.stopImmediatePropagation(); setQuickOpen(v => !v) }
      if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === "e" || e.code === "KeyE") && !(e.target as HTMLElement)?.closest(".diary-document-page, textarea, input")) { e.preventDefault(); e.stopImmediatePropagation(); setMode(v => v === "read" ? "live" : "read") }
    }
    const proposed = (e: Event) => { const value = (e as CustomEvent).detail; revealDocument(value.entryId); setProposal(value) }
    window.addEventListener("gora:document-proposal", proposed)
    window.addEventListener("gora:open-document", handler); window.addEventListener("keydown", keys, true)
    return () => { window.removeEventListener("gora:document-proposal", proposed); window.removeEventListener("gora:open-document", handler); window.removeEventListener("keydown", keys, true) }
  }, [revealDocument])
  const createEntry = async (title = t("notesSpaces.untitled"), targetSpace?: string, contentMarkdown = "") => {
    if (creatingRef.current) return
    creatingRef.current = true; setCreating(true)
    try {
      const location = targetSpace ? { spaceId: targetSpace, folderId: null } : destination
      const item = await trpcClient.diary.entriesCreate.mutate({ title, contentMarkdown, ...location })
      if (item) { setMode("live"); setFocusTitleId(item.id); revealDocument(item.id); }
      await utils.diary.invalidate()
    } finally { creatingRef.current = false; setCreating(false) }
  }
  const showHome = (id: string, view: "all" | "favorites" | "recent" = "all") => {
    const generation = ++navigationGeneration.current
    void (async () => {
      await activeController.current?.flush()
      if (generation !== navigationGeneration.current) return
      restoringLocation.current = null; setNavigationPending(false); setBrowsePending(false)
      setActiveId(null); setController(null); setWorkspaceView(view); setSpaceId(id); setFolderId(null)
      setRequestedChatId(null); setChatDraftRequest(null)
      setSearch(""); setQuery(""); setOffset(0)
    })().catch(e => toast.error(String(e)))
  }
  const changeSpace = (id: string) => showHome(id)
  const selectFolder = (id: string) => browse(folders.data?.find(f => f.id === id)?.spaceId ?? destination.spaceId, id)
  const spaceDialog = () => setNewSpaceOpen(true)
  const folderDialog = (parentId: string | null = folderId) => setDialog({ title: t("notesSpaces.workspace.newFolder"), submit: async name => {
    const target = resolveWorkspaceDestination({ spaceId, folderId: parentId, folders: folders.data ?? [] })
    const folder = await trpcClient.diary.foldersCreate.mutate({ name, parentId, spaceId: target.spaceId })
    await utils.diary.invalidate(); if (folder) browse(folder.spaceId, folder.id)
  } })
  const importFiles = async () => {
    try {
      const imported = await trpcClient.diary.markdownImport.mutate(destination)
      await utils.diary.invalidate()
      if (!imported.canceled) {
        const warnings = imported.entries.flatMap(item => item.warnings)
        if (warnings.length) toast.warning(warnings.join("\n")); else toast.success(t("notesSpaces.workspace.imported", { count: imported.entries.length }))
        if (imported.entries[0]) { setMode("live"); revealDocument(imported.entries[0].entry.id) }
      }
    } catch(e) { toast.error(String(e)) }
  }
  const moveDocument = async (id: string, spaceId: string, folderId: string | null) => {
    await cachedController(id)?.flush()
    const latest = await trpcClient.diary.entriesGet.query({ id })
    if (!latest) throw new Error(t("notesSpaces.workspace.entryNotFound"))
    await trpcClient.diary.entriesUpdate.mutate({ id, spaceId, folderId, expectedRevision: latest.revision })
    await utils.diary.invalidate(); open(id)
    toast.success(t("notesSpaces.workspace.entryMoved"))
  }
  const dropDocument = (event: React.DragEvent, targetSpace: string, targetFolder: string | null) => {
    event.preventDefault()
    const id = event.dataTransfer.getData("application/x-gora-document")
    if (id) void moveDocument(id, targetSpace, targetFolder).catch(e => toast.error(String(e)))
  }
  const removeDocument = async (item: { id: string }) => {
    await cachedController(item.id)?.flush()
    const latest = await trpcClient.diary.entriesGet.query({ id: item.id }); if (!latest) throw new Error(t("notesSpaces.workspace.entryNotFound"))
    await trpcClient.diary.entriesDelete.mutate({ id: item.id, expectedRevision: latest.revision })
    await closeTab(item.id)
    if (phone && item.id === activeId) phoneNav.close()
    for (const [key, value] of controllers) if (value.id === item.id) unregisterDocumentController(key)
    await utils.diary.invalidate()
  }
  /** Soft delete (trash) with an «Отменить» toast that restores the entry. */
  const trashDocument = (item: { id: string; title: string }) => void deleteWithUndo({
    label: t("notesSpaces.workspace.entryLabel", { title: item.title || t("notesSpaces.untitled") }),
    description: t("notesSpaces.workspace.entryTrashed"),
    run: () => removeDocument(item),
    undo: async () => { await restoreEntryFromTrash(item.id) },
    onUndone: () => { void utils.diary.invalidate(); open(item.id) },
  })
  const toggleEntryFlag = async (item: { id: string }, flag: "isFavorite" | "isPinned") => {
    await cachedController(item.id)?.flush()
    const latest = await trpcClient.diary.entriesGet.query({ id: item.id }); if (!latest) throw new Error(t("notesSpaces.workspace.entryNotFound"))
    await trpcClient.diary.entriesUpdate.mutate({ id: item.id, [flag]: !latest[flag], expectedRevision: latest.revision })
    await utils.diary.invalidate()
  }
  const renameFolder = async (folder: Folder) => {
    const name = (await prompt({ title: t("notesSpaces.workspace.renameFolder"), defaultValue: folder.name, placeholder: t("notesSpaces.workspace.folderName"), confirmText: t("common.save") }))?.trim()
    if (!name || name === folder.name) return
    await trpcClient.diary.foldersUpdate.mutate({ id: folder.id, expectedRevision: folder.revision, name })
    await utils.diary.invalidate()
  }
  const deleteFolder = async (folder: Folder) => {
    await trpcClient.diary.foldersDelete.mutate({ id: folder.id, expectedRevision: folder.revision })
    await utils.diary.invalidate()
    undoFolderDeletion(folder, () => void utils.diary.invalidate())
  }
  const renameSpace = async (space: { id: string; name: string }) => {
    const name = (await prompt({ title: t("notesSpaces.workspace.renameSpace"), defaultValue: space.name, placeholder: t("notesSpaces.workspace.spaceName"), confirmText: t("common.save") }))?.trim()
    if (!name || name === space.name) return
    await trpcClient.diary.spacesUpdate.mutate({ id: space.id, name })
    await utils.diary.invalidate()
  }
  const deleteSpace = async (space: { id: string; name: string }) => { setDeleteSpaceFor(space) }
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))
  const entryActions = (item: EntrySummary): EntityAction[] => [
    { id: "open", label: t("common.open"), icon: <FileText size={15} strokeWidth={1.65} />, onSelect: () => revealDocument(item.id, false) },
    { id: "rename", label: t("notesSpaces.workspace.actions.rename"), icon: <Pencil size={15} strokeWidth={1.65} />, onSelect: () => renameDocument(item) },
    { id: "move", label: t("notesSpaces.workspace.actions.move"), icon: <FolderInput size={15} strokeWidth={1.65} />, onSelect: () => setMoveEntry(item) },
    { id: "favorite", label: item.isFavorite ? t("notesSpaces.workspace.actions.unfavorite") : t("notesSpaces.workspace.actions.favorite"), icon: <Star size={15} strokeWidth={1.65} />, separatorBefore: true, onSelect: () => void toggleEntryFlag(item, "isFavorite").catch(fail) },
    { id: "pin", label: item.isPinned ? t("notesSpaces.workspace.actions.unpin") : t("notesSpaces.workspace.actions.pin"), icon: <Pin size={15} strokeWidth={1.65} />, onSelect: () => void toggleEntryFlag(item, "isPinned").catch(fail) },
    { id: "export", label: t("notesSpaces.workspace.actions.exportMd"), icon: <Download size={15} strokeWidth={1.65} />, separatorBefore: true, onSelect: () => void (async () => { await cachedController(item.id)?.flush(); await trpcClient.diary.markdownExport.mutate({ entryId: item.id }) })().catch(fail) },
    { id: "trash", label: t("notesSpaces.workspace.actions.trash"), icon: <Trash2 size={15} strokeWidth={1.65} />, destructive: true, separatorBefore: true, onSelect: () => trashDocument(item) },
  ]
  const folderActions = (folder: Folder): EntityAction[] => [
    { id: "open", label: t("common.open"), icon: <FolderOpen size={15} strokeWidth={1.65} />, onSelect: () => selectFolder(folder.id) },
    { id: "create", label: t("notesSpaces.workspace.folderActions.newSubfolder"), icon: <FolderPlus size={15} strokeWidth={1.65} />, onSelect: () => folderDialog(folder.id) },
    { id: "rename", label: t("notesSpaces.workspace.actions.rename"), icon: <Pencil size={15} strokeWidth={1.65} />, separatorBefore: true, onSelect: () => void renameFolder(folder).catch(fail) },
    { id: "settings", label: t("notesSpaces.workspace.folderActions.settings"), icon: <SpacesIcon.spaceSettings size={15} strokeWidth={1.65} />, onSelect: () => setFolderSettings(folder) },
    { id: "export", label: t("notesSpaces.workspace.folderActions.export"), icon: <Download size={15} strokeWidth={1.65} />, onSelect: () => void trpcClient.diary.markdownExport.mutate({ folderId: folder.id }).catch(fail) },
    { id: "delete", label: t("notesSpaces.workspace.folderActions.delete"), icon: <Trash2 size={15} strokeWidth={1.65} />, destructive: true, separatorBefore: true, hint: t("notesSpaces.workspace.folderActions.deleteHint"), onSelect: () => void deleteFolder(folder).catch(fail) },
  ]
  const spaceActions = (space: { id: string; name: string }): EntityAction[] => [
    { id: "open", label: t("common.open"), icon: <SpacesIcon.openSpace size={15} strokeWidth={1.65} />, onSelect: () => changeSpace(space.id) },
    { id: "page", label: t("notesSpaces.newPage"), icon: <FileText size={15} strokeWidth={1.65} />, disabled: creating, onSelect: () => void createEntry(undefined, space.id).catch(fail) },
    { id: "rename", label: t("notesSpaces.workspace.actions.rename"), icon: <Pencil size={15} strokeWidth={1.65} />, separatorBefore: true, onSelect: () => void renameSpace(space).catch(fail) },
    { id: "settings", label: t("notesSpaces.spaceSettings"), icon: <SpacesIcon.spaceSettings size={15} strokeWidth={1.65} />, onSelect: () => setSettingsSpaceId(space.id) },
    { id: "export", label: t("notesSpaces.workspace.spaceActions.exportMd"), icon: <Download size={15} strokeWidth={1.65} />, onSelect: () => void trpcClient.diary.markdownExport.mutate({ spaceId: space.id }).catch(fail) },
    { id: "delete", label: t("notesSpaces.workspace.spaceActions.delete"), icon: <Trash2 size={15} strokeWidth={1.65} />, destructive: true, separatorBefore: true, disabled: space.id === "diary-default", hint: space.id === "diary-default" ? t("notesSpaces.workspace.spaceActions.defaultHint") : undefined, onSelect: () => void deleteSpace(space).catch(fail) },
  ]
  const renameDocument = (item: EntrySummary) => setDialog({ title: t("notesSpaces.workspace.renameEntry"), value: item.title, submit: async title => {
    await cachedController(item.id)?.flush()
    const row = await trpcClient.diary.entriesGet.query({ id: item.id }); if (!row) return
    await trpcClient.diary.entriesUpdate.mutate({ id: item.id, title, expectedRevision: row.revision }); await utils.diary.invalidate()
  } })
  const renderEntry = (item: EntrySummary) => <EntityContextMenu key={item.id} actions={entryActions(item)}><div className={cn("diary-page-row group", item.id === activeId && "is-active")} draggable onDragStart={e => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("application/x-gora-document", item.id) }}>
    <button className="diary-page-open" aria-current={item.id === activeId ? "page" : undefined} onClick={() => revealDocument(item.id, false)}><FileText size={15} strokeWidth={1.65} /><span>{item.title || t("notesSpaces.untitled")}</span>{!!item.isFavorite && <Star size={15} strokeWidth={1.65} />}</button>
    <EntityActionsButton actions={entryActions(item)} label={t("notesSpaces.workspace.entryActions", { title: item.title || t("notesSpaces.untitled") })} trigger={<button className="diary-row-menu" aria-label={t("notesSpaces.workspace.entryActions", { title: item.title || t("notesSpaces.untitled") })}><MoreHorizontal size={15} strokeWidth={1.65} /></button>} />
    {query && <small>{"snippet" in item ? String(item.snippet ?? "") : ""}</small>}
  </div></EntityContextMenu>
  const context = async (): Promise<DocumentContext> => {
    const c = activeController.current?.id === activeId ? activeController.current : null
    await c?.flush()
    const value = c?.getSnapshot()
    // The page chip decides: a detached page is not sent with the message.
    const page = pageAttached ? c : null
    return { requestId: crypto.randomUUID(), spaceId: chatSpace?.id ?? dockSpaceId, entryId: page?.id ?? null,
      title: pageAttached ? value?.title ?? "" : "", path: page ? folderPath(folders.data ?? [], entry?.folderId ?? null) : "", revision: page ? value?.revision ?? null : null,
      markdown: page ? value?.markdown ?? "" : "", selection: page && page.selection.from !== page.selection.to ? page.selection : null }
  }
  const dockFull = chat && size.body > 0 && size.body < PAGE_MIN_WIDTH + DOCK_MIN_WIDTH
  dockFullRef.current = dockFull
  const dockEffWidth = Math.max(DOCK_MIN_WIDTH, Math.min(dockWidth, Math.max(DOCK_MIN_WIDTH, size.body - PAGE_MIN_WIDTH)))
  // On a narrow window the spaces column is slim while the dock is open, so the page stays beside the chat.
  const navEffWidth = chat && size.root > 0 && size.root < 960 ? Math.min(navWidth, 172) : navWidth
  // The pages column makes room for the dock: with the dock open it stays only where the page keeps its width.
  const pagesFit = !chat || size.root === 0 || size.root >= navEffWidth + pagesWidth + PAGE_MIN_WIDTH + dockEffWidth
  const otherRunning = profile.data ? documentChatSessions.getActive(profile.data).filter(session => !(chat && session.metadata?.chatId === visibleChatId)).length : 0
  const toggleDock = () => { if (chat && dockFull && dockPage) { setDockPage(false); return } setChat(v => !v); setDockPage(false) }
  return <div ref={workspaceRoot} className="diary-workspace flex h-full min-h-0 select-text text-foreground">
    <AnimatePresence initial={false}>{sidebar && <NavigationPanel key="explorer" width={navEffWidth} className="diary-navigation" label={t("notesSpaces.workspace.nav.label")}>
      <div className="diary-nav-header">
        <div className="diary-nav-title"><UnfoldSidebarButton /><span>{t("notesSpaces.workspace.nav.spaces")}</span></div>
        <div className="diary-nav-toolbar">
          <div className="diary-search"><Search size={15} strokeWidth={1.65} /><input ref={searchInput} aria-label={t("notesSpaces.workspace.nav.searchEntries")} value={search} onChange={e => { setSearch(e.target.value); setWorkspaceView("editor") }} placeholder={t("common.search")} />{search && <button aria-label={t("notesSpaces.workspace.nav.clearSearch")} onClick={() => { setSearch(""); searchInput.current?.focus() }}><X size={13} strokeWidth={1.65} /></button>}</div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><button className="diary-nav-create" aria-label={t("notesSpaces.workspace.nav.createLabel")} title={t("common.create")}><Plus size={17} strokeWidth={1.65} /></button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={6}>
              <DropdownMenuItem disabled={creating} onSelect={() => void createEntry().catch(e => toast.error(String(e)))}><FileText size={15} strokeWidth={1.65} />{t("notesSpaces.newPage")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setVideoDiarySpace(destination.spaceId)}><SpacesIcon.videoDiary size={15} strokeWidth={1.65} />{t("notesSpaces.videoDiary")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => folderDialog()}><FolderPlus size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.newFolder")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={spaceDialog}><SpacesIcon.newSpace size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.newSpace")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <nav className="diary-library-nav" aria-label={t("notesSpaces.workspace.nav.library")}>
          <button className={cn("diary-nav-action", spaceId === "*" && workspaceView === "all" && "is-active")} aria-current={spaceId === "*" && workspaceView === "all" ? "page" : undefined} onClick={() => changeSpace("*")}><SpacesIcon.overview size={15} strokeWidth={1.65} /><span>{t("notesSpaces.workspace.nav.overview")}</span></button>
          <button className={cn("diary-nav-action", workspaceView === "favorites" && "is-active")} aria-current={workspaceView === "favorites" ? "page" : undefined} onClick={() => showHome("*", "favorites")}><Star size={15} strokeWidth={1.65} /><span>{t("notesSpaces.favorites")}</span></button>
          <button className={cn("diary-nav-action", workspaceView === "recent" && "is-active")} aria-current={workspaceView === "recent" ? "page" : undefined} onClick={() => showHome("*", "recent")}><History size={15} strokeWidth={1.65} /><span>{t("notesSpaces.recent")}</span></button>
        </nav>
        <div className="diary-section-label"><span>{t("notesSpaces.workspace.nav.mySpaces")}</span></div>
      </div>
      <div className="diary-nav-scroll">
        {spaces.data?.map(space => <div key={space.id}>
          <EntityContextMenu actions={spaceActions(space)}><div className={cn("diary-space-row group", space.id === spaceId && (workspaceView !== "editor" || !folderId) && "is-active")} onDragOver={e => { if (e.dataTransfer.types.includes("application/x-gora-document")) e.preventDefault() }} onDrop={e => dropDocument(e, space.id, null)}>
            <button className="diary-space-select" onClick={() => changeSpace(space.id)}><SpaceGlyph space={space} size={13} /><span>{space.name}</span></button>
            {space.id === spaceId && <button className="diary-space-settings" aria-label={t("notesSpaces.spaceSettings")} title={t("notesSpaces.spaceSettings")} onClick={() => setSpaceSettings(true)}><SpacesIcon.spaceSettings size={15} strokeWidth={1.65} /></button>}
            <EntityActionsButton actions={spaceActions(space)} label={t("notesSpaces.workspace.spaceActionsLabel", { name: space.name })} trigger={<button className="diary-row-menu" aria-label={t("notesSpaces.workspace.spaceActionsLabel", { name: space.name })}><MoreHorizontal size={15} strokeWidth={1.65} /></button>} />
          </div></EntityContextMenu>
          {space.id === spaceId && <div className="diary-folder-tree"><FolderTree folders={(folders.data ?? []).filter(f => f.spaceId === spaceId)} parentId={null} selected={workspaceView === "editor" ? folderId : null} select={selectFolder} drop={dropDocument} create={folderDialog} rename={setFolderSettings} actions={folderActions} /></div>}
        </div>)}
        {spaceId === "*" && <FolderTree folders={folders.data ?? []} parentId={null} selected={workspaceView === "editor" ? folderId : null} select={selectFolder} drop={dropDocument} create={folderDialog} rename={setFolderSettings} actions={folderActions} />}
        {workspaceView === "editor" && <div className="diary-mobile-pages">{list.data?.map(renderEntry)}
          {list.error && <p role="alert" className="text-meta text-destructive">{list.error.message}</p>}
          {(offset > 0 || (list.data?.length ?? 0) >= 100) && <div className="diary-pagination"><IconAction label={t("notesSpaces.workspace.nav.prevEntries")} size="sm" disabled={!offset} onClick={() => setOffset(v => Math.max(0, v - 100))}><ChevronLeft /></IconAction><IconAction label={t("notesSpaces.workspace.nav.nextEntries")} size="sm" disabled={(list.data?.length ?? 0) < 100} onClick={() => setOffset(v => v + 100)}><ChevronRight /></IconAction></div>}
        </div>}
      </div>
      <div className="diary-nav-bottom">
        <button className="diary-nav-action" onClick={() => setTrash(true)}><Trash2 size={15} strokeWidth={1.65} /><span>{t("notesSpaces.trash")}</span></button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button className="diary-nav-more" aria-label={t("notesSpaces.workspace.nav.more")} title={t("notesSpaces.workspace.nav.more")}><MoreHorizontal size={15} strokeWidth={1.65} /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top">
            <DropdownMenuItem onSelect={() => void importFiles()}><Upload size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.nav.importMd")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void trpcClient.diary.markdownExport.mutate({ spaceId: currentSpace?.id ?? "diary-default" }).catch(e => toast.error(String(e)))}><Download size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.nav.exportSpaceMd")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <PanelResize label={t("notesSpaces.workspace.nav.spacesWidth")} value={navWidth} min={184} max={300} change={v => { setNavWidth(v); localStorage.setItem("diary:navWidth", String(v)) }} />
    </NavigationPanel>}</AnimatePresence>
    <AnimatePresence initial={false}>{sidebar && pagesFit && workspaceView === "editor" && <NavigationPanel key="pages" width={pagesWidth} className="diary-pages" label={t("notesSpaces.workspace.nav.pagesList")}>
      <div className="diary-pages-heading"><span>{query ? t("notesSpaces.workspace.nav.searchResults") : folderId ? folders.data?.find(f => f.id === folderId)?.name : spaceId === "*" ? t("notesSpaces.workspace.nav.allEntries") : currentSpace?.name ?? t("notesSpaces.workspace.nav.pages")}</span></div>
      <div className="diary-page-list">{list.data?.map(renderEntry)}
        {list.isLoading && <p className="diary-list-hint">{t("common.loading")}</p>}
        {list.error && <p role="alert" className="diary-list-hint text-destructive">{list.error.message}</p>}
        {!list.isLoading && !list.data?.length && <p className="diary-list-hint">{query ? t("notesSpaces.nothingFound") : t("notesSpaces.workspace.nav.noPages")}</p>}
      </div>
      {(offset > 0 || (list.data?.length ?? 0) >= 100) && <div className="diary-pagination"><IconAction label={t("notesSpaces.workspace.nav.prevEntries")} size="sm" disabled={!offset} onClick={() => setOffset(v => Math.max(0, v - 100))}><ChevronLeft /></IconAction><IconAction label={t("notesSpaces.workspace.nav.nextEntries")} size="sm" disabled={(list.data?.length ?? 0) < 100} onClick={() => setOffset(v => v + 100)}><ChevronRight /></IconAction></div>}
      <PanelResize label={t("notesSpaces.workspace.nav.pagesWidth")} value={pagesWidth} min={210} max={360} change={v => { setPagesWidth(v); localStorage.setItem("diary:pagesWidth", String(v)) }} />
    </NavigationPanel>}</AnimatePresence>
    <main className="diary-canvas relative flex min-w-0 flex-1 flex-col">
      {phone ? <header className="diary-topbar" data-phone-page-head="">
        <button type="button" className="diary-phone-btn" aria-label={t("phoneServices.page.close")} onClick={() => phoneNav.close()}><X size={24} strokeWidth={1.65} /></button>
        <span className="diary-phone-title">{currentSpace?.name ?? t("notesSpaces.defaultSpace")}</span>
        <button type="button" className="diary-phone-btn" aria-label={t("phoneServices.page.aiChat")} aria-pressed={chat && !(dockFull && dockPage)} onClick={toggleDock}><Sparkles size={22} strokeWidth={1.65} />{otherRunning > 0 && <span className="diary-dock-dot" aria-label={t("notesEditor.dock.running")} />}</button>
        <EntityActionsButton actions={[{ id: "outline", label: t("phoneServices.page.outline"), icon: <SpacesIcon.outline size={15} strokeWidth={1.65} />, onSelect: () => setOutline(v => !v) }, ...phonePageActions, ...(entry ? entryActions(entry as EntrySummary).map((a, i) => i === 0 ? { ...a, separatorBefore: true } : a) : [])]} label={t("phoneServices.page.more")} trigger={<button type="button" className="diary-phone-btn" aria-label={t("phoneServices.page.more")}><MoreHorizontal size={22} strokeWidth={1.65} /></button>} />
      </header> : <header className="diary-topbar">
        {/* With the explorer open the unfold button stands in its header, next to the rail (the topbar starts after the 212 px column and, under 600 px, is covered by it) */}
        <NavigationButtons unfold={!sidebar} />
        <button type="button" className="gora-nav-button" aria-label={t(sidebar ? "shell.titlebar.explorer.hide" : "shell.titlebar.explorer.show")} aria-pressed={sidebar} onClick={() => setSidebar(v => !v)}><SpacesExplorer /></button>
        <div className="diary-tabs-bar flex min-w-0 flex-1 items-center">
          <div className="diary-tabs" role="tablist" aria-label={t("notesSpaces.workspace.tabs.openEntries")} aria-busy={closingTabs}>
            {tabs.map((id, index) => <DocumentTab key={id} id={id} scope={profile.data} active={id === activeId}
              closing={closingTabs} hasOthers={tabs.length > 1} hasRight={index < tabs.length - 1}
              open={() => revealDocument(id)} close={mode => closeByMode(id, mode)}
              rename={row => renameDocument(row)} reveal={() => { setSidebar(true); revealDocument(id) }}
              exportMarkdown={() => void exportTab(id).catch(error => toast.error(String(error)))} />)}
          </div>
          <DropdownMenu><DropdownMenuTrigger asChild>
            <button className="diary-tabs-overflow" aria-label={t("notesSpaces.workspace.tabs.openTabs", { count: tabs.length })} title={t("notesSpaces.workspace.tabs.openTabsTitle")} disabled={!tabs.length}>
              <SpacesIcon.openTabs size={15} strokeWidth={1.65} />
            </button>
          </DropdownMenuTrigger><DropdownMenuContent align="start" className="max-h-[70vh] max-w-[min(28rem,90vw)] overflow-y-auto">
            {tabs.map(id => <DocumentTabOverflowItem key={id} id={id} scope={profile.data} active={id === activeId} open={() => revealDocument(id)} />)}
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={closingTabs || !activeId || tabs.length < 2} onSelect={() => closeByMode(activeId, "others")}><SpacesIcon.closeOtherTabs size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.closeOthers")}</DropdownMenuItem>
            <DropdownMenuItem disabled={closingTabs || !tabs.length} onSelect={() => closeByMode(null, "all")}><SpacesIcon.closeAllTabs size={15} strokeWidth={1.65} />{closingTabs ? t("notesSpaces.workspace.tabs.savingEntries") : t("notesSpaces.workspace.tabs.closeAll")}</DropdownMenuItem>
          </DropdownMenuContent></DropdownMenu>
        </div>
        <div className="diary-topbar-actions"><button title={t("notesSpaces.workspace.topbar.outline")} aria-label={t("notesSpaces.workspace.topbar.outline")} aria-pressed={outline} onClick={() => setOutline(v => !v)}><SpacesIcon.outline size={15} strokeWidth={1.65} /></button><button title={t("notesSpaces.workspace.topbar.aiChat")} aria-label={t("notesSpaces.workspace.topbar.aiChat")} aria-pressed={chat && !(dockFull && dockPage)} onClick={toggleDock}><SpacesIcon.dockToggle size={15} strokeWidth={1.65} />{otherRunning > 0 && <span className="diary-dock-dot" aria-label={t("notesEditor.dock.running")} />}</button></div>
      </header>}
      <div ref={bodyRef} className="diary-body" data-dock={chat ? (dockFull ? (dockPage ? "page" : "full") : "side") : undefined}>
      <div className="diary-editor-pane">
      {workspaceView !== "editor" ? <SpaceHome key={`${spaceId}:${workspaceView}`} spaceId={spaceId === "*" ? undefined : spaceId} spaceName={spaceId === "*" ? undefined : currentSpace?.name} description={currentSpace?.description} view={workspaceView} onOpen={revealDocument} onCreate={async template => { await createEntry(template?.title, spaceId === "*" ? undefined : spaceId, template?.contentMarkdown) }} onSettings={currentSpace && spaceId !== "*" ? () => setSpaceSettings(true) : undefined} onRecordVideo={() => setVideoDiarySpace(destination.spaceId)} onOpenChat={id => { setChat(true); setDockPage(false); setRequestedChatId(id) }} onOpenFiles={filesOn ? () => setDashboardSection("files") : undefined} />
        : controller && entry && controller.id === entry.id ? <DocumentPage key={`${profile.data}:${entry.id}`} profileScope={profile.data} entry={entry} controller={controller} folders={folders.data ?? []} entries={list.data ?? []} mode={mode} setMode={setMode} wide={wide} setWide={setWide} outline={outline} open={revealDocument} create={createEntry} onAsk={text => { setChatDraftRequest({ id: crypto.randomUUID(), text }); setChat(true); setDockPage(false) }} focusTitle={focusTitleId === entry.id} focused={() => setFocusTitleId(null)} reveal={() => { setSpaceId(entry.spaceId); setFolderId(entry.folderId); setSearch(""); setQuery("") }} onMoved={() => open(entry.id)} onDelete={() => { setTabs(v => v.filter(id => id !== entry.id)); setActiveId(null); setController(null); setWorkspaceView("all"); if (phone) phoneNav.close(); for (const [key, value] of controllers) if (value.id === entry.id) unregisterDocumentController(key); void utils.diary.invalidate() }} />
        : <div className="diary-empty"><BookOpen size={26} strokeWidth={1.2} /><h2>{entryQuery.isLoading ? t("notesSpaces.workspace.empty.opening") : t("notesSpaces.workspace.empty.noEntry")}</h2><p>{t("notesSpaces.workspace.empty.hint")}</p><button disabled={creating} onClick={() => void createEntry().catch(e => toast.error(String(e)))}><Plus size={15} strokeWidth={1.65} />{t("notesSpaces.newPage")}</button><small><Kbd>⌘P</Kbd> {t("notesSpaces.workspace.empty.findEntry")}</small></div>}
      </div>
      <AnimatePresence initial={false} mode="wait">{chat && <DocumentChat close={() => { setChat(false); setRequestedChatId(null); setChatDraftRequest(null); setDockPage(false) }} requestedChatId={requestedChatId} draftRequest={chatDraftRequest} onDraftConsumed={() => setChatDraftRequest(null)} onVisibleChatChange={setVisibleChatId} key={dockSpaceId}
        spaceId={dockSpaceId} spaceName={chatSpace?.name ?? t("notesSpaces.defaultSpace")} space={chatSpace} spaces={overview ? spaces.data : undefined}
        onPickSpace={id => { setOverviewSpace(id); profileStorage.setItem("diary:chat-space", id) }}
        entryTitle={entry?.title || (activeId ? t("notesSpaces.untitled") : undefined)} pageAttached={pageAttached && !!activeId && workspaceView === "editor"} onDetachPage={() => setPageAttached(false)}
        getContext={context} width={dockEffWidth} full={dockFull} onBack={dockFull ? () => setDockPage(true) : undefined}
        onWidthChange={width => { setDockWidth(width); profileStorage.setItem("diary:dockWidth", String(width)) }} />}</AnimatePresence>
      </div>
    </main>
    {newSpaceOpen && <NewSpaceDialog close={() => setNewSpaceOpen(false)} onCreated={id => { void utils.diary.invalidate(); changeSpace(id) }} />}
    {deleteSpaceFor && <DeleteSpaceDialog space={deleteSpaceFor} spaces={spaces.data ?? []} close={() => setDeleteSpaceFor(null)} onDeleted={() => { void utils.diary.invalidate(); if (deleteSpaceFor.id === spaceId) changeSpace("diary-default") }} />}
    {videoDiarySpace && <VideoDiaryRecorder spaceId={videoDiarySpace} onClose={() => setVideoDiarySpace(null)} onSaved={entryId => { setVideoDiarySpace(null); void utils.diary.invalidate(); void utils.spaceLibrary.invalidate(); revealDocument(entryId) }} />}
    {spaceSettings && currentSpace && <SpaceSettings space={currentSpace} close={() => setSpaceSettings(false)} onDeleted={() => changeSpace("diary-default")} />}
    {settingsSpaceId && spaces.data?.find(s => s.id === settingsSpaceId) && <SpaceSettings space={spaces.data.find(s => s.id === settingsSpaceId)!} close={() => setSettingsSpaceId(null)} onDeleted={() => { if (settingsSpaceId === spaceId) changeSpace("diary-default") }} />}
    {folderSettings && <FolderSettings folder={folderSettings} folders={folders.data ?? []} spaces={spaces.data ?? []} close={() => setFolderSettings(null)} />}
    {trash && <Trash close={() => setTrash(false)} open={open} />}
    {proposal && <Modal title={proposal.comparisonOnly ? t("notesSpaces.workspace.proposal.compareTitle") : t("notesSpaces.workspace.proposal.aiEditTitle")} close={() => setProposal(null)}>
      <div className="grid max-h-80 grid-cols-2 gap-3 overflow-auto text-meta">
        <div className="min-w-0"><h3 className="mb-2 font-medium text-muted-foreground">{t("notesSpaces.workspace.proposal.current")}</h3><pre className="whitespace-pre-wrap break-words">{controller?.id === proposal.entryId ? controller.getSnapshot().markdown : t("notesSpaces.workspace.proposal.loadingCurrent")}</pre></div>
        <div className="min-w-0"><h3 className="mb-2 font-medium text-muted-foreground">{t("notesSpaces.workspace.proposal.proposedText")}</h3><pre className="whitespace-pre-wrap break-words">{proposal.proposedMarkdown}</pre></div>
      </div>
      {proposal.comparisonOnly ? <p className="text-meta text-muted-foreground">{t("notesSpaces.workspace.proposal.compareNote")}</p> : <>
        <p className="text-meta text-muted-foreground">{t("notesSpaces.workspace.proposal.applyNote")}</p>
        <button disabled={controller?.id !== proposal.entryId || controller?.getSnapshot().conflict} className="rounded-md bg-primary px-3 py-2 text-body text-primary-foreground disabled:bg-muted disabled:text-muted-foreground" onClick={() => { controller?.edit({ markdown: proposal.proposedMarkdown }); setProposal(null) }}>{t("notesSpaces.workspace.proposal.apply")}</button>
      </>}
    </Modal>}
    {moveEntry && <MoveDocumentDialog entry={moveEntry} spaces={spaces.data ?? []} folders={folders.data ?? []} close={() => setMoveEntry(null)} move={moveDocument} />}
    {dialog && <TextDialog {...dialog} close={() => setDialog(null)} />}
    {quickOpen && <QuickOpen close={() => setQuickOpen(false)} open={revealDocument} spaces={spaces.data ?? []} folders={folders.data ?? []} />}
  </div>
}

function NavigationPanel({ width, className, label, children }: { width: number; className: string; label: string; children: React.ReactNode }) {
  const reducedMotion = useReducedMotion()
  // Width snaps (layout), only opacity animates.
  return <motion.aside className={className} aria-label={label}
    initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    transition={{ duration: reducedMotion ? 0 : 0.15, ease: [0.2, 0, 0, 1] }}
    style={{ width, overflow: "hidden", minWidth: 0 }}>
    <div className="diary-navigation-inner" style={{ width }}>{children}</div>
  </motion.aside>
}

/** Radix Select forbids an empty value; this stands for «Без папки». */
const NO_FOLDER = "__no_folder__"

/** The page keeps at least this width beside the chat dock. */
const PAGE_MIN_WIDTH = 360

function folderPath(folders: Folder[], id: string | null): string {
  const path: string[] = [], seen = new Set<string>()
  while (id && !seen.has(id)) { seen.add(id); const f = folders.find(f => f.id === id); if (!f) break; path.unshift(f.name); id = f.parentId }
  return path.join("/")
}
function FolderTree({ folders, parentId, selected, select, create, rename, actions, drop, depth = 0 }: { folders: Folder[]; parentId: string | null; selected: string | null; select: (id: string) => void; create: (id: string) => void; rename: (f: Folder) => void; actions: (f: Folder) => EntityAction[]; drop: (e: React.DragEvent, spaceId: string, folderId: string) => void; depth?: number }) {
  const t = useT()
  const reducedMotion = useReducedMotion()
  const [closed, setClosed] = useState(new Set<string>())
  // Reveal the selection when a tab, quick-open result or move opens a descendant.
  useEffect(() => { setClosed(v => { const next = new Set(v); let id = selected; const seen = new Set<string>(); while (id && !seen.has(id)) { seen.add(id); next.delete(id); id = folders.find(f => f.id === id)?.parentId ?? null } return next }) }, [selected])
  if (depth > 30) return null
  return <>{folders.filter(f => f.parentId === parentId).map(folder => {
    const children = folders.some(f => f.parentId === folder.id)
    return <div key={folder.id}>
      <EntityContextMenu actions={actions(folder)}><div className={cn("diary-folder-row group", selected === folder.id && "is-active")} style={{ paddingLeft: depth * 12 }} onDragOver={e => { if (e.dataTransfer.types.includes("application/x-gora-document")) e.preventDefault() }} onDrop={e => { e.stopPropagation(); drop(e, folder.spaceId, folder.id) }}>
        <button aria-label={t(closed.has(folder.id) ? "notesSpaces.workspace.folderTree.expand" : "notesSpaces.workspace.folderTree.collapse", { name: folder.name })} aria-expanded={!closed.has(folder.id)} className={cn("diary-folder-chevron", !children && "invisible")} onClick={() => setClosed(v => { const n = new Set(v); if (n.has(folder.id)) n.delete(folder.id); else n.add(folder.id); return n })}><motion.span className="diary-folder-chevron-icon" style={{ display: "inline-flex" }} animate={{ rotate: closed.has(folder.id) ? 0 : 90 }} transition={{ duration: reducedMotion ? 0 : 0.15, ease: [0.2, 0, 0, 1] }}><ChevronRight size={15} strokeWidth={1.65} /></motion.span></button>
        <button className="diary-folder-select" aria-current={selected === folder.id ? "location" : undefined} onClick={() => select(folder.id)}><FolderMark icon={folder.icon} open={!!children && !closed.has(folder.id)} size={16} /><span>{folder.name}</span>{!!folder.hiddenFromList && <EyeOff size={11} aria-label={t("notesSpaces.workspace.folderTree.hidden")} />}</button>
        <EntityActionsButton actions={actions(folder)} align="start" label={t("notesSpaces.workspace.folderActionsLabel", { name: folder.name })} trigger={<button className="diary-row-menu" aria-label={t("notesSpaces.workspace.folderActionsLabel", { name: folder.name })}><MoreHorizontal size={15} strokeWidth={1.65} /></button>} />
      </div></EntityContextMenu>
      <AnimatePresence initial={false}>{children && !closed.has(folder.id) && <motion.div key="children" className="diary-folder-children" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reducedMotion ? 0 : 0.15, ease: [0.2, 0, 0, 1] }}><FolderTree {...{ folders, selected, select, create, rename, actions, drop }} parentId={folder.id} depth={depth + 1} /></motion.div>}</AnimatePresence>
    </div>
  })}</>
}

const noTabSubscription = () => () => {}
const noTabSnapshot = () => null
function useDocumentTab(id: string, scope?: string) {
  const t = useT()
  const entry = trpc.diary.entriesGet.useQuery({ id }, { staleTime: 30000 })
  const controller = cachedControllerFor(scope, id)
  const state = useSyncExternalStore<DocumentState | null>(controller?.subscribe ?? noTabSubscription, controller?.getSnapshot ?? noTabSnapshot)
  const title = state?.title ?? entry.data?.title ?? t("common.loading")
  return { entry: entry.data, title: title || t("notesSpaces.untitled") }
}

function DocumentTabOverflowItem({ id, scope, active, open }: {
  id: string; scope?: string; active: boolean; open: () => void
}) {
  const t = useT()
  const { title } = useDocumentTab(id, scope)
  return <DropdownMenuItem onSelect={open} aria-current={active ? "page" : undefined}>
    <FileText size={15} strokeWidth={1.65} />
    <span className="diary-tab-menu-label whitespace-normal break-words">{title}</span>
    {active && <span className="ml-auto text-meta text-muted-foreground">{t("notesSpaces.workspace.tabs.opened")}</span>}
  </DropdownMenuItem>
}

function DocumentTab({ id, scope, active, open, close, closing, hasOthers, hasRight, rename, reveal, exportMarkdown }: {
  id: string; scope?: string; active: boolean; open: () => void; close: (mode: TabCloseMode) => void
  closing: boolean; hasOthers: boolean; hasRight: boolean; rename: (entry: Entry) => void
  reveal: () => void; exportMarkdown: () => void
}) {
  const t = useT()
  const { entry, title } = useDocumentTab(id, scope)
  const tab = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()
  useEffect(() => {
    if (active) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion ? "auto" : "smooth" })
  }, [active, title, reducedMotion])
  const recordAvailable = !!entry && !entry.deletedAt
  return <ContextMenu><ContextMenuTrigger asChild>
    <div ref={tab} className={cn("diary-tab", active && "is-active")} onAuxClick={event => {
      if (event.button === 1) { event.preventDefault(); if (!closing) close("close") }
    }}>
      <FileText size={15} strokeWidth={1.65} />
      <button role="tab" aria-selected={active} onClick={open} title={title} className="diary-tab-title" onKeyDown={event => {
        if (event.key === "Delete" && !closing) { event.preventDefault(); close("close"); return }
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
        const buttons = Array.from(event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])
        const index = buttons.indexOf(event.currentTarget)
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length
        event.preventDefault(); buttons[next]?.focus(); buttons[next]?.click()
      }}>{title}</button>
      <button aria-label={t("notesSpaces.workspace.tabs.close", { title })} disabled={closing} onClick={() => close("close")}><X size={15} strokeWidth={1.65} /></button>
    </div>
  </ContextMenuTrigger><ContextMenuContent>
    <ContextMenuItem disabled={closing} onSelect={() => close("close")}><X size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.closeTab")}</ContextMenuItem>
    <ContextMenuItem disabled={closing || !hasOthers} onSelect={() => close("others")}><SpacesIcon.closeOtherTabs size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.closeOthers")}</ContextMenuItem>
    <ContextMenuItem disabled={closing || !hasRight} onSelect={() => close("right")}><PanelRightClose size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.closeRight")}</ContextMenuItem>
    <ContextMenuItem disabled={closing} onSelect={() => close("all")}><SpacesIcon.closeAllTabs size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.closeAll")}</ContextMenuItem>
    <ContextMenuSeparator />
    <ContextMenuItem disabled={closing || !recordAvailable} onSelect={() => { if (entry) rename({ ...entry, title }) }}><Pencil size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.renameEntry")}</ContextMenuItem>
    <ContextMenuItem disabled={!recordAvailable} onSelect={reveal}><FolderOpen size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.showInLibrary")}</ContextMenuItem>
    <ContextMenuItem disabled={closing || !recordAvailable} onSelect={exportMarkdown}><Download size={15} strokeWidth={1.65} />{t("notesSpaces.workspace.tabs.exportMd")}</ContextMenuItem>
  </ContextMenuContent></ContextMenu>
}

function MoveDocumentDialog({ entry, spaces, folders, close, move }: { entry: EntrySummary; spaces: Array<{ id: string; name: string }>; folders: Folder[]; close: () => void; move: (id: string, spaceId: string, folderId: string | null) => Promise<void> }) {
  const t = useT()
  const [space, setSpace] = useState(entry.spaceId), [folder, setFolder] = useState(entry.folderId ?? ""), [pending, setPending] = useState(false)
  return <Modal title={t("notesSpaces.workspace.move.title")} close={close} pending={pending}><form className="space-y-4" onSubmit={e => { e.preventDefault(); if (pending) return; setPending(true); void move(entry.id, space, folder || null).then(close).catch(e => toast.error(String(e))).finally(() => setPending(false)) }}>
    <p className="text-body text-muted-foreground">{entry.title || t("notesSpaces.untitled")}</p>
    <div className="space-y-2 text-body"><span>{t("notesSpaces.space")}</span><Select value={space} onValueChange={value => { setSpace(value); setFolder("") }}><SelectTrigger aria-label={t("notesSpaces.workspace.move.destSpace")}><SelectValue /></SelectTrigger><SelectContent>{spaces.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent></Select></div>
    <div className="space-y-2 text-body"><span>{t("notesSpaces.workspace.move.folder")}</span><Select value={folder || NO_FOLDER} onValueChange={value => setFolder(value === NO_FOLDER ? "" : value)}><SelectTrigger aria-label={t("notesSpaces.workspace.move.destFolder")}><SelectValue /></SelectTrigger><SelectContent><SelectItem value={NO_FOLDER}>{t("notesSpaces.workspace.move.noFolder")}</SelectItem>{folders.filter(f => f.spaceId === space).map(f => <SelectItem key={f.id} value={f.id}>{folderPath(folders, f.id)}</SelectItem>)}</SelectContent></Select></div>
    <div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={pending} onClick={close}>{t("common.cancel")}</Button><Button disabled={pending}>{pending ? t("notesSpaces.workspace.move.moving") : t("notesSpaces.workspace.move.move")}</Button></div>
  </form></Modal>
}

function DocumentPage({ entry, profileScope, controller, folders, entries, mode, setMode, wide, setWide, outline, open, create, onDelete, focusTitle, focused, reveal, onMoved, onAsk }: {
  profileScope: string | undefined;
  entry: Entry; controller: DocumentController; folders: Folder[]; entries: EntrySummary[]; mode: EditorMode; setMode: (m: EditorMode) => void;
  wide: boolean; setWide: (v: boolean) => void; outline: boolean; open: (id: string) => void; create: (title?: string, spaceId?: string) => Promise<unknown>; onDelete: () => void; focusTitle: boolean; focused: () => void; reveal: () => void; onMoved: () => void; onAsk: (text: string) => void
}) {
  const t = useT()
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const cacheKey = `${profileScope}:${entry.id}`
  const titleBeforeEdit = useRef(state.title)
  const titleInput = useRef<HTMLInputElement>(null)
  useEffect(() => { if (focusTitle && mode !== "read") { titleInput.current?.focus(); titleInput.current?.select(); focused() } }, [focusTitle, mode])
  const scroller = useRef<HTMLDivElement>(null)
  const spaces = trpc.diary.spacesList.useQuery()
  useEffect(() => {
    const element = scroller.current
    if (element) element.scrollTop = documentScroll.get(cacheKey) ?? 0
    return () => { if (element) documentScroll.set(cacheKey, element.scrollTop) }
  }, [cacheKey])
  const [properties, setProperties] = useState(false), [history, setHistory] = useState(false)
  const [videoVisible, setVideoVisible] = useState(false)
  const [formatting, setFormatting] = useState(() => { try { return localStorage.getItem("diary:formatting") !== "false" } catch { return true } })
  useEffect(() => { try { localStorage.setItem("diary:formatting", String(formatting)) } catch { /* Editing remains available if preferences cannot be saved. */ } }, [formatting])
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [commentSelection, setCommentSelection] = useState<MarkdownSelection | null>(null)
  const commentOn = (selection: MarkdownSelection | null) => {
    void controller.flush().then(() => { setCommentSelection(selection); setCommentsOpen(true) }).catch(e => toast.error(String(e)))
  }
  // Phone: the page's own second row (mode, comments, page options) is hidden; its actions go to the header «…» sheet
  const phoneShell = usePhoneShell()
  const setPhonePageActions = useSetAtom(phonePageActionsAtom)
  useEffect(() => {
    if (!phoneShell) return
    const icon = { size: 15, strokeWidth: 1.65 }
    setPhonePageActions([
      { id: "mode-live", label: t("notesSpaces.workspace.page.modeEditor"), icon: <Pencil {...icon} />, separatorBefore: true, disabled: mode === "live", onSelect: () => setMode("live") },
      { id: "mode-source", label: t("notesSpaces.workspace.page.modeSourceMarkdown"), icon: <Code {...icon} />, disabled: mode === "source", onSelect: () => setMode("source") },
      { id: "mode-read", label: t("notesSpaces.workspace.page.modeRead"), icon: <BookOpen {...icon} />, disabled: mode === "read", onSelect: () => setMode("read") },
      { id: "comments", label: t("notesSpaces.workspace.page.comments"), icon: <SpacesIcon.comments {...icon} />, separatorBefore: true, onSelect: () => commentsOpen ? setCommentsOpen(false) : commentOn(null) },
      { id: "properties", label: t("notesSpaces.workspace.page.properties"), icon: <FileText {...icon} />, onSelect: () => setProperties(v => !v) },
      { id: "wide", label: t("notesSpaces.workspace.page.widePage"), onSelect: () => setWide(!wide) },
      { id: "formatting", label: t("notesSpaces.workspace.page.formatting"), disabled: mode === "read", onSelect: () => setFormatting(v => !v) },
      { id: "history", label: t("notesSpaces.workspace.page.history"), icon: <History {...icon} />, onSelect: () => { setProperties(true); setHistory(true) } },
    ])
  }, [phoneShell, mode, wide, commentsOpen, properties, formatting, history])
  useEffect(() => () => setPhonePageActions([]), [])
  const download = trpc.diary.downloadYoutube.useMutation({ onSuccess: () => { void utils.diary.invalidate(); toast.success(t("notesSpaces.workspace.page.mediaAdded")) }, onError: e => toast.error(e.message) })
  const videos = useMemo(() => findYouTubeLinks(state.markdown), [state.markdown])
  const attachments = useMemo(() => parseDiaryAttachments(entry.attachments), [entry.attachments])
  const [scrollTo, setScrollTo] = useState<number | undefined>()
  const [scrollRequest, setScrollRequest] = useState(0)
  const [resetHistoryToken, setResetHistoryToken] = useState(0)
  const [links, setLinks] = useState<Array<{ id: string; title: string }>>([])
  const [ambiguous, setAmbiguous] = useState<Array<{ id: string; title: string; spaceId: string; folderId: string | null }>>([])
  const utils = trpc.useUtils()
  const [catalogMounted, setCatalogMounted] = useState(false)
  const [linkEntries, setLinkEntries] = useState<Array<{ id: string; title: string }> | null>(null)
  useEffect(() => { setCatalogMounted(true) }, [])
  const linkCatalog = trpc.diary.entriesList.useQuery({ includeHidden: true, offset: 0, limit: 100 }, { enabled: catalogMounted && !!profileScope })
  useEffect(() => {
    if (!profileScope || !linkCatalog.data) return
    let cancelled = false
    const found = new Map(linkCatalog.data.filter(item => item.title.trim()).map(item => [item.id, { id: item.id, title: item.title }]))
    setLinkEntries([...found.values()])
    if (linkCatalog.data.length < 100) return
    void (async () => {
      for (let offset = 100; !cancelled; offset += 100) {
        const page = await utils.diary.entriesList.fetch({ includeHidden: true, offset, limit: 100 })
        if (cancelled) return
        for (const item of page) if (item.title.trim()) found.set(item.id, { id: item.id, title: item.title })
        setLinkEntries([...found.values()])
        if (page.length < 100) break
      }
    })().catch(() => { /* Keep the available title index; typing and existing links remain usable. */ })
    return () => { cancelled = true }
  }, [profileScope, linkCatalog.dataUpdatedAt, utils])
  const versions = trpc.diary.historyList.useQuery({ entryId: entry.id }, { enabled: history })
  const headings = useMemo(() => markdownHeadings(state.markdown), [state.markdown])
  const wordCount = useMemo(() => state.markdown.trim().split(/\s+/u).filter(Boolean).length, [state.markdown])
  const modeLabel = mode === "source" ? t("notesSpaces.workspace.page.modeSource") : mode === "read" ? t("notesSpaces.workspace.page.modeRead") : t("notesSpaces.workspace.page.modeEditor")
  const ModeIcon = mode === "source" ? Code : mode === "read" ? BookOpen : Pencil
  const breadcrumb = [spaces.data?.find(s => s.id === entry.spaceId)?.name, folderPath(folders, entry.folderId)].filter(Boolean).join(" / ")
  const exportMarkdown = () => void controller.flush().then(() => trpcClient.diary.markdownExport.mutate({ entryId: entry.id })).catch(e => toast.error(String(e)))
  const save = () => { void controller.flush().then(() => utils.diary.invalidate()).catch(e => toast.error(String(e))) }
  const trashEntry = () => void deleteWithUndo({
    label: t("notesSpaces.workspace.entryLabel", { title: state.title || t("notesSpaces.untitled") }),
    description: t("notesSpaces.workspace.entryTrashed"),
    run: async () => { await controller.flush(); await trpcClient.diary.entriesDelete.mutate({ id: entry.id, expectedRevision: controller.getSnapshot().revision }); onDelete() },
    undo: async () => { await restoreEntryFromTrash(entry.id) },
    onUndone: () => { void utils.diary.invalidate(); open(entry.id) },
  })
  const updateProperties = async (patch: Parameters<typeof trpcClient.diary.entriesUpdate.mutate>[0]) => {
    await controller.flush(); await trpcClient.diary.entriesUpdate.mutate({ ...patch, expectedRevision: controller.getSnapshot().revision }); await utils.diary.invalidate(); if (patch.spaceId !== undefined || patch.folderId !== undefined) onMoved()
  }
  const openLink = async (target: string) => {
    const title = target.split("/").at(-1)!
    const found: Array<{id: string; title: string; spaceId: string; folderId: string | null}> = []
    for (let offset = 0; ; offset += 100) {
      const page = await trpcClient.diary.entriesList.query({ search: title, includeHidden: true, offset, limit: 100 })
      found.push(...page.filter(e => e.title === title && (!target.includes("/") || `${folderPath(folders, e.folderId)}/${e.title}` === target)))
      if (page.length < 100) break
    }
    if (found.length === 1) open(found[0].id)
    else if (found.length > 1) setAmbiguous(found)
    else toast(t("notesSpaces.workspace.entryNotFound"), { action: { label: t("common.create"), onClick: () => { void create(title, entry.spaceId) } } })
  }
  useEffect(() => {
    if (!outline) return
    let cancelled = false
    void (async () => {
      const found: Array<{id: string; title: string}> = []
      for (let offset = 0; ; offset += 100) {
        const page = await trpcClient.diary.entriesList.query({ search: entry.title, includeHidden: true, offset, limit: 100 })
        for (const item of page) {
          if (cancelled) return
          if (item.id === entry.id) continue
          const document = await trpcClient.diary.entriesGet.query({ id: item.id })
          if (document && markdownLinks(document.contentMarkdown ?? document.content).some(l => l.target === entry.title || l.target === `${folderPath(folders, entry.folderId)}/${entry.title}`)) found.push({ id: item.id, title: item.title })
        }
        if (page.length < 100) break
      }
      if (!cancelled) setLinks(found)
    })().catch(() => {})
    return () => { cancelled = true }
  }, [outline, entry.id, entry.title, entry.revision])
  return <div className="diary-document diary-document-page flex min-h-0 flex-1 flex-col" data-mode={mode}>
    <div className="diary-document-bar">
      <button type="button" className="diary-breadcrumb" onClick={reveal} title={t("notesSpaces.workspace.page.showInFolder", { path: breadcrumb })}><span>{breadcrumb || t("notesSpaces.workspace.page.entry")}</span></button>
      <DropdownMenu><DropdownMenuTrigger asChild><IconAction label={t("notesSpaces.workspace.page.mode", { mode: modeLabel })} shortcut="⌘E"><ModeIcon className="size-4" /></IconAction></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuRadioGroup value={mode} onValueChange={value => setMode(value as EditorMode)}>
        <DropdownMenuRadioItem value="live">{t("notesSpaces.workspace.page.modeEditor")}</DropdownMenuRadioItem><DropdownMenuRadioItem value="source">{t("notesSpaces.workspace.page.modeSourceMarkdown")}</DropdownMenuRadioItem><DropdownMenuRadioItem value="read">{t("notesSpaces.workspace.page.modeRead")}</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup></DropdownMenuContent></DropdownMenu>
      <button type="button" className="diary-document-icon-button" aria-label={t("notesSpaces.workspace.page.comments")} title={t("notesSpaces.workspace.page.comments")} aria-pressed={commentsOpen} onClick={() => commentsOpen ? setCommentsOpen(false) : commentOn(null)}><SpacesIcon.comments className="size-4" /></button>
      <DropdownMenu><DropdownMenuTrigger asChild><button type="button" className="diary-document-icon-button" aria-label={t("notesSpaces.workspace.page.pageActions")} title={t("notesSpaces.workspace.page.pageActions")}><MoreHorizontal className="size-4" /></button></DropdownMenuTrigger><DropdownMenuContent align="end">
        <DropdownMenuCheckboxItem checked={properties} onCheckedChange={setProperties}>{t("notesSpaces.workspace.page.properties")}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={wide} onCheckedChange={setWide}>{t("notesSpaces.workspace.page.widePage")}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={formatting} onCheckedChange={setFormatting} disabled={mode === "read"}>{t("notesSpaces.workspace.page.formatting")}</DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { setProperties(true); setHistory(true) }}><History className="size-4" />{t("notesSpaces.workspace.page.history")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={exportMarkdown}><Download className="size-4" />{t("notesSpaces.workspace.actions.exportMd")}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-destructive" onSelect={trashEntry}><Trash2 className="size-4" />{t("notesSpaces.workspace.actions.trash")}</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>
    </div>
    <div className="flex min-h-0 flex-1">
      <div ref={scroller} className="diary-document-scroller min-w-0 flex-1 overflow-auto"><div className={cn("diary-document-content", !wide && "is-readable")}>
        {entry.conversionWarning && <details className="group/legacy mb-4 text-meta text-muted-foreground"><summary className="inline-flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden"><ChevronRight size={12} className="transition-transform group-open/legacy:rotate-90" />{t("notesSpaces.workspace.page.legacy")}</summary><p className="mt-2">{t("notesSpaces.workspace.page.legacyNote")}</p></details>}
        <input ref={titleInput} readOnly={mode === "read"} onKeyDown={e => { if (e.key === "Enter" && mode !== "read") { e.preventDefault(); const editor = scroller.current?.querySelector<HTMLElement>('[contenteditable="true"]'); editor?.focus() } }} aria-label={t("notesSpaces.workspace.page.titleLabel")} value={state.title} onFocus={() => { titleBeforeEdit.current = state.title }} onBlur={() => { const oldTitle = titleBeforeEdit.current, newTitle = controller.getSnapshot().title; if (oldTitle !== newTitle) void controller.flush().then(() => utils.diary.invalidate()).catch(e => toast.error(String(e))); if (oldTitle !== newTitle && oldTitle.trim() && !["Без названия", "Untitled"].includes(oldTitle.trim()) /* i18n-ignore: default titles stored in the database */ && newTitle.trim()) void controller.flush().then(() => { void utils.diary.invalidate(); toast(t("notesSpaces.workspace.page.titleChanged"), { duration: 15000, action: { label: t("notesSpaces.workspace.page.updateLinks"), onClick: () => { void trpcClient.diary.rewriteLinks.mutate({ entryId: entry.id, oldTitle, newTitle, expectedRevision: controller.getSnapshot().revision }).then(r => { toast.success(t("notesSpaces.workspace.page.linksUpdated", { count: r.linksChanged })); void utils.diary.invalidate() }).catch(e => toast.error(String(e))) } } }) }).catch(e => toast.error(String(e))) }} onChange={e => controller.edit({ title: e.target.value })} placeholder={t("notesSpaces.untitled")} className="diary-document-title" />
        {state.conflict && <div className="mb-4 rounded-md border border-warning/40 bg-warning/10 p-3 text-body"><p>{t("notesSpaces.workspace.page.conflict")}</p><details className="my-2"><summary>{t("notesSpaces.workspace.page.viewExternal")}</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap text-meta">{state.external?.contentMarkdown}</pre></details><button className="mr-3 underline" onClick={() => { controller.resolve("mine"); save() }}>{t("notesSpaces.workspace.page.keepMine")}</button><button className="underline" onClick={() => { controller.resolve("external"); setResetHistoryToken(n => n + 1) }}>{t("notesSpaces.workspace.page.acceptExternal")}</button></div>}
        {state.error && <p role="alert" className="mb-3 text-meta text-destructive">{state.error} <button className="underline" onClick={save}>{t("common.retry")}</button></p>}
        {properties && <div className="mb-5 space-y-3 rounded-lg border border-border p-4">
          <MoodWidget mood={entry.mood} energy={entry.moodEnergy} stress={entry.moodStress} onChange={v => void updateProperties({ id: entry.id, mood: v.mood, moodEnergy: v.energy, moodStress: v.stress }).catch(e => toast.error(String(e)))} />
          <div className="flex flex-wrap items-center gap-3 text-meta">
            <span className="flex items-center gap-2">{t("notesSpaces.space")} <Select value={entry.spaceId} onValueChange={value => void updateProperties({ id: entry.id, spaceId: value, folderId: null }).catch(e => toast.error(String(e)))}><SelectTrigger aria-label={t("notesSpaces.workspace.page.moveToSpace")} className="h-7 w-auto min-w-[140px] text-meta"><SelectValue /></SelectTrigger><SelectContent>{spaces.data?.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent></Select></span>
            <span className="flex items-center gap-2">{t("notesSpaces.workspace.move.folder")} <Select value={entry.folderId ?? NO_FOLDER} onValueChange={value => void updateProperties({ id: entry.id, folderId: value === NO_FOLDER ? null : value }).catch(e => toast.error(String(e)))}><SelectTrigger aria-label={t("notesSpaces.workspace.page.moveEntry")} className="h-7 w-auto min-w-[140px] text-meta"><SelectValue /></SelectTrigger><SelectContent><SelectItem value={NO_FOLDER}>{t("notesSpaces.workspace.move.noFolder")}</SelectItem>{folders.filter(f => f.spaceId === entry.spaceId).map(f => <SelectItem key={f.id} value={f.id}>{folderPath(folders, f.id)}</SelectItem>)}</SelectContent></Select></span>
            <label className="flex items-center gap-2"><Switch aria-describedby={`diary-ai-permission-${entry.id}`} checked={!!entry.aiCanEdit} onCheckedChange={checked => void updateProperties({ id: entry.id, aiCanEdit: checked }).catch(e => toast.error(String(e)))} /> {t("notesSpaces.workspace.page.aiCanEdit")}</label>
            <IconAction label={t("notesSpaces.favorites")} size="sm" pressed={!!entry.isFavorite} onClick={() => void updateProperties({ id: entry.id, isFavorite: !entry.isFavorite }).catch(e => toast.error(String(e)))}><Star className={entry.isFavorite ? "fill-current" : undefined} /></IconAction>
            <IconAction label={t("notesSpaces.workspace.actions.pin")} size="sm" pressed={!!entry.isPinned} onClick={() => void updateProperties({ id: entry.id, isPinned: !entry.isPinned }).catch(e => toast.error(String(e)))}><Pin /></IconAction>
            <IconAction label={t("notesSpaces.workspace.page.history")} size="sm" pressed={history} onClick={() => setHistory(v => !v)}><History /></IconAction>
            <IconAction label={t("notesSpaces.workspace.actions.exportMd")} size="sm" onClick={() => void controller.flush().then(() => trpcClient.diary.markdownExport.mutate({ entryId: entry.id })).catch(e => toast.error(String(e)))}><Download /></IconAction>
            <IconAction label={t("notesSpaces.workspace.page.trashEntry")} size="sm" danger onClick={trashEntry}><Trash2 /></IconAction>
          </div>
          <p id={`diary-ai-permission-${entry.id}`} className="text-meta leading-relaxed text-muted-foreground">{t("notesSpaces.workspace.page.aiPermissionNote")}</p>
          <MediaAttachments attachments={attachments.filter(item => item.type !== "video")} editable onAttach={() => { void trpcClient.diary.addAttachment.mutate({ entryId: entry.id, pick: true }).then(() => utils.diary.invalidate()).catch(e => toast.error(String(e))) }} onRemove={attachmentId => { void trpcClient.diary.removeAttachment.mutate({ entryId: entry.id, attachmentId }).then(() => utils.diary.invalidate()).catch(e => toast.error(String(e))) }} />
          {history && <div className="max-h-80 overflow-auto">{versions.isLoading && <p className="text-meta text-muted-foreground">{t("notesSpaces.workspace.page.loadingVersions")}</p>}{versions.error && <p role="alert" className="text-meta text-destructive">{versions.error.message}</p>}{versions.data?.slice().reverse().map(v => <HistoryPreview key={v.id} version={v} onRestore={async () => { await controller.flush(); await trpcClient.diary.historyRestore.mutate({ id: entry.id, historyId: v.id, expectedRevision: controller.getSnapshot().revision }); setResetHistoryToken(n => n + 1); await utils.diary.invalidate() }} />)}</div>}
        </div>}
        {attachments.some(item => item.type === "video") && <div className="mb-5"><MediaAttachments attachments={attachments.filter(item => item.type === "video")} editable={properties} onRemove={properties ? attachmentId => { void trpcClient.diary.removeAttachment.mutate({ entryId: entry.id, attachmentId }).then(() => utils.diary.invalidate()).catch(e => toast.error(String(e))) } : undefined} /></div>}
        {!!videos.length && <div className="mb-3"><IconAction label={t("notesSpaces.workspace.page.videos")} badge={videos.length} pressed={videoVisible} onClick={() => setVideoVisible(v => !v)}><FileVideo /></IconAction><YouTubePlayer videos={videos} visible={videoVisible} onClose={() => setVideoVisible(false)} downloading={download.isPending} onDownload={(url, format) => download.mutate({ entryId: entry.id, url, format })} /></div>}
        <MarkdownEditor formatting={formatting} documentId={entry.id} cacheKey={cacheKey} value={state.markdown} mode={mode} onModeChange={setMode} onChange={markdown => { if (markdown !== controller.getSnapshot().markdown) controller.edit({ markdown }) }} onSelection={s => { controller.selection = s }} onAskSelection={text => onAsk(t("notesSpaces.workspace.page.askSelection", { text }))} onCommentSelection={commentOn} onSave={save} entries={linkEntries ?? entries} onOpenLink={target => void openLink(target).catch(e => toast.error(String(e)))} scrollTo={scrollTo} scrollRequest={scrollRequest} resetHistoryToken={resetHistoryToken} />
        <PageHierarchy entryId={entry.id} spaceId={entry.spaceId} onOpen={open} beforeChange={async () => { await controller.flush(); return controller.getSnapshot().revision }} />
      </div></div>
      {commentsOpen && <div className="diary-comments-pane"><PageComments key={entry.id} entryId={entry.id} revision={state.revision} selection={commentSelection} onClose={() => setCommentsOpen(false)} onAsk={text => { setCommentsOpen(false); onAsk(text) }} /></div>}
      {outline && <aside className="w-48 shrink-0 overflow-auto border-l border-border p-3 max-lg:absolute max-lg:right-0 max-lg:z-20 max-lg:h-1/2 max-lg:bg-background"><h3 className="mb-2 text-meta font-semibold">{t("notesSpaces.workspace.outline.title")}</h3>{headings.map(h => <button key={h.from} className="block w-full truncate py-1 text-left text-meta text-muted-foreground hover:text-foreground" style={{ paddingLeft: (h.level - 1) * 8 }} onClick={() => { setMode("live"); setScrollTo(h.from); setScrollRequest(n => n + 1) }}>{h.text}</button>)}<h3 className="mb-2 mt-6 text-meta font-semibold">{t("notesSpaces.workspace.outline.backlinks")}</h3>{links.map(l => <button key={l.id} className="block text-meta text-muted-foreground" onClick={() => open(l.id)}>{l.title}</button>)}{!links.length && <p className="text-meta text-muted-foreground">{t("notesSpaces.workspace.outline.noLinks")}</p>}</aside>}
    </div>
    <footer className="diary-document-status"><span aria-live="polite" className={cn("diary-document-save-state", (state.error || state.conflict) && "has-error")}><span aria-hidden="true" className={state.saving || state.dirty ? "is-pending" : ""} />{state.conflict ? t("notesSpaces.workspace.status.conflict") : state.error ? t("notesSpaces.workspace.status.error") : state.saving ? t("notesSpaces.workspace.page.saving") : state.dirty ? t("notesSpaces.workspace.status.draft") : t("notesSpaces.workspace.status.saved")}</span><span className="diary-document-word-count" title={t("notesSpaces.workspace.status.chars", { count: state.markdown.length })}>{t("notesSpaces.workspace.status.words", { count: wordCount })}</span></footer>
    {!!ambiguous.length && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setAmbiguous([])}><div className="w-96 rounded-xl border border-border bg-background p-4" onClick={e => e.stopPropagation()}><h3 className="mb-3">{t("notesSpaces.workspace.page.chooseEntry")}</h3>{ambiguous.map(item => <button key={item.id} className="block w-full rounded-md p-2 text-left text-body hover:bg-muted" onClick={() => { open(item.id); setAmbiguous([]) }}>{item.title}<span className="block text-meta text-muted-foreground">{item.spaceId} / {folderPath(folders, item.folderId)}</span></button>)}</div></div>}
  </div>
}

function TextDialog({ title, value = "", submit, close }: { title: string; value?: string; submit: (text: string) => Promise<unknown>; close: () => void }) {
  const t = useT()
  const [text, setText] = useState(value), [pending, setPending] = useState(false)
  const submitting = useRef(false)
  return <Modal title={title} close={close} pending={pending}><form className="space-y-4" onSubmit={e => { e.preventDefault(); if (submitting.current || !text.trim()) return; submitting.current = true; setPending(true); void submit(text.trim()).then(close).catch(e => toast.error(String(e))).finally(() => { submitting.current = false; setPending(false) }) }}>
    <Input autoFocus aria-label={title} value={text} onFocus={e => e.currentTarget.select()} onChange={e => setText(e.target.value)} />
    <div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={pending} onClick={close}>{t("common.cancel")}</Button><Button disabled={pending || !text.trim()}>{pending ? t("notesSpaces.workspace.page.saving") : value ? t("common.save") : t("common.create")}</Button></div>
  </form></Modal>
}
function QuickOpen({ open, close, spaces, folders }: { open: (id: string) => void; close: () => void; spaces: Array<{id: string; name: string}>; folders: Folder[] }) {
  const t = useT()
  const [search, setSearch] = useState(""), [selected, setSelected] = useState(0)
  const entries = trpc.diary.entriesList.useQuery({ search, includeHidden: true, limit: 50 })
  useEffect(() => setSelected(0), [search])
  return <Modal title={t("notesSpaces.workspace.quickOpen.title")} close={close}><Input autoFocus aria-label={t("notesSpaces.workspace.quickOpen.title")} placeholder={t("notesSpaces.workspace.quickOpen.placeholder")} role="combobox" aria-controls="diary-search-results" aria-expanded="true" aria-activedescendant={entries.data?.[selected] ? `search-${entries.data[selected].id}` : undefined} value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => {
    const count = entries.data?.length ?? 0
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const next = Math.max(0, Math.min(count - 1, selected + (e.key === "ArrowDown" ? 1 : -1))); setSelected(next); document.getElementById(`search-${entries.data?.[next]?.id}`)?.scrollIntoView({ block: "nearest" }) }
    if (e.key === "Enter" && entries.data?.[selected]) { e.preventDefault(); open(entries.data[selected].id) }
  }} /><div id="diary-search-results" role="listbox" className="max-h-80 overflow-auto">{entries.data?.map((e, i) => <button id={`search-${e.id}`} role="option" aria-selected={selected === i} key={e.id} className={cn("block w-full rounded-md px-3 py-2 text-left text-body hover:bg-accent", selected === i && "bg-accent")} onMouseMove={() => setSelected(i)} onClick={() => open(e.id)}><span>{e.title || t("notesSpaces.untitled")}</span><span className="block text-meta text-muted-foreground">{spaces.find(s => s.id === e.spaceId)?.name ?? t("notesSpaces.defaultSpace")}{e.folderId ? ` / ${folderPath(folders, e.folderId)}` : ""}</span></button>)}{entries.isLoading && <p className="p-3 text-body text-muted-foreground">{t("notesSpaces.workspace.quickOpen.searching")}</p>}{entries.isSuccess && !entries.data.length && <p className="p-3 text-body text-muted-foreground">{t("notesSpaces.workspace.quickOpen.none")}</p>}{entries.error && <p role="alert" className="p-3 text-body text-destructive">{entries.error.message}</p>}</div><p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground"><span><Kbd>↑</Kbd> <Kbd>↓</Kbd> {t("notesSpaces.workspace.quickOpen.select")}</span><span><Kbd>↵</Kbd> {t("notesSpaces.workspace.quickOpen.open")}</span><span><Kbd>Esc</Kbd> {t("notesSpaces.workspace.quickOpen.close")}</span></p></Modal>
}

function storedWidth(key: string, fallback: number, min: number, max: number) {
  const value = Number(localStorage.getItem(key))
  return value ? Math.max(min, Math.min(max, value)) : fallback
}
function PanelResize({ label, value, min, max, change }: { label: string; value: number; min: number; max: number; change: (value: number) => void }) {
  const drag = useRef<{ x: number; width: number } | null>(null)
  const clamp = (v: number) => Math.max(min, Math.min(max, v))
  return <div role="separator" aria-label={label} aria-orientation="vertical" aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0} className="diary-panel-resize"
    onPointerDown={e => { e.preventDefault(); drag.current = { x: e.clientX, width: value }; e.currentTarget.setPointerCapture(e.pointerId) }}
    onPointerMove={e => { if (drag.current) change(clamp(drag.current.width + e.clientX - drag.current.x)) }}
    onPointerUp={e => { drag.current = null; e.currentTarget.releasePointerCapture(e.pointerId) }}
    onLostPointerCapture={() => { drag.current = null }}
    onKeyDown={e => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); change(clamp(value + (e.key === "ArrowRight" ? 12 : -12))) } }} />
}
