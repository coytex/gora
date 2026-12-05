"use client"

import { getViewportClass } from "../mobile-shell/viewport"
import { phoneNav, PhoneSheet, usePhoneShell, usePhoneTop } from "../mobile-shell/phone"
import { filesEntry, FILES_VIEWER_SCREEN, readFilesStep, type FilesMode } from "../mobile-shell/phone/areas/files/files-steps"
import { PhoneFilesRedirect } from "../mobile-shell/phone/areas/files/phone-files-redirect"
import { PhoneActionList, type SheetAction, type SheetGroup } from "../mobile-shell/phone/areas/files/phone-action-sheet"
import { PhoneCrumbRow, PhoneFilesHeader, PhoneSearchRow } from "../mobile-shell/phone/areas/files/phone-files-chrome"
import { PhoneFilesFilters } from "../mobile-shell/phone/areas/files/phone-files-filters"
import { PhoneFilesList, PhoneTrashList } from "../mobile-shell/phone/areas/files/phone-files-list"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react"
import { useSetAtom } from "jotai"
import { toast } from "sonner"
import {
  Archive, ChevronDown, ChevronRight, Clock, Copy, Download, ExternalLink, Eye, FilePlus, Folder, FolderInput, FolderPlus, Info, LayoutDashboard, List, MessageSquare, MoreHorizontal, PanelLeft,
  Pencil, RotateCcw, Star, Trash2 as Trash, Upload, X,
} from "../../icons/gora"
import {
  ContextMenu, ContextMenuCheckboxItem, ContextMenuContent, ContextMenuItem, ContextMenuRadioGroup, ContextMenuRadioItem, ContextMenuSeparator,
  ContextMenuShortcut, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
} from "../../components/ui/context-menu"
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu"
import { Button } from "../../components/ui/button"
import { SegmentedControl } from "../../components/ui/segmented-control"
import { useIntlLocale, useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { isWebBuild } from "../../lib/utils/platform"
import { rootViewAtom, selectedAgentChatIdAtom, selectedDraftIdAtom, showNewChatFormAtom } from "../agents/atoms"
import { generateDraftId, saveNewChatDraft } from "../agents/lib/drafts"
import { DashboardHeader, DashHeaderButton } from "../dashboard/dashboard-header"
import { useFilesPathRequest, visitLocation } from "../layout/dashboard-navigation"
import { FilesCodeEditor } from "./files-code-editor"
import { ConfirmDialog, FolderPicker, GoToDialog, NameDialog, useConflictPrompt } from "./files-dialogs"
import { FilesDetails } from "./files-details"
import {
  arrowTarget, breadcrumbs, EMPTY_FILTERS, humanError, filesLabel, formatDate, formatSize, formatUsage, freeName, hasFilters, isEditable, isMarkdownName, isRunnableName, isSpecialPath, isZipName, rootLabel,
  itemsLabel, nextSelection, nextSort, parentPath, parseSort, planUploads, RECENT_PATH, searchInput, SORT_KEYS, sortLabel, STARRED_PATH, TRASH_PATH, trpcErrorCode,
  typeAheadMatch, uploadConflicts, type ConflictChoice, type FileEntryLike, type SearchFilters, type Sort, type SortKey,
} from "./files-format"
import { FilesView, type ContentMatch, type FilesViewHandle } from "./files-list"
import { FilesNoteEditor } from "./files-note-editor"
import { FilesSearch } from "./files-search"
import { FilesSidebar } from "./files-tree"
import { FilesUploadTray, type ArchiveJob } from "./files-upload-tray"
import { FilesViewer, IconAction, viewable } from "./files-viewer"
import { useFilesTransfers } from "./use-files-upload"
import "./files.css"
import { SkeletonRows } from "../../components/ui/skeleton-list"
import { LIST_CACHE_ONLY_OPTIONS } from "../../lib/list-cache"

const INTERNAL_DRAG = "application/x-gora-files"
const PAGE = 2000
/** Files at most this big are copied to the Mac on mouse-down, so dragging them to Finder starts at once. */
const DRAG_PREFETCH_BYTES = 2 * 1024 * 1024
/** Bigger ones are copied when a drag starts (for the next drag); the Mac side caps them at 512 MiB. */
const DRAG_PREPARE_BYTES = 512 * 1024 * 1024

const read = (key: string, fallback: string) => { try { return localStorage.getItem(key) ?? fallback } catch { return fallback } }
const write = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* per-viewer convenience */ } }
const fail = (error: unknown) => toast.error(humanError(error))
const native = () => (typeof window === "undefined" ? undefined : window.goraFiles)
const ref = (entry: FileEntryLike) => ({ path: entry.path, name: entry.name, kind: entry.kind, size: entry.size, mtimeMs: entry.mtimeMs })

type Dialog =
  | null
  | { kind: "mkdir"; parent: string }
  | { kind: "newFile"; parent: string }
  | { kind: "rename"; path: string; name: string }
  | { kind: "moveTo"; paths: string[]; mode: "move" | "copy" }
  | { kind: "extractTo"; path: string }
  | { kind: "purge"; ids?: string[] }
  | { kind: "goto" }

interface Clip { mode: "copy" | "cut"; paths: string[]; marker: string }
type MenuTarget = { kind: "entry"; entry: FileEntryLike } | { kind: "empty" }

/** `value`, settled for `ms` (search while typing without a request per key). */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => { const timer = setTimeout(() => setSettled(value), ms); return () => clearTimeout(timer) }, [value, ms])
  return settled
}

/** Items a typed filter loads at most to look through a big folder (beyond that: Enter searches the server). */
const FILTER_LOAD_LIMIT = 50_000

/**
 * A folder's items, loaded in pages of 2000 as the list scrolls. A refresh
 * (after any change) refetches the first page and then the pages already
 * loaded, in place: the list keeps its length and scroll position meanwhile.
 */
function useFolderListing(path: string, sort: Sort, showHidden: boolean, enabled: boolean) {
  const utils = trpc.useUtils()
  const input = { path, sort: sort.key, direction: sort.dir, offset: 0, limit: PAGE, ...(showHidden ? { showHidden: true } : {}) }
  const first = trpc.fileManager.list.useQuery(input, { enabled, ...LIST_CACHE_ONLY_OPTIONS })
  // `entries` are the rows after the first page, as the server sent them.
  const [more, setMore] = useState<{ key: string; entries: FileEntryLike[]; hasMore: boolean } | null>(null)
  const loading = useRef(false)
  const key = `${path}|${sort.key}|${sort.dir}|${showHidden}`
  const extra = more?.key === key ? more : null
  const firstEntries = (first.data?.entries ?? []) as FileEntryLike[]
  const entries = useMemo(() => {
    if (!extra) return firstEntries
    // Until the loaded pages are refetched, an item that moved between pages is shown once.
    const seen = new Set(firstEntries.map((e) => e.path))
    return [...firstEntries, ...extra.entries.filter((e) => !seen.has(e.path))]
  }, [first.data, extra])
  const hasMore = extra ? extra.hasMore : Boolean(first.data?.hasMore)
  const loaded = firstEntries.length + (extra?.entries.length ?? 0)
  /** True when a page came; false when there was nothing to load, a load was already running, or it failed. */
  const loadMore = useCallback(async (): Promise<boolean> => {
    if (!hasMore || loading.current || !first.data) return false
    loading.current = true
    try {
      const page = await utils.fileManager.list.fetch({ ...input, offset: loaded })
      setMore({ key, entries: [...(extra?.entries ?? []), ...(page.entries as FileEntryLike[])], hasMore: page.hasMore })
      return true
    } catch (error) { fail(error); return false } finally { loading.current = false }
  }, [hasMore, first.data, loaded, key, extra])

  // The first page was refetched: bring the pages after it up to date, as many rows as were loaded.
  const seenUpdate = useRef(0)
  useEffect(() => {
    const previous = seenUpdate.current
    seenUpdate.current = first.dataUpdatedAt
    if (!previous || !first.dataUpdatedAt || previous === first.dataUpdatedAt || !first.data) return
    const current = more?.key === key ? more : null
    if (!current?.entries.length) return
    let cancelled = false
    loading.current = true
    void (async () => {
      const rows: FileEntryLike[] = []
      let offset = first.data!.entries.length, next = true
      while (next && rows.length < current.entries.length) {
        const page = await utils.fileManager.list.fetch({ ...input, offset, limit: PAGE }, { staleTime: 0 })
        rows.push(...(page.entries as FileEntryLike[]))
        offset += page.entries.length
        next = page.hasMore && page.entries.length > 0
      }
      if (!cancelled) setMore({ key, entries: rows, hasMore: next })
    })().catch(() => {}).finally(() => { loading.current = false })
    return () => { cancelled = true }
  }, [first.dataUpdatedAt])
  return { entries, total: first.data?.total ?? 0, hasMore, loaded, loadMore, isLoading: first.isLoading, fetching: Boolean(first.isFetching), error: first.error }
}

/**
 * `mount` says where this instance lives. The «Файлы» section page (`legacy`, what the desktop atoms show) is the whole
 * workspace on desktop and tablet; on a phone it only hands over to the phone's `files` screen (`screen`), which mounts the
 * same workspace with its folder / file read from the phone stack (mobile-shell/phone/areas/files).
 */
export function FilesWorkspace({ mount = "legacy" }: { mount?: "legacy" | "screen" } = {}) {
  const phoneShell = usePhoneShell()
  if (phoneShell && mount === "legacy") return <PhoneFilesRedirect />
  return <FilesWorkspaceInner phone={phoneShell && mount === "screen"} />
}

type PhoneSheetState =
  | null
  | { kind: "entry"; entry: FileEntryLike }
  | { kind: "trashItem"; id: string; name: string }
  | { kind: "batch" }
  | { kind: "add" }
  | { kind: "view" }
  | { kind: "places" }
  | { kind: "filters" }
  | { kind: "viewer" }

function FilesWorkspaceInner({ phone }: { phone: boolean }) {
  const t = useT()
  // Phone: the folder and the open file come from the top entry of the phone stack (folders and the viewer are history steps).
  const phoneTop = usePhoneTop()
  const step = phone ? readFilesStep(phoneTop) : null
  const phoneRef = useRef(phone)
  phoneRef.current = phone
  const locale = useIntlLocale()
  const utils = trpc.useUtils()
  const api = native()
  // What only a Mac can do (open in a Mac app, reveal in Finder, drag a file out): the browser's bridge has none of it.
  const macApp = isWebBuild() ? undefined : api
  const [path, setPathState] = useState(() => step?.path ?? read("files:path", "library"))
  const [view, setView] = useState<"list" | "grid">(() => (read("files:view", "list") === "grid" ? "grid" : "list"))
  const [sort, setSortState] = useState<Sort>(() => parseSort(read("files:sort", "")))
  const [showHidden, setShowHiddenState] = useState(() => read("files:hidden", "0") === "1")
  const [sidebar, setSidebarState] = useState(() => read("files:sidebar", getViewportClass() === "phone" ? "0" : "1") === "1")
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [detailsPath, setDetailsPath] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ path: string; kind: "note" | "code" } | null>(null)
  /** The file shown on the whole page (row path). */
  const [viewing, setViewing] = useState<string | null>(null)
  /** The files ← → go through, fixed when the viewer opens (a refetch must not reorder them; later pages are appended). */
  const [viewOrder, setViewOrder] = useState<string[]>([])
  /** → at the last loaded file: the file to go on from once the next page comes. */
  const [advance, setAdvance] = useState<string | null>(null)
  /** A rename of the viewed file is on its way into the listing. */
  const [renamedTo, setRenamedTo] = useState<string | null>(null)
  const [filter, setFilter] = useState("")
  const [searchQuery, setSearchQuery] = useState<string | null>(null)
  const [filters, setFilters] = useState<SearchFilters>(EMPTY_FILTERS)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [clip, setClip] = useState<Clip | null>(null)
  const [menu, setMenu] = useState<MenuTarget>({ kind: "empty" })
  const [dropActive, setDropActive] = useState(false)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [jobIds, setJobIds] = useState<string[]>([])
  const [sheet, setSheet] = useState<PhoneSheetState>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const viewRef = useRef<FilesViewHandle>(null)
  const typed = useRef({ text: "", at: 0 })
  const clipboardEvent = useRef(0)
  const dragReady = useRef(new Map<string, string>())
  const nativeDrag = useRef<{ paths: string[]; localPaths: Set<string> } | null>(null)
  const dragCacheRoot = useRef<string | null>(null)
  const internalDrag = useRef(false)
  const hintedDragOut = useRef(false)
  const conflicts = useConflictPrompt()
  const loadingRef = useRef(false)

  const isTrash = path === TRASH_PATH
  const isStarred = path === STARRED_PATH
  const isRecent = path === RECENT_PATH
  const isFolder = !isSpecialPath(path)
  const searching = searchQuery !== null && !isTrash
  const roots = trpc.fileManager.roots.useQuery(undefined, { staleTime: 60_000 })
  // Root names follow this device's language (the server's names are the fallback for roots the app does not know).
  const localRoots = useMemo(() => (roots.data ?? []).map((root) => ({ ...root, label: rootLabel(root, t) })), [roots.data, t])
  const rootLabels = useMemo(() => Object.fromEntries(localRoots.map((root) => [root.id, root.label])), [localRoots])
  const usage = trpc.fileManager.usage.useQuery(undefined, { staleTime: 60_000, refetchInterval: 5 * 60_000 })
  const listing = useFolderListing(path, sort, showHidden, isFolder && !searching)
  const trash = trpc.fileManager.trashList.useQuery(undefined, { enabled: isTrash })
  const starred = trpc.fileManager.starred.useQuery(undefined, { enabled: isStarred && !searching })
  const recent = trpc.fileManager.recent.useQuery({ limit: 200 }, { enabled: isRecent && !searching })
  const searchPath = isFolder ? path : undefined
  const settledQuery = useDebounced(searchQuery, 300)
  const nameSearch = useMemo(() => (searching && settledQuery !== null && !filters.content ? searchInput(settledQuery, filters, { path: searchPath, showHidden }) : null), [searching, settledQuery, filters, searchPath, showHidden])
  const search = trpc.fileManager.search.useQuery(nameSearch ?? { query: "" }, { enabled: Boolean(nameSearch) })
  const contentQuery = searching && filters.content ? (settledQuery ?? "").trim() : ""
  const contentSearch = trpc.fileManager.searchContent.useQuery({ query: contentQuery, path: searchPath, limit: 200, ...(showHidden ? { showHidden: true } : {}) }, { enabled: contentQuery.length >= 2, retry: false })
  const jobs = trpc.fileManager.jobs.useQuery(undefined, {
    enabled: jobIds.length > 0,
    refetchInterval: (query) => ((query.state.data ?? []).some((job) => jobIds.includes(job.id) && job.state === "running") ? 1000 : false),
  })

  const refresh = useCallback(() => {
    void utils.fileManager.list.invalidate()
    void utils.fileManager.trashList.invalidate()
    void utils.fileManager.search.invalidate()
    void utils.fileManager.starred.invalidate()
    void utils.fileManager.recent.invalidate()
    void utils.fileManager.stat.invalidate()
  }, [utils])
  const transfers = useFilesTransfers(useCallback(() => { void utils.fileManager.list.invalidate(); void utils.fileManager.usage.invalidate() }, [utils]))

  // ── Mutations ──
  const mkdir = trpc.fileManager.mkdir.useMutation({ onSuccess: refresh, onError: fail })
  const createFile = trpc.fileManager.createFile.useMutation({ onError: fail })
  const rename = trpc.fileManager.rename.useMutation({ onSuccess: refresh, onError: (error) => toast.error(trpcErrorCode(error) === "CONFLICT" ? t("files.workspace.nameTaken") : error.message) })
  const move = trpc.fileManager.move.useMutation()
  const copy = trpc.fileManager.copy.useMutation()
  const restore = trpc.fileManager.restore.useMutation({ onSuccess: refresh, onError: fail })
  const purge = trpc.fileManager.purge.useMutation({ onSuccess: refresh, onError: fail })
  const legacyDownload = trpc.fileManager.download.useMutation({ onSuccess: (r) => toast.success(r.saved.length === 1 ? t("files.workspace.savedDownloads") : t("files.workspace.savedDownloadsMany", { count: r.saved.length })), onError: fail })
  const pickUploads = trpc.fileManager.pickUploads.useMutation({ onError: fail })
  const star = trpc.fileManager.star.useMutation({ onSuccess: refresh, onError: fail })
  const unstar = trpc.fileManager.unstar.useMutation({ onSuccess: refresh, onError: fail })
  const compress = trpc.fileManager.compress.useMutation({ onError: fail })
  const extract = trpc.fileManager.extract.useMutation({ onError: fail })
  const cancelJob = trpc.fileManager.cancelJob.useMutation({ onError: fail })
  // «Недавние» counts explicit opens only (preview, «Открыть в приложении»); the
  // editor's readText records on its own, downloads and drag copies never do.
  const markRecent = trpc.fileManager.markRecent.useMutation({ onSuccess: () => void utils.fileManager.recent.invalidate(), onError: () => {} })
  const trashMutation = trpc.fileManager.trash.useMutation({
    onSuccess: (items) => {
      refresh()
      setSelected(new Set()); setDetailsPath(null)
      toast(items.length === 1 ? t("files.workspace.trashed") : t("files.workspace.trashedMany", { items: itemsLabel(items.length) }), { action: { label: t("files.workspace.undo"), onClick: () => restore.mutate({ ids: items.map((i) => i.id) }) }, duration: 6000 })
    },
    onError: fail,
  })
  const createNote = trpc.fileManager.createNote.useMutation({ onSuccess: (entry) => { refresh(); startEditing(entry.path, "note") }, onError: fail })

  const setSort = (next: Sort) => { setSortState(next); write("files:sort", JSON.stringify(next)) }
  const setShowHidden = (next: boolean) => { setShowHiddenState(next); write("files:hidden", next ? "1" : "0") }
  const setSidebar = (next: boolean) => { setSidebarState(next); write("files:sidebar", next ? "1" : "0") }
  const changeView = (next: "list" | "grid") => { setView(next); write("files:view", next) }

  /** Shows a folder (or :trash, :starred, :recent): local state only. On a phone the stack entry says which one. */
  const applyPath = useCallback((next: string) => {
    setPathState(next)
    if (next !== TRASH_PATH) write("files:path", next)
    setSelected(new Set()); setAnchor(null); setDetailsPath(null); setFilter(""); setSearchQuery(null); setEditing(null); setViewing(null); setAdvance(null); setSearchOpen(false)
  }, [])
  /** Opens a folder. On a phone that is one step of the stack (Back returns to the folder before). */
  const navigate = useCallback((next: string) => {
    if (phoneRef.current) {
      const current = phoneNav.top()
      phoneNav.push(filesEntry(current.tab, { path: next }))
    }
    applyPath(next)
  }, [applyPath])

  // ── Phone: the viewer and the editors are steps of the stack too (screen `files-viewer`, full screen) ──
  const onViewerStep = () => { const top = phoneNav.top(); return top.kind === "screen" && top.id === FILES_VIEWER_SCREEN }
  const openInStep = (openPath: string, mode: FilesMode) => {
    const current = phoneNav.top()
    const entry = filesEntry(current.tab, { path: readFilesStep(current)?.path ?? path, open: openPath, mode })
    if (onViewerStep()) phoneNav.replace(entry); else phoneNav.push(entry)
  }
  const startEditing = (editPath: string, kind: "note" | "code") => {
    if (phone) openInStep(editPath, kind)
    setEditing({ path: editPath, kind })
  }
  /** Leaves the viewer / an editor: on a phone that is Back, so the stack and the screen agree. */
  const leaveViewer = () => {
    if (phone && onViewerStep()) phoneNav.close()
    setViewing(null); setEditing(null)
  }
  useEffect(() => {
    if (!step) return
    if (step.path && step.path !== path) applyPath(step.path)
    if (step.mode === "view" && step.open) { setEditing(null); setViewing((current) => (current === step.open ? current : step.open)) }
    else if ((step.mode === "note" || step.mode === "code") && step.open) { setViewing(null); setEditing((current) => (current?.path === step.open && current.kind === step.mode ? current : { path: step.open!, kind: step.mode as "note" | "code" })) }
    else { setViewing(null); setEditing(null) }
  }, [step?.path, step?.open, step?.mode])
  // The window titlebar owns Back/Forward: every folder shown goes into its history (⌘[ / ⌘]).
  useEffect(() => { visitLocation({ section: "files", path }) }, [path])
  useFilesPathRequest(navigate)
  useEffect(() => { void api?.dragCacheRoot().then((root) => { dragCacheRoot.current = root }).catch(() => {}) }, [api])
  // Files opened in a Mac app: each save there goes back to the server.
  useEffect(() => api?.onWriteback?.((event) => {
    if (event.state === "saving") return
    refresh()
    void utils.fileManager.readText.invalidate()
    // Conflicts and failures also come as a Mac notification (shown even when «Файлы» is closed).
    if (event.notified) return
    if (event.state === "saved") toast.success(t("files.workspace.savedOnServer", { name: event.name }), { duration: 2500 })
    else if (event.state === "conflict") toast.warning(t("files.workspace.changedOnServer", { name: event.name }), { description: event.copyName ? t("files.workspace.copySavedAs", { name: event.copyName }) : undefined, duration: 10_000 })
    else if (event.state === "failed") toast.error(t("files.workspace.saveFailed", { name: event.name }), { description: event.error ?? undefined })
  }), [api, refresh, utils])

  // ── What is shown ──
  const contentMatches = useMemo(() => {
    if (!contentSearch.data) return undefined
    return new Map<string, ContentMatch[]>(contentSearch.data.files.map((file) => [file.path, file.matches]))
  }, [contentSearch.data])
  const entries: FileEntryLike[] = useMemo(() => {
    if (searching) {
      if (filters.content) return (contentSearch.data?.files ?? []).map((file) => ({ name: file.name, path: file.path, kind: "file" as const, size: 0, mtimeMs: 0, mime: null, partial: true }))
      return (search.data ?? []) as FileEntryLike[]
    }
    const all = (isStarred ? starred.data ?? [] : isRecent ? recent.data ?? [] : listing.entries) as FileEntryLike[]
    const needle = filter.trim().toLocaleLowerCase(locale)
    return needle ? all.filter((e) => e.name.toLocaleLowerCase(locale).includes(needle)) : all
  }, [locale, searching, filters.content, contentSearch.data, search.data, isStarred, starred.data, isRecent, recent.data, listing.entries, filter])
  // A typed filter looks through the whole folder: the rest of a big one is loaded (up to FILTER_LOAD_LIMIT).
  const filterLoading = Boolean(filter.trim()) && isFolder && !searching && listing.hasMore && listing.loaded < FILTER_LOAD_LIMIT
  useEffect(() => { if (filterLoading) void listing.loadMore() }, [filterLoading, listing.entries])
  const filterPartial = Boolean(filter.trim()) && isFolder && !searching && listing.hasMore
  const order = useMemo(() => entries.map((e) => e.path), [entries])
  const byPath = useMemo(() => new Map(entries.map((e) => [e.path, e])), [entries])
  const selection = useMemo(() => [...selected].filter((p) => byPath.has(p) || isTrash), [selected, byPath, isTrash])
  const selectedEntries = useMemo(() => selection.map((p) => byPath.get(p)).filter((e): e is FileEntryLike => Boolean(e)), [selection, byPath])
  const detailsEntry = detailsPath ? byPath.get(detailsPath) ?? null : null
  // Pages loaded while viewing join the end of the order.
  useEffect(() => {
    if (!viewing) return
    setViewOrder((current) => {
      const known = new Set(current)
      const added = entries.filter((e) => e.kind === "file" && !known.has(e.path)).map((e) => e.path)
      return added.length ? [...current, ...added] : current
    })
  }, [entries, viewing])
  const viewerFiles = useMemo(() => viewOrder.map((p) => byPath.get(p)).filter((e): e is FileEntryLike => Boolean(e && e.kind === "file")), [viewOrder, byPath])
  const viewingIndex = viewing ? viewerFiles.findIndex((e) => e.path === viewing) : -1
  const viewingEntry = viewingIndex >= 0 ? viewerFiles[viewingIndex]! : null
  const viewerMore = isFolder && !searching && !filter && listing.hasMore
  // The file left the listing (deleted, moved): back to the folder, keyboard on the list.
  useEffect(() => {
    if (viewingEntry && renamedTo === viewingEntry.path) setRenamedTo(null)
    if (!viewing || viewingEntry || loadingRef.current || listing.fetching || renamedTo === viewing) return
    if (phone) { leaveViewer(); return }
    setViewing(null); setTimeout(() => rootRef.current?.focus(), 0)
  }, [viewing, viewingEntry, listing.fetching, renamedTo])
  // → at the last loaded file: the next page came, go on.
  useEffect(() => {
    if (!advance) return
    if (advance !== viewing) { setAdvance(null); return }
    if (viewingIndex >= 0 && viewingIndex < viewerFiles.length - 1) { setAdvance(null); showFile(viewerFiles[viewingIndex + 1]!) }
    else if (!listing.hasMore) setAdvance(null)
  }, [advance, viewing, viewerFiles, viewingIndex, listing.hasMore])
  const cutPaths = useMemo(() => new Set(clip?.mode === "cut" ? clip.paths : []), [clip])
  const crumbs = breadcrumbs(path, rootLabels)
  const here = crumbs[crumbs.length - 1]?.label ?? t("files.workspace.folderFallback")

  // Keep the selection to what exists after a refresh.
  useEffect(() => { if (!isTrash) setSelected((current) => { const next = new Set([...current].filter((p) => byPath.has(p))); return next.size === current.size ? current : next }) }, [byPath, isTrash])

  // ── Opening ──
  const openEntry = (entry: FileEntryLike) => {
    if (entry.link) {
      if (!entry.link.path) { toast.error(entry.link.broken ? t("files.workspace.linkBroken") : t("files.workspace.linkOutside")); return }
      if (entry.kind === "dir") { navigate(entry.link.path); return }
    }
    if (entry.kind === "dir") { navigate(entry.path); return }
    void utils.fileManager.recent.invalidate()
    if (isMarkdownName(entry.name) && isEditable(entry)) { startEditing(entry.link?.path ?? entry.path, "note"); return }
    if (isEditable(entry)) { startEditing(entry.link?.path ?? entry.path, "code"); return }
    // Pictures, video, audio, PDF and big texts open on the whole page; other files in their Mac app.
    if (viewable(entry)) {
      setViewOrder(entries.filter((e) => e.kind === "file").map((e) => e.path))
      showFile(entry)
      markRecent.mutate({ path: entry.link?.path ?? entry.path })
      return
    }
    // Programs, scripts, disk images and archives never open on the Mac from here: their details instead.
    if (macApp && !isRunnableName(entry.name)) { void openInApp(entry); return }
    markRecent.mutate({ path: entry.link?.path ?? entry.path })
    setDetailsPath(entry.path)
  }
  /** Shows a file in the viewer (← → too); only an explicit open counts for «Недавние». */
  const showFile = (entry: FileEntryLike) => {
    if (phone) openInStep(entry.path, "view")
    setViewing(entry.path)
    // On a phone a selection means «selecting»: opening a file must not leave it ticked in the folder behind.
    if (!phone) setSelected(new Set([entry.path]))
    setAnchor(entry.path)
    if (detailsPath) setDetailsPath(entry.path)
  }
  const canOpenInApp = (entry: FileEntryLike) => Boolean(macApp) && entry.kind === "file" && !isRunnableName(entry.name)
  const openInApp = async (entry: FileEntryLike) => {
    if (!macApp) return
    const pending = entry.size > 20 * 1024 * 1024 ? toast.loading(t("files.workspace.preparing", { name: entry.name })) : null
    try {
      const result = await macApp.open({ ...ref(entry), readOnly: Boolean(entry.readOnly || entry.link) })
      markRecent.mutate({ path: entry.link?.path ?? entry.path })
      if (result.syncing) toast(t("files.workspace.openedOnMac", { name: entry.name }), { description: t("files.workspace.openedOnMacHint") })
      else if (result.copy) toast(t("files.workspace.copyOpened"), {
        description: result.reason ?? (entry.readOnly || entry.link ? t("files.workspace.copyReadOnly") : t("files.workspace.copyNoSync")),
      })
    } catch (error) { fail(error) } finally { if (pending !== null) toast.dismiss(pending) }
  }
  const revealInDrive = async (entry: FileEntryLike) => {
    if (!macApp) return
    const { revealed } = await macApp.revealInDrive(entry.path).catch(() => ({ revealed: false }))
    if (!revealed) toast(t("files.workspace.driveOff"), { description: t("files.workspace.driveOffHint") })
  }
  const showInFolder = (entry: FileEntryLike) => {
    const parent = parentPath(entry.path)
    if (!parent) return
    navigate(parent)
    setTimeout(() => { setSelected(new Set(phoneRef.current ? [] : [entry.path])); setAnchor(entry.path) }, 0)
  }

  const attachToChat = async (entryPath: string) => {
    // The chat takes the screen: the viewer must not keep the keyboard behind it.
    setViewing(null)
    try {
      const { path: absolute } = await utils.fileManager.absolutePath.fetch({ path: entryPath })
      const draftId = generateDraftId()
      saveNewChatDraft(draftId, t("files.workspace.attachDraft", { path: absolute }))
      setSelectedChatId(null); setShowNewChatForm(false); setSelectedDraftId(draftId); setRootView("workspace")
    } catch (error) { fail(error) }
  }
  const setRootView = useSetAtom(rootViewAtom)
  const setSelectedChatId = useSetAtom(selectedAgentChatIdAtom)
  const setSelectedDraftId = useSetAtom(selectedDraftIdAtom)
  const setShowNewChatForm = useSetAtom(showNewChatFormAtom)

  // ── Downloads ──
  const download = async (items: FileEntryLike[], saveAs = false) => {
    if (!items.length) return
    if (!api) {
      const files = items.filter((e) => e.kind === "file").map((e) => e.path)
      if (files.length) legacyDownload.mutate({ paths: files })
      return
    }
    try {
      const parent = items.length > 1 ? parentPath(items[0]!.path) : null
      const zipName = items.length > 1 && parent && items.every((e) => parentPath(e.path) === parent) ? `${breadcrumbs(parent, rootLabels).pop()?.label ?? t("files.workspace.archiveName")}.zip` : undefined
      const result = await api.download({ entries: items.map(ref), saveAs, zipName })
      if (result.started) toast(items.length === 1 && items[0]!.kind === "file" ? t("files.workspace.downloading", { name: items[0]!.name }) : t("files.workspace.buildingArchive"), { description: result.destination.replace(/^\/Users\/[^/]+/, "~") })
    } catch (error) { fail(error) }
  }

  // ── Move and copy, with «Заменить / Оставить оба / Пропустить» ──
  const transfer = async (mode: "move" | "copy", paths: string[], to: string) => {
    const mutation = mode === "move" ? move : copy
    const sources = paths.filter((p) => mode === "copy" || parentPath(p) !== to).filter((p) => !(to === p || to.startsWith(`${p}/`)))
    if (!sources.length) { if (paths.some((p) => to === p || to.startsWith(`${p}/`))) toast.error(t("files.workspace.moveIntoSelf")); return false }
    // Copying into the same folder makes a numbered copy (⌘D).
    const sameFolder = mode === "copy" && sources.every((p) => parentPath(p) === to)
    try {
      await mutation.mutateAsync({ paths: sources, to, onConflict: sameFolder ? "keepBoth" : "error" })
    } catch (error) {
      if (trpcErrorCode(error) !== "CONFLICT") { fail(error); return false }
      const existing = await utils.fileManager.list.fetch({ path: to, showHidden: true }).then((page) => page.entries).catch(() => [])
      const names = new Set(existing.map((e) => e.name))
      const clashes = sources.filter((p) => names.has(p.split("/").pop()!))
      const kinds = Object.fromEntries(sources.map((p) => [p.split("/").pop()!, byPath.get(p)?.kind ?? "file"])) as Record<string, "dir" | "file">
      const choices = await conflicts.ask(clashes.map((p) => p.split("/").pop()!), kinds, mode)
      if (!choices) return false
      const groups = new Map<ConflictChoice | "none", string[]>()
      for (const p of sources) {
        const choice = choices.get(p.split("/").pop()!) ?? "none"
        groups.set(choice, [...(groups.get(choice) ?? []), p])
      }
      try {
        for (const [choice, group] of groups) {
          if (choice === "skip") continue
          await mutation.mutateAsync({ paths: group, to, onConflict: choice === "none" ? "error" : choice })
        }
      } catch (inner) { fail(inner); refresh(); return false }
    }
    refresh()
    return true
  }
  const moveTo = async (paths: string[], to: string, copyInstead: boolean) => {
    if (await transfer(copyInstead ? "copy" : "move", paths, to)) {
      setSelected(new Set())
      toast.success(t(copyInstead ? "files.workspace.copied" : "files.workspace.moved", { items: itemsLabel(paths.length) }), { action: { label: t("common.open"), onClick: () => navigate(to) } })
    }
  }

  // ── Uploads (files, folders, Finder clipboard) with conflicts ──
  const startUpload = async (localPaths: string[], dir: string) => {
    if (!localPaths.length || isSpecialPath(dir)) return
    if (!api) { await transfers.enqueue(localPaths.map((localPath) => ({ localPath, dir }))); return }
    try {
      const inspected = await api.inspect(localPaths)
      for (const item of inspected.filter((i) => i.error)) toast.error(item.error!)
      const items = inspected.filter((i) => !i.error)
      if (!items.length) return
      // Hidden names count too: a listing without them is not enough.
      const existing = dir === path && !listing.hasMore && showHidden
        ? new Set(listing.entries.map((e) => e.name))
        : new Set((await utils.fileManager.list.fetch({ path: dir, showHidden: true })).entries.map((e) => e.name))
      const clashes = uploadConflicts(items.map((i) => i.name), existing)
      const choices = clashes.length ? await conflicts.ask(clashes, Object.fromEntries(items.map((i) => [i.name, i.kind])), "upload") : new Map<string, ConflictChoice>()
      if (!choices) return
      const plan = planUploads(items, dir, existing, (name) => choices.get(name))
      if (!plan.length) return
      const result = await transfers.enqueue(plan)
      if (result.files > 50) toast(t("files.workspace.queuedFiles", { count: result.files }), { description: t("files.workspace.queuedHint") })
    } catch (error) { fail(error) }
  }
  const pickAndUpload = async (folders: boolean, dir = path) => {
    try {
      const picked = api ? await api.pick({ folders }) : (await pickUploads.mutateAsync()).paths
      if (picked.length) await startUpload(picked, dir)
    } catch (error) { fail(error) }
  }

  // ── Clipboard: ⌘C / ⌘X / ⌘V (Finder files paste as an upload) ──
  const targetDir = () => (isFolder ? path : null)
  const doCopy = (mode: "copy" | "cut", event?: ClipboardEvent) => {
    if (!selection.length || isTrash) return false
    const marker = `gora-files:${mode}:${Date.now()}`
    const names = selectedEntries.map((e) => e.name).join("\n")
    if (event) { event.clipboardData.setData("text/plain", names); event.clipboardData.setData("application/x-gora-files", marker); event.preventDefault() }
    else void navigator.clipboard?.writeText(names).catch(() => {})
    setClip({ mode, paths: [...selection], marker: event ? marker : names })
    toast(mode === "cut" ? t("files.workspace.cut", { items: itemsLabel(selection.length) }) : t("files.workspace.copied", { items: itemsLabel(selection.length) }), { duration: 2500 })
    return true
  }
  const pasteInto = async (dir: string | null, event?: ClipboardEvent, moveInstead = false) => {
    if (!dir) return
    const pasteOurs = async (current: Clip) => {
      const ok = await transfer(current.mode === "cut" || moveInstead ? "move" : "copy", current.paths, dir)
      if (ok && current.mode === "cut") setClip(null)
    }
    // Our own ⌘C is still on the clipboard (or we cannot read it): paste the server items.
    if (clip && (!event || event.clipboardData.getData("application/x-gora-files") === clip.marker)) { await pasteOurs(clip); return }
    // Otherwise files copied in Finder upload; with nothing there, our last ⌘C still pastes.
    const osFiles = event ? Array.from(event.clipboardData.files).map((file) => window.webUtils?.getPathForFile(file)).filter((p): p is string => Boolean(p)) : []
    const local = osFiles.length ? osFiles : api ? await api.clipboardPaths().catch(() => []) : []
    if (local.length) await startUpload(local, dir)
    else if (clip) await pasteOurs(clip)
    else toast(t("files.workspace.clipboardEmpty"), { description: t("files.workspace.clipboardEmptyHint") })
  }
  const onCopyEvent = (event: ClipboardEvent<HTMLDivElement>) => { if (inField(event.target) || viewing) return; clipboardEvent.current = Date.now(); doCopy("copy", event) }
  const onCutEvent = (event: ClipboardEvent<HTMLDivElement>) => { if (inField(event.target) || viewing) return; clipboardEvent.current = Date.now(); doCopy("cut", event) }
  const onPasteEvent = (event: ClipboardEvent<HTMLDivElement>) => {
    if (inField(event.target) || editing || viewing) return
    clipboardEvent.current = Date.now()
    event.preventDefault()
    void pasteInto(targetDir(), event)
  }
  /** The menu normally turns ⌘C/⌘X/⌘V into clipboard events; when it does not, the key does it. */
  const viaKey = (run: () => void) => { const at = Date.now(); setTimeout(() => { if (clipboardEvent.current < at) run() }, 80) }

  // ── Selection ──
  const click = (entry: FileEntryLike, event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => {
    const next = nextSelection(order, selected, anchor, entry.path, { toggle: event.metaKey || event.ctrlKey, range: event.shiftKey })
    setSelected(next.selected); setAnchor(next.anchor)
    if (detailsPath && !event.metaKey && !event.shiftKey && !event.ctrlKey) setDetailsPath(entry.path)
  }
  const check = (entry: FileEntryLike, event: { shiftKey: boolean }) => {
    const next = nextSelection(order, selected, anchor, entry.path, { toggle: true, range: event.shiftKey })
    setSelected(next.selected); setAnchor(next.anchor)
  }
  const focusIndex = (index: number, extend: boolean) => {
    const target = order[index]
    if (!target) return
    if (extend && anchor) setSelected(nextSelection(order, selected, anchor, target, { range: true }).selected)
    else setSelected(new Set([target]))
    if (!extend) setAnchor(target)
    viewRef.current?.scrollToIndex(index)
    if (detailsPath) setDetailsPath(target)
  }

  // ── Keyboard (Finder's map) ──
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (editing || viewing || target.closest(".cm-editor") || target.closest("[role=dialog]") || target.closest("[role=menu]")) return
    if (inField(target)) {
      if (event.key === "Escape") { (target as HTMLInputElement).blur(); setFilter(""); rootRef.current?.focus() }
      if (event.key === "ArrowDown" && target === searchRef.current) { event.preventDefault(); rootRef.current?.focus(); focusIndex(0, false) }
      return
    }
    const meta = event.metaKey || event.ctrlKey
    const key = event.key
    const focused = anchor ? byPath.get(anchor) : undefined
    const lower = key.length === 1 ? key.toLowerCase() : key
    const handled = () => event.preventDefault()
    if (meta && lower === "f") { handled(); searchRef.current?.focus(); return }
    if (meta && lower === "a") { handled(); setSelected(new Set(order)); return }
    if (meta && key === "ArrowUp") { handled(); const up = parentPath(path); if (up) navigate(up); return }
    if (meta && (key === "ArrowDown" || lower === "o") && focused) { handled(); if (event.altKey && canOpenInApp(focused)) void openInApp(focused); else openEntry(focused); return }
    if (meta && lower === "1") { handled(); changeView("grid"); return }
    if (meta && lower === "2") { handled(); changeView("list"); return }
    if (meta && event.shiftKey && (key === "." || key === ">")) { handled(); setShowHidden(!showHidden); return }
    if (meta && event.shiftKey && lower === "g") { handled(); setDialog({ kind: "goto" }); return }
    if (meta && event.altKey && lower === "s") { handled(); setSidebar(!sidebar); return }
    if (meta && lower === "i") { handled(); if (focused) setDetailsPath(detailsPath === focused.path ? null : focused.path); return }
    if (meta && lower === "r" && !event.shiftKey) { handled(); refresh(); return }
    if (meta && lower === "n" && isFolder) { handled(); if (event.altKey) createNote.mutate({ dir: path }); else setDialog({ kind: "mkdir", parent: path }); return }
    if (meta && lower === "c" && !event.shiftKey) { viaKey(() => doCopy("copy")); return }
    if (meta && lower === "x") { viaKey(() => doCopy("cut")); return }
    if (meta && lower === "v") { if (event.altKey) { handled(); void pasteInto(targetDir(), undefined, true) } else viaKey(() => void pasteInto(targetDir())); return }
    if (meta && lower === "d" && selection.length && isFolder) { handled(); void transfer("copy", selection, path); return }
    if (meta && event.shiftKey && key === "Backspace" && isTrash) { handled(); setDialog({ kind: "purge" }); return }
    if (meta && lower === "l" && focused && !isTrash) { handled(); (focused.starred ? unstar : star).mutate({ paths: selection.length ? selection : [focused.path] }); return }
    if (key === "Escape") { if (detailsPath) setDetailsPath(null); else if (clip?.mode === "cut") setClip(null); else setSelected(new Set()); return }
    if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageDown", "PageUp"].includes(key)) {
      if (meta) return
      const columns = view === "grid" ? viewRef.current?.columns() ?? 1 : 1
      if (view === "list" && (key === "ArrowLeft" || key === "ArrowRight")) return
      const next = arrowTarget(anchor ? order.indexOf(anchor) : -1, key, columns, order.length)
      if (next !== null) { handled(); focusIndex(next, event.shiftKey) }
      return
    }
    if (isTrash) {
      if ((key === "Backspace" || key === "Delete") && selection.length) { handled(); setDialog({ kind: "purge", ids: selection }) }
      return
    }
    if (!focused) return
    // Finder: Return renames; links (read-only) open instead.
    if (key === "Enter") { handled(); if (focused.readOnly || focused.link) openEntry(focused); else setDialog({ kind: "rename", path: focused.path, name: focused.name }); return }
    if (key === "F2") { handled(); setDialog({ kind: "rename", path: focused.path, name: focused.name }); return }
    if (key === " ") { handled(); setDetailsPath(detailsPath === focused.path ? null : focused.path); return }
    if (key === "Backspace" || key === "Delete") { handled(); trashMutation.mutate({ paths: selection.length ? selection : [focused.path] }); return }
    // Type the first letters of a name to jump to it.
    if (key.length === 1 && !meta && !event.altKey && key !== " ") {
      const now = Date.now()
      typed.current = { text: now - typed.current.at < 900 ? typed.current.text + key : key, at: now }
      const index = typeAheadMatch(entries.map((e) => e.name), typed.current.text, typed.current.text.length > 1 ? Math.max(0, order.indexOf(anchor ?? "")) : order.indexOf(anchor ?? "") + 1)
      if (index >= 0) focusIndex(index, false)
    }
  }

  // ── Drag and drop: Finder → upload; rows → move (⌥ copies); rows → Finder (a copy) ──
  const prefetchDrag = (items: FileEntryLike[], limit = DRAG_PREFETCH_BYTES) => {
    if (!macApp) return
    const wanted = items.filter((e) => e.kind === "file" && !e.link && e.size <= limit && !dragReady.current.has(e.path))
    if (!wanted.length) return
    void macApp.prepareDrag(wanted.map(ref)).then(({ ready }) => { for (const item of ready) dragReady.current.set(item.path, item.localPath) }).catch(() => {})
  }
  const onRowPointerDown = (entry: FileEntryLike, event: PointerEvent) => {
    if (event.button !== 0 || isTrash) return
    prefetchDrag(selected.has(entry.path) ? selectedEntries.slice(0, 20) : [entry])
  }
  const onRowDragStart = (entry: FileEntryLike, event: DragEvent) => {
    if (isTrash) { event.preventDefault(); return }
    const items = selected.has(entry.path) ? selectedEntries : [entry]
    if (!selected.has(entry.path)) { setSelected(new Set([entry.path])); setAnchor(entry.path) }
    const localPaths = items.map((e) => dragReady.current.get(e.path))
    // Every dragged item has a fresh copy on the Mac: a native drag, which Finder accepts.
    if (macApp && items.length <= 50 && items.every((e) => e.kind === "file") && localPaths.every(Boolean)) {
      event.preventDefault()
      nativeDrag.current = { paths: items.map((e) => e.path), localPaths: new Set(localPaths as string[]) }
      macApp.startDrag(localPaths as string[])
      return
    }
    nativeDrag.current = null
    internalDrag.current = true
    event.dataTransfer.setData(INTERNAL_DRAG, JSON.stringify(items.map((e) => e.path)))
    event.dataTransfer.effectAllowed = "copyMove"
    prefetchDrag(items.slice(0, 20), DRAG_PREPARE_BYTES)
  }
  /** An in-app drag left the window: Finder cannot take it this time, so say how to drag it out. */
  const onDragLeaveWindow = (event: DragEvent) => {
    if (!internalDrag.current || hintedDragOut.current || !macApp) return
    if (event.clientX > 0 && event.clientY > 0 && event.clientX < window.innerWidth && event.clientY < window.innerHeight) return
    hintedDragOut.current = true
    toast(t("files.workspace.dragOut"), { description: t("files.workspace.dragOutHint") })
  }
  const canDrop = (event: DragEvent) => !editing && (event.dataTransfer.types.includes(INTERNAL_DRAG) || event.dataTransfer.types.includes("Files"))
  const onDrop = (event: DragEvent, dir: string) => {
    event.preventDefault(); event.stopPropagation(); setDropActive(false); setDropTarget(null)
    if (editing) return
    const internal = event.dataTransfer.getData(INTERNAL_DRAG)
    let paths: string[] | null = internal ? JSON.parse(internal) as string[] : null
    const local = Array.from(event.dataTransfer.files).map((file) => window.webUtils?.getPathForFile(file)).filter((p): p is string => Boolean(p))
    // Our own native drag came back into the window: it is a move, not an upload of the copies.
    const drag = nativeDrag.current
    if (!paths && drag && local.length && local.every((p) => drag.localPaths.has(p) || (dragCacheRoot.current && p.startsWith(`${dragCacheRoot.current}/`)))) paths = drag.paths
    nativeDrag.current = null
    if (paths) {
      if (dir === TRASH_PATH) { trashMutation.mutate({ paths }); return }
      if (isSpecialPath(dir)) return
      void moveTo(paths, dir, event.altKey)
      return
    }
    if (local.length && !isSpecialPath(dir)) void startUpload(local, dir)
  }
  const rowDropDir = (entry: FileEntryLike) => (entry.kind === "dir" && !entry.link ? entry.path : null)

  // ── Archives ──
  const startJob = (job: { id: string } | undefined) => {
    if (!job) return
    setJobIds((ids) => [...ids, job.id])
    void utils.fileManager.jobs.invalidate()
  }
  const archiveJobs = useMemo(() => ((jobs.data ?? []) as ArchiveJob[]).filter((job) => jobIds.includes(job.id)), [jobs.data, jobIds])
  const finishedJobs = useRef(new Set<string>())
  useEffect(() => {
    for (const job of archiveJobs) {
      if (job.state === "running" || finishedJobs.current.has(job.id)) continue
      finishedJobs.current.add(job.id)
      refresh()
      if (job.state === "done") toast.success(t(job.kind === "compress" ? "files.workspace.archiveDone" : "files.workspace.extractedTo", { name: job.result?.name ?? job.title }))
      else if (job.state === "failed") toast.error(job.error ?? t("files.tray.failed"))
    }
  }, [archiveJobs])
  const compressItems = (paths: string[]) => compress.mutate({ paths, ...(isFolder ? { dir: path } : {}) }, { onSuccess: startJob })
  const extractItem = (entry: FileEntryLike, dir?: string) => extract.mutate({ path: entry.path, ...(dir ? { dir } : {}) }, { onSuccess: startJob })

  useEffect(() => { rootRef.current?.focus() }, [])

  const settling = searching && settledQuery !== searchQuery && !(search.data || contentSearch.data)
  const loading = isTrash ? trash.isLoading : settling ? true : searching ? (filters.content ? contentSearch.isLoading && contentQuery.length >= 2 : search.isLoading) : isStarred ? starred.isLoading : isRecent ? recent.isLoading : listing.isLoading
  loadingRef.current = loading
  const error = isTrash ? trash.error : searching ? (filters.content ? contentSearch.error : search.error) : isStarred ? starred.error : isRecent ? recent.error : listing.error

  // ── The one context menu (row or empty space) ──
  const onContextMenuCapture = (event: MouseEvent) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-path]")
    const entry = row ? byPath.get(row.dataset.path ?? "") : undefined
    if (entry) {
      if (!selected.has(entry.path)) { setSelected(new Set([entry.path])); setAnchor(entry.path) }
      setMenu({ kind: "entry", entry })
    } else setMenu({ kind: "empty" })
  }
  const menuPaths = (entry: FileEntryLike) => (selected.has(entry.path) && selection.length > 1 ? selection : [entry.path])
  const menuEntries = (entry: FileEntryLike) => (selected.has(entry.path) && selection.length > 1 ? selectedEntries : [entry])

  const entryMenu = (entry: FileEntryLike) => {
    const paths = menuPaths(entry)
    const items = menuEntries(entry)
    const many = items.length > 1
    const allStarred = items.every((e) => e.starred)
    const readOnly = items.some((e) => e.readOnly || e.link)
    return (
      <ContextMenuContent className="w-60">
        {!many && <ContextMenuItem onClick={() => openEntry(entry)}>{entry.kind === "dir" ? t("common.open") : isEditable(entry) ? t("common.edit") : viewable(entry) || !canOpenInApp(entry) ? t("common.open") : t("files.details.openOnMac")}<ContextMenuShortcut>⌘O</ContextMenuShortcut></ContextMenuItem>}
        {!many && canOpenInApp(entry) && (viewable(entry) || isEditable(entry)) && <ContextMenuItem onClick={() => void openInApp(entry)}>{t("files.details.openInApp")}<ContextMenuShortcut>⌥⌘O</ContextMenuShortcut></ContextMenuItem>}
        {!many && <ContextMenuItem onClick={() => setDetailsPath(entry.path)}>{t("files.details.title")}<ContextMenuShortcut>⌘I</ContextMenuShortcut></ContextMenuItem>}
        {!many && (isStarred || isRecent || searching) && <ContextMenuItem onClick={() => showInFolder(entry)}>{t("files.workspace.showInFolder")}</ContextMenuItem>}
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void download(items)}>{many || entry.kind === "dir" ? t("files.details.downloadArchive") : t("files.details.download")}</ContextMenuItem>
        {macApp && <ContextMenuItem onClick={() => void download(items, true)}>{t("files.workspace.downloadAs")}</ContextMenuItem>}
        {!many && <ContextMenuItem onClick={() => void attachToChat(entry.path)}>{t("files.details.toChat")}</ContextMenuItem>}
        <ContextMenuSeparator />
        {!readOnly && <ContextMenuItem onClick={() => doCopy("cut")}>{t("files.workspace.cutAction")}<ContextMenuShortcut>⌘X</ContextMenuShortcut></ContextMenuItem>}
        <ContextMenuItem onClick={() => doCopy("copy")}>{t("common.copy")}<ContextMenuShortcut>⌘C</ContextMenuShortcut></ContextMenuItem>
        {!many && entry.kind === "dir" && !entry.link && clip && <ContextMenuItem onClick={() => void pasteInto(entry.path)}>{t("files.workspace.pasteHere")}</ContextMenuItem>}
        {isFolder && <ContextMenuItem onClick={() => void transfer("copy", paths, path)}>{t("files.workspace.duplicate")}<ContextMenuShortcut>⌘D</ContextMenuShortcut></ContextMenuItem>}
        {!many && !readOnly && <ContextMenuItem onClick={() => setDialog({ kind: "rename", path: entry.path, name: entry.name })}>{t("common.rename")}<ContextMenuShortcut>↩</ContextMenuShortcut></ContextMenuItem>}
        {!readOnly && <ContextMenuItem onClick={() => setDialog({ kind: "moveTo", paths, mode: "move" })}>{t("files.workspace.moveTo")}</ContextMenuItem>}
        <ContextMenuItem onClick={() => setDialog({ kind: "moveTo", paths, mode: "copy" })}>{t("files.workspace.copyTo")}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => compressItems(paths)}>{t("files.workspace.compress")}</ContextMenuItem>
        {!many && entry.kind === "file" && isZipName(entry.name) && <ContextMenuItem onClick={() => extractItem(entry)}>{t("files.workspace.extract")}</ContextMenuItem>}
        {!many && entry.kind === "file" && isZipName(entry.name) && <ContextMenuItem onClick={() => setDialog({ kind: "extractTo", path: entry.path })}>{t("files.workspace.extractTo")}</ContextMenuItem>}
        <ContextMenuItem onClick={() => (allStarred ? unstar : star).mutate({ paths })}>{allStarred ? t("files.details.unstar") : t("files.details.star")}<ContextMenuShortcut>⌘L</ContextMenuShortcut></ContextMenuItem>
        {!many && <ContextMenuItem onClick={async () => { try { const { path: p } = await utils.fileManager.absolutePath.fetch({ path: entry.path }); await navigator.clipboard.writeText(p); toast.success(t("files.workspace.pathCopied")) } catch (e) { fail(e) } }}>{t("files.workspace.copyPath")}</ContextMenuItem>}
        {!many && macApp && <ContextMenuItem onClick={() => void revealInDrive(entry)}>{t("files.workspace.revealInFinder")}</ContextMenuItem>}
        <ContextMenuSeparator />
        <ContextMenuItem className="text-destructive focus:text-destructive" onClick={() => trashMutation.mutate({ paths })}>{t("files.details.toTrash")}<ContextMenuShortcut>⌘⌫</ContextMenuShortcut></ContextMenuItem>
      </ContextMenuContent>
    )
  }
  const emptyMenu = (
    <ContextMenuContent className="w-60">
      {isFolder && (
        <>
          <ContextMenuItem onClick={() => setDialog({ kind: "mkdir", parent: path })}>{t("files.picker.newFolder")}<ContextMenuShortcut>⇧⌘N</ContextMenuShortcut></ContextMenuItem>
          <ContextMenuItem onClick={() => setDialog({ kind: "newFile", parent: path })}>{t("files.workspace.newFile")}</ContextMenuItem>
          <ContextMenuItem onClick={() => createNote.mutate({ dir: path })}>{t("files.workspace.newNote")}<ContextMenuShortcut>⌥⌘N</ContextMenuShortcut></ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => void pickAndUpload(false)}>{t("files.workspace.uploadFiles")}</ContextMenuItem>
          {api && <ContextMenuItem onClick={() => void pickAndUpload(true)}>{t("files.workspace.uploadFolder")}</ContextMenuItem>}
          <ContextMenuItem onClick={() => void pasteInto(path)}>{t("files.workspace.paste")}<ContextMenuShortcut>⌘V</ContextMenuShortcut></ContextMenuItem>
          <ContextMenuSeparator />
        </>
      )}
      <ContextMenuSub>
        <ContextMenuSubTrigger>{t("files.workspace.sorting")}</ContextMenuSubTrigger>
        <ContextMenuSubContent className="w-48">
          <ContextMenuRadioGroup value={sort.key} onValueChange={(key) => setSort({ key: key as SortKey, dir: nextSort({ key: "name", dir: "asc" }, key as SortKey).dir })}>
            {SORT_KEYS.map((key) => <ContextMenuRadioItem key={key} value={key}>{sortLabel(key)}</ContextMenuRadioItem>)}
          </ContextMenuRadioGroup>
          <ContextMenuSeparator />
          <ContextMenuCheckboxItem checked={sort.dir === "desc"} onCheckedChange={(desc) => setSort({ ...sort, dir: desc ? "desc" : "asc" })}>{t("files.workspace.descending")}</ContextMenuCheckboxItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuCheckboxItem checked={view === "grid"} onCheckedChange={(grid) => changeView(grid ? "grid" : "list")}>{t("files.workspace.tiles")}<ContextMenuShortcut>⌘1</ContextMenuShortcut></ContextMenuCheckboxItem>
      <ContextMenuCheckboxItem checked={showHidden} onCheckedChange={(v) => setShowHidden(Boolean(v))}>{t("files.workspace.hiddenFiles")}<ContextMenuShortcut>⇧⌘.</ContextMenuShortcut></ContextMenuCheckboxItem>
      <ContextMenuItem onClick={refresh}>{t("files.workspace.refresh")}<ContextMenuShortcut>⌘R</ContextMenuShortcut></ContextMenuItem>
    </ContextMenuContent>
  )

  const usageData = usage.data
  // The sidebar already names «Библиотека»; the header repeats the root only when the sidebar is closed.
  const showRootCrumb = !sidebar

  const filesFooter = () => (
                        <p className="files-footer">
                          {searching
                            ? (filters.content && contentSearch.data?.truncated) || (!filters.content && entries.length >= 500) ? t("files.workspace.firstN", { count: entries.length }) : t("files.workspace.found", { items: itemsLabel(entries.length) })
                            : isFolder ? `${itemsLabel(filter ? entries.length : listing.total)}${listing.hasMore && !filter ? ` · ${t("files.workspace.shown", { count: entries.length })}` : ""}${filterPartial ? ` · ${filterLoading ? t("files.workspace.footerScanning", { loaded: listing.loaded, total: listing.total }) : t("files.workspace.footerPartial")}` : ""}` : itemsLabel(entries.length)}
                          {clip && isFolder && <> · {t(clip.mode === "cut" ? "files.workspace.clipMove" : "files.workspace.clipPaste", { items: itemsLabel(clip.paths.length) })}</>}
                        </p>
  )

  // ── Phone: header, crumbs, search and the sheets (mobile-shell/phone/areas/files) ──
  const selecting = selection.length > 0
  const closeSheet = () => { setSheet(null); setDetailsPath(null) }
  const sheetOpen = phone && (sheet !== null || Boolean(detailsEntry))
  const changeFilters = (next: SearchFilters) => {
    setFilters(next)
    if (hasFilters(next) || (next.content && (searchQuery ?? filter).trim().length >= 2)) setSearchQuery((searchQuery ?? filter).trim())
    else if (searchQuery === "" && !hasFilters(next)) setSearchQuery(null)
  }
  const filterCount = filters.categories.length + (filters.size !== "any" ? 1 : 0) + (filters.date !== "any" ? 1 : 0) + (filters.content ? 1 : 0)
  const toggleSearch = () => { if (searchOpen) { setSearchQuery(null); setFilter(""); setSearchOpen(false) } else setSearchOpen(true) }
  const act = (key: string, label: string, icon: ReactNode, onSelect: () => void, extra: Partial<SheetAction> = {}): SheetAction => ({ key, label, icon, onSelect, ...extra })
  const copyPathOf = async (entryPath: string) => { try { const { path: p } = await utils.fileManager.absolutePath.fetch({ path: entryPath }); await navigator.clipboard.writeText(p); toast.success(t("files.workspace.pathCopied")) } catch (e) { fail(e) } }
  const downloadLabel = (items: FileEntryLike[]) => (items.length > 1 || items[0]?.kind === "dir" ? t("files.details.downloadArchive") : t("files.details.download"))
  const showDetails = (entryPath: string) => { setSheet(null); setDetailsPath(entryPath) }
  const trashViewing = () => {
    if (!viewingEntry || trashMutation.isPending) return
    const next = viewerFiles[viewingIndex + 1] ?? viewerFiles[viewingIndex - 1] ?? null
    trashMutation.mutate({ paths: [viewingEntry.path] }, {
      onSuccess: () => { if (next) showFile(next); else if (phone) leaveViewer(); else { setViewing(null); setTimeout(() => rootRef.current?.focus(), 0) } },
    })
  }
  const viewerTrash = viewingEntry && !(viewingEntry.readOnly || viewingEntry.link) ? trashViewing : null

  /** The «…» of one row: the same actions as the desktop's right-click menu, minus the keyboard ones. */
  const entryGroups = (entry: FileEntryLike): SheetGroup[] => {
    const readOnly = Boolean(entry.readOnly || entry.link)
    const zip = entry.kind === "file" && isZipName(entry.name)
    return [
      { key: "open", actions: [
        act("open", entry.kind !== "dir" && isEditable(entry) ? t("common.edit") : t("common.open"), <ExternalLink size={20} />, () => openEntry(entry)),
        ...(canOpenInApp(entry) && (viewable(entry) || isEditable(entry)) ? [act("app", t("files.details.openInApp"), <ExternalLink size={20} />, () => void openInApp(entry))] : []),
        act("details", t("files.details.title"), <Info size={20} />, () => showDetails(entry.path), { keep: true }),
        act("star", entry.starred ? t("files.details.unstar") : t("files.details.star"), <Star size={20} />, () => (entry.starred ? unstar : star).mutate({ paths: [entry.path] })),
        ...(isStarred || isRecent || searching ? [act("show", t("files.workspace.showInFolder"), <Folder size={20} />, () => showInFolder(entry))] : []),
      ] },
      { key: "share", actions: [
        act("download", downloadLabel([entry]), <Download size={20} />, () => void download([entry])),
        act("chat", t("files.details.toChat"), <MessageSquare size={20} />, () => void attachToChat(entry.path)),
        act("path", t("files.workspace.copyPath"), <Copy size={20} />, () => void copyPathOf(entry.path)),
      ] },
      { key: "edit", actions: [
        ...(isFolder ? [act("dup", t("files.workspace.duplicate"), <Copy size={20} />, () => void transfer("copy", [entry.path], path))] : []),
        ...(!readOnly ? [act("rename", t("common.rename"), <Pencil size={20} />, () => setDialog({ kind: "rename", path: entry.path, name: entry.name }))] : []),
        ...(!readOnly ? [act("move", t("files.workspace.moveTo"), <FolderInput size={20} />, () => setDialog({ kind: "moveTo", paths: [entry.path], mode: "move" }))] : []),
        act("copyTo", t("files.workspace.copyTo"), <Copy size={20} />, () => setDialog({ kind: "moveTo", paths: [entry.path], mode: "copy" })),
        ...(zip ? [act("extract", t("files.workspace.extract"), <Archive size={20} />, () => extractItem(entry)), act("extractTo", t("files.workspace.extractTo"), <FolderInput size={20} />, () => setDialog({ kind: "extractTo", path: entry.path }))] : []),
      ] },
      { key: "danger", actions: [act("trash", t("files.details.toTrash"), <Trash size={20} />, () => trashMutation.mutate({ paths: [entry.path] }), { danger: true })] },
    ]
  }
  /** The «…» in the selection header: what to do with everything ticked. */
  const batchGroups = (): SheetGroup[] => {
    const one = selectedEntries.length === 1 ? selectedEntries[0]! : null
    const all = selectedEntries.length > 0 && selectedEntries.every((e) => e.starred)
    const readOnly = selectedEntries.some((e) => e.readOnly || e.link)
    return [
      { key: "a", actions: [
        ...(one ? [act("details", t("files.details.title"), <Info size={20} />, () => showDetails(one.path), { keep: true })] : []),
        act("star", all ? t("files.details.unstar") : t("files.details.star"), <Star size={20} />, () => (all ? unstar : star).mutate({ paths: selection })),
        act("download", downloadLabel(selectedEntries), <Download size={20} />, () => void download(selectedEntries)),
        ...(one ? [act("chat", t("files.details.toChat"), <MessageSquare size={20} />, () => void attachToChat(one.path))] : []),
      ] },
      { key: "b", actions: [
        ...(!readOnly ? [act("move", t("files.workspace.moveTo"), <FolderInput size={20} />, () => setDialog({ kind: "moveTo", paths: selection, mode: "move" }))] : []),
        act("copyTo", t("files.workspace.copyTo"), <Copy size={20} />, () => setDialog({ kind: "moveTo", paths: selection, mode: "copy" })),
        act("compress", t("files.workspace.compress"), <Archive size={20} />, () => compressItems(selection)),
        ...(one && !readOnly ? [act("rename", t("common.rename"), <Pencil size={20} />, () => setDialog({ kind: "rename", path: one.path, name: one.name }))] : []),
      ] },
      { key: "danger", actions: [act("trash", t("files.details.toTrash"), <Trash size={20} />, () => trashMutation.mutate({ paths: selection }), { danger: true })] },
    ]
  }
  const addGroups = (): SheetGroup[] => [
    { key: "upload", actions: [
      act("files", t("phoneFiles.uploadFiles"), <Upload size={20} />, () => void pickAndUpload(false)),
      ...(api ? [act("folder", t("phoneFiles.uploadFolder"), <FolderInput size={20} />, () => void pickAndUpload(true))] : []),
    ] },
    { key: "new", actions: [
      act("mkdir", t("files.picker.newFolder"), <FolderPlus size={20} />, () => setDialog({ kind: "mkdir", parent: path })),
      act("note", t("files.workspace.newNote"), <FilePlus size={20} />, () => createNote.mutate({ dir: path })),
      act("file", t("files.workspace.newFile"), <FilePlus size={20} />, () => setDialog({ kind: "newFile", parent: path })),
    ] },
    ...(clip ? [{ key: "paste", actions: [act("paste", t("files.workspace.paste"), <Copy size={20} />, () => void pasteInto(path))] }] : []),
  ]
  const viewGroups = (): SheetGroup[] => [
    { key: "view", heading: t("phoneFiles.viewTitle"), actions: [
      act("list", t("phoneFiles.viewList"), <List size={20} />, () => changeView("list"), { selected: view === "list" }),
      act("grid", t("phoneFiles.viewTiles"), <LayoutDashboard size={20} />, () => changeView("grid"), { selected: view === "grid" }),
    ] },
    ...(isTrash ? [] : [{ key: "sort", heading: t("files.workspace.sorting"), actions: SORT_KEYS.map((key) => act(`sort-${key}`, sortLabel(key), undefined, () => setSort(nextSort(sort, key)), { selected: sort.key === key, keep: true, trailing: sort.key === key ? <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span> : undefined })) }]),
    { key: "more", actions: [
      act("hidden", t("files.workspace.showHidden"), <Eye size={20} />, () => setShowHidden(!showHidden), { selected: showHidden, keep: true }),
      ...(isTrash ? [act("empty", t("files.workspace.emptyTrash"), <Trash size={20} />, () => setDialog({ kind: "purge" }), { danger: true })] : []),
    ] },
  ]
  const placesGroups = (): SheetGroup[] => [
    { key: "roots", actions: localRoots.map((root) => act(`root-${root.id}`, root.label, <Folder size={20} />, () => navigate(root.id), { selected: path === root.id || path.startsWith(`${root.id}/`) })) },
    { key: "special", actions: [
      act("starred", t("files.format.special.starred"), <Star size={20} />, () => navigate(STARRED_PATH), { selected: isStarred }),
      act("recent", t("files.format.special.recent"), <Clock size={20} />, () => navigate(RECENT_PATH), { selected: isRecent }),
      act("trash", t("files.format.special.trash"), <Trash size={20} />, () => navigate(TRASH_PATH), { selected: isTrash }),
    ] },
    { key: "goto", actions: [act("goto", t("files.workspace.goToFolder"), <ChevronRight size={20} />, () => setDialog({ kind: "goto" }))] },
  ]
  const viewerGroups = (): SheetGroup[] => {
    const v = viewingEntry
    if (!v) return []
    const readOnly = Boolean(v.readOnly || v.link)
    return [
      { key: "a", actions: [
        ...(isEditable(v) ? [act("edit", t("common.edit"), <Pencil size={20} />, () => { setViewing(null); startEditing(v.link?.path ?? v.path, isMarkdownName(v.name) ? "note" : "code") })] : []),
        ...(canOpenInApp(v) ? [act("app", t("files.details.openInApp"), <ExternalLink size={20} />, () => void openInApp(v))] : []),
        act("details", t("files.details.title"), <Info size={20} />, () => showDetails(v.path), { keep: true }),
        act("download", t("files.details.download"), <Download size={20} />, () => void download([v])),
        act("chat", t("files.details.toChat"), <MessageSquare size={20} />, () => void attachToChat(v.link?.path ?? v.path)),
        act("star", v.starred ? t("files.details.unstar") : t("files.details.star"), <Star size={20} />, () => (v.starred ? unstar : star).mutate({ paths: [v.path] })),
        ...(!readOnly ? [act("rename", t("common.rename"), <Pencil size={20} />, () => setDialog({ kind: "rename", path: v.path, name: v.name }))] : []),
      ] },
      ...(viewerTrash ? [{ key: "danger", actions: [act("trash", t("files.details.toTrash"), <Trash size={20} />, viewerTrash, { danger: true })] }] : []),
    ]
  }
  const trashItems = (trash.data ?? []) as Array<{ id: string; name: string; originalPath: string; kind: "dir" | "file"; size: number; deletedAt: number; sizePending?: boolean }>
  const phoneTrash = (
    <PhoneTrashList items={trashItems} selected={selected}
      onTap={(item) => setSheet({ kind: "trashItem", id: item.id, name: item.name })}
      onToggle={(item) => setSelected((current) => { const next = new Set(current); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next })} />
  )

  let sheetTitle: string | undefined
  let sheetBody: ReactNode = null
  const done = () => setSheet(null)
  if (phone && sheet) {
    switch (sheet.kind) {
      case "entry": sheetTitle = sheet.entry.name; sheetBody = <PhoneActionList groups={entryGroups(sheet.entry)} onDone={done} />; break
      case "trashItem": sheetTitle = sheet.name; sheetBody = <PhoneActionList onDone={done} groups={[{ key: "t", actions: [
        act("restore", t("files.workspace.restore"), <RotateCcw size={20} />, () => restore.mutate({ ids: [sheet.id] })),
        act("purge", t("files.workspace.deleteForever"), <X size={20} />, () => setDialog({ kind: "purge", ids: [sheet.id] }), { danger: true }),
      ] }]} />; break
      case "batch": sheetTitle = t("phoneFiles.selected", { count: selection.length }); sheetBody = <PhoneActionList groups={batchGroups()} onDone={done} />; break
      case "add": sheetTitle = t("phoneFiles.add"); sheetBody = <PhoneActionList groups={addGroups()} onDone={done} />; break
      case "view":
        sheetTitle = t("phoneFiles.viewAndSort")
        sheetBody = <>{usageData && <p className="gora-pf-sheetmeta">{t("files.workspace.free", { size: formatSize(usageData.free) })} · {t("files.workspace.used", { usage: formatUsage(usageData.used, usageData.total) })}</p>}<PhoneActionList groups={viewGroups()} onDone={done} /></>
        break
      case "places": sheetTitle = t("phoneFiles.places"); sheetBody = <PhoneActionList groups={placesGroups()} onDone={done} />; break
      case "filters": sheetTitle = t("files.search.filters"); sheetBody = <PhoneFilesFilters filters={filters} onFilters={changeFilters} />; break
      case "viewer": sheetTitle = viewingEntry?.name; sheetBody = <PhoneActionList groups={viewerGroups()} onDone={done} />; break
    }
  } else if (phone && detailsEntry) {
    sheetBody = (
      <FilesDetails entry={detailsEntry} preview={!viewingEntry} onClose={closeSheet}
        onOpen={() => { closeSheet(); openEntry(detailsEntry) }}
        onDownload={() => void download([detailsEntry])}
        onOpenInApp={canOpenInApp(detailsEntry) ? () => void openInApp(detailsEntry) : null}
        onRename={() => setDialog({ kind: "rename", path: detailsEntry.path, name: detailsEntry.name })}
        onTrash={() => trashMutation.mutate({ paths: [detailsEntry.path] })}
        onAttach={() => void attachToChat(detailsEntry.path)}
        onStar={() => (detailsEntry.starred ? unstar : star).mutate({ paths: [detailsEntry.path] })} />
    )
  }

  const selectionActions = isTrash ? (
    <>
      <button type="button" className="gora-pf-ib" aria-label={t("files.workspace.restore")} onClick={() => restore.mutate({ ids: selection }, { onSuccess: () => setSelected(new Set()) })}><RotateCcw size={22} /></button>
      <button type="button" className="gora-pf-ib" aria-label={t("files.workspace.deleteForever")} onClick={() => setDialog({ kind: "purge", ids: selection })}><Trash size={22} /></button>
    </>
  ) : (
    <>
      <button type="button" className="gora-pf-ib" aria-label={downloadLabel(selectedEntries)} onClick={() => void download(selectedEntries)}><Download size={22} /></button>
      <button type="button" className="gora-pf-ib" aria-label={t("files.workspace.moveTo")} onClick={() => setDialog({ kind: "moveTo", paths: selection, mode: "move" })}><FolderInput size={22} /></button>
      <button type="button" className="gora-pf-ib" aria-label={t("files.details.toTrash")} onClick={() => trashMutation.mutate({ paths: selection })}><Trash size={22} /></button>
      <button type="button" className="gora-pf-ib" aria-label={t("common.more")} onClick={() => setSheet({ kind: "batch" })}><MoreHorizontal size={22} /></button>
    </>
  )
  const phoneChrome = (
    <>
      <PhoneFilesHeader selectedCount={selection.length} onClearSelection={() => setSelected(new Set())} selectionActions={selectionActions} onBack={() => phoneNav.close()}
        searchOpen={searchOpen} onToggleSearch={isTrash ? null : toggleSearch} onAdd={isFolder ? () => setSheet({ kind: "add" }) : null} />
      {searchOpen && !selecting && !isTrash && (
        <PhoneSearchRow inputRef={searchRef} value={searchQuery ?? filter} placeholder={filters.content ? t("files.search.contentPlaceholder") : t("phoneFiles.searchHere")} filterCount={filterCount}
          onChange={(value) => { if (searchQuery !== null) setSearchQuery(value); else setFilter(value) }}
          onSubmit={() => { const value = (searchQuery ?? filter).trim(); if (value || hasFilters(filters)) { setSearchQuery(value); setSelected(new Set()) } }}
          onClear={() => { setSearchQuery(null); setFilter("") }} onFilters={() => setSheet({ kind: "filters" })} />
      )}
      {!selecting && (
        <PhoneCrumbRow crumbs={crumbs} onCrumb={navigate} onPlaces={() => setSheet({ kind: "places" })}
          viewLabel={isTrash ? "" : `${view === "grid" ? t("phoneFiles.viewTiles") : t("phoneFiles.viewList")} · ${t(`phoneFiles.sortBy.${sort.key}`)}`} onView={() => setSheet({ kind: "view" })} />
      )}
    </>
  )

  return (
    <div ref={rootRef} tabIndex={-1} onKeyDown={onKeyDown} onCopy={onCopyEvent} onCut={onCutEvent} onPaste={onPasteEvent} className={cn("files-root", phone && "gora-pf-root")}
      onDragOver={(e) => { if (!isFolder || editing || !canDrop(e)) return; e.preventDefault(); if (e.dataTransfer.types.includes("Files") && !nativeDrag.current) setDropActive(true) }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDropActive(false); onDragLeaveWindow(e) }}
      onDragEnd={() => { internalDrag.current = false; setDropTarget(null) }}
      onDrop={(e) => onDrop(e, path)}>
      {phone ? (!viewingEntry && !editing && phoneChrome) : (
      <DashboardHeader
        leading={
          <div className="files-crumbs">
            <button type="button" className={cn("files-icon-btn", sidebar && "is-on")} aria-label={sidebar ? t("files.workspace.hideSidebar") : t("files.workspace.showSidebar")} title={t("files.workspace.sidebarTitle")} onClick={() => setSidebar(!sidebar)}><PanelLeft className="h-4 w-4" /></button>
            {showRootCrumb && <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="files-crumb is-root"><span className="truncate">{crumbs[0]?.label ?? t("files.format.special.files")}</span><ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {localRoots.map((root) => <DropdownMenuItem key={root.id} onClick={() => navigate(root.id)}>{root.label}</DropdownMenuItem>)}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => navigate(STARRED_PATH)}>{t("files.format.special.starred")}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => navigate(RECENT_PATH)}>{t("files.format.special.recent")}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => navigate(TRASH_PATH)}>{t("files.format.special.trash")}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setDialog({ kind: "goto" })}>{t("files.workspace.goToFolder")}<DropdownMenuShortcut>⇧⌘G</DropdownMenuShortcut></DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
            {crumbs.slice(1).map((crumb, index) => (
              <span key={crumb.path} className="flex items-center min-w-0">
                {showRootCrumb || index > 0 ? <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" /> : null}
                <button type="button" className={cn("files-crumb", dropTarget === crumb.path && "is-drop")} onClick={() => navigate(crumb.path)}
                  onDragOver={(e) => { if (canDrop(e)) { e.preventDefault(); setDropTarget(crumb.path) } }} onDragLeave={() => setDropTarget(null)} onDrop={(e) => onDrop(e, crumb.path)}>
                  <span className="truncate">{crumb.label}</span>
                </button>
              </span>
            ))}
          </div>
        }
        actions={
          <>
            {!isTrash && (
              <SegmentedControl<"list" | "grid"> size="sm" aria-label={t("files.workspace.view")} className="rounded-sm" value={view} onChange={changeView}
                options={[
                  { value: "list", label: <span className="sr-only">{t("files.workspace.list")}</span>, icon: <List />, title: t("files.workspace.listTitle") },
                  { value: "grid", label: <span className="sr-only">{t("files.workspace.tiles")}</span>, icon: <LayoutDashboard />, title: t("files.workspace.tilesTitle") },
                ]} />
            )}
            {!isTrash && (
              <FilesSearch inputRef={searchRef} value={searchQuery ?? filter} searching={searching} filters={filters}
                onChange={(value) => { if (searchQuery !== null) setSearchQuery(value); else setFilter(value) }}
                onSubmit={() => { const value = (searchQuery ?? filter).trim(); if (value || hasFilters(filters)) { setSearchQuery(value); setSelected(new Set()) } }}
                onClear={() => { setSearchQuery(null); setFilter("") }}
                onFilters={(next) => { setFilters(next); if (hasFilters(next) || (next.content && (searchQuery ?? filter).trim().length >= 2)) setSearchQuery((searchQuery ?? filter).trim()); else if (searchQuery === "" && !hasFilters(next)) setSearchQuery(null) }} />
            )}
            {isTrash ? (
              <DashHeaderButton primary disabled={!selection.length} onClick={() => restore.mutate({ ids: selection }, { onSuccess: () => setSelected(new Set()) })}>
                <RotateCcw className="h-4 w-4" /> {t("files.workspace.restore")}
              </DashHeaderButton>
            ) : isFolder ? (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className="dash-header-btn is-primary files-upload-btn"><Upload className="h-4 w-4" /> {t("files.workspace.upload")}<ChevronDown className="h-3 w-3" /></button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuItem onClick={() => void pickAndUpload(false)}><Upload className="h-4 w-4" />{t("files.workspace.menuFiles")}</DropdownMenuItem>
                    {api && <DropdownMenuItem onClick={() => void pickAndUpload(true)}><FolderInput className="h-4 w-4" />{t("files.workspace.menuFolder")}</DropdownMenuItem>}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="files-icon-btn" aria-label={t("common.more")}><MoreHorizontal className="h-4 w-4" /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {usageData && (
                  <>
                    <DropdownMenuLabel className="space-y-0.5 font-normal text-muted-foreground">
                      <span className="block">{t("files.workspace.free", { size: formatSize(usageData.free) })}</span>
                      <span className="block text-caption">{t("files.workspace.used", { usage: formatUsage(usageData.used, usageData.total) })}</span>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                  </>
                )}
                {isFolder && <DropdownMenuItem onClick={() => setDialog({ kind: "mkdir", parent: path })}><FolderPlus className="h-4 w-4" />{t("files.picker.newFolder")}<DropdownMenuShortcut>⇧⌘N</DropdownMenuShortcut></DropdownMenuItem>}
                {isFolder && <DropdownMenuItem onClick={() => setDialog({ kind: "newFile", parent: path })}><FilePlus className="h-4 w-4" />{t("files.workspace.newFile")}</DropdownMenuItem>}
                {isFolder && <DropdownMenuItem onClick={() => createNote.mutate({ dir: path })}><FilePlus className="h-4 w-4" />{t("files.workspace.newNote")}<DropdownMenuShortcut>⌥⌘N</DropdownMenuShortcut></DropdownMenuItem>}
                {isFolder && <DropdownMenuSeparator />}
                <DropdownMenuCheckboxItem checked={showHidden} onCheckedChange={(v) => setShowHidden(Boolean(v))}>{t("files.workspace.showHidden")}<DropdownMenuShortcut>⇧⌘.</DropdownMenuShortcut></DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem checked={sidebar} onCheckedChange={(v) => setSidebar(Boolean(v))}>{t("files.workspace.sidebar")}<DropdownMenuShortcut>⌥⌘S</DropdownMenuShortcut></DropdownMenuCheckboxItem>
                <DropdownMenuItem onClick={() => setDialog({ kind: "goto" })}>{t("files.workspace.goToFolder")}<DropdownMenuShortcut>⇧⌘G</DropdownMenuShortcut></DropdownMenuItem>
                <DropdownMenuSeparator />
                {isTrash
                  ? <DropdownMenuItem className="text-destructive" onClick={() => setDialog({ kind: "purge" })}>{t("files.workspace.emptyTrash")}<DropdownMenuShortcut>⇧⌘⌫</DropdownMenuShortcut></DropdownMenuItem>
                  : <DropdownMenuItem onClick={() => navigate(TRASH_PATH)}><Trash className="h-4 w-4" />{t("files.format.special.trash")}</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      )}

      <div className="files-body">
        {sidebar && !phone && <FilesSidebar roots={localRoots} current={path} showHidden={showHidden} onNavigate={navigate} onDrop={onDrop} canDrop={canDrop} />}
        {editing ? (
          editing.kind === "note"
            ? <FilesNoteEditor key={editing.path} path={editing.path} onClose={() => { if (phone) leaveViewer(); else setEditing(null); refresh() }} onRenamed={(next) => startEditing(next, "note")} />
            : <FilesCodeEditor key={editing.path} path={editing.path} onClose={() => { if (phone) leaveViewer(); else setEditing(null); refresh() }} />
        ) : viewingEntry ? (
          <FilesViewer entry={viewingEntry.link?.path ? { ...viewingEntry, path: viewingEntry.link.path } : viewingEntry}
            index={viewingIndex} count={viewerFiles.length} more={viewerMore} detailsOpen={Boolean(detailsPath)}
            phone={phone ? { onMore: () => setSheet({ kind: "viewer" }) } : undefined}
            onPrev={viewingIndex > 0 ? () => { setAdvance(null); showFile(viewerFiles[viewingIndex - 1]!) } : null}
            onNext={viewingIndex < viewerFiles.length - 1 ? () => showFile(viewerFiles[viewingIndex + 1]!) : viewerMore ? () => { setAdvance(viewingEntry.path); void listing.loadMore().then((loaded) => { if (!loaded) setAdvance(null) }) } : null}
            onClose={() => { if (phone) { setAdvance(null); leaveViewer(); return } setViewing(null); setAdvance(null); setTimeout(() => { rootRef.current?.focus(); viewRef.current?.scrollToIndex(order.indexOf(viewingEntry.path)) }, 0) }}
            onEdit={isEditable(viewingEntry) ? () => { setViewing(null); startEditing(viewingEntry.link?.path ?? viewingEntry.path, isMarkdownName(viewingEntry.name) ? "note" : "code") } : null}
            onOpenInApp={canOpenInApp(viewingEntry) ? () => void openInApp(viewingEntry) : null}
            onDownload={() => void download([viewingEntry])}
            onAttach={() => void attachToChat(viewingEntry.link?.path ?? viewingEntry.path)}
            onDetails={() => setDetailsPath(detailsPath ? null : viewingEntry.path)}
            onTrash={viewerTrash} />
        ) : (
          <div className={cn("files-main", dropActive && "is-drop")}>
            {selection.length > 0 && !phone && (
              <div className="files-selection-bar" role="toolbar" aria-label={t("files.workspace.selectionActions")}>
                <span className="tabular-nums">{t("files.workspace.selected", { count: selection.length })}</span>
                <span className="flex-1" />
                {isTrash ? (
                  <>
                    <IconAction label={t("files.workspace.restore")} onClick={() => restore.mutate({ ids: selection }, { onSuccess: () => setSelected(new Set()) })}><RotateCcw className="h-4 w-4" /></IconAction>
                    <IconAction label={t("files.workspace.deleteForever")} danger onClick={() => setDialog({ kind: "purge", ids: selection })}><Trash className="h-4 w-4" /></IconAction>
                  </>
                ) : (
                  <>
                    <IconAction label={selection.length > 1 || selectedEntries[0]?.kind === "dir" ? t("files.details.downloadArchive") : t("files.details.download")} onClick={() => void download(selectedEntries)}><Download className="h-4 w-4" /></IconAction>
                    <IconAction label={t("files.workspace.moveTo")} onClick={() => setDialog({ kind: "moveTo", paths: selection, mode: "move" })}><FolderInput className="h-4 w-4" /></IconAction>
                    <IconAction label={t("files.workspace.copyTo")} onClick={() => setDialog({ kind: "moveTo", paths: selection, mode: "copy" })}><Copy className="h-4 w-4" /></IconAction>
                    <IconAction label={t("files.workspace.compress")} onClick={() => compressItems(selection)}><Archive className="h-4 w-4" /></IconAction>
                    {(() => { const all = selectedEntries.length > 0 && selectedEntries.every((e) => e.starred); return (
                      <IconAction label={all ? t("files.details.unstar") : t("files.details.star")} shortcut="⌘L" pressed={all} onClick={() => (all ? unstar : star).mutate({ paths: selection })}><Star className={cn("h-4 w-4", all && "files-star is-on")} /></IconAction>
                    ) })()}
                    {selection.length === 1 && <IconAction label={t("files.details.title")} shortcut="⌘I" onClick={() => setDetailsPath(selection[0]!)}><Info className="h-4 w-4" /></IconAction>}
                    <IconAction label={t("files.details.toTrash")} shortcut="⌘⌫" danger onClick={() => trashMutation.mutate({ paths: selection })}><Trash className="h-4 w-4" /></IconAction>
                  </>
                )}
                <span className="files-viewer-sep" />
                <IconAction label={t("files.workspace.clearSelection")} shortcut="Esc" onClick={() => setSelected(new Set())}><X className="h-4 w-4" /></IconAction>
              </div>
            )}
            {error ? (
              <State title={humanError(error) === t("common.noConnection") ? t("files.workspace.serverUnavailable") : searching ? t("files.workspace.searchFailed") : t("files.workspace.loadFailed")}
                body={humanError(error)} action={<Button size="sm" variant="outline" onClick={refresh}>{t("common.retry")}</Button>} />
            ) : loading ? (
              <SkeletonRows rows={10} variant="folder" label={searching ? t("files.workspace.searching") : t("common.loading")} className="p-3" />
            ) : isTrash ? (
              phone ? phoneTrash : <TrashList items={trash.data ?? []} selected={selected}
                onSelect={(id, e) => { const n = nextSelection((trash.data ?? []).map((item) => item.id), selected, anchor, id, { toggle: e.metaKey, range: e.shiftKey }); setSelected(n.selected); setAnchor(n.anchor) }}
                onRestore={(id) => restore.mutate({ ids: [id] })} onPurge={(id) => setDialog({ kind: "purge", ids: [id] })} />
            ) : searching && filters.content && contentQuery.length < 2 ? (
              <State title={t("files.workspace.twoChars")} body={t("files.workspace.twoCharsBody")} />
            ) : entries.length === 0 ? (
              filterPartial
                ? (filterLoading
                    ? <State title={t("files.workspace.scanning")} body={t("files.workspace.scanningBody", { loaded: listing.loaded, total: listing.total })} />
                    : <State title={t("files.workspace.nothingLoaded")} body={t("files.workspace.nothingLoadedBody")} />)
              : searching || filter
                ? <State title={t("files.workspace.nothingFound")} body={filters.content ? t("files.workspace.nothingFoundContent") : t("files.workspace.nothingFoundHint")} />
                : isStarred ? <State title={t("files.workspace.noStarred")} body={t("files.workspace.noStarredBody")} />
                  : isRecent ? <State title={t("files.workspace.noRecent")} body={t("files.workspace.noRecentBody")} />
                    : phone ? <State title={t("files.workspace.emptyFolder")} body={t("phoneFiles.emptyHint")} /> : (
                      <ContextMenu>
                        <ContextMenuTrigger asChild><div className="files-empty-zone" onContextMenuCapture={onContextMenuCapture}><State title={t("files.workspace.emptyFolder")} body={t("files.workspace.emptyFolderBody")} /></div></ContextMenuTrigger>
                        {emptyMenu}
                      </ContextMenu>
                    )
            ) : phone ? (
              <PhoneFilesList entries={entries} view={view} selected={selected} cut={cutPaths} showLocation={searching || isStarred || isRecent} showOpened={isRecent} matches={contentMatches}
                footer={filesFooter()} onOpen={openEntry} onToggle={(entry) => check(entry, { shiftKey: false })} onMore={(entry) => setSheet({ kind: "entry", entry })}
                onEndReached={isFolder && !searching && !filter ? () => void listing.loadMore() : undefined} />
            ) : (
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <div className="files-view-host" onContextMenuCapture={onContextMenuCapture}>
                    <FilesView ref={viewRef} entries={entries} view={view} selected={selected} focused={anchor} cut={cutPaths}
                      sort={isFolder && !searching ? sort : null} showLocation={searching || isStarred || isRecent} showOpened={isRecent} matches={contentMatches} dropTarget={dropTarget}
                      onSort={(key) => setSort(nextSort(sort, key))}
                      onRowClick={(entry, e) => click(entry, e)}
                      onCheck={check}
                      onCheckAll={(all) => setSelected(all ? new Set(order) : new Set())}
                      onOpen={openEntry}
                      onRowPointerDown={onRowPointerDown}
                      onRowDragStart={onRowDragStart}
                      onRowDragOver={(entry, e) => { const dir = rowDropDir(entry); if (!dir || !canDrop(e) || selected.has(entry.path)) return; e.preventDefault(); e.stopPropagation(); setDropActive(false); setDropTarget(dir) }}
                      onRowDragLeave={(entry) => { if (dropTarget === entry.path) setDropTarget(null) }}
                      onRowDrop={(entry, e) => { const dir = rowDropDir(entry); if (dir && !selected.has(entry.path)) onDrop(e, dir) }}
                      onBackgroundClick={() => { setSelected(new Set()); setAnchor(null) }}
                      onEndReached={isFolder && !searching && !filter ? () => void listing.loadMore() : undefined}
                      footer={filesFooter()} />
                  </div>
                </ContextMenuTrigger>
                {menu.kind === "entry" && byPath.has(menu.entry.path) ? entryMenu(byPath.get(menu.entry.path)!) : emptyMenu}
              </ContextMenu>
            )}
            {dropActive && <div className="files-drop-overlay">{t("files.workspace.dropHere", { here })}</div>}
          </div>
        )}
        {detailsEntry && !editing && !phone && (
          <FilesDetails entry={detailsEntry} preview={!viewingEntry} onClose={() => setDetailsPath(null)}
            onOpen={() => openEntry(detailsEntry)}
            onDownload={() => void download([detailsEntry])}
            onOpenInApp={canOpenInApp(detailsEntry) ? () => void openInApp(detailsEntry) : null}
            onRename={() => setDialog({ kind: "rename", path: detailsEntry.path, name: detailsEntry.name })}
            onTrash={() => trashMutation.mutate({ paths: [detailsEntry.path] })}
            onAttach={() => void attachToChat(detailsEntry.path)}
            onStar={() => (detailsEntry.starred ? unstar : star).mutate({ paths: [detailsEntry.path] })} />
        )}
      </div>

      <FilesUploadTray snapshot={transfers.snapshot} speed={transfers.speed} jobs={archiveJobs}
        onCancel={transfers.cancel} onRetry={transfers.retry} onClear={transfers.clear}
        onReveal={(id) => void transfers.reveal(id).then((r) => { if (!r.revealed) toast.error(t("files.workspace.downloadGone")) })}
        onCancelJob={(id) => cancelJob.mutate({ id }, { onSuccess: () => void utils.fileManager.jobs.invalidate() })}
        onOpenJob={(job) => { if (job.result) { const parent = parentPath(job.result.path); if (parent) { navigate(parent); setTimeout(() => setSelected(new Set(phoneRef.current ? [] : [job.result!.path])), 0) } } }}
        onDismissJobs={() => setJobIds((ids) => ids.filter((id) => archiveJobs.find((job) => job.id === id)?.state === "running"))} />
      {conflicts.element}
      {phone && <PhoneSheet open={sheetOpen} onOpenChange={(open) => { if (!open) closeSheet() }} title={sheetTitle} label={t("phoneFiles.title")}>{sheetBody}</PhoneSheet>}

      <NameDialog open={dialog?.kind === "mkdir"} title={t("files.picker.newFolder")} initial={t("files.picker.newFolderName")} action={t("common.create")}
        onClose={() => setDialog(null)} onSubmit={(name) => dialog?.kind === "mkdir" && mkdir.mutate({ parent: dialog.parent, name }, { onSuccess: (entry) => { setDialog(null); setSelected(new Set(phoneRef.current ? [] : [entry.path])); setAnchor(entry.path) } })} />
      <NameDialog open={dialog?.kind === "newFile"} title={t("files.workspace.newFile")} initial={freeName(t("files.workspace.newFileName"), new Set(listing.entries.map((e) => e.name)))} action={t("common.create")}
        hint={t("files.workspace.newFileHint")}
        onClose={() => setDialog(null)}
        onSubmit={(name) => dialog?.kind === "newFile" && createFile.mutate({ dir: dialog.parent, name }, { onSuccess: (entry) => { setDialog(null); refresh(); openEntry({ ...entry, kind: "file" } as FileEntryLike) } })} />
      <NameDialog open={dialog?.kind === "rename"} title={t("common.rename")} initial={dialog?.kind === "rename" ? dialog.name : ""} action={t("common.save")}
        onClose={() => setDialog(null)} onSubmit={(name) => dialog?.kind === "rename" && rename.mutate({ path: dialog.path, name }, { onSuccess: (entry) => {
          setDialog(null); setSelected(new Set(phoneRef.current ? [] : [entry.path])); setAnchor(entry.path)
          if (detailsPath === dialog.path) setDetailsPath(entry.path)
          if (viewing === dialog.path) { setRenamedTo(entry.path); setTimeout(() => setRenamedTo((current) => (current === entry.path ? null : current)), 4000); setViewing(entry.path); if (phone) openInStep(entry.path, "view"); setViewOrder((order) => order.map((p) => (p === dialog.path ? entry.path : p))) }
        } })} />
      {dialog?.kind === "moveTo" && (
        <FolderPicker title={t(dialog.mode === "move" ? "files.workspace.moveItemsTo" : "files.workspace.copyItemsTo", { items: itemsLabel(dialog.paths.length) })} action={dialog.mode === "move" ? t("files.workspace.moveHere") : t("files.workspace.copyHere")}
          start={path} rootLabels={rootLabels} roots={localRoots} exclude={dialog.mode === "move" ? dialog.paths : undefined} onClose={() => setDialog(null)}
          onPick={(to) => { const { paths, mode } = dialog; setDialog(null); void moveTo(paths, to, mode === "copy") }} />
      )}
      {dialog?.kind === "extractTo" && (
        <FolderPicker title={t("files.workspace.extractTo")} action={t("files.workspace.extractHere")} start={path} rootLabels={rootLabels} roots={localRoots} onClose={() => setDialog(null)}
          onPick={(to) => { const entry = byPath.get(dialog.path); setDialog(null); if (entry) extractItem(entry, to) }} />
      )}
      <GoToDialog open={dialog?.kind === "goto"} rootLabels={rootLabels} onClose={() => setDialog(null)} onGo={(target) => { setDialog(null); navigate(target) }} />
      <ConfirmDialog open={dialog?.kind === "purge"} title={t("files.workspace.purgeTitle")} action={t("common.delete")} onClose={() => setDialog(null)}
        body={dialog?.kind === "purge" && dialog.ids && dialog.ids.length === 1 ? t("files.workspace.purgeOne") : t("files.workspace.purgeMany", { items: itemsLabel(dialog?.kind === "purge" && dialog.ids ? dialog.ids.length : trash.data?.length ?? 0) })}
        onConfirm={() => purge.mutate({ ids: dialog?.kind === "purge" ? dialog.ids : undefined }, { onSuccess: () => { setDialog(null); setSelected(new Set()) } })} />
    </div>
  )
}

const inField = (target: EventTarget | null) => {
  const element = target as HTMLElement | null
  return Boolean(element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable))
}

function State({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="files-empty">
      <p className="files-empty-title">{title}</p>
      <p className="text-caption text-ink-secondary">{body}</p>
      {action}
    </div>
  )
}

function TrashList({ items, selected, onSelect, onRestore, onPurge }: {
  items: Array<{ id: string; name: string; originalPath: string; kind: "dir" | "file"; size: number; deletedAt: number; expiresAt?: number; sizePending?: boolean }>
  selected: Set<string>
  onSelect: (id: string, event: { metaKey: boolean; shiftKey: boolean }) => void
  onRestore: (id: string) => void
  onPurge: (id: string) => void
}) {
  const t = useT()
  if (!items.length) return <State title={t("files.workspace.trashEmpty")} body={t("files.workspace.trashEmptyBody")} />
  return (
    <div className="files-scroll">
      <div className="files-row is-head is-trash" role="row"><span>{t("files.list.name")}</span><span>{t("files.workspace.from")}</span><span>{t("files.workspace.deleted")}</span><span>{t("files.list.size")}</span><span /></div>
      {items.map((item) => (
        <div key={item.id} role="row" aria-selected={selected.has(item.id)} className={cn("files-row is-trash is-static", selected.has(item.id) && "is-selected")} onClick={(e) => onSelect(item.id, e)}>
          <span className="files-row-name"><span className="truncate">{item.name}</span></span>
          <span className="files-muted truncate">{parentPath(item.originalPath) ?? item.originalPath}</span>
          <span className="files-muted tabular-nums" title={item.expiresAt ? t("files.workspace.expires", { date: formatDate(item.expiresAt) }) : undefined}>{formatDate(item.deletedAt)}</span>
          <span className="files-muted tabular-nums">{item.sizePending ? t("files.workspace.calculating") : item.kind === "dir" && !item.size ? "—" : formatSize(item.size)}</span>
          <span className="flex justify-end gap-1">
            <span onClick={(e) => e.stopPropagation()} className="contents">
              <IconAction label={t("files.workspace.restore")} onClick={() => onRestore(item.id)}><RotateCcw className="h-4 w-4" /></IconAction>
              <IconAction label={t("files.workspace.deleteForever")} danger onClick={() => onPurge(item.id)}><X className="h-4 w-4" /></IconAction>
            </span>
          </span>
        </div>
      ))}
    </div>
  )
}
